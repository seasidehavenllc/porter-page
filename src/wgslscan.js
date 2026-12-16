// Lists what a game's WGSL needs from the engine: functions called but not defined in the game's
// own shader text, struct fields read, globals (camera.*), and Thing accessors (property_field(k)).
import fs from 'node:fs'
import path from 'node:path'
import * as acorn from 'acorn'
import * as walk from 'acorn-walk'

const WGSL_BUILTIN = new Set('vec2f vec3f vec4f vec2i vec3i vec4i vec2u vec3u vec4u mat2x2f mat3x3f mat4x4f f32 i32 u32 bool array select abs min max clamp mix smoothstep step sin cos tan asin acos atan atan2 sqrt inverseSqrt pow exp exp2 log log2 floor ceil round fract trunc sign length distance normalize dot cross reflect refract saturate fma dpdx dpdy fwidth textureSample textureSampleLevel textureLoad textureDimensions arrayLength bitcast pack4x8unorm unpack4x8unorm modf frexp degrees radians determinant transpose all any countOneBits firstLeadingBit reverseBits extractBits insertBits faceForward ldexp sinh cosh tanh quantizeToF16 vec2 vec3 vec4 return if for while loop switch'.split(' '))

export function scanWgsl(root) {
  const texts = []
  const visit = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'standalone') continue; const p = path.join(dir, e.name); if (e.isDirectory()) visit(p); else if (p.endsWith('.js')) {
    const src = fs.readFileSync(p, 'utf8')
    let ast; try { ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'module' }) } catch { continue }
    walk.simple(ast, {
      TemplateLiteral(n) { const t = n.quasis.map((q) => q.value.cooked).join(' 0. '); if (/fn |->|vec[234]f|@group|f32/.test(t)) texts.push([path.relative(root, p), t]) },
      Literal(n) { if (typeof n.value === 'string' && /fn |vec[234]f\(|->/.test(n.value)) texts.push([path.relative(root, p), n.value]) },
    })
  } } }
  visit(root)
  const all = texts.map((t) => t[1]).join('\n')
  const defined = new Set([...all.matchAll(/\bfn\s+([A-Za-z_]\w*)/g)].map((m) => m[1]))
  const structs = new Set([...all.matchAll(/\bstruct\s+([A-Za-z_]\w*)/g)].map((m) => m[1]))
  const consts = new Set([...all.matchAll(/\b(?:const|var|let|var<[^>]*>)\s+([A-Za-z_]\w*)/g)].map((m) => m[1]))
  const calls = {}
  for (const m of all.matchAll(/\b([A-Za-z_]\w*)\s*\(/g)) { const n = m[1]; if (!defined.has(n) && !structs.has(n) && !WGSL_BUILTIN.has(n)) calls[n] = (calls[n] || 0) + 1 }
  const members = {}
  for (const m of all.matchAll(/\b(camera|c|v|s)\.([A-Za-z_]\w*)/g)) { const k = m[1] + '.' + m[2]; members[k] = (members[k] || 0) + 1 }
  return { strings: texts.length, defined: defined.size, structs: [...structs], calls, members }
}

if (process.argv[2]) {
  const r = scanWgsl(process.argv[2])
  console.log('WGSL strings', r.strings, 'functions defined', r.defined)
  console.log('structs', r.structs.join(' '))
  console.log('CALLED, NOT DEFINED:', Object.entries(r.calls).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}(${v})`).join(' '))
  console.log('MEMBERS:', Object.entries(r.members).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}(${v})`).join(' '))
}
