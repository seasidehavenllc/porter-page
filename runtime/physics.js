// Physics: the built-in `physics/body` property, walking with `motion/move`, and `raycast`,
// on Rapier (an open-source physics engine). One physics world per place (space): places never touch.
//   physics/body: { shape: box | capsule | sphere | mesh, fixed, kinematic, upright, layer, mask }
//   a body's size is its thing's size; its pose is the thing's at and rotation (euler YXZ).
import RAPIER_MOD from '@dimforge/rapier3d-compat'
import { having, world as W } from './things.js'

const RAPIER = RAPIER_MOD.default || RAPIER_MOD
export const GRAVITY = 9.81
let ready = false
let land = null // a game's land/ground.js: column(x, z, space) -> the ground's height there
export function setLand(mod) { land = mod && typeof mod.column === 'function' ? mod : null }
// The land as colliders: the flat floor under everything one slab at the lowest column's top, and
// 1 m cubes only where columns stand above it (only their faces: a column's cubes go down to its lowest
// neighbour). Out to LAND_HALF m each way: past it the hills are out of reach. A phone holds this for
// each place a thing moves in, so it is kept small.
const LAND_HALF = 128
function landColliders(world, space) {
  const n = 2 * LAND_HALF, H = new Int32Array(n * n)
  let base = Infinity
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    let h = 0
    try { h = Math.floor(land.column(i - LAND_HALF + 0.5, j - LAND_HALF + 0.5, space)) } catch { h = 0 }
    h = Number.isFinite(h) ? Math.max(-1000, Math.min(1000, h)) : 0
    H[i * n + j] = h
    if (h < base) base = h
  }
  const at = (i, j) => (i < 0 || j < 0 || i >= n || j >= n ? base : H[i * n + j])
  const out = []
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const h = H[i * n + j]
    if (h <= base) continue
    const low = Math.max(base, h - 64, Math.min(h, at(i + 1, j), at(i - 1, j), at(i, j + 1), at(i, j - 1)) - 1)
    for (let y = low; y < h; y++) out.push(i - LAND_HALF, y, j - LAND_HALF)
  }
  const made = [world.createCollider(RAPIER.ColliderDesc.cuboid(2000, 50, 2000).setTranslation(0, base - 50, 0))]
  if (out.length) made.push(world.createCollider(RAPIER.ColliderDesc.voxels(new Int32Array(out), { x: 1, y: 1, z: 1 })))
  return made
}
export async function initPhysics() { if (!ready) { await RAPIER.init(); ready = true } }

// Drawn solids: a thing is solid by its own drawn shape, with no physics/body. The renderer says
// which properties draw (setSolids) and gives a thing's shape: triangles in its unit box, or null
// for its box.
let solidKinds = [], solidShape = null, frame = 0, solidFrame = -1
export function setSolids(kinds, shape) { solidKinds = kinds || []; solidShape = shape || null; solidFrame = -1 }
const solids = new Map() // thing -> { space, collider, key, versions }
const notSolid = new WeakMap() // thing -> the versions it was last found not solid at

const places = new Map() // space -> { world, controller, ground }
const bodies = new Map() // thing -> { space, body, collider, key }
const byHandle = new Map() // collider handle (per place) -> thing

function place(space) {
  let p = places.get(space)
  if (!p) {
    const world = new RAPIER.World({ x: 0, y: -GRAVITY, z: 0 })
    // The land: the game's land/ground.js heights (cubes stand to the floor of a column), else
    // flat ground at nought.
    const controller = world.createCharacterController(0.01)
    controller.setSlideEnabled(true)
    controller.setMaxSlopeClimbAngle((50 * Math.PI) / 180)
    controller.setMinSlopeSlideAngle((60 * Math.PI) / 180)
    controller.enableSnapToGround(0.3)
    controller.setApplyImpulsesToDynamicBodies(true)
    p = { world, controller, space, ground: null, handles: new Map() }
    places.set(space, p)
  }
  return p
}

// The land of a place is made when something there first needs it: a thing that walks or falls, or a
// ray. The places a match never visits hold none.
function withLand(p) {
  if (p.ground) return p
  const made = land ? landColliders(p.world, p.space) : [p.world.createCollider(RAPIER.ColliderDesc.cuboid(2000, 0.5, 2000).setTranslation(0, -0.5, 0))]
  p.ground = new Set(made.map((c) => c.handle))
  return p
}

// Euler YXZ (y turns left, 0 faces -z) to a quaternion.
export function quatYXZ(x, y, z) {
  const cx = Math.cos(x / 2), sx = Math.sin(x / 2), cy = Math.cos(y / 2), sy = Math.sin(y / 2), cz = Math.cos(z / 2), sz = Math.sin(z / 2)
  return {
    x: sx * cy * cz + cx * sy * sz,
    y: cx * sy * cz - sx * cy * sz,
    z: cx * cy * sz - sx * sy * cz,
    w: cx * cy * cz + sx * sy * sz,
  }
}

function groups(spec) {
  // Spawn layers are bits of 32; Rapier has 16. A layer folds onto its bit mod 16.
  const layer = Number(spec.layer ?? 0)
  const member = 1 << (layer % 16)
  let mask = spec.mask === undefined ? 0xffff : 0
  if (spec.mask !== undefined) for (let i = 0; i < 32; i++) if (Number(spec.mask) & (2 ** i)) mask |= 1 << (i % 16)
  return (member << 16) | mask
}

function shapeDesc(spec, size) {
  const sx = Math.max(0.001, Math.abs(size.x) / 2), sy = Math.max(0.001, Math.abs(size.y) / 2), sz = Math.max(0.001, Math.abs(size.z) / 2)
  if (spec.shape === 'capsule') { const r = Math.min(sx, sz); return RAPIER.ColliderDesc.capsule(Math.max(0.001, sy - r), r) }
  if (spec.shape === 'sphere' || spec.shape === 'ball') return RAPIER.ColliderDesc.ball(Math.max(sx, sy, sz))
  return RAPIER.ColliderDesc.cuboid(sx, sy, sz) // box, and for now mesh
}

// a thing's versions of what its body is made from: unchanged, and the body needs nothing this step
const same = (rec, v) => rec.va === (v.at || 0) && rec.vs === (v.size || 0) && rec.vr === (v.rotation || 0) && rec.vb === (v['physics/body'] || 0)
function mark(rec, v) { rec.va = v.at || 0; rec.vs = v.size || 0; rec.vr = v.rotation || 0; rec.vb = v['physics/body'] || 0 }
let syncs = 0

function remove(t, rec) {
  const p = places.get(rec.space)
  if (p) { p.handles.delete(rec.collider.handle); p.world.removeRigidBody(rec.body) }
  bodies.delete(t)
}

// Bodies follow their things: made, reshaped, moved or taken away as the things are.
export function syncBodies() {
  syncSolids()
  const now = ++syncs
  for (const t of having('physics/body', 'at')) {
    let rec = bodies.get(t)
    const v = t.__raw.__v
    if (rec) { rec.seen = now; if (same(rec, v)) continue } // unchanged since last step: nothing to read
    const spec = t['physics/body'] || {}
    const a = t.at, s = t.size || { x: 1, y: 1, z: 1 }, r = t.rotation || { x: 0, y: 0, z: 0 }
    const shapeKey = `${spec.shape}/${s.x}/${s.y}/${s.z}/${spec.fixed}/${spec.kinematic}/${spec.layer}/${spec.mask}/${a.space}`
    if (rec && rec.shapeKey !== shapeKey) { remove(t, rec); rec = null }
    const q = spec.upright ? { x: 0, y: 0, z: 0, w: 1 } : quatYXZ(r.x, r.y, r.z)
    if (!rec) {
      const p = place(a.space)
      if (!spec.fixed) withLand(p) // it can fall or walk: the land under it
      const desc = spec.fixed ? RAPIER.RigidBodyDesc.fixed() : spec.kinematic || t['motion/move'] !== undefined ? RAPIER.RigidBodyDesc.kinematicPositionBased() : RAPIER.RigidBodyDesc.dynamic()
      desc.setTranslation(a.x, a.y, a.z).setRotation(q)
      if (spec.upright) desc.lockRotations()
      const body = p.world.createRigidBody(desc)
      const v = t.velocity
      if (v && !spec.fixed && !spec.kinematic) body.setLinvel({ x: v.x, y: v.y, z: v.z }, true)
      const collider = p.world.createCollider(shapeDesc(spec, s).setCollisionGroups(groups(spec)), body)
      p.handles.set(collider.handle, t)
      rec = { space: a.space, body, collider, shapeKey, dynamic: !spec.fixed && !spec.kinematic && t['motion/move'] === undefined }
      bodies.set(t, rec)
      rec.seen = now
    } else if (rec.body.isKinematic()) {
      rec.body.setNextKinematicTranslation({ x: a.x, y: a.y, z: a.z }); rec.body.setNextKinematicRotation(q)
    } else { rec.body.setTranslation({ x: a.x, y: a.y, z: a.z }, true); rec.body.setRotation(q, true) }
    mark(rec, v)
  }
  for (const [t, rec] of bodies) if (rec.seen !== now || !t.__alive) remove(t, rec)
}

// a thing's collider: its drawn triangles; its box when its shape can't be told; null when it draws nothing
function solidDesc(t, s, key) {
  const tri = solidShape && key !== null ? solidShape(t, key) : null
  if (tri && tri.length < 9) return null
  if (tri) {
    const v = new Float32Array(tri.length)
    for (let i = 0; i < tri.length; i += 3) { v[i] = tri[i] * s.x; v[i + 1] = tri[i + 1] * s.y; v[i + 2] = tri[i + 2] * s.z }
    const idx = new Uint32Array(v.length / 3)
    for (let i = 0; i < idx.length; i++) idx[i] = i
    try { return RAPIER.ColliderDesc.trimesh(v, idx) } catch { /* a box, then */ }
  }
  return RAPIER.ColliderDesc.cuboid(Math.max(0.001, Math.abs(s.x) / 2), Math.max(0.001, Math.abs(s.y) / 2), Math.max(0.001, Math.abs(s.z) / 2))
}
function dropSolid(t, rec) {
  const p = places.get(rec.space)
  if (p) { p.handles.delete(rec.collider.handle); p.world.removeCollider(rec.collider, false) }
  solids.delete(t)
}
// once a frame: drawn things that stand still are fixed solids of their shape
function syncSolids() {
  if (solidFrame === frame || !solidKinds.length) return
  solidFrame = frame
  const seen = new Set()
  for (const [name, keyOf] of solidKinds) for (const t of having(name, 'at')) {
    const raw = t.__raw || t
    if (seen.has(raw)) continue
    seen.add(raw)
    let rec = solids.get(raw)
    const v = raw.__v
    // unchanged since last frame, and not its turn for a shape check: nothing to read
    if (rec && rec.va === (v.at || 0) && rec.vs === (v.size || 0) && rec.vr === (v.rotation || 0) && rec.vp === (v.passable || 0) && (frame + rec.n) % 90 !== 0) { rec.seen = frame; continue }
    const not = notSolid.get(raw)
    if (!rec && not !== undefined && not === (v.at || 0) + '/' + (v.passable || 0) && (frame + raw.__id) % 90 !== 0) continue
    const a = t.at
    if (!a || typeof a[0] === 'object' || t.passable === true || t['physics/body'] !== undefined || t['motion/move'] !== undefined || t.ends !== undefined) {
      notSolid.set(raw, (v.at || 0) + '/' + (v.passable || 0))
      continue
    }
    const s = t.size || { x: 1, y: 1, z: 1 }, r = t.rotation || { x: 0, y: 0, z: 0 }
    const moved = !rec || rec.va !== (v.at || 0) || rec.vs !== (v.size || 0) || rec.vr !== (v.rotation || 0)
    // the shape's key is read when the thing changed, and now and then besides (a wall broken in place)
    let key = rec ? rec.key : undefined
    if (!rec || moved || ((frame + rec.n) % 90 === 0)) key = keyOf ? keyOf(t) : name
    if (rec && (rec.key !== key || rec.space !== a.space || rec.sx !== s.x || rec.sy !== s.y || rec.sz !== s.z)) { dropSolid(raw, rec); rec = null }
    if (!rec) {
      const p = place(a.space)
      let desc = solidDesc(t, s, key)
      if (!desc) { notSolid.set(raw, (v.at || 0) + '/' + (v.passable || 0)); continue }
      desc = desc.setTranslation(a.x, a.y, a.z).setRotation(quatYXZ(r.x, r.y, r.z))
      const collider = p.world.createCollider(desc)
      p.handles.set(collider.handle, t)
      rec = { space: a.space, collider, key, sx: s.x, sy: s.y, sz: s.z, n: solids.size, box: key === null || !solidShape || !(solidShape(t, key)?.length >= 9) }
      solids.set(raw, rec)
    } else if (moved) { rec.collider.setTranslation({ x: a.x, y: a.y, z: a.z }); rec.collider.setRotation(quatYXZ(r.x, r.y, r.z)) }
    rec.va = v.at || 0; rec.vs = v.size || 0; rec.vr = v.rotation || 0; rec.vp = v.passable || 0
    rec.seen = frame
  }
  for (const [raw, rec] of solids) if (rec.seen !== frame || !raw.__alive) dropSolid(raw, rec)
}

// After the game's step: dynamic bodies fall and tumble; their things follow.
export function stepPhysics(dt) {
  frame++
  syncBodies()
  for (const p of places.values()) { p.world.timestep = dt; p.world.step() }
  for (const [t, rec] of bodies) {
    if (!rec.dynamic) continue
    const p = rec.body.translation(), q = rec.body.rotation(), v = rec.body.linvel()
    const a = t.at
    a[1] = p.x; a[2] = p.y; a[3] = p.z
    if (t.velocity) { t.velocity[0] = v.x; t.velocity[1] = v.y; t.velocity[2] = v.z }
    // quaternion back to euler YXZ
    const r = t.rotation
    if (r) {
      const sinx = 2 * (q.w * q.x - q.y * q.z)
      r[0] = Math.asin(Math.max(-1, Math.min(1, sinx)))
      r[1] = Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.x * q.x + q.y * q.y))
      r[2] = Math.atan2(2 * (q.w * q.z + q.x * q.y), 1 - 2 * (q.x * q.x + q.z * q.z))
    }
    mark(rec, t.__raw.__v)
  }
}

// lib/motion/move's mover: the thing goes at (x, z) m/s and vy m/s up, over what stops it.
// at.y is its middle, half its height over its floor.
export function moveThing(t, dt) {
  const m = t['motion/move']
  const a = t.at
  if (!m || !a || !(dt > 0)) return
  syncBodies()
  const rec = bodies.get(t)
  const s = t.size || { y: 1.8 }
  m.vy -= GRAVITY * dt
  const want = { x: (m.x || 0) * dt, y: (m.vy + (m.y || 0)) * dt, z: (m.z || 0) * dt }
  if (!rec) {
    // No body: it goes where it wants over flat ground.
    a[1] += want.x; a[3] += want.z; a[2] = Math.max(s.y / 2, a.y + want.y)
    const ground = a.y <= s.y / 2 + 1e-4
    if (ground && m.vy < 0) m.vy = 0
    m.airborne = !ground; m.stands = ground
    return
  }
  const p = withLand(place(rec.space))
  const step = m.step > 0 ? m.step : s.y / 4
  p.controller.enableAutostep(step, Math.max(0.05, (t.size?.x || 0.6) / 4), false)
  p.controller.computeColliderMovement(rec.collider, want, undefined, undefined, (c) => c.handle !== rec.collider.handle)
  const mv = p.controller.computedMovement()
  const grounded = p.controller.computedGrounded()
  a[1] += mv.x; a[2] += mv.y; a[3] += mv.z
  W.version++; t.__raw.__v.at = W.version
  if (grounded && m.vy < 0) m.vy = 0
  if (want.y > 0 && mv.y < want.y * 0.5) m.vy = Math.min(m.vy, 0) // a ceiling
  m.airborne = !grounded
  m.stands = grounded
  rec.body.setNextKinematicTranslation({ x: a.x, y: a.y, z: a.z })
  mark(rec, t.__raw.__v)
}

// raycast([space, x, y, z], [dx, dy, dz], far, skip(thing) -> true to pass through)
//   -> { thing, x, y, z, distance, nx, ny, nz } or null
export function raycast(from, dir, far = 1000, skip) {
  syncBodies()
  const [space, x, y, z] = from
  const p = withLand(places.get(space) || place(space))
  const len = Math.hypot(dir[0], dir[1], dir[2]) || 1
  const d = { x: dir[0] / len, y: dir[1] / len, z: dir[2] / len }
  const ray = new RAPIER.Ray({ x, y, z }, d)
  const hit = p.world.castRayAndGetNormal(ray, far, true, undefined, undefined, undefined, undefined, (c) => {
    if (p.ground.has(c.handle)) return true
    const t = p.handles.get(c.handle)
    if (!t) return true
    if (t.passable === true && t['physics/body'] === undefined) return false
    return !(skip && skip(t))
  })
  if (!hit) return null
  const dist = hit.timeOfImpact ?? hit.toi
  return { thing: p.handles.get(hit.collider.handle) || null, x: x + d.x * dist, y: y + d.y * dist, z: z + d.z * dist, distance: dist, nx: hit.normal.x, ny: hit.normal.y, nz: hit.normal.z }
}

export function physicsStats() { let n = 0; for (const p of places.values()) n += p.world.colliders.len(); return { places: places.size, lands: [...places.values()].filter((p) => p.ground).map((p) => p.space), bodies: bodies.size, solids: solids.size, colliders: n } }
export function resetPhysics() { for (const p of places.values()) p.world.free(); places.clear(); bodies.clear(); solids.clear() }
// for looking into: each drawn solid, what it is and where its box is
export function solidList() { const o = []; for (const [t, r] of solids) { const k = Object.keys(t).filter((n) => !n.startsWith('__') && n !== 'at' && n !== 'size' && n !== 'rotation'); o.push({ id: t.__id, kinds: k.slice(0, 8).join(','), key: String(r.key).slice(0, 60), box: !!r.box, space: r.space, at: [t.at.x, t.at.y, t.at.z].map((v) => +v.toFixed(2)), size: [r.sx, r.sy, r.sz].map((v) => +(+v).toFixed(2)) }) } return o }
