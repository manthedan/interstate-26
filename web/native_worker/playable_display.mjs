// A canvas cannot change context types. Keep the output canvas independent
// from the WebGL context so a lost context can be replaced even in a Worker.
const vertex = `#version 300 es
out vec2 uv;
void main() {
    vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
    uv = vec2(p.x, 1.0 - p.y);
    gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;
const fragment = `#version 300 es
precision highp float;
uniform highp sampler2D indices;
uniform highp sampler2D palette;
in vec2 uv;
out vec4 color;
void main() {
    int index = int(texture(indices, uv).r * 255.0 + 0.5);
    color = texelFetch(palette, ivec2(index, 0), 0);
}`;

function buffer(width, height) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
  const element = document.createElement('canvas');
  element.width = width;
  element.height = height;
  return element;
}

/** @returns {[number, number, number, number]} */
function viewport(canvas) {
  const width = Math.min(canvas.width, Math.round(canvas.height * 4 / 3));
  const height = Math.min(canvas.height, Math.round(canvas.width * 3 / 4));
  return [(canvas.width - width) >> 1, (canvas.height - height) >> 1, width, height];
}

function renderer(gl) {
  const program = gl.createProgram();
  const textures = [];
  function destroy() {
    for (const texture of textures) gl.deleteTexture(texture);
    gl.deleteProgram(program);
  }
  function attach(type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  function bind(unit, name) {
    const texture = gl.createTexture();
    textures.push(texture);
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.uniform1i(gl.getUniformLocation(program, name), unit);
  }
  try {
    attach(gl.VERTEX_SHADER, vertex);
    attach(gl.FRAGMENT_SHADER, fragment);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    bind(1, 'palette');
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 256, 1);
    bind(0, 'indices');
    gl.clearColor(0, 0, 0, 1);
  } catch (error) {
    destroy();
    throw error;
  }

  let w = 0, h = 0, lastSeq;
  function draw(indices, palette, width, height, seq, area) {
    if (seq === undefined || seq !== lastSeq) {
      gl.activeTexture(gl.TEXTURE1);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, 1, gl.RGBA, gl.UNSIGNED_BYTE, palette);
      gl.activeTexture(gl.TEXTURE0);
      lastSeq = seq;
    }
    if (w !== width || h !== height) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, width, height, 0, gl.RED, gl.UNSIGNED_BYTE, null);
      w = width;
      h = height;
    }
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RED, gl.UNSIGNED_BYTE, indices);
    if (area[2] !== gl.drawingBufferWidth || area[3] !== gl.drawingBufferHeight) {
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.viewport(...area);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  return { draw, destroy };
}

/** @param {HTMLCanvasElement} canvas */
export function createPlayableDisplay(canvas) {
  const options = { alpha: false, antialias: false, depth: false };
  /** @type {HTMLCanvasElement | OffscreenCanvas | null} */
  let stage = buffer(canvas.width, canvas.height);
  let gl, gpu;
  try {
    gl = stage.getContext('webgl2', options);
    if (gl) gpu = renderer(gl);
  } catch {
    // Context creation or program linking failed. Use a fresh 2D surface.
  }
  const sink = gpu && 'transferToImageBitmap' in stage && canvas.getContext('bitmaprenderer', options);
  const output = sink ? null : /** @type {CanvasRenderingContext2D | null} */ (canvas.getContext('2d', options));
  if (!sink && !output) throw Error('No canvas output context');
  let ctx, source, sourceCtx, image, pixels, paletteSeq;
  const lut = new Uint32Array(256);
  const rgba = new Uint8Array(lut.buffer);

  function fallback() {
    stage?.removeEventListener('webglcontextlost', fallback);
    gpu?.destroy();
    gpu = gl = null;
    stage = sink ? buffer(canvas.width, canvas.height) : canvas;
    ctx = output || stage?.getContext('2d', options);
  }
  if (gpu) stage.addEventListener('webglcontextlost', fallback);
  else fallback();

  function draw2D(indices, palette, width, height, seq, [x, y, w, h]) {
    if (!image || image.width !== width || image.height !== height) {
      source = buffer(width, height);
      sourceCtx = /** @type {CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D} */ (source.getContext('2d', options));
      image = sourceCtx.createImageData(width, height);
      pixels = new Uint32Array(image.data.buffer);
    }
    if (seq === undefined || paletteSeq !== seq) {
      rgba.set(palette.subarray(0, 1024));
      paletteSeq = seq;
    }
    for (let i = 0; i < pixels.length; i++) pixels[i] = lut[indices[i]];
    if (width === canvas.width && height === canvas.height && w === width && h === height) {
      ctx.putImageData(image, 0, 0);
    } else {
      sourceCtx.putImageData(image, 0, 0);
      ctx.fillStyle = 'black';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(source, x, y, w, h);
    }
  }

  const costs = new Float64Array(120);
  const times = new Float64Array(costs.length);
  let frames = 0, width = 0, height = 0, destroyed = false;
  /**
   * @param {Uint8Array} indices
   * @param {Uint8Array} palette
   * @param {number} w
   * @param {number} h
   * @param {number} [seq]
   */
  function present(indices, palette, w, h, seq) {
    if (destroyed || !stage) return;
    if (!Number.isInteger(w) || !Number.isInteger(h) || w <= 0 || h <= 0 ||
        indices.length < w * h || palette.length < 1024) throw RangeError('Invalid indexed frame');
    const start = performance.now();
    if (gpu && gl.isContextLost()) fallback();
    if (stage.width !== canvas.width) stage.width = canvas.width;
    if (stage.height !== canvas.height) stage.height = canvas.height;
    const area = viewport(canvas);
    if (gpu) gpu.draw(indices, palette, w, h, seq, area);
    else draw2D(indices, palette, w, h, seq, area);
    if (sink) sink.transferFromImageBitmap(/** @type {OffscreenCanvas} */ (stage).transferToImageBitmap());
    else if (gpu && output) output.drawImage(stage, 0, 0);
    width = w;
    height = h;
    times[frames % costs.length] = start;
    costs[frames++ % costs.length] = performance.now() - start;
  }
  const getMode = () => gpu ? 'webgl2' : 'canvas2d';
  function getStats() {
    const n = Math.min(frames, costs.length);
    const elapsed = n > 1 ? times[(frames - 1) % costs.length] - times[(frames - n) % costs.length] : 0;
    const fps = elapsed > 0 ? 1000 * (n - 1) / elapsed : 0;
    const p95Ms = n ? costs.slice(0, n).sort()[Math.ceil(n * 0.95) - 1] : 0;
    return { mode: getMode(), frames, fps, p95Ms, width, height };
  }
  function destroy() {
    if (destroyed || !stage) return;
    destroyed = true;
    stage.removeEventListener('webglcontextlost', fallback);
    gpu?.destroy();
    stage = gpu = gl = ctx = source = sourceCtx = image = pixels = null;
  }
  return { present, getMode, getStats, destroy };
}
