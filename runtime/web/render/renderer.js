// The porter's WebGPU renderer. Every property file that exports mesh or vertexCount is drawn at each
// thing with that property, through its own shader composed by wgsl.js; a file whose shader will not
// compile falls back to the porter's lib/mesh material and is reported. Land is drawn from column().
// Passes: sky (the game's fn sky) -> things (lit by the game's fn lit) into HDR -> post (fn post, tonemap).
import { emptySurfaces, loadSurfaces } from './surfaces.js'
import { buildMesh, STRIDE, oklch, rotYXZ, Floats } from './geometry.js'
import { world, having, time, Query } from '../../things.js'
import { setSolids } from '../../physics.js'
import { rigOf } from '../../lib/avatar/person.js'
import { attributes as LIB_ATTRS, material } from '../../lib/mesh.js'
import * as voxelLib from '../../lib/avatar/voxel.js'
import { bonesOf, BONE_FLOATS, qeuler } from './bones.js'
import { PRELUDE, CAMERA_FLOATS, builtins, DEFAULT_LIT, paintedFn, collectShared, closure, composeModule, topLevel, structFields, formatComponents, fixBitMix } from './wgsl.js'

// the land: world-space cubes, each wearing the surface its voxel() names, else the land's dye
const LAND_SHADER = `
struct VertexOutput { at: vec3f, normal: vec3f, color: vec4f, sid: f32 }
fn vertex(v: VertexInput, k: Thing) -> VertexOutput { var c: VertexOutput; c.at = v.at; c.normal = v.normal; c.color = v.color; c.sid = v.material.w; return c; }
fn fragment(c: VertexOutput) -> Painted_ {
  if (c.sid < -.5) { return Painted_(srgbIn_(c.color.rgb), c.at, faceView_(c.normal, c.at), .92, 0., vec3f(), 1., true); }
  let s = surfaceAt_(u32(c.sid + .5), c.at, c.normal, 2.4);
  return Painted_(s.color, c.at, faceView_(s.normal, c.at), s.roughness, s.metalness, vec3f(), 1., true);
}`
const STD_LAYOUT = Object.entries(LIB_ATTRS).map(([name, format]) => ({ name, format }))
const STD_OFFSETS = { normal: 3, color: 6, emissive: 10, material: 14, uv: 18 }
const BASE_FIELDS = 21 // at 4, size 3, rotation 3, color 3, tint 3, player 1, velocity 3, bones 1

export async function createRenderer(canvasEl, { mods, onError = () => {} }) {
  if (!navigator.gpu) throw new Error('WebGPU is not available in this browser')
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })
  if (!adapter) throw new Error('No WebGPU adapter')
  const device = await adapter.requestDevice({ requiredLimits: { maxStorageBuffersPerShaderStage: Math.min(8, adapter.limits.maxStorageBuffersPerShaderStage) } }) // 8: what iPhones allow, so a desktop shows the same limit
  device.lost.then((i) => onError('gpu lost (' + i.reason + '): ' + i.message))
  const ctx = canvasEl.getContext('webgpu')
  const format = navigator.gpu.getPreferredCanvasFormat()
  ctx.configure({ device, format, alphaMode: 'opaque' })
  const HDR = 'rgba16float'
  const problems = [] // [file, message]
  const report = (file, msg) => { problems.push([file, msg]); onError(`${file}: ${msg}`) }

  // ---- shader sources ------------------------------------------------------------------------------
  const srcOf = (m) => (typeof m.shader === 'string' ? fixBitMix(m.shader.replace(/\bmainCamera\b/g, 'camera')) : '')
  const all = [...mods]
  const texts = [...all.map(([, m]) => srcOf(m)), srcOf(voxelLib)].filter(Boolean)
  const allIds = new Set(texts.join('\n').match(/[A-Za-z_]\w*/g) || [])

  // textures, game-wide by name: texture vars and name(uv) samplers
  const textureDefs = new Map() // name -> source spec
  for (const [, m] of all) if (m.textures && typeof m.textures === 'object') for (const [n, spec] of Object.entries(m.textures)) if (!textureDefs.has(n)) textureDefs.set(n, spec)
  const callTex = (t) => { for (const n of textureDefs.keys()) t = t.replace(new RegExp(`(?<![\\w.])${n}\\s*\\(`, 'g'), `${n}_t(`); return t }
  const fixText = (t) => callTex(t).replace(/\bfn (\w+)_t\(/g, 'fn $1_t(')

  const pool = collectShared(texts.map(fixText))
  const addPool = (text) => { for (const it of topLevel(text)) if (it.name && !pool.has(it.name)) pool.set(it.name, it) }

  // fields of things the shaders read: property_field(k), property_field_x(k)
  let slotSize = BASE_FIELDS
  const QCAP = 256
  const fieldWriters = [] // [offset, (t) => number]
  const accessors = []
  for (const [name, def] of world.defs) {
    const base = name.replace(/\//g, '_')
    const sch = def.schema
    const want = (id) => allIds.has(id)
    if (typeof sch === 'string') {
      if (want(base)) { const o = slotSize++; fieldWriters.push([o, (t) => num(t[name])]); accessors.push(`fn ${base}(k: Thing) -> f32 { return F_(k, ${o}u); }`) }
      continue
    }
    if (!sch || typeof sch !== 'object') continue
    for (const [f, type] of Object.entries(sch)) {
      const id = `${base}_${f}`
      if (/^vec([234])/.test(type)) {
        const n = Number(type[3])
        const parts = ['x', 'y', 'z', 'w'].slice(0, n)
        if (!parts.some((p) => want(`${id}_${p}`)) && !want(id)) continue
        const o = slotSize; slotSize += n
        parts.forEach((p, i) => { fieldWriters.push([o + i, (t) => num(t[name]?.[f]?.[i] ?? t[name]?.[f]?.[p])]); accessors.push(`fn ${id}_${p}(k: Thing) -> f32 { return F_(k, ${o + i}u); }`) })
        accessors.push(`fn ${id}(k: Thing) -> vec${n}f { return vec${n}f(${parts.map((_, i) => `F_(k, ${o + i}u)`).join(', ')}); }`)
      } else if (want(id)) {
        const o = slotSize++
        if (type === 'thing') { fieldWriters.push([o, (t) => { const r = t[name]?.[f]; const s = r ? slotOf.get(r.__raw || r) : undefined; return s === undefined ? -1 : s /* none: -1, never thing 0 */ }]); accessors.push(`fn ${id}(k: Thing) -> Thing { return T_(F_(k, ${o}u)); }`) }
        else if (type === 'time') { fieldWriters.push([o, (t) => num(t[name]?.[f]) % 3600]); accessors.push(`fn ${id}(k: Thing) -> f32 { return F_(k, ${o}u); }`) }
        else { fieldWriters.push([o, (t) => num(t[name]?.[f])]); accessors.push(`fn ${id}(k: Thing) -> f32 { return F_(k, ${o}u); }`) }
      }
    }
  }
  // a game's exported having(...) queries, read by its shaders as name_count() and name_k(i): each
  // a run of QCAP floats at the end of the things buffer, a count and then its things' slots
  const queries = []
  for (const [, m] of all) for (const [n, v] of Object.entries(m)) {
    if (!(v instanceof Query) || !(allIds.has(n + '_k') || allIds.has(n + '_count')) || queries.some((q) => q[0] === n)) continue
    const qi = queries.length, b = `arrayLength(&things_) - ${(qi + 1) * QCAP}u`
    queries.push([n, v])
    accessors.push(`fn ${n}_count() -> u32 { return u32(things_[${b}]); }`)
    accessors.push(`fn ${n}_k(i: u32) -> Thing { if (i >= ${n}_count()) { return Thing(0xffffffffu); } return Thing(u32(things_[${b} + 1u + i])); }`)
  }
  const queryData = new Float32Array(queries.length * QCAP)
  addPool(accessors.join('\n'))
  addPool(builtins(slotSize))
  if (!pool.has('Lit')) addPool(DEFAULT_LIT.split('\n')[0])
  if (!pool.has('lit')) addPool(DEFAULT_LIT.split('\n')[1])
  addPool(paintedFn(structFields(pool.get('Lit').text)))
  // surfaces: names as numbers; surface() gives a plain surface until store textures are loaded
  const surfacePaths = new Map() // name -> store path
  for (const [, m] of all) if (m.surfaces && typeof m.surfaces === 'object') for (const [n, p] of Object.entries(m.surfaces)) if (!surfacePaths.has(n)) surfacePaths.set(n, p)
  const surfaceNames = [...surfacePaths.keys()]
  addPool(surfaceNames.map((n, i) => `const ${n}: u32 = ${i}u;`).join('\n'))
  addPool(`fn surface(name: u32, c: VertexOutput, meters: f32) -> Surface { return surfaceAt_(name, c.at, faceView_(c.normal, c.at), meters); }`)
  for (const n of textureDefs.keys()) addPool(`var ${n}: texture_2d<f32>;\nfn ${n}_t(uv: vec2f) -> vec4f { return textureSampleLevel(${n}, clampSampler, uv, 0.); }`)

  // ---- game resources: buffers and textures in group 1, by global binding number ------------------------
  const resources = new Map() // name -> { binding, kind: 'storage'|'uniform'|'texture', gpu }
  let nextBinding = 0
  for (const [name, it] of pool) {
    if (it.kind !== 'var') continue
    const m = /^var\s*(?:<\s*(\w+)[^>]*>)?\s*\w+\s*:\s*(.+?);?$/.exec(it.text.replace(/@\w+(\([^)]*\))?\s*/g, '').trim())
    if (!m) continue
    const kind = m[1] === 'storage' ? 'storage' : m[1] === 'uniform' ? 'uniform' : /^texture/.test(m[2]) ? 'texture' : /^sampler/.test(m[2]) ? 'sampler' : null
    if (!kind) continue
    const binding = nextBinding++
    resources.set(name, { binding, kind })
    it.text = `@group(1) @binding(${binding}) ${it.text.replace(/@(group|binding)\(\d+\)\s*/g, '')}`
  }
  const arrays = new Map() // typed array -> GPU buffer
  for (const [, m] of all) if (m.buffers && typeof m.buffers === 'object') {
    for (const [n, v] of Object.entries(m.buffers)) {
      const r = resources.get(n)
      if (!r || r.gpu) continue
      let data = typeof v === 'function' ? v(1) : v
      const size = Math.max(16, Math.ceil((typeof data === 'number' ? data : data.byteLength) / 16) * 16)
      r.gpu = device.createBuffer({ size, usage: (r.kind === 'uniform' ? GPUBufferUsage.UNIFORM : GPUBufferUsage.STORAGE) | GPUBufferUsage.COPY_DST })
      if (ArrayBuffer.isView(data)) { device.queue.writeBuffer(r.gpu, 0, data.buffer, data.byteOffset, data.byteLength & ~3); arrays.set(data, r.gpu) }
    }
  }
  for (const [n, r] of resources) if (!r.gpu && (r.kind === 'storage' || r.kind === 'uniform')) r.gpu = device.createBuffer({ size: 256, usage: (r.kind === 'uniform' ? GPUBufferUsage.UNIFORM : GPUBufferUsage.STORAGE) | GPUBufferUsage.COPY_DST })
  // the game's gpu.writeBuffer(array, offset, size)
  if (globalThis.gpu) globalThis.gpu.writeBuffer = (a, off = 0, size) => {
    const b = arrays.get(a)
    if (!b || !ArrayBuffer.isView(a)) return
    const bytes = Math.min(size ?? a.byteLength, a.byteLength - off * a.BYTES_PER_ELEMENT, b.size - off * a.BYTES_PER_ELEMENT) & ~3
    if (bytes > 0) device.queue.writeBuffer(b, off * a.BYTES_PER_ELEMENT, a.buffer, a.byteOffset + off * a.BYTES_PER_ELEMENT, bytes)
  }
  for (const [n, spec] of textureDefs) { const r = resources.get(n); if (r) r.gpu = makeTexture(spec) }
  function makeTexture(spec) {
    const src = spec?.source
    try {
      if (ArrayBuffer.isView(src) && spec.size) {
        const [w, h] = spec.size
        const t = device.createTexture({ size: [w, h], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST })
        device.queue.writeTexture({ texture: t }, src, { bytesPerRow: w * 4 }, [w, h])
        return t
      }
      if (src && typeof src === 'object' && 'width' in src && 'height' in src && (typeof OffscreenCanvas !== 'undefined' && src instanceof OffscreenCanvas || src instanceof HTMLCanvasElement || src instanceof ImageBitmap)) {
        const t = device.createTexture({ size: [src.width, src.height], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT })
        device.queue.copyExternalImageToTexture({ source: src }, { texture: t }, [src.width, src.height])
        return t
      }
    } catch (e) { report('textures', e.message) }
    const t = device.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST })
    device.queue.writeTexture({ texture: t }, new Uint8Array([255, 255, 255, 255]), { bytesPerRow: 4 }, [1, 1])
    return t
  }

  // ---- bind groups ---------------------------------------------------------------------------------
  const VF = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT
  const layout0 = device.createBindGroupLayout({ entries: [
    { binding: 0, visibility: VF, buffer: { type: 'uniform' } },
    { binding: 1, visibility: VF, buffer: { type: 'read-only-storage' } },
    { binding: 2, visibility: VF, buffer: { type: 'uniform' } }, // lamps: a uniform, so it takes none of the 8 storage buffers a phone allows a shader
    { binding: 3, visibility: VF, sampler: {} },
    { binding: 4, visibility: VF, sampler: {} },
    { binding: 5, visibility: VF, buffer: { type: 'read-only-storage' } },
    { binding: 6, visibility: VF, texture: { viewDimension: '2d-array' } },
    { binding: 7, visibility: VF, texture: { viewDimension: '2d-array' } },
    { binding: 8, visibility: VF, texture: { viewDimension: '2d-array' } },
  ] })
  let surf = emptySurfaces(device, surfaceNames.length)
  const camBuf = device.createBuffer({ size: CAMERA_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
  let thingBuf = device.createBuffer({ size: 4096, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST })
  let boneBuf = device.createBuffer({ size: 4096, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST })
  const lampBuf = device.createBuffer({ size: 130 * 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
  const repeatSampler = device.createSampler({ addressModeU: 'repeat', addressModeV: 'repeat', magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear' })
  const clampSampler = device.createSampler({ magFilter: 'nearest', minFilter: 'linear' })
  let bind0 = null
  const makeBind0 = () => { bind0 = device.createBindGroup({ layout: layout0, entries: [{ binding: 0, resource: { buffer: camBuf } }, { binding: 1, resource: { buffer: thingBuf } }, { binding: 2, resource: { buffer: lampBuf } }, { binding: 3, resource: repeatSampler }, { binding: 4, resource: clampSampler }, { binding: 5, resource: { buffer: boneBuf } }, { binding: 6, resource: surf.color.createView({ dimension: '2d-array' }) }, { binding: 7, resource: surf.normal.createView({ dimension: '2d-array' }) }, { binding: 8, resource: surf.orm.createView({ dimension: '2d-array' }) }] }) }
  makeBind0()
  if (surfaceNames.length) loadSurfaces(device, surfaceNames.map((n) => [n, surfacePaths.get(n)]), (m) => report('surfaces', m)).then((s2) => { surf = s2; makeBind0(); stats.surfaces = s2.loaded })
  function group1(vars) {
    const used = vars.map((n) => [n, resources.get(n)]).filter(([, r]) => r && r.kind !== 'sampler')
    const layout = device.createBindGroupLayout({ entries: used.map(([, r]) => ({ binding: r.binding, visibility: VF, ...(r.kind === 'texture' ? { texture: {} } : { buffer: { type: r.kind === 'uniform' ? 'uniform' : 'read-only-storage' } }) })) })
    const group = device.createBindGroup({ layout, entries: used.map(([, r]) => ({ binding: r.binding, resource: r.kind === 'texture' ? r.gpu.createView() : { buffer: r.gpu } })) })
    return { layout, group }
  }

  // ---- pipelines, one per drawn file ---------------------------------------------------------------------
  const drawn = all.filter(([n, m]) => (typeof m.mesh === 'function' || typeof m.vertexCount === 'number') && 'schema' in m && n !== 'avatar' && !/\bfn overlay\s*\(/.test(typeof m.shader === 'string' ? m.shader : ''))
  // people: things with avatar, drawn by the game's avatar/art if it has one, else lib/avatar's own
  const avatarArt = mods.get('avatar/art') || voxelLib
  if (world.defs.has('avatar') || true) drawn.push(['avatar', avatarArt])
  const parts = new Map() // file -> part
  const stubbed = new Set() // names no file or library defines, given a zero
  const materialText = fixText(material())
  async function makePipeline(name, mod, shaderText, fallback, tries) {
    const isStd = !mod.attributes || mod.attributes === LIB_ATTRS || JSON.stringify(mod.attributes) === JSON.stringify(LIB_ATTRS)
    const vertexCount = typeof mod.vertexCount === 'number' && typeof mod.mesh !== 'function' ? mod.vertexCount : 0
    const layout = vertexCount ? [] : isStd ? STD_LAYOUT : Object.entries(mod.attributes).map(([n, f]) => ({ name: n, format: f }))
    const { code, vars } = composeModule({ shaderText, pool, layout, vertexCount })
    const module = device.createShaderModule({ code })
    if (/[?&]gpudebug\b/.test(globalThis.location?.search || '')) console.log('porter storage ' + name + ' ' + (code.match(/var<storage/g) || []).length)
    const info = await module.getCompilationInfo()
    const errs = info.messages.filter((m) => m.type === 'error')
    // fixes for what the game's own compiler allowed: '!x' on a number means x == 0; a name no
    // file defines gets a zero. Each fix is applied where the line lives: the file or a shared item.
    if (errs.length && (tries || 0) < 16) {
      let text = shaderText, fixedAny = false
      for (const e of errs) {
        const miss = /(?:unresolved (?:call target|value|identifier|function)|undeclared identifier|use of undeclared function) '(\w+)'/.exec(e.message)?.[1]
        if (miss) { if (!pool.has(miss)) { stubbed.add(miss); addPool(`fn ${miss}(k: Thing) -> f32 { return 0.; }`) } fixedAny = true; continue }
        const nf = /operator ?! ?\((f32|i32|u32)\)/.exec(e.message) // Chrome: 'operator ! (f32)', Safari: 'operator !(f32)'
        if (nf) {
          const line = code.split('\n')[e.lineNum - 1] || ''
          const m = /^!\s*([A-Za-z_][\w.]*)/.exec(line.slice(e.linePos - 1)) || /!\s*([A-Za-z_][\w.]*)/.exec(line)
          if (!m) continue
          const zero = nf[1] === 'i32' ? '0' : nf[1] === 'u32' ? '0u' : '0.'
          const from = line.trim(), to = line.replace(m[0], `(${m[1]}==${zero})`).trim()
          if (text.includes(from)) { text = text.replace(from, to); fixedAny = true; continue }
          for (const it of pool.values()) if (it.text.includes(from)) { it.text = it.text.replace(from, to); fixedAny = true; break }
        }
      }
      if (fixedAny) { return makePipeline(name, mod, text, fallback, (tries || 0) + 1) }
    }
    if (errs.length) {
      const e = errs[0]
      const line = code.split('\n')[e.lineNum - 1] || ''
      throw new Error(`${e.message} @ ${line.trim().slice(0, 160)}`)
    }
    const g1 = group1(vars)
    const P = mod.pipeline || {}
    const blend = P.blend
    const floats = vertexCount ? 0 : 3 + layout.reduce((s, a) => s + formatComponents(a.format), 0)
    let off = 3
    const attrs = vertexCount ? [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] : [{ shaderLocation: 0, offset: 0, format: 'float32x3' }, ...layout.map((a, i) => { const r = { shaderLocation: i + 1, offset: off * 4, format: a.format }; off += formatComponents(a.format); return r })]
    if (vertexCount) layout.forEach((a, i) => attrs.push({ shaderLocation: i + 1, offset: 0, format: a.format }))
    const pipeline = await device.createRenderPipelineAsync({
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout0, g1.layout] }),
      vertex: { module, entryPoint: 'vs_', buffers: [{ arrayStride: vertexCount ? 0 : (isStd ? STRIDE : floats) * 4, attributes: attrs }, { arrayStride: 8, stepMode: 'instance', attributes: [{ shaderLocation: 15, offset: 0, format: 'uint32x2' }] }] },
      fragment: { module, entryPoint: 'fs_', targets: [{ format: HDR, ...(blend ? { blend } : {}) }] },
      primitive: { topology: P.topology || 'triangle-list', cullMode: P.cullMode || 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: P.depthWriteEnabled ?? !blend, depthCompare: P.depthCompare || 'less' },
    })
    return { pipeline, group1: g1.group, isStd, layout, floats, vertexCount, blend: !!blend, fallback }
  }
  async function prepare(name, mod) {
    const own = srcOf(mod)
    try { parts.set(name, await makePipeline(name, mod, own ? fixText(own) : materialText, false)) } catch (e) {
      report(name, 'shader: ' + e.message.slice(0, 400))
      if (mod.vertexCount && typeof mod.mesh !== 'function') { parts.set(name, null); return }
      try { parts.set(name, await makePipeline(name, { ...mod, attributes: LIB_ATTRS }, materialText, true)) } catch (e2) { report(name, 'fallback: ' + e2.message.slice(0, 300)); parts.set(name, null) }
    }
  }
  // ?gpudebug: build the pipelines one at a time and say each, to find one that loses the device
  const serial = typeof location !== 'undefined' && /[?&]gpudebug\b/.test(location.search)
  // Otherwise a few at a time: fifty pipelines compiled at once can take more memory than a phone's GPU
  // process may have, and losing it blacks out the whole view.
  const ready = serial ? (async () => { for (const [n, m] of drawn) { console.log('porter render: building ' + n); await prepare(n, m); await device.queue.onSubmittedWorkDone() } })()
    : (async () => { const queue = drawn.slice(); await Promise.all(Array.from({ length: 4 }, async () => { while (queue.length) { const [n, m] = queue.shift(); await prepare(n, m) } })) })()

  // land, drawn with the lib/mesh material
  const land = mods.get('land/ground')
  let landPart = null
  const landReady = land?.column ? makePipeline('land/ground', { attributes: LIB_ATTRS }, fixText(LAND_SHADER), false).then((p) => (landPart = p)).catch((e) => report('land/ground', e.message)) : null

  // sky and post: fullscreen passes made from the game's fn sky, fn post and fn tonemap
  const hasFn = (n) => pool.get(n)?.kind === 'fn'
  async function fullscreen(body, target, extraGroup) {
    const VI = 'struct VertexInput { at: vec3f }\nstruct VertexOutput { at: vec3f, normal: vec3f, thing: Thing, pixel: vec4f, frontFacing: bool, instanceIndex: u32 }'
    const vsText = `@vertex fn vs_(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return vec4f(fullscreen(i).xy, 1., 1.); }`
    const deps = closure(body + vsText, pool)
    const vars = deps.filter((d) => d.kind === 'var').map((d) => d.name)
    const code = [PRELUDE, VI, deps.map((d) => d.text).join('\n'), extraGroup ? '@group(2) @binding(0) var hdr_: texture_2d<f32>;' : '', vsText, body].join('\n')
    const module = device.createShaderModule({ code })
    const errs = (await module.getCompilationInfo()).messages.filter((m) => m.type === 'error')
    if (errs.length) throw new Error(errs[0].message + ' @ ' + (code.split('\n')[errs[0].lineNum - 1] || '').trim().slice(0, 160))
    const g1 = group1(vars)
    const layouts = [layout0, g1.layout]
    let g2l = null
    if (extraGroup) { g2l = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } }] }); layouts.push(g2l) }
    const pipeline = await device.createRenderPipelineAsync({
      layout: device.createPipelineLayout({ bindGroupLayouts: layouts }),
      vertex: { module, entryPoint: 'vs_' },
      fragment: { module, entryPoint: 'fs_', targets: [{ format: target }] },
      primitive: { topology: 'triangle-list' },
      ...(extraGroup ? {} : { depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less-equal' } }),
    })
    return { pipeline, group1: g1.group, g2l }
  }
  let skyPart = null, postPart = null
  const skyBody = `@fragment fn fs_(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let uv = p.xy / camera.resolution; let ndc = vec2f(uv.x * 2. - 1., 1. - uv.y * 2.);
  let w = camera.inverse * vec4f(ndc, 1., 1.); let dir = normalize(w.xyz / w.w - camera.at);
  return vec4f(${hasFn('sky') ? 'sky(dir)' : 'mix(vec3f(.05, .06, .08), vec3f(.25, .35, .5), clamp(dir.y * .5 + .5, 0., 1.))'}, 1.);
}`
  const enc = (x) => `select(1.055 * pow(${x}, vec3f(1. / 2.4)) - .055, ${x} * 12.92, ${x} <= vec3f(.0031308))`
  const postBody = `@fragment fn fs_(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let uv = p.xy / camera.resolution;
  var c = textureLoad(hdr_, vec2i(p.xy), 0).rgb;
  ${hasFn('post') ? 'c = post(c, uv);' : ''}
  ${hasFn('tonemap') ? 'c = tonemap(c);' : ''}
  let s = clamp(c, vec3f(0.), vec3f(1.));
  return vec4f(${enc('s')}, 1.);
}`
  const fsReady = Promise.all([
    fullscreen(skyBody, HDR, false).then((p) => (skyPart = p)).catch((e) => report('sky', e.message.slice(0, 300))),
    fullscreen(postBody, format, true).then((p) => (postPart = p)).catch((e) => report('post', e.message.slice(0, 300))),
  ])

  // ---- meshes, cached by the property values each mesh() read ---------------------------------------
  const meshes = new Map(), readsOf = new Map(), failed = new Set()
  const solidTris = new Map() // mesh key -> its triangles' corners, for physics (NONE: it draws nothing)
  const NONE = new Float32Array(0)
  const trisOf = (a) => { const n = a.length / STRIDE, tri = new Float32Array(n * 3); for (let i = 0; i < n; i++) { tri[i * 3] = a[i * STRIDE]; tri[i * 3 + 1] = a[i * STRIDE + 1]; tri[i * 3 + 2] = a[i * STRIDE + 2] } return tri }
  function pack(m, part) {
    if (part.isStd) return m.std
    const out = new Float32Array(m.std.length / STRIDE * part.floats)
    const dv = new DataView(out.buffer)
    for (let v = 0, o = 0; v < m.std.length / STRIDE; v++) {
      const s = v * STRIDE
      out[o] = m.std[s]; out[o + 1] = m.std[s + 1]; out[o + 2] = m.std[s + 2]
      let j = o + 3
      const ex = m.extra?.[v]
      let ei = 0
      for (const a of part.layout) {
        const n = formatComponents(a.format)
        for (let q = 0; q < n; q++) {
          let val = ex ? Number(ex[ei++] ?? 0) : STD_OFFSETS[a.name] !== undefined ? m.std[s + STD_OFFSETS[a.name] + q] : 0
          if (/^uint/.test(a.format)) dv.setUint32((j + q) * 4, val >>> 0, true)
          else if (/^sint/.test(a.format)) dv.setInt32((j + q) * 4, val | 0, true)
          else out[j + q] = val
        }
        j += n
      }
      o += part.floats
    }
    return out
  }
  function upload(arr) {
    const buf = device.createBuffer({ size: Math.max(16, arr.byteLength), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST })
    device.queue.writeBuffer(buf, 0, arr)
    return { buf, count: arr.length }
  }
  function recordProxy(t, reads) {
    return new Proxy(t, {
      get(o, k) {
        const v = o[k]
        if (typeof k !== 'string') return v
        if (v && typeof v === 'object' && !Array.isArray(v)) return new Proxy(v, { get(oo, f) { if (typeof f === 'string') reads.add(k + '\u0000' + f); return oo[f] } })
        reads.add(k)
        return v
      },
    })
  }
  const keyOf = (name, t, reads) => {
    let k = name
    for (const r of reads) { const [a, b] = r.split('\u0000'); const v = b === undefined ? t[a] : t[a]?.[b]; k += '|' + (v && typeof v === 'object' ? JSON.stringify(v) : v) }
    return k
  }
  function meshFor(name, mod, t, part) {
    const takesThing = mod.mesh.length >= 3
    let reads = readsOf.get(name)
    let key = takesThing && reads ? keyOf(name, t, reads) : name
    let m = meshes.get(key)
    if (m !== undefined) return m
    if (failed.has(key)) return null
    try {
      const r = new Set()
      const built = buildMesh(mod.mesh, takesThing ? recordProxy(t, r) : undefined, 0)
      if (takesThing) { reads = [...new Set([...(reads || []), ...r])]; readsOf.set(name, reads); key = keyOf(name, t, reads) } // every read any thing of this mesh made: one thing's fewer reads must not unkey the others' meshes, or each frame rebuilds them
      if (built) { const arr = pack(built, part); m = upload(arr); m.count = arr.length / (part.isStd ? STRIDE : part.floats); m.who = built.who } else m = null
      if (!solidTris.has(key)) solidTris.set(key, built?.std ? trisOf(built.std) : NONE) // its shape for physics, built once
      meshes.set(key, m)
      return m
    } catch (e) { failed.add(key); report(name, 'mesh: ' + e.message); return null }
  }

  // Drawn things are solid by their own shape: physics asks for a thing's triangles (unit box) by
  // the same key its mesh is kept by.
  setSolids(drawn.filter(([n, m]) => n !== 'avatar' && typeof m.mesh === 'function' && m.local !== true && world.defs.get(n)?.local !== true && m.pointerEvents !== 'none').map(([n, m]) => {
    const takes = m.mesh.length >= 3
    return [n, (t) => {
      if (!takes) return n
      let reads = readsOf.get(n)
      if (!reads) { // not drawn yet (out of sight): its shape is made now, never a box in its place
        const r = new Set()
        let built
        try { built = buildMesh(m.mesh, recordProxy(t, r), 0) } catch { return null }
        reads = [...r]; readsOf.set(n, reads)
        const key = keyOf(n, t, reads)
        if (!solidTris.has(key)) solidTris.set(key, built?.std ? trisOf(built.std) : NONE)
        return key
      }
      return keyOf(n, t, reads)
    }]
  }), (t, key) => {
    let tri = solidTris.get(key)
    if (tri !== undefined) return tri
    const name = key.split('|')[0], mod = mods.get(name)
    tri = null
    try {
      const built = mod && buildMesh(mod.mesh, mod.mesh.length >= 3 ? recordProxy(t, new Set()) : undefined, 0)
      tri = built?.std ? trisOf(built.std) : NONE
    } catch { tri = null }
    solidTris.set(key, tri)
    return tri
  })

  // land: columns as cubes in chunks around the camera
  const landChunks = new Map()
  const CH = 16
  // the land is drawn a hair under its true height, so a floor a game lays on the ground (its top
  // flush with the land's) shows, instead of the two flickering through each other
  const SINK = 0.02
  function landChunk(space, cx, cz) {
    const key = `${space},${cx},${cz}`
    let c = landChunks.get(key)
    if (c !== undefined) return c
    const out = new Floats(1 << 14)
    const dye = Array.isArray(land.dye) ? land.dye : [0.3, 0.3, 0.3]
    const H = (x, z) => { try { return Math.floor(land.column(x, z, space)) } catch { return 0 } }
    let sid = -1
    const push = (p, n, col) => out.push20([p[0], p[1] - SINK, p[2], n[0], n[1], n[2], col[0] ** (1 / 2.2), col[1] ** (1 / 2.2), col[2] ** (1 / 2.2), 1, 0, 0, 0, 0, 0.92, 0, 0, sid, p[0], p[2]])
    const quad = (a, b, c, d, n, col) => { push(a, n, col); push(b, n, col); push(c, n, col); push(a, n, col); push(c, n, col); push(d, n, col) }
    // the surface of the voxel under a cell's top, by the land's voxel()
    const surfOf = (x, y, z, col) => { try { const n = land.voxel?.(x, y, z, col, 1, space); const i = n == null ? -1 : surfaceNames.indexOf(n); return i } catch { return -1 } }
    for (let x = cx * CH; x < cx * CH + CH; x++) for (let z = cz * CH; z < cz * CH + CH; z++) {
      const h = H(x + 0.5, z + 0.5)
      sid = surfOf(x + 0.5, h - 0.5, z + 0.5, land.column(x + 0.5, z + 0.5, space))
      const v = ((x * 7349 + z * 9127) & 255) / 255
      const col = dye.map((d) => d * (0.85 + 0.3 * v) * (h > 0 ? 1.25 : 1))
      quad([x, h, z], [x, h, z + 1], [x + 1, h, z + 1], [x + 1, h, z], [0, 1, 0], col)
      const side = col.map((d) => d * 0.8)
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const hn = H(x + 0.5 + dx, z + 0.5 + dz)
        if (hn >= h) continue
        const n = [dx, 0, dz], x0 = dx === 1 ? x + 1 : x, z0 = dz === 1 ? z + 1 : z
        if (dx) quad([x0, hn, z], [x0, h, z], [x0, h, z + 1], [x0, hn, z + 1], n, side)
        else quad([x, hn, z0], [x, h, z0], [x + 1, h, z0], [x + 1, hn, z0], n, side)
      }
    }
    c = out.n ? upload(out.array) : null
    if (c) c.count = out.vertices
    landChunks.set(key, c)
    return c
  }

  // ---- per-frame data ------------------------------------------------------------------------------
  const slotOf = new Map() // raw thing -> slot
  let slotData = new Float32Array(0)
  // A thing worn by another: at = [body, x, y, z], and on one of its bones with bone: n. Its place is
  // the body's (or that bone's) plus its own offset, turned with it; its space is the body's.
  const spaceOf = (t) => { let a = t.at, n = 0; while (a && typeof a[0] === 'object' && a[0] && n++ < 8) a = a[0].at; return a ? a[0] : 0 }
  let worn = []
  const qmul = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]]
  const qrot = (q, v) => { const tx = 2 * (q[1] * v[2] - q[2] * v[1]), ty = 2 * (q[2] * v[0] - q[0] * v[2]), tz = 2 * (q[0] * v[1] - q[1] * v[0]); return [v[0] + q[3] * tx + (q[1] * tz - q[2] * ty), v[1] + q[3] * ty + (q[2] * tx - q[0] * tz), v[2] + q[3] * tz + (q[0] * ty - q[1] * tx)] }
  const eulerOf = (q) => { // YXZ, as rotate() turns
    const [x, y, z, w] = q
    const m12 = 2 * (y * z - x * w), m02 = 2 * (x * z + y * w), m22 = 1 - 2 * (x * x + y * y), m10 = 2 * (x * y + z * w), m11 = 1 - 2 * (x * x + z * z)
    return [Math.asin(Math.max(-1, Math.min(1, -m12))), Math.atan2(m02, m22), Math.atan2(m10, m11)]
  }
  function placeWorn() {
    const d = slotData
    for (let pass = 0; pass < 2; pass++) for (const [t, o, parent] of worn) {
      const po = slotOf.get(parent.__raw || parent)
      if (po === undefined) continue
      const p = po * slotSize, a = t.at, r = t.rotation, off = [a[1] || 0, a[2] || 0, a[3] || 0]
      let base, q
      const bb = d[p + 20], bone = t.bone
      if (typeof bone === 'number' && bb >= 0) { const i = bb * 4 + bone * 8; base = [boneData[i], boneData[i + 1], boneData[i + 2]]; q = [boneData[i + 4], boneData[i + 5], boneData[i + 6], boneData[i + 7]] }
      else { base = [d[p + 1], d[p + 2], d[p + 3]]; q = qeuler(d[p + 7], d[p + 8], d[p + 9]) }
      const w = qrot(q, off), e = eulerOf(qmul(q, qeuler(r ? r[0] : 0, r ? r[1] : 0, r ? r[2] : 0)))
      d[o] = d[p]; d[o + 1] = base[0] + w[0]; d[o + 2] = base[1] + w[1]; d[o + 3] = base[2] + w[2]
      d[o + 7] = e[0]; d[o + 8] = e[1]; d[o + 9] = e[2]
    }
  }
  function fillThings() {
    worn = []
    slotOf.clear()
    let i = 0
    for (const t of world.things) slotOf.set(t.__raw || t, i++)
    const need = Math.max(4, i) * slotSize
    if (slotData.length < need) slotData = new Float32Array(need * 1.5 | 0)
    i = 0
    for (const t of world.things) {
      const o = i++ * slotSize, d = slotData
      const a = t.at, s = t.size, r = t.rotation, c = t.color, v = t.velocity
      if (a && typeof a[0] === 'object' && a[0]) { worn.push([t, o, a[0]]); d[o] = spaceOf(t); d[o + 1] = d[o + 2] = d[o + 3] = 0 }
      else if (a) { d[o] = a[0]; d[o + 1] = a[1]; d[o + 2] = a[2]; d[o + 3] = a[3] } else { d[o] = d[o + 1] = d[o + 2] = d[o + 3] = 0 }
      d[o + 4] = s ? s[0] : 1; d[o + 5] = s ? s[1] : 1; d[o + 6] = s ? s[2] : 1
      d[o + 7] = r ? r[0] : 0; d[o + 8] = r ? r[1] : 0; d[o + 9] = r ? r[2] : 0
      if (c) { d[o + 10] = c[0]; d[o + 11] = c[1]; d[o + 12] = c[2]; const rgb = oklch(c[0], c[1], c[2]); d[o + 13] = rgb[0]; d[o + 14] = rgb[1]; d[o + 15] = rgb[2] } else { d[o + 10] = 0.8; d[o + 11] = 0; d[o + 12] = 0; d[o + 13] = d[o + 14] = d[o + 15] = 0.6 }
      d[o + 16] = playerNum(t.player)
      d[o + 17] = v ? v[0] : 0; d[o + 18] = v ? v[1] : 0; d[o + 19] = v ? v[2] : 0; d[o + 20] = -1
      for (const [off, f] of fieldWriters) { try { d[o + off] = f(t) } catch { d[o + off] = 0 } }
    }
    slotCount = need
  }
  let slotCount = 0
  let boneData = new Float32Array(BONE_FLOATS * 16), boneN = 0
  function uploadThings() {
    const bytes = Math.max(16, slotCount * 4 + queryData.length * 4)
    let rebind = false
    if (thingBuf.size < bytes) { thingBuf.destroy(); thingBuf = device.createBuffer({ size: Math.ceil(bytes * 1.5 / 16) * 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST }); rebind = true }
    const bb = Math.max(16, boneN * 4)
    if (boneBuf.size < bb) { boneBuf.destroy(); boneBuf = device.createBuffer({ size: Math.ceil(bb * 1.5 / 16) * 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST }); rebind = true }
    if (rebind) makeBind0()
    device.queue.writeBuffer(thingBuf, 0, slotData, 0, slotCount)
    if (queries.length) {
      const L = queryData.length
      queries.forEach(([, q], qi) => {
        const o = L - (qi + 1) * QCAP
        let n = 0
        for (const t of q) { const s = slotOf.get(t.__raw || t); if (s === undefined) continue; queryData[o + 1 + n++] = s; if (n >= QCAP - 1) break }
        queryData[o] = n
      })
      device.queue.writeBuffer(thingBuf, thingBuf.size - L * 4, queryData)
    }
    if (boneN) device.queue.writeBuffer(boneBuf, 0, boneData, 0, boneN)
  }
  function addBones(t, who, slot) {
    if (boneN + BONE_FLOATS > boneData.length) { const b = new Float32Array(boneData.length * 2); b.set(boneData); boneData = b }
    bonesOf(t, who, time.now, boneData, boneN)
    slotData[slot * slotSize + 20] = boneN / 4
    boneN += BONE_FLOATS
  }
  const players = new Map()
  function playerNum(p) { if (p == null) return 0; if (typeof p === 'number') return p; let n = players.get(p); if (n === undefined) players.set(p, (n = players.size + 1)); return n }

  function findCamera(me) {
    let best = null
    for (const t of having('camera')) {
      const local = [...(t.__props || [])].some((p) => world.defs.get(p)?.local)
      if (local || (me && t.player === me)) { best = t; break }
      best ||= t
    }
    return best
  }
  function lights(space) {
    let sun = { dir: [0.4, 0.8, 0.3], color: [2.4, 2.3, 2.1] }
    for (const t of having('light/sun')) {
      if (t.at && t.at[0] && t.at[0] !== space) continue
      const r = t.rotation || [0, 0, 0], R = rotYXZ(r[0], r[1], r[2])
      let d = [R[2], R[6], R[10]]
      if (d[1] < 0) d = d.map((x) => -x)
      const c = t.color ? oklch(t.color[0], t.color[1], t.color[2]) : [1, 1, 1]
      const s = t['light/sun']?.intensity ?? 1
      sun = { dir: d, color: c.map((x) => x * s * 2) }
      break
    }
    const lamps = []
    for (const t of having('light/lamp')) {
      if (!t.at || t.at[0] !== space) continue
      const L = t['light/lamp'] || {}, c = t.color ? oklch(t.color[0], t.color[1], t.color[2]) : [1, 0.9, 0.8], k = (L.intensity ?? 10) / (4 * Math.PI)
      lamps.push([t.at[1], t.at[2], t.at[3], L.range ?? 10, c[0] * k, c[1] * k, c[2] * k, 0])
      if (lamps.length >= 64) break
    }
    device.queue.writeBuffer(lampBuf, 0, new Float32Array(lamps.flat().concat([0, 0, 0, 0, 0, 0, 0, 0])))
    return { sun, lamps: lamps.length }
  }

  let depth = null, hdr = null, dw = 0, dh = 0, hdrGroup = null
  let instBuf = null, instCap = 0
  const inst = { a: new Uint32Array(4096), n: 0 }
  const pushInst = (slot, i) => { if (inst.n + 2 > inst.a.length) { const b = new Uint32Array(inst.a.length * 2); b.set(inst.a); inst.a = b } inst.a[inst.n++] = slot; inst.a[inst.n++] = i }
  const stats = {}
  let detail = 1
  // render scale: ?scale=0.5 draws at half resolution (slow GPUs, phones)
  const renderScale = Math.min(2, Math.max(0.25, Number(new URLSearchParams(location.search).get('scale')) || 1))

  function instancesOf(mod, t) {
    const I = mod.instances
    if (I == null) return 1
    if (typeof I === 'number') return I
    if (typeof I === 'function') { try { return Math.max(0, Math.floor(I(detail))) } catch { return 1 } }
    if (typeof I === 'string') {
      for (const [, m] of all) { const b = m.buffers?.[I]; if (b) { const d = typeof b === 'function' ? null : b; return d ? Math.floor(d.length / 4) : 1 } }
      const [p, f] = I.split('_'); const v = t?.[p]?.[f]; return Math.max(0, Math.floor(Number(v) || 0))
    }
    return 1
  }

  // Pixels per CSS pixel: at most 2 (a phone's 3 is 2.25 times the work for little to see), and lower
  // by itself while frames come slower than 55 a second, back up while they come at 60. ?scale= fixes it.
  const fixedScale = new URLSearchParams(location.search).has('scale')
  // never under 1.5 pixels a screen point on sharp screens (under it the picture goes soft); a slow frame that
  // is the game's own work, not drawing, gains nothing from fewer pixels
  const floor = Math.min(1.5, devicePixelRatio)
  let dyn = Math.min(2, devicePixelRatio), lastT = 0, slow = 0, quick = 0
  function pace() {
    const now = performance.now(), dt = now - lastT; lastT = now
    if (fixedScale || dt <= 0 || dt > 250) return
    if (dt > 18.5) { slow++; quick = 0 } else if (dt < 17.2) { quick++; slow = Math.max(0, slow - 1) }
    if (slow > 20) { dyn = Math.max(floor, dyn * 0.88); slow = 0 }
    else if (quick > 180) { dyn = Math.min(Math.min(2, devicePixelRatio), dyn * 1.06); quick = 0 }
  }
  function frame(me) {
    pace(); stats.scale = +dyn.toFixed(2)
    const sc = fixedScale ? devicePixelRatio * renderScale : dyn
    const w = Math.max(1, Math.floor(canvasEl.clientWidth * sc)), h = Math.max(1, Math.floor(canvasEl.clientHeight * sc))
    if (canvasEl.width !== w || canvasEl.height !== h) { canvasEl.width = w; canvasEl.height = h }
    if (!depth || dw !== w || dh !== h) {
      depth?.destroy(); hdr?.destroy()
      depth = device.createTexture({ size: [w, h], format: 'depth24plus', usage: GPUTextureUsage.RENDER_ATTACHMENT })
      hdr = device.createTexture({ size: [w, h], format: HDR, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING })
      dw = w; dh = h; hdrGroup = null
    }
    const camT = findCamera(me)
    let at = camT?.at ? [camT.at[1], camT.at[2], camT.at[3]] : [0, 2, 5]
    let space = camT?.at ? camT.at[0] : 0
    let rot = camT?.rotation ? [camT.rotation[0], camT.rotation[1], camT.rotation[2]] : [0, 0, 0]
    // a free camera for inspecting a port: __porterCam = [space, x, y, z, yaw, pitch]
    const fc = globalThis.__porterCam
    if (Array.isArray(fc)) { space = fc[0]; at = [fc[1], fc[2], fc[3]]; rot = [fc[5] || 0, fc[4] || 0, 0] }
    const fov = typeof camT?.camera === 'number' && camT.camera > 0.05 ? camT.camera : 1.1
    const { vp, inv, R } = viewProj(at, rot, fov, w / h)
    const L = lights(space)
    fillThings()
    boneN = 0
    const camSlot = camT ? slotOf.get(camT.__raw || camT) ?? 0xffffffff : 0xffffffff
    const cam = new Float32Array(CAMERA_FLOATS), cu = new Uint32Array(cam.buffer), ci = new Int32Array(cam.buffer)
    cam.set(vp, 0); cam.set(inv, 16)
    cam.set([...at, time.now % 3600], 32)
    cam.set([-R[2], -R[6], -R[10], 1 / 60], 36)
    cam.set([R[0], R[4], R[8], fov], 40)
    cam.set([R[1], R[5], R[9], space], 44)
    cam.set([w, h, detail, 1], 48) // resolution, detail, peak
    cam.set([0, 0, w, h], 52)
    cam[56] = 1; cam[57] = playerNum(me); cu[58] = L.lamps; cu[72] = camSlot
    cam.set([...L.sun.dir, 0], 60)
    cam.set([...L.sun.color, 1], 64)
    ci[68] = Math.round(at[0] / 64) * 64; ci[69] = Math.round(at[1] / 64) * 64; ci[70] = Math.round(at[2] / 64) * 64; cu[71] = camSlot
    device.queue.writeBuffer(camBuf, 0, cam)

    // gather draws
    const opaque = [], blended = []
    let things = 0
    inst.n = 0
    for (const [name, mod] of drawn) {
      const part = parts.get(name)
      if (!part) continue
      const groups = new Map()
      for (const t of having(name)) {
        if (mod.schema === 'bool' && !t[name]) continue
        const a = t.at
        if (a && (typeof a[0] === 'object' ? spaceOf(t) : a[0]) !== space) continue
        const n = instancesOf(mod, t)
        if (!n) continue
        let m
        if (part.vertexCount) m = { count: part.vertexCount, buf: null }
        else { m = meshFor(name, mod, t, part); if (!m) continue; if (m.who) addBones(t, rigOf(t), slotOf.get(t.__raw || t)) }
        let g = groups.get(m)
        if (!g) groups.set(m, (g = []))
        g.push([t, n])
        things++
      }
      for (const [m, list] of groups) {
        const first = inst.n / 2
        for (const [t, n] of list) { const s = slotOf.get(t.__raw || t); for (let i = 0; i < n; i++) pushInst(s, i) }
        ;(part.blend ? blended : opaque).push([part, m, first, inst.n / 2 - first])
      }
    }
    if (landPart && land?.column) {
      const cx = Math.floor(at[0] / CH), cz = Math.floor(at[2] / CH), RR = 6
      for (let i = -RR; i <= RR; i++) for (let j = -RR; j <= RR; j++) {
        const m = landChunk(space, cx + i, cz + j)
        if (!m) continue
        const first = inst.n / 2
        pushInst(0xffffffff, 0)
        opaque.push([landPart, m, first, 1])
      }
    }
    if (worn.length) placeWorn()
    if (/[?&]gpudebug\b/.test(globalThis.location?.search || '')) stats.wearers = [...new Set(worn.map(([t]) => t.deckkit?.wearer).filter(Boolean))].map((w) => { const o = slotOf.get(w.__raw || w); return { slot: o, base: slotData[o * slotSize + 20], player: !!w.player, at: [w.at[1], w.at[3]].map((x) => +(+x).toFixed(1)) } }); stats.bones = worn.length ? (() => { const par = worn[0][2]; const b = slotData[slotOf.get(par.__raw || par) * slotSize + 20]; return b >= 0 ? Array.from({ length: 18 }, (_, i) => Array.from(boneData.slice(b * 4 + i * 8, b * 4 + i * 8 + 8)).map((x) => +x.toFixed(2))) : b })() : null; stats.worn = worn.filter(([, , par]) => par.player).slice(0, 14).map(([t, o, par]) => { const p = slotOf.get(par.__raw || par) * slotSize; return { bone: t.bone, part: t.deckkit?.part, base: slotData[p + 20], parent: [slotData[p + 1], slotData[p + 2], slotData[p + 3]].map((x) => +x.toFixed(2)), at: [slotData[o + 1], slotData[o + 2], slotData[o + 3]].map((x) => +x.toFixed(2)), rot: [slotData[o + 7], slotData[o + 8], slotData[o + 9]].map((x) => +x.toFixed(2)) } })
    uploadThings()
    const bytes = inst.n * 4
    if (bytes > instCap) { instBuf?.destroy(); instCap = Math.max(bytes, instCap * 2, 65536); instBuf = device.createBuffer({ size: instCap, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST }) }
    if (bytes) device.queue.writeBuffer(instBuf, 0, inst.a, 0, inst.n)

    const encd = device.createCommandEncoder()
    const pass = encd.beginRenderPass({
      colorAttachments: [{ view: hdr.createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
      depthStencilAttachment: { view: depth.createView(), depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 1 },
    })
    pass.setBindGroup(0, bind0)
    let cur = null
    for (const [part, m, first, n] of [...opaque, ...blended]) {
      if (cur !== part) { pass.setPipeline(part.pipeline); pass.setBindGroup(1, part.group1); cur = part }
      pass.setVertexBuffer(0, m.buf || zeroBuf)
      pass.setVertexBuffer(1, instBuf)
      pass.draw(m.count, n, 0, first)
    }
    if (skyPart) { pass.setPipeline(skyPart.pipeline); pass.setBindGroup(1, skyPart.group1); pass.draw(3) }
    pass.end()
    if (postPart) {
      if (!hdrGroup) hdrGroup = device.createBindGroup({ layout: postPart.g2l, entries: [{ binding: 0, resource: hdr.createView() }] })
      const p2 = encd.beginRenderPass({ colorAttachments: [{ view: ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }] })
      p2.setPipeline(postPart.pipeline); p2.setBindGroup(0, bind0); p2.setBindGroup(1, postPart.group1); p2.setBindGroup(2, hdrGroup); p2.draw(3); p2.end()
    }
    device.queue.submit([encd.finish()])
    Object.assign(stats, { things, meshes: meshes.size, draws: opaque.length + blended.length, space, parts: [...parts.values()].filter(Boolean).length, fallbacks: [...parts.values()].filter((p) => p?.fallback).length, problems: problems.length, stubbed: [...stubbed] })
  }
  const zeroBuf = device.createBuffer({ size: 256, usage: GPUBufferUsage.VERTEX })
  await Promise.all([ready, landReady, fsReady])
  return { frame, stats, problems, device }
}

function num(v) { return typeof v === 'number' ? v : typeof v === 'boolean' ? +v : Number(v) || 0 }

// perspective * view (column-major for WGSL, depth 0..1) and its inverse
function viewProj(at, rot, fov, aspect) {
  const R = rotYXZ(rot[0], rot[1], rot[2])
  const rx = [R[0], R[4], R[8]], uy = [R[1], R[5], R[9]], bz = [R[2], R[6], R[10]]
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  const V = [rx[0], rx[1], rx[2], -dot(rx, at), uy[0], uy[1], uy[2], -dot(uy, at), bz[0], bz[1], bz[2], -dot(bz, at), 0, 0, 0, 1]
  const near = 0.05, far = 3000, f = 1 / Math.tan(fov / 2)
  const P = [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, far / (near - far), (near * far) / (near - far), 0, 0, -1, 0]
  const M = mul4(P, V)
  return { vp: colMajor(M), inv: colMajor(invert4(M)), R }
}
function mul4(A, B) { const M = new Array(16); for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) { let s = 0; for (let k = 0; k < 4; k++) s += A[r * 4 + k] * B[k * 4 + c]; M[r * 4 + c] = s } return M }
function colMajor(M) { const o = new Array(16); for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) o[c * 4 + r] = M[r * 4 + c]; return o }
function invert4(m) {
  const a = m.slice(), inv = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  for (let c = 0; c < 4; c++) {
    let p = c; for (let r = c + 1; r < 4; r++) if (Math.abs(a[r * 4 + c]) > Math.abs(a[p * 4 + c])) p = r
    for (let k = 0; k < 4; k++) { [a[c * 4 + k], a[p * 4 + k]] = [a[p * 4 + k], a[c * 4 + k]];[inv[c * 4 + k], inv[p * 4 + k]] = [inv[p * 4 + k], inv[c * 4 + k]] }
    const d = a[c * 4 + c] || 1e-12
    for (let k = 0; k < 4; k++) { a[c * 4 + k] /= d; inv[c * 4 + k] /= d }
    for (let r = 0; r < 4; r++) if (r !== c) { const f = a[r * 4 + c]; for (let k = 0; k < 4; k++) { a[r * 4 + k] -= f * a[c * 4 + k]; inv[r * 4 + k] -= f * inv[c * 4 + k] } }
  }
  return inv
}
