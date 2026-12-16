// Use Node's bundled parser for lint only. Never evaluate player modules here.
import { readFileSync } from 'node:fs';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import { dirname, join } from 'node:path/posix';
const { parse } = createRequire(import.meta.url)('internal/deps/acorn/acorn/dist/acorn');
const { web, sources, skip } = JSON.parse(readFileSync(0, 'utf8'));
const shipped = new Set([...Object.values(web), 'playable.mjs', 'playable_runtime.mjs']);
const imports = new Map(Object.values(web).map(path => [path, new Set()]));
let exclusions;

for (const file of sources) {
  const raw = readFileSync(file, 'utf8');
  const text = file.endsWith('.mts') ? stripTypeScriptTypes(raw, { mode: 'strip' }) : raw;
  function fail(node, message) {
    throw Error(file + ':' + node.loc.start.line + ' ' + message);
  }
  function dependency(node, specifier) {
    if (!/^\.\.?\//.test(specifier)) fail(node, 'Use a relative browser import: ' + specifier);
    if (!web[file]) return;
    const target = join(dirname(web[file]), specifier.replace(/\.mts$/, '.mjs'));
    if (!shipped.has(target))
      fail(node, 'Missing browser module in WEB_FILES: ' + specifier);
    imports.get(web[file]).add(target);
  }
  function visit(node, parent, color = false) {
    if (node.type === 'Identifier' && ['console', 'alert'].includes(node.name))
      fail(node, 'Route browser diagnostics through a callback');
    if (node.type === 'MemberExpression' && ['console', 'alert'].includes(node.property.value))
      fail(node, 'Route browser diagnostics through a callback');
    if (node.type === 'Literal' && typeof node.value === 'number' && file.startsWith('web/hd/') &&
        ((node.value >= 0x400000 && node.value < 0x800000) ||
         (node.value >= 0x10000000 && node.value < 0x10400000))) {
      // GLB BIN FourCC and RGB swatches overlap the PE image range.
      const bin = parent.type === 'VariableDeclarator' && parent.id.name === 'BIN_CHUNK' &&
        node.value === 0x004e4942;
      if (!bin && !color) fail(node, 'Discover guest addresses by layout');
    }
    if (node.type === 'VariableDeclarator' && node.id.name === 'skip' && file.endsWith('/playable_intake.mts'))
      exclusions = node.init.arguments[0].elements.map(item => item.value).sort();
    if (node.type === 'ImportExpression' || node.type === 'ImportDeclaration' ||
        (node.type.startsWith('Export') && node.source)) {
      const source = node.source;
      if (source.type === 'Literal') dependency(node, source.value);
      else if (source.type === 'TemplateLiteral' && !source.expressions.length)
        dependency(node, source.quasis[0].value.cooked);
      else if (source.type !== 'TemplateLiteral' || !/^\.\.?\/(hd|net|recomp)\/\$\{filename\}$/.test(
        text.slice(source.start + 1, source.end - 1)))
        fail(node, 'Use a relative browser import with a known target');
    }
    if (node.type === 'NewExpression' && (node.callee.name === 'Worker' ||
        (node.callee.name === 'URL' && node.arguments[0].value?.endsWith('.mjs'))))
      dependency(node, node.arguments[0].value);
    if (node.type === 'CallExpression' && /^import(Hd|Recomp|Net)(Module)?$/.test(node.callee.name)) {
      const dir = node.callee.name.slice(6).replace(/Module$/, '').toLowerCase();
      dependency(node, './' + dir + '/' + node.arguments[0].value);
    }
    const swatches = node.type === 'ArrayExpression' && parent.type === 'LogicalExpression' &&
      parent.left.callee?.object?.name === 'palettes';
    const paint = node.type === 'CallExpression' && ['pane', 'finish'].includes(node.callee.name);
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) {
        for (const child of value) if (child?.type) visit(child, node, swatches || paint);
      } else if (value?.type) visit(value, node, color && node.type === 'ConditionalExpression');
    }
  }
  function check(code, line) {
    try {
      visit(parse(code, { ecmaVersion: 'latest', sourceType: 'module', locations: true }));
    } catch (error) {
      throw Error(file + ' (script at line ' + line + '): ' + error.message);
    }
  }
  if (!file.endsWith('.html')) check(text, 1);
  else for (const match of text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const line = text.slice(0, match.index).split('\n').length;
    const src = match[1].match(/\bsrc\s*=\s*["']([^"']+)/i);
    if (src) dependency({ loc: { start: { line } } }, src[1]);
    else check(match[2], line);
  }
}
const reachable = new Set(['index.html']);
for (const entry of reachable)
  for (const target of imports.get(entry) ?? []) reachable.add(target);
for (const entry of imports.keys())
  if (!reachable.has(entry)) throw Error('Unreachable WEB_FILES entry: ' + entry);

if (skip && JSON.stringify(skip) !== JSON.stringify(exclusions))
  throw Error('Asset exclusion drift between playable_build.py and playable_intake.mts');
