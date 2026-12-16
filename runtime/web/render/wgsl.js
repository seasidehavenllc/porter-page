// Composes a game's shader strings into WebGPU modules, by the reference's shader contract:
// functions, structs, consts and vars are shared by name across every shader string; vertex, fragment,
// keep, overlay and VertexOutput belong to each file. The porter supplies the documented built-ins
// (camera, things' fields, toWorld, rotate, tint, hash, quad, ...) and its own lib/light and lib/mesh
// material. All of this is the porter's own WGSL.

const OWN = new Set(['vertex', 'fragment', 'keep', 'overlay', 'VertexOutput'])

// ---- a small WGSL top-level parser -----------------------------------------------------------------
export function stripComments(s) {
  let out = '', i = 0
  while (i < s.length) {
    if (s[i] === '/' && s[i + 1] === '/') { while (i < s.length && s[i] !== '\n') i++; continue }
    if (s[i] === '/' && s[i + 1] === '*') { let d = 1; i += 2; while (i < s.length && d) { if (s[i] === '/' && s[i + 1] === '*') { d++; i += 2 } else if (s[i] === '*' && s[i + 1] === '/') { d--; i += 2 } else i++ } out += ' '; continue }
    out += s[i++]
  }
  return out
}
// -> [{ kind, name, text }]
export function topLevel(src) {
  const s = stripComments(src), items = []
  let i = 0
  const ws = () => { while (i < s.length && /\s|;/.test(s[i])) i++ }
  while (true) {
    ws()
    if (i >= s.length) break
    const start = i
    // attributes
    while (s[i] === '@') { i++; while (/\w/.test(s[i])) i++; ws0(); if (s[i] === '(') i = matchParen(s, i, '(', ')') + 1; ws0() }
    const m = /^(fn|struct|const|var|override|alias|enable|requires|diagnostic|let)\b/.exec(s.slice(i, i + 12))
    if (!m) { // unknown text: skip to the next ; or }
      while (i < s.length && s[i] !== ';' && s[i] !== '}') i++
      i++
      continue
    }
    const kind = m[1]
    let name = ''
    if (kind === 'fn' || kind === 'struct') {
      const nm = /^(?:fn|struct)\s+([A-Za-z_]\w*)/.exec(s.slice(i))
      name = nm?.[1] || ''
      const b = s.indexOf('{', i)
      if (b < 0) break
      i = matchParen(s, b, '{', '}') + 1
    } else {
      const nm = /^(?:const|var(?:\s*<[^>]*>)?|override|alias|let)\s+([A-Za-z_]\w*)/.exec(s.slice(i))
      name = nm?.[1] || ''
      let d = 0
      while (i < s.length) { const ch = s[i]; if (ch === '(' || ch === '{' || ch === '[') d++; else if (ch === ')' || ch === '}' || ch === ']') d--; else if (ch === ';' && d <= 0) break; i++ }
      i++
    }
    items.push({ kind: kind === 'let' ? 'const' : kind, name, text: s.slice(start, i).trim().replace(/^let\b/, 'const') })
    function ws0() { while (i < s.length && /\s/.test(s[i])) i++ }
  }
  return items
}
export function matchParen(s, i, open, close) {
  let d = 0
  for (; i < s.length; i++) { if (s[i] === open) d++; else if (s[i] === close && --d === 0) return i }
  return s.length - 1
}
const IDENT = /[A-Za-z_]\w*/g
export const idents = (t) => new Set(t.match(IDENT) || [])

export function structFields(text) {
  const b = text.indexOf('{'), e = text.lastIndexOf('}')
  const body = text.slice(b + 1, e)
  const out = []
  let d = 0, cur = ''
  for (const ch of body) { if (ch === '<' || ch === '(') d++; if (ch === '>' || ch === ')') d--; if (ch === ',' && d === 0) { out.push(cur); cur = '' } else cur += ch }
  out.push(cur)
  return out.map((f) => f.replace(/@\w+(\([^)]*\))?/g, '').trim()).filter(Boolean).map((f) => { const k = f.indexOf(':'); return { name: f.slice(0, k).trim(), type: f.slice(k + 1).trim() } })
}
function fnSig(text) {
  const m = /^fn\s+\w+\s*\(([^)]*)\)\s*(?:->\s*([^{]+))?\{/.exec(text.replace(/@\w+(\([^)]*\))?/g, '').trim())
  return m ? { params: m[1].split(',').map((p) => p.trim()).filter(Boolean), ret: (m[2] || '').trim() } : null
}

// ---- the porter's built-ins -----------------------------------------------------------------------
export const CAMERA_STRUCT = `struct Camera_ { matrix: mat4x4f, inverse: mat4x4f, at: vec3f, time: f32, forward: vec3f, dt: f32, right: vec3f, fov: f32, up: vec3f, space: f32, resolution: vec2f, detail: f32, peak: f32, viewport: vec4f, display: f32, me: f32, lamps: u32, sun: vec4f, sunColor: vec4f, origin: vec3i, slot: u32, thing: Thing }`
// thing is last: in a uniform buffer a struct member needs 16 bytes to itself (WebKit enforces it; so does the spec)
export const CAMERA_FLOATS = 16 + 16 + 4 + 4 + 4 + 4 + 4 + 4 + 4 + 4 + 4 + 4 + 4 // 76

export const PRELUDE = `
struct Thing { slot: u32 }
${CAMERA_STRUCT}
@group(0) @binding(0) var<uniform> camera: Camera_;
@group(0) @binding(1) var<storage, read> things_: array<f32>;
@group(0) @binding(2) var<uniform> lamps_: array<vec4f, 130>;
@group(0) @binding(3) var repeatSampler: sampler;
@group(0) @binding(4) var clampSampler: sampler;
@group(0) @binding(5) var<storage, read> bones_: array<vec4f>;
@group(0) @binding(6) var surfColor_: texture_2d_array<f32>;
@group(0) @binding(7) var surfNormal_: texture_2d_array<f32>;
@group(0) @binding(8) var surfOrm_: texture_2d_array<f32>;
`
// shared built-in functions, pulled in by name when referenced (SLOT_ and THINGS_ are filled in per frame layout)
export function builtins(slotSize) {
  return `
const SLOT_: u32 = ${slotSize}u;
fn F_(k: Thing, o: u32) -> f32 { let i = k.slot * SLOT_ + o; if (k.slot == 0xffffffffu || i >= arrayLength(&things_)) { return 0.; } return things_[i]; }
fn T_(f: f32) -> Thing { if (f < 0.) { return Thing(0xffffffffu); } return Thing(u32(f + .5)); }
fn at_space(k: Thing) -> f32 { return F_(k, 0u); }
fn at_x(k: Thing) -> f32 { return F_(k, 1u); }
fn at_y(k: Thing) -> f32 { return F_(k, 2u); }
fn at_z(k: Thing) -> f32 { return F_(k, 3u); }
fn size_x(k: Thing) -> f32 { return F_(k, 4u); }
fn size_y(k: Thing) -> f32 { return F_(k, 5u); }
fn size_z(k: Thing) -> f32 { return F_(k, 6u); }
fn rotation_x(k: Thing) -> f32 { return F_(k, 7u); }
fn rotation_y(k: Thing) -> f32 { return F_(k, 8u); }
fn rotation_z(k: Thing) -> f32 { return F_(k, 9u); }
fn color_l(k: Thing) -> f32 { return F_(k, 10u); }
fn color_c(k: Thing) -> f32 { return F_(k, 11u); }
fn color_h(k: Thing) -> f32 { return F_(k, 12u); }
fn tint(k: Thing) -> vec3f { return vec3f(F_(k, 13u), F_(k, 14u), F_(k, 15u)); }
fn player(k: Thing) -> f32 { return F_(k, 16u); }
fn velocity_x(k: Thing) -> f32 { return F_(k, 17u); }
fn velocity_y(k: Thing) -> f32 { return F_(k, 18u); }
fn velocity_z(k: Thing) -> f32 { return F_(k, 19u); }
fn me() -> f32 { return camera.me; }
fn has(t: Thing) -> bool { return t.slot != 0xffffffffu; }
fn same(a: Thing, b: Thing) -> bool { return a.slot == b.slot; }
fn rotate(v: vec3f, k: Thing) -> vec3f {
  let x = rotation_x(k); let y = rotation_y(k); let z = rotation_z(k);
  let cz = cos(z); let sz = sin(z); var p = vec3f(v.x * cz - v.y * sz, v.x * sz + v.y * cz, v.z);
  let cx = cos(x); let sx = sin(x); p = vec3f(p.x, p.y * cx - p.z * sx, p.y * sx + p.z * cx);
  let cy = cos(y); let sy = sin(y); return vec3f(p.x * cy + p.z * sy, p.y, -p.x * sy + p.z * cy);
}
fn toWorld(p: vec3f, k: Thing) -> vec3f { return rotate(p * vec3f(size_x(k), size_y(k), size_z(k)), k) + vec3f(at_x(k), at_y(k), at_z(k)); }
fn worldNormal(n: vec3f, k: Thing) -> vec3f { return normalize(rotate(n / max(abs(vec3f(size_x(k), size_y(k), size_z(k))), vec3f(1e-6)), k)); }
fn hash(a: u32, b: u32) -> vec4f {
  var v = vec4u(a, b, a ^ 0x9e3779b9u, b + 0x7f4a7c15u) * 1664525u + 1013904223u;
  v.x += v.y * v.w; v.y += v.z * v.x; v.z += v.x * v.y; v.w += v.y * v.z;
  v = v ^ (v >> vec4u(16u));
  v.x += v.y * v.w; v.y += v.z * v.x; v.z += v.x * v.y; v.w += v.y * v.z;
  return vec4f(v >> vec4u(8u)) / 16777216.;
}
fn quad(i: u32) -> vec2f { let c = array<vec2f, 6>(vec2f(0., 0.), vec2f(1., 0.), vec2f(1., 1.), vec2f(0., 0.), vec2f(1., 1.), vec2f(0., 1.)); return c[i % 6u]; }
fn fullscreen(i: u32) -> vec4f { let c = array<vec2f, 3>(vec2f(-1., -1.), vec2f(3., -1.), vec2f(-1., 3.)); return vec4f(c[i % 3u], 0., 1.); }
fn pixels(length: f32, at: vec3f) -> f32 { return length * camera.resolution.y / (2. * tan(camera.fov * .5) * max(distance(at, camera.at), 1e-3)); }
fn hidden(at: vec3f) -> bool { return false; }
fn fogged(color: vec3f, at: vec3f) -> vec3f { return color; }
fn scene(uv: vec2f) -> vec4f { return vec4f(0.); }
fn depth(uv: vec2f) -> f32 { return 1e4; }
fn afloat(p: vec3f, k: Thing) -> vec3f { return p; }
fn blackout(k: Thing) -> f32 { return 0.; }
// lib/avatar's bones: a person's joints in the world and their turns, from the porter's motion
fn boneBase_(k: Thing) -> i32 { return i32(F_(k, 20u)); }
// lib/motion's body: over 0 once the thing has posed bones this picture
fn motion_body_first(k: Thing) -> f32 { return select(0., 1., boneBase_(k) >= 0); }
fn boneBox_(k: Thing) -> f32 { let b = boneBase_(k); if (b < 0) { return 1.; } return max(bones_[u32(b)].w, 1e-3); }
fn boneAt(k: Thing, i: u32) -> vec3f { let b = boneBase_(k); if (b < 0) { return vec3f(at_x(k), at_y(k), at_z(k)); } return bones_[u32(b) + i * 2u].xyz; }
// a bone's turn as the world sees it; boneTurn, the contract's, is in the body's own frame: a shader
// turns it into the world with rotate(q.xyz, k), as games do
fn boneTurnWorld_(k: Thing, i: u32) -> vec4f { let b = boneBase_(k); if (b < 0) { return vec4f(0., 0., 0., 1.); } return bones_[u32(b) + i * 2u + 1u]; }
fn quatMul_(a: vec4f, b: vec4f) -> vec4f { return vec4f(a.w * b.xyz + b.w * a.xyz + cross(a.xyz, b.xyz), a.w * b.w - dot(a.xyz, b.xyz)); }
fn turnOf_(k: Thing) -> vec4f {
  let x = rotation_x(k) * .5; let y = rotation_y(k) * .5; let z = rotation_z(k) * .5;
  return quatMul_(quatMul_(vec4f(0., sin(y), 0., cos(y)), vec4f(sin(x), 0., 0., cos(x))), vec4f(0., 0., sin(z), cos(z)));
}
fn boneTurn(k: Thing, i: u32) -> vec4f { let b = boneBase_(k); if (b < 0) { return vec4f(0., 0., 0., 1.); } let t = turnOf_(k); return quatMul_(vec4f(-t.xyz, t.w), bones_[u32(b) + i * 2u + 1u]); }
fn motionTurns(q: vec4f, v: vec3f) -> vec3f { let t = 2. * cross(q.xyz, v); return v + q.w * t + cross(q.xyz, t); }
fn srgbIn_(c: vec3f) -> vec3f { return pow(max(c, vec3f(0.)), vec3f(2.2)); }
fn faceView_(n: vec3f, at: vec3f) -> vec3f { let m = normalize(n); return select(-m, m, dot(m, camera.at - at) >= 0.); }
fn meshTexel_(raw: u32, uv: vec2f) -> vec4f { return vec4f(1.); }
// a store surface, laid on in world space from three sides, every 'meters'; no derivatives, so it
// can be read anywhere in a fragment: its level comes from the distance
struct Surface { color: vec3f, normal: vec3f, roughness: f32, metalness: f32, height: f32 }
fn surfaceAt_(name: u32, at: vec3f, n0: vec3f, meters: f32) -> Surface {
  let n = normalize(n0);
  var w = pow(abs(n), vec3f(4.)); w = w / max(w.x + w.y + w.z, 1e-4);
  let layer = i32(min(name, textureNumLayers(surfColor_) - 1u));
  let m = max(meters, 1e-3);
  let foot = distance(at, camera.at) * 2. * tan(camera.fov * .5) / max(camera.resolution.y, 1.) / m * 512.;
  let lod = clamp(log2(max(foot, 1e-4)), 0., 9.);
  let ux = at.zy / m; let uy = at.xz / m; let uz = at.xy / m;
  let c = textureSampleLevel(surfColor_, repeatSampler, ux, layer, lod).rgb * w.x + textureSampleLevel(surfColor_, repeatSampler, uy, layer, lod).rgb * w.y + textureSampleLevel(surfColor_, repeatSampler, uz, layer, lod).rgb * w.z;
  let o = textureSampleLevel(surfOrm_, repeatSampler, ux, layer, lod).rgb * w.x + textureSampleLevel(surfOrm_, repeatSampler, uy, layer, lod).rgb * w.y + textureSampleLevel(surfOrm_, repeatSampler, uz, layer, lod).rgb * w.z;
  let tx = textureSampleLevel(surfNormal_, repeatSampler, ux, layer, lod).xy * 2. - 1.;
  let ty = textureSampleLevel(surfNormal_, repeatSampler, uy, layer, lod).xy * 2. - 1.;
  let tz = textureSampleLevel(surfNormal_, repeatSampler, uz, layer, lod).xy * 2. - 1.;
  var s: Surface;
  s.color = c;
  s.normal = normalize(n + vec3f(0., tx.y, tx.x) * w.x * sign(n.x) + vec3f(ty.x, 0., ty.y) * w.y * sign(n.y) + vec3f(tz.x, tz.y, 0.) * w.z * sign(n.z));
  s.roughness = o.r; s.metalness = o.g; s.height = o.b;
  return s;
}
// lib/light, the porter's own: a sun from a light/sun thing, lamps from light/lamp things
fn sunDirection() -> vec3f { return normalize(camera.sun.xyz); }
fn sunlight(at: vec3f, normal: vec3f) -> vec3f { return camera.sunColor.rgb * max(dot(normal, sunDirection()), 0.); }
fn lamplight(at: vec3f, normal: vec3f) -> vec3f {
  var sum = vec3f(0.);
  for (var i = 0u; i < min(camera.lamps, 64u); i++) {
    let p = lamps_[i * 2u]; let c = lamps_[i * 2u + 1u];
    let d = p.xyz - at; let r = length(d);
    let fall = clamp(1. - pow(r / max(p.w, .01), 4.), 0., 1.);
    sum += c.rgb * max(dot(normal, d / max(r, 1e-3)), 0.) * fall * fall / (r * r + 1.);
  }
  return sum;
}
fn ambient(at: vec3f, normal: vec3f) -> vec3f { return mix(vec3f(.02, .022, .028), vec3f(.07, .09, .13), normal.y * .5 + .5) * (1. + .5 * camera.sunColor.a); }
fn specular(at: vec3f, normal: vec3f, roughness: f32, f0: vec3f) -> vec3f {
  let v = normalize(camera.at - at); let l = sunDirection(); let h = normalize(l + v);
  let a = max(roughness * roughness, .002); let nh = max(dot(normal, h), 0.); let nl = max(dot(normal, l), 0.);
  let dd = nh * nh * (a * a - 1.) + 1.; let D = a * a / (3.14159 * dd * dd);
  let F = f0 + (1. - f0) * pow(1. - max(dot(h, v), 0.), 5.);
  return F * D * nl * camera.sunColor.rgb * .25 + F * ambient(at, reflect(-v, normal)) * (1. - roughness);
}
`
}
export const DEFAULT_LIT = `struct Lit { color: vec3f, at: vec3f, normal: vec3f, roughness: f32, metalness: f32, emissive: vec3f }
fn lit(s: Lit) -> vec4f { return vec4f(s.color + s.emissive, 1.); }`

// Painted_, made to fit whichever Lit the game declared.
// Painted_ is what a lib/mesh material's fragment returns; litOf_ turns it into the game's Lit.
export function paintedFn(litFields) {
  const have = new Set(litFields.map((f) => f.name))
  const set = ['color', 'at', 'normal', 'roughness', 'metalness', 'emissive', 'alpha'].filter((n) => have.has(n)).map((n) => `s.${n} = p.${n};`).join(' ')
  return `struct Painted_ { color: vec3f, at: vec3f, normal: vec3f, roughness: f32, metalness: f32, emissive: vec3f, alpha: f32, solid: bool }
fn litOf_(p: Painted_) -> Lit { var s: Lit; ${set} return s; }`
}

// ---- shared declarations from every shader string --------------------------------------------------
export function collectShared(texts) {
  const shared = new Map()
  for (const t of texts) for (const it of topLevel(t)) if (it.name && !OWN.has(it.name) && !shared.has(it.name)) shared.set(it.name, it)
  return shared
}

// Everything `seed` needs, in dependency order, from the pool.
export function closure(seedText, pool) {
  const out = [], seen = new Set()
  const visit = (name) => {
    if (seen.has(name)) return
    seen.add(name)
    const it = pool.get(name)
    if (!it) return
    for (const id of idents(it.text)) if (id !== name && pool.has(id)) visit(id)
    out.push(it)
  }
  for (const id of idents(seedText)) if (pool.has(id)) visit(id)
  return out
}

// ---- one file's module ---------------------------------------------------------------------------
// layout: [{ name, format }] the vertex attributes after `at`; info: { vertexCount, hasThirdParam }
export function composeModule({ shaderText, pool, layout, vertexCount, extraOwn = '' }) {
  const own = new Map()
  for (const it of topLevel(shaderText + '\n' + extraOwn)) if (OWN.has(it.name) && !own.has(it.name)) own.set(it.name, it)
  // VertexOutput, augmented with what the contract gives every fragment
  let voText = own.get('VertexOutput')?.text || 'struct VertexOutput { at: vec3f }'
  const userFields = structFields(voText)
  const names = new Set(userFields.map((f) => f.name))
  const added = [['thing', 'Thing', 'Thing(0u)'], ['pixel', 'vec4f', 'vec4f()'], ['frontFacing', 'bool', 'false'], ['instanceIndex', 'u32', '0u'], ['flat', 'bool', 'false']]
  const addNormal = !names.has('normal')
  if (addNormal) added.push(['normal', 'vec3f', 'vec3f()'])
  const add = added.filter(([n]) => !names.has(n))
  const VO = `struct VertexOutput { ${[...userFields.map((f) => `${f.name}: ${f.type}`), ...add.map(([n, t]) => `${n}: ${t}`)].join(', ')} }`
  const fillers = add.map(([, , z]) => z).join(', ')
  const patchCtor = (t) => {
    let out = '', i = 0
    const re = /\bVertexOutput\s*\(/g
    let m
    while ((m = re.exec(t))) {
      const open = m.index + m[0].length - 1, close = matchParen(t, open, '(', ')')
      const inner = t.slice(open + 1, close)
      out += t.slice(i, open + 1) + (inner.trim() ? inner + ', ' + fillers : '') + ')'
      i = close + 1
      re.lastIndex = close + 1
    }
    return out + t.slice(i)
  }
  const ownFns = ['vertex', 'fragment', 'keep', 'overlay'].map((n) => own.get(n)).filter(Boolean).map((it) => ({ ...it, text: patchCtor(it.text) }))
  const vSig = own.get('vertex') && fnSig(own.get('vertex').text)
  const fSig = own.get('fragment') && fnSig(own.get('fragment').text)
  const ownText = ownFns.map((f) => f.text).join('\n')

  // VertexInput
  const viFields = [['at', 'vec3f'], ['vertexIndex', 'u32'], ...layout.map((a) => [a.name, wgslType(a.format)])]
  const VI = `struct VertexInput { ${viFields.map(([n, t]) => `${n}: ${t}`).join(', ')} }`


  // inter-stage struct
  const io = [], toIO = [], fromIO = []
  let loc = 0
  for (const f of userFields) {
    const flat = /^(u32|i32|vec[234][ui]|vec[234]<[ui]32>)$/.test(f.type)
    io.push(`@location(${loc}) ${flat ? '@interpolate(flat) ' : ''}u_${f.name}: ${f.type}`)
    toIO.push(`o.u_${f.name} = c.${f.name};`)
    fromIO.push(`c.${f.name} = io.u_${f.name};`)
    loc++
  }
  io.push(`@location(${loc++}) @interpolate(flat) thing_: u32`, `@location(${loc++}) @interpolate(flat) inst_: u32`)
  const IO = `struct IO_ { @builtin(position) pos_: vec4f, ${io.join(', ')} }`

  const attrs = layout.map((a, i) => `@location(${i + 1}) a${i}: ${wgslType(a.format)}`)
  const vbody = vertexCount
    ? `v.at = vec3f(quad(vi) - .5, 0.);`
    : `v.at = at_;`
  const callV = own.get('vertex')
    ? `let c = vertex(v, k${vSig && vSig.params.length >= 3 ? ', inst.y' : ''});`
    : `var c: VertexOutput; c.at = toWorld(v.at, k);`
  const vs = `
@vertex fn vs_(@builtin(vertex_index) vi: u32, @location(0) at_: vec3f, ${attrs.map((a) => a + ', ').join('')}@location(15) inst: vec2u) -> IO_ {
  var v: VertexInput; ${vbody} v.vertexIndex = vi; ${layout.map((a, i) => `v.${a.name} = a${i};`).join(' ')}
  let k = Thing(inst.x);
  ${callV}
  var o: IO_; o.pos_ = camera.matrix * vec4f(c.at, 1.); ${toIO.join(' ')} o.thing_ = inst.x; o.inst_ = inst.y;
  return o;
}`
  const ret = fSig?.ret || ''
  const fragOut = !own.get('fragment')
    ? 'return lit(litOf_(Painted_(tint(c.thing), c.at, c.normal, 1., 0., vec3f(), 1., true)));'
    : /^Painted_$/.test(ret) ? 'let p_ = fragment(c); let l_ = lit(litOf_(p_)); return vec4f(l_.rgb, l_.a * p_.alpha);'
    : /^Lit$/.test(ret) ? 'return lit(fragment(c));' : 'return fragment(c);'
  const fs = `
@fragment fn fs_(io: IO_, @builtin(front_facing) ff: bool) -> @location(0) vec4f {
  var c: VertexOutput; ${fromIO.join(' ')} c.thing = Thing(io.thing_); c.pixel = io.pos_; c.frontFacing = ff; c.instanceIndex = io.inst_;
  ${addNormal ? 'let tn_ = normalize(cross(dpdx(c.at), dpdy(c.at))); c.normal = select(-tn_, tn_, dot(tn_, camera.at - c.at) >= 0.);' : ''}
  ${own.get('keep') ? 'if (!keep(c)) { discard; }' : ''}
  ${fragOut}
}`
  // the shared declarations it reaches, lit and Painted_ included
  const deps = closure([VI, VO, ownText, vs, fs].join('\n'), pool)
  const code = [PRELUDE, VI, VO, deps.map((d) => d.text).join('\n'), ownText, IO, vs, fs].join('\n')
  return { code, vars: deps.filter((d) => d.kind === 'var').map((d) => d.name), voFields: userFields }
}

export function wgslType(format) {
  const m = /^(float|uint|sint|unorm|snorm)(\d+)(?:x(\d))?$/.exec(format) || []
  const base = m[1] === 'uint' ? 'u32' : m[1] === 'sint' ? 'i32' : 'f32'
  const n = Number(m[3] || 1)
  return n === 1 ? base : `vec${n}${base === 'f32' ? 'f' : base === 'u32' ? 'u' : 'i'}`
}
export function formatComponents(format) { const m = /x(\d)$/.exec(format); return m ? Number(m[1]) : 1 }

// WGSL wants parentheses where bit operators meet arithmetic (a*3 ^ b): add them, as the game meant.
export function fixBitMix(code) {
  if (!/[\^|&]/.test(code)) return code
  const isBit = (s, i) => {
    const c = s[i]
    if (c === '^') return true
    if (c !== '|' && c !== '&') return false
    if (s[i + 1] === c || s[i - 1] === c || s[i + 1] === '=') return false
    if (c === '&') { let j = i - 1; while (j >= 0 && s[j] === ' ') j--; if (j < 0 || '(,=<:'.includes(s[j])) return false } // &x: address-of
    return true
  }
  // rewrite one span's top level, after its inner groups
  const fixSpan = (s) => {
    if (s.includes(',')) { // each argument by itself
      let d = 0, parts = [], last = 0
      for (let i = 0; i < s.length; i++) { const c = s[i]; if ('([{<'.includes(c)) d++; else if (')]}>'.includes(c)) d = Math.max(0, d - 1); else if (c === ',' && d === 0) { parts.push(s.slice(last, i)); last = i + 1 } }
      if (parts.length) { parts.push(s.slice(last)); return parts.map(fixOne).join(',') }
    }
    return fixOne(s)
  }
  const fixOne = (s) => {
    let d = 0, cuts = []
    for (let i = 0; i < s.length; i++) {
      const c = s[i]
      if ('([{'.includes(c)) d++
      else if (')]}'.includes(c)) d--
      else if (d === 0 && isBit(s, i)) cuts.push(i)
    }
    if (!cuts.length) return s
    const segs = []
    let last = 0
    for (const c of cuts) { segs.push(s.slice(last, c)); segs.push(s[c]); last = c + 1 }
    segs.push(s.slice(last))
    const arith = (t) => { let dd = 0; for (let i = 0; i < t.length; i++) { const c = t[i]; if ('([{'.includes(c)) dd++; else if (')]}'.includes(c)) dd--; else if (dd === 0 && '*/%+'.includes(c)) return true; else if (dd === 0 && c === '-' && /[\w.)\]]\s*$/.test(t.slice(0, i))) return true } return false }
    return segs.map((t, i) => (i % 2 === 0 && arith(t) && t.trim() ? t.replace(/^(\s*)(.*?)(\s*)$/s, '$1($2)$3') : t)).join('')
  }
  // innermost parentheses first
  let out = code, guard = 0, changed = true
  const re = /\(([^()]*)\)/g
  // work on a copy where finished groups are masked, so each group is fixed once
  const masks = []
  while (changed && guard++ < 10000) {
    changed = false
    out = out.replace(re, (m, inner) => { changed = true; masks.push('(' + fixSpan(inner) + ')'); return `\u0001${masks.length - 1}\u0002` })
  }
  // statement level: between ; { } and = signs
  out = out.split(/(;|\{|\}|(?<![=!<>])=(?!=))/).map((p) => (/^(;|\{|\}|=)$/.test(p) ? p : fixSpan(p))).join('')
  let prev
  do { prev = out; out = out.replace(/\u0001(\d+)\u0002/g, (_, i) => masks[i]) } while (out !== prev)
  return out
}
