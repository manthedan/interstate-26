// Small MVP writer. Keep sections in growable buffers: spreading a full code
// section into an Array call overflows the JS argument stack on large images.
export const I32 = 0x7f,
  F64 = 0x7c,
  VOID = 0x40;
const encoder = new TextEncoder();
export class Writer {
  constructor(size = 128) {
    this.buf = new Uint8Array(size);
    this.length = 0;
  }
  /** @param {number} n */
  reserve(n) {
    if (this.length + n > this.buf.length) {
      const next = new Uint8Array(Math.max(this.buf.length * 2, this.length + n));
      next.set(this.buf);
      this.buf = next;
    }
  }
  /** @param {number} v */
  byte(v) {
    if (this.length === this.buf.length) this.reserve(1);
    this.buf[this.length++] = v;
    return this;
  }
  /** @param {ArrayLike<number>} data */
  bytes(data) {
    this.reserve(data.length);
    this.buf.set(data, this.length);
    this.length += data.length;
    return this;
  }
  view() {
    return this.buf.subarray(0, this.length);
  }
  /** @param {number} x */
  u(x) {
    x >>>= 0;
    while (x >= 128) {
      this.byte(x | 128);
      x >>>= 7;
    }
    return this.byte(x);
  }
  /** @param {number} x */
  s(x) {
    x |= 0;
    while (x < -64 || x > 63) {
      this.byte(x | 128);
      x >>= 7;
    }
    return this.byte(x & 127);
  }
  /** @param {ArrayLike<number>} bytes */
  vector(bytes) {
    return this.u(bytes.length).bytes(bytes);
  }
  /** @param {string} value */
  name(value) {
    return this.vector(encoder.encode(value));
  }
  /** @param {number} x */
  i(x) {
    return this.byte(0x41).s(x);
  }
  /** @param {number} x */
  f(x) {
    this.byte(0x44).reserve(8);
    new DataView(this.buf.buffer).setFloat64(this.length, x, true);
    this.length += 8;
    return this;
  }
  get(n = 0) {
    return this.byte(0x20).u(n);
  }
  /** @param {number} n */
  set(n) {
    return this.byte(0x21).u(n);
  }
  /** @param {number} n */
  tee(n) {
    return this.byte(0x22).u(n);
  }
  /** @param {number} n */
  call(n) {
    if (n === undefined) throw Error('missing function');
    return this.byte(0x10).u(n);
  }
  load(off = 0, width = 4) {
    return this.byte(width === 4 ? 0x28 : width === 2 ? 0x2f : 0x2d)
      .byte(0)
      .u(off);
  }
  store(off = 0, width = 4) {
    return this.byte(width === 4 ? 0x36 : width === 2 ? 0x3b : 0x3a)
      .byte(0)
      .u(off);
  }
  if(type = VOID) {
    return this.byte(4).byte(type);
  }
  else() {
    return this.byte(5);
  }
  end() {
    return this.byte(11);
  }
  ret() {
    return this.byte(15);
  }
  /** @param {number} depth */
  br(depth) {
    return this.byte(12).u(depth);
  }
}

export class WasmModule {
  types = new Map();
  imports = [];
  functions = [];
  exports = [];
  table = [];
  mutableInts = 0;
  /** @param {number[]} params */
  type(params, result = VOID) {
    const key = params.join(',') + '>' + result;
    if (!this.types.has(key)) this.types.set(key, { index: this.types.size, params, result });
    return this.types.get(key).index;
  }
  /** @param {string} name @param {number} type */
  import(name, type) {
    if (this.functions.length) throw Error('imports must precede functions');
    return this.imports.push({ name, type }) - 1;
  }
  /** @param {number} type @param {string} [name] */
  declare(type, name) {
    const index = this.imports.length + this.functions.push({ type }) - 1;
    if (name) this.exports.push({ name, index });
    return index;
  }
  /** @param {number} index */
  body(index, ints = 0, floats = 0, longs = 0) {
    const w = new Writer();
    w.u(Number(ints > 0) + Number(floats > 0) + Number(longs > 0));
    if (ints) w.u(ints).byte(I32);
    if (floats) w.u(floats).byte(F64);
    if (longs) w.u(longs).byte(0x7e);
    this.functions[index - this.imports.length].code = w;
    return w;
  }
  finish() {
    const out = new Writer().bytes([0, 97, 115, 109, 1, 0, 0, 0]);
    const section = (id, w) => out.byte(id).vector(w.view());
    let w = new Writer().u(this.types.size);
    for (const { params, result } of this.types.values()) {
      w.byte(0x60).vector(params);
      if (result === VOID) w.u(0);
      else w.u(1).byte(result);
    }
    section(1, w);
    w = new Writer()
      .u(this.imports.length + 1)
      .name('env')
      .name('memory')
      .byte(2)
      .byte(0)
      .u(1);
    for (const { name, type } of this.imports) w.name('env').name(name).byte(0).u(type);
    section(2, w);
    w = new Writer().u(this.functions.length);
    for (const fn of this.functions) w.u(fn.type);
    section(3, w);
    section(4, new Writer().u(1).byte(0x70).byte(0).u(this.table.length));
    if (this.mutableInts) {
      w = new Writer().u(this.mutableInts);
      for (let i = 0; i < this.mutableInts; ++i) w.byte(I32).byte(1).i(0).end();
      section(6, w);
    }
    w = new Writer().u(this.exports.length);
    for (const { name, index } of this.exports) w.name(name).byte(0).u(index);
    section(7, w);
    w = new Writer().u(1).u(0).i(0).end().u(this.table.length);
    for (const index of this.table) w.u(index);
    section(9, w);
    w = new Writer().u(this.functions.length);
    for (const fn of this.functions) w.vector(fn.code.end().view());
    section(10, w);
    return out.view().slice();
  }
}
