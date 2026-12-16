// Reads a Spawn game folder and reports what it asks of the engine: its tools, properties,
// drawing, shaders, the engine globals it calls, the library modules it imports and the store
// assets it names. The runtime is built against this list; for a new game it says what's missing.
import fs from 'node:fs'
import path from 'node:path'
import * as acorn from 'acorn'
import * as walk from 'acorn-walk'
import YAML from 'yaml'

// Engine globals from the reference (spawn ref), grouped by what implements them.
export const ENGINE_GLOBALS = {
  things: ['having', 'changed', 'near', 'spawn', 'destroy', 'gone'],
  time: ['time', 'on'],
  players: ['me', 'room'],
  input: ['pointer', 'pointers', 'canvas', 'mainCamera'],
  render: ['detail', 'gpu'],
  files: ['files'],
}
const ENGINE = new Set(Object.values(ENGINE_GLOBALS).flat())
const JS = new Set(['Math', 'Date', 'JSON', 'Object', 'Array', 'Number', 'String', 'Boolean', 'Symbol', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Promise', 'Error', 'TypeError', 'RangeError', 'Infinity', 'NaN', 'undefined', 'isNaN', 'isFinite', 'parseInt', 'parseFloat', 'console', 'globalThis', 'Float32Array', 'Float64Array', 'Int8Array', 'Int16Array', 'Int32Array', 'Uint8Array', 'Uint16Array', 'Uint32Array', 'Uint8ClampedArray', 'ArrayBuffer', 'DataView', 'Reflect', 'Proxy', 'BigInt', 'encodeURIComponent', 'decodeURIComponent', 'encodeURI', 'decodeURI', 'TextEncoder', 'TextDecoder', 'URL', 'Blob', 'AudioContext', 'OffscreenCanvas', 'structuredClone', 'queueMicrotask', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'arguments', 'require', 'Intl', 'RegExp', 'atob', 'btoa', 'performance', 'fetch', 'Image', 'ImageData', 'Response', 'crypto'])

const DRAW_EXPORTS = ['mesh', 'model', 'shader', 'vertexCount', 'instances', 'instanceAttributes', 'attributes', 'bounds', 'pipeline', 'textures', 'surfaces', 'buffers', 'chunkSize', 'lodBias', 'detailRange', 'pointerEvents']

function parse(src, file) {
  try { return acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'module', allowAwaitOutsideFunction: true, allowHashBang: true }) }
  catch (e) { return { error: `${file}: ${e.message}` } }
}

// Names a module declares anywhere (functions, variables, params, imports, classes, catch).
function declared(ast) {
  const names = new Set()
  const pat = (p) => {
    if (!p) return
    if (p.type === 'Identifier') names.add(p.name)
    else if (p.type === 'ObjectPattern') p.properties.forEach((q) => pat(q.type === 'RestElement' ? q.argument : q.value))
    else if (p.type === 'ArrayPattern') p.elements.forEach(pat)
    else if (p.type === 'AssignmentPattern') pat(p.left)
    else if (p.type === 'RestElement') pat(p.argument)
  }
  walk.full(ast, (n) => {
    if (n.type === 'VariableDeclarator') pat(n.id)
    else if (n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression') { if (n.id) names.add(n.id.name); n.params.forEach(pat) }
    else if (n.type === 'ClassDeclaration' && n.id) names.add(n.id.name)
    else if (n.type === 'ImportSpecifier' || n.type === 'ImportDefaultSpecifier' || n.type === 'ImportNamespaceSpecifier') names.add(n.local.name)
    else if (n.type === 'CatchClause') pat(n.param)
  })
  return names
}

export function analyzeFile(src, file) {
  const ast = parse(src, file)
  const out = { file, error: ast.error, imports: [], exports: [], globals: new Set(), unknown: new Set(), cdn: new Set(), wgsl: 0 }
  if (ast.error) return out
  const own = declared(ast)
  for (const n of ast.body) {
    if (n.type === 'ImportDeclaration') out.imports.push(n.source.value)
    if (n.type === 'ExportNamedDeclaration') {
      if (n.declaration?.declarations) n.declaration.declarations.forEach((d) => d.id.name && out.exports.push(d.id.name))
      else if (n.declaration?.id) out.exports.push(n.declaration.id.name)
      n.specifiers?.forEach((s) => out.exports.push(s.exported.name))
      if (n.source) out.imports.push(n.source.value)
    }
    if (n.type === 'ExportAllDeclaration') out.imports.push(n.source.value)
  }
  walk.ancestor(ast, {
    Identifier(n, _, anc) {
      const p = anc[anc.length - 2]
      if (p && ((p.type === 'MemberExpression' && p.property === n && !p.computed) || (p.type === 'Property' && p.key === n && !p.computed) || p.type === 'MethodDefinition' || p.type === 'PropertyDefinition' || p.type === 'LabeledStatement' || p.type === 'BreakStatement' || p.type === 'ContinueStatement' || p.type === 'ExportSpecifier' || p.type === 'ImportSpecifier')) return
      if (own.has(n.name)) return
      if (ENGINE.has(n.name)) out.globals.add(n.name)
      else if (!JS.has(n.name)) out.unknown.add(n.name)
    },
    Literal(n) { if (typeof n.value === 'string') for (const m of n.value.matchAll(/cdn\/[\w.\-/?=%&]+/g)) out.cdn.add(m[0]) },
    TemplateLiteral(n) {
      const text = n.quasis.map((q) => q.value.cooked).join('')
      if (/fn\s+(vertex|fragment|lit|post|overlay|keep|sky)\b|@group|var<|vec3f/.test(text)) out.wgsl++
      for (const m of text.matchAll(/cdn\/[\w.\-/?=%&]+/g)) out.cdn.add(m[0])
    },
  })
  return out
}

function listFiles(root) {
  const files = []
  const visit = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'standalone') continue
      const p = path.join(dir, e.name)
      if (e.isDirectory()) visit(p)
      else files.push(p)
    }
  }
  visit(root)
  return files
}

export function analyzeGame(root) {
  const files = listFiles(root)
  const rel = (p) => path.relative(root, p).replace(/\\/g, '/')
  const world = fs.existsSync(path.join(root, 'world.yml')) ? YAML.parse(fs.readFileSync(path.join(root, 'world.yml'), 'utf8')) : {}
  const report = {
    root, tools: world?.tools || [], files: { js: 0, yml: 0, other: 0 },
    properties: [], drawn: [], shaders: 0, wgslStrings: 0, steps: 0,
    globals: {}, libs: {}, imports: {}, unknown: {}, cdn: new Set(), blocks: 0, errors: [],
  }
  for (const f of files) {
    const name = rel(f)
    if (f.endsWith('.js')) {
      report.files.js++
      const a = analyzeFile(fs.readFileSync(f, 'utf8'), name)
      if (a.error) { report.errors.push(a.error); continue }
      const prop = name.replace(/\.js$/, '')
      if (a.exports.includes('schema')) report.properties.push(prop)
      if (a.exports.includes('step')) report.steps++
      if (a.exports.some((e) => e === 'mesh' || e === 'model')) report.drawn.push(prop)
      if (a.exports.includes('shader') || a.exports.some((e) => e.endsWith('_shader'))) report.shaders++
      report.wgslStrings += a.wgsl
      for (const g of a.globals) (report.globals[g] ||= []).push(name)
      for (const i of a.imports) {
        if (i.startsWith('lib/')) (report.libs[i] ||= []).push(name)
        else if (!i.startsWith('.')) (report.imports[i] ||= []).push(name)
      }
      for (const u of a.unknown) (report.unknown[u] ||= []).push(name)
      a.cdn.forEach((c) => report.cdn.add(c))
    } else if (/\.ya?ml$/.test(f)) {
      report.files.yml++
      if (!/world(\.config)?\.ya?ml$/.test(f)) {
        try { report.blocks += Object.keys(YAML.parse(fs.readFileSync(f, 'utf8')) || {}).length } catch (e) { report.errors.push(`${name}: ${e.message}`) }
      }
    } else report.files.other++
  }
  for (const t of report.tools) if (t.startsWith('lib/')) (report.libs[t] ||= []).push('world.yml')
  return report
}

export function printReport(r) {
  const count = (o) => Object.entries(o).sort((a, b) => b[1].length - a[1].length).map(([k, v]) => `${k} (${v.length})`).join(', ')
  const lines = [
    `Game: ${r.root}`,
    `Files: ${r.files.js} js, ${r.files.yml} yml, ${r.files.other} other`,
    `Tools (world.yml): ${r.tools.length}`,
    `Properties with schema: ${r.properties.length}; with step: ${r.steps}`,
    `Drawn (mesh/model): ${r.drawn.length}; files with shader: ${r.shaders}; WGSL strings: ${r.wgslStrings}`,
    `Blocks in yml: ${r.blocks}`,
    `Engine globals: ${count(r.globals)}`,
    `Library modules: ${count(r.libs)}`,
    `Other imports: ${count(r.imports) || 'none'}`,
    `Store assets (cdn/): ${r.cdn.size}`,
    `Unknown free names (built-in properties, or names the runtime must provide): ${Object.keys(r.unknown).length}`,
    '  ' + Object.entries(r.unknown).sort((a, b) => b[1].length - a[1].length).slice(0, 40).map(([k, v]) => `${k}(${v.length})`).join(' '),
  ]
  if (r.errors.length) lines.push(`Parse errors: ${r.errors.length}`, ...r.errors.slice(0, 10).map((e) => '  ' + e))
  return lines.join('\n')
}
