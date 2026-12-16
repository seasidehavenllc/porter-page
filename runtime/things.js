// The engine's thing store, written from the published reference (spawn ref): things, properties
// with typed schemas, having / changed / near / spawn / destroy / gone, built-in properties, time.
// No Spawn code is used; this is our own implementation of the documented behavior.

// ---- vectors with named parts: t.at.x, t.color.l, t.size.y ---------------------------------
function vecClass(names) {
  const C = class extends Array {}
  names.forEach((n, i) => Object.defineProperty(C.prototype, n, { get() { return this[i] }, set(v) { this[i] = v; this.__owner?.touch() }, configurable: true }))
  return C
}
const VEC = {
  at: vecClass(['space', 'x', 'y', 'z']),
  xyz: vecClass(['x', 'y', 'z']),
  xyzw: vecClass(['x', 'y', 'z', 'w']),
  xy: vecClass(['x', 'y']),
  lch: vecClass(['l', 'c', 'h']),
}
function vec(kind, values, n) {
  const C = VEC[kind]
  const v = new C(n)
  for (let i = 0; i < n; i++) { const x = values?.[i]; v[i] = kind === 'at' && i === 0 && x && typeof x === 'object' ? x : Number(x ?? 0) } // at = [body, x, y, z]: worn by that body
  return v
}

// ---- field types ----------------------------------------------------------------------------
const NUMERIC = new Set(['f32', 'u8', 'u16', 'u32', 'i8', 'i16', 'i32', 'time'])
const ARRAYS = { f32: Float32Array, u8: Uint8Array, u16: Uint16Array, u32: Uint32Array, i8: Int8Array, i16: Int16Array, i32: Int32Array, time: Float64Array, bool: Uint8Array }

// Input fields: the player's hands, written each step by the platform. Their starts are key bindings.
export const INPUT_TYPES = new Set(['button', 'stick', 'aim'])
function inputValue(type) {
  if (type === 'button') return { held: false, pressed: false, released: false, time: 0, quiet: 0, label: '' }
  if (type === 'stick') return { right: 0, forward: 0 }
  return { turn: 0, tilt: 0, locked: true, sensitivity: 3 }
}

export function defaultFor(type) {
  if (INPUT_TYPES.has(type)) return inputValue(type)
  if (Array.isArray(type)) return type[0] // a choice: its first word
  if (typeof type !== 'string') return 0
  const list = type.match(/^(\w+)\[(\d*)\]$/)
  if (list) {
    const [, base, n] = list
    if (n === '') return []
    return ARRAYS[base] ? new ARRAYS[base](Number(n)) : new Array(Number(n)).fill(defaultFor(base))
  }
  if (NUMERIC.has(type)) return 0
  if (type === 'bool') return false
  if (type === 'vec2f') return vec('xy', null, 2)
  if (type === 'vec3f' || type === 'position') return vec('xyz', null, 3)
  if (type === 'vec4f' || type === 'quat') return vec('xyzw', type === 'quat' ? [0, 0, 0, 1] : null, 4)
  if (type === 'text') return ''
  if (type === 'thing' || type === 'player') return null
  if (type === 'range') return { value: 0, min: 0, max: 1 }
  return 0
}
function coerce(type, value) {
  if (INPUT_TYPES.has(type)) return value && typeof value === 'object' && !Array.isArray(value) ? value : inputValue(type)
  if (value === undefined) return defaultFor(type)
  if (type === 'vec2f') return vec('xy', value, 2)
  if (type === 'vec3f' || type === 'position') return vec('xyz', value, 3)
  if (type === 'vec4f' || type === 'quat') return vec('xyzw', value, 4)
  if (typeof type === 'string') {
    const list = type.match(/^(\w+)\[(\d+)\]$/)
    if (list && ARRAYS[list[1]] && !(value instanceof ARRAYS[list[1]])) { const a = defaultFor(type); a.set?.(Array.from(value).slice(0, a.length)); return a }
  }
  return value
}

// ---- the world ------------------------------------------------------------------------------
export const world = {
  things: new Set(),
  byProp: new Map(), // property -> Set of things
  defs: new Map(), // property -> { schema, starts, local, module }
  version: 1,
  cursors: new Map(), // changed() call site -> version it last saw
  ended: new Map(), // property -> things whose property ended this step
  endedNext: new Map(),
  site: '', // the tool or property currently stepping, for changed()
  nextId: 1,
}
export const time = { now: 0, scale: 1 }

// Built-in properties: their shapes, from the reference.
const BUILTIN = {
  at: (v) => vec('at', v, 4),
  size: (v) => vec('xyz', v ?? [1, 1, 1], 3),
  rotation: (v) => vec('xyz', v, 3),
  color: (v) => vec('lch', v, 3),
  velocity: (v) => vec('xyz', v, 3),
}

export function defineProperty(name, mod) {
  world.defs.set(name, { schema: mod.schema, starts: mod.starts, local: mod.local, module: mod })
  // A file's top level may spawn things with its own property before the file finishes loading:
  // give those the property's shape now.
  for (const t of world.byProp.get(name) || []) { const raw = t.__raw; raw[name] = propValue(name, plain(raw[name]), t) }
}

function propValue(name, value, thing) {
  if (BUILTIN[name]) { const v = BUILTIN[name](value); v.__owner = makeToucher(thing, name); return v }
  const def = world.defs.get(name)
  const schema = def?.schema
  if (PLAIN.has(name)) {
    if (name === 'press') return watch({ pressed: false, held: false, released: false, ...(value || {}) }, thing, name)
    if (name === 'scroll') return watch({ x: 0, y: 0, end: 0, ...(value || {}) }, thing, name)
    return value
  }
  if (schema === undefined || schema === null) {
    // Library or built-in properties with no file here (physics/body, shape/box, fx/emit, text,
    // style...): kept as given.
    if (value && typeof value === 'object' && !Array.isArray(value)) return watch({ ...value }, thing, name)
    return value === undefined ? true : value
  }
  if (typeof schema === 'string' || Array.isArray(schema)) return coerce(schema, value === true && schema !== 'bool' ? undefined : value ?? def.starts)
  const obj = {}
  for (const [field, type] of Object.entries(schema)) {
    const given = value && field in value ? value[field] : def.starts?.[field]
    obj[field] = coerce(type, given)
  }
  if (value && typeof value === 'object') for (const k of Object.keys(value)) if (!(k in obj)) obj[k] = value[k]
  return watch(obj, thing, name)
}

function makeToucher(thing, name) { return { touch() { thing.__v[name] = ++world.version } } }

// A property object reports writes, so changed() can see them.
function watch(obj, thing, name) {
  return new Proxy(obj, {
    set(o, k, v) {
      const def = world.defs.get(name)
      const type = def?.schema && typeof def.schema === 'object' ? def.schema[k] : undefined
      o[k] = type ? coerce(type, v) : v
      thing.__v[name] = ++world.version
      return true
    },
  })
}

// Library properties that come with another: an avatar is animated by lib/motion.
const IMPLIED = { avatar: ['motion'] }

// Built-in properties with no shape of their own: boxes, players, lifetimes, cameras.
const PLAIN = new Set(['style', 'class', 'text', 'children', 'press', 'scroll', 'player', 'ends', 'camera', 'passable'])

const RESERVED = new Set(['__v', '__props', '__id', '__alive', '__name', 'then', 'toJSON'])

// Every folder any property has been under ("physics" of "physics/body"): a read of t.name looks for a
// folder only when name is one, so the common read costs no scan of the thing's properties.
const FOLDERS = new Set()
function hasFolder(o, prefix) {
  const p = prefix + '/'
  for (const n of o.__props) if (n.startsWith(p)) return true
  return false
}
function folderView(o, prefix) {
  const base = o.__props.has(prefix) ? o[prefix] : {}
  return new Proxy(base, {
    get(b, name) {
      if (typeof name !== 'string') return b[name]
      const full = prefix + '/' + name
      if (hasFolder(o, full)) return folderView(o, full)
      if (o.__props.has(full)) return o[full]
      return b[name]
    },
    set(b, name, v) {
      const full = prefix + '/' + name
      if (o.__props.has(full) || world.defs.has(full)) setProp(o.__self, full, v)
      else b[name] = v
      return true
    },
    has(b, name) { return o.__props.has(prefix + '/' + name) || name in b },
  })
}

export class Thing {
  constructor() {
    this.__v = {} // property -> version of its last write
    this.__props = new Set()
    this.__id = world.nextId++
    this.__alive = true
  }
}

// t.a = {...} adds or rewrites property a; delete t.a removes it; other names are this device's own.
function thingProxy(t) {
  return new Proxy(t, {
    get(o, k) {
      if (typeof k === 'string' && !RESERVED.has(k) && !o.__alive && (o.__props.has(k) || world.defs.has(k) || BUILTIN[k])) return undefined
      // A folder's properties read as t.folder.name as well as t['folder/name'].
      if (typeof k === 'string' && FOLDERS.has(k) && o.__alive && hasFolder(o, k)) return folderView(o, k)
      return o[k]
    },
    set(o, k, v, recv) {
      if (typeof k === 'string' && !RESERVED.has(k) && (world.defs.has(k) || BUILTIN[k] || PLAIN.has(k) || o.__props.has(k) || k.includes('/'))) {
        setProp(recv, k, v)
        return true
      }
      o[k] = v
      return true
    },
    deleteProperty(o, k) {
      if (o.__props.has(k)) removeProp(o, k)
      else delete o[k]
      return true
    },
    has(o, k) { return o.__alive && (k in o) },
  })
}

function setProp(t, name, value) {
  const raw = t.__raw || t
  const had = raw.__props.has(name)
  if (had && BUILTIN[name] && Array.isArray(value)) { // writing a whole vector in place
    const cur = raw[name]
    for (let i = 0; i < cur.length; i++) cur[i] = Number(value[i] ?? cur[i])
  } else if (had && value && typeof value === 'object' && !Array.isArray(value) && typeof world.defs.get(name)?.schema === 'object') {
    raw[name] = propValue(name, { ...plain(raw[name]), ...value }, t)
  } else raw[name] = propValue(name, value, t)
  raw.__v[name] = ++world.version
  if (!had) {
    for (const extra of IMPLIED[name] || []) if (!raw.__props.has(extra)) setProp(t, extra, {})
    raw.__props.add(name)
    if (name.includes('/')) { const parts = name.split('/'); for (let i = 1; i < parts.length; i++) FOLDERS.add(parts.slice(0, i).join('/')) }
    let set = world.byProp.get(name)
    if (!set) world.byProp.set(name, (set = new Set()))
    set.add(t); members++
  }
}
function plain(o) { return o && typeof o === 'object' ? { ...o } : o }

function removeProp(raw, name) {
  raw.__props.delete(name)
  const t = raw.__self
  world.byProp.get(name)?.delete(t); members++
  let g = world.endedNext.get(name)
  if (!g) world.endedNext.set(name, (g = []))
  g.push(t)
  delete raw[name]
}

// ---- the tools a game calls -----------------------------------------------------------------
export function spawn(props = {}) {
  const raw = new Thing()
  const t = thingProxy(raw)
  raw.__self = t
  raw.__raw = raw
  world.things.add(t)
  for (const [k, v] of Object.entries(props)) setProp(t, k, v)
  return t
}

export function destroy(t) {
  if (!t || !t.__alive) return
  const raw = t.__raw
  // a box's children go with it (a menu rebuilt by destroying its root takes its old buttons along)
  const kids = Array.isArray(t.children) ? [...t.children] : null
  for (const name of [...raw.__props]) removeProp(raw, name)
  raw.__alive = false
  world.things.delete(t)
  if (kids) for (const c of kids) if (c && c.__raw) destroy(c)
}

// having(...): a live query, read again each time it is looped over, so a game may keep one (and
// export it to its shaders as name_count() / name_k(i)); .next() reads the first thing as before
export class Query {
  constructor(names) { this.names = names }
  [Symbol.iterator]() { return each(...this.names) }
  next() { return (this.it ||= each(...this.names)).next() }
}
export function having(...names) { return new Query(names) }

function* each(...names) {
  let smallest = null
  for (const n of names) {
    const s = world.byProp.get(n)
    if (!s || !s.size) return
    if (!smallest || s.size < smallest.size) smallest = s
  }
  if (!smallest) return
  // a copy, so things made or ended while the caller loops do not change its loop; kept until a
  // thing gains or loses a property, as most steps read the same sets many times
  let snap = snaps.get(smallest)
  if (!snap || snap.at !== members) snaps.set(smallest, (snap = { at: members, list: [...smallest] }))
  const list = snap.list, one = names.length === 1
  for (let i = 0; i < list.length; i++) { const t = list[i]; if (t.__alive && (one || names.every((n) => t.__raw.__props.has(n)))) yield t }
}
let members = 0
const snaps = new WeakMap()

export function* changed(...names) {
  const key = world.site + '|' + names.join(',')
  const since = world.cursors.get(key) ?? 0
  const now = world.version
  world.cursors.set(key, now)
  for (const t of having(...names)) if (names.some((n) => (t.__raw.__v[n] ?? 0) > since)) yield t
}

export function* near(t, reach, ...names) {
  let space, x, y, z
  if (Array.isArray(t) && !t.__raw) [space, x, y, z] = t
  else { const a = t.at; if (!a) return; space = a.space; x = a.x; y = a.y; z = a.z }
  const r2 = reach * reach
  const pool = names.length ? having(...names) : world.things
  for (const o of pool) {
    if (o === t) continue
    const b = o.at
    if (!b || b.space !== space) continue
    const dx = b.x - x, dy = b.y - y, dz = b.z - z
    if (dx * dx + dy * dy + dz * dz <= r2) yield o
  }
}

export function gone(name) { return world.ended.get(name) || [] }

// End of each step: 'ends' times run out, gone() lists move on.
export function settle() {
  for (const t of having('ends')) if (t.ends > 0 && time.now >= t.ends) destroy(t)
  world.ended = world.endedNext
  world.endedNext = new Map()
}

export function reset() {
  world.things.clear(); world.byProp.clear(); world.cursors.clear(); world.ended.clear(); world.endedNext.clear()
  world.version = 1
  time.now = 0
}

// intersecting([space, x0, y0, z0, x1, y1, z1, radius], ...properties): the things with those
// properties whose box (at, size, rotation) the capsule from (x0,y0,z0) to (x1,y1,z1) touches.
export function* intersecting(cap, ...names) {
  const [sp, x0, y0, z0, x1, y1, z1, r = 0] = cap
  for (const t of having(...names)) {
    const a = t.at
    if (!a || a[0] !== sp) continue
    const s = t.size || [1, 1, 1], ro = t.rotation
    // the segment in the box's own frame (undo YXZ rotation)
    const local = (x, y, z) => {
      let px = x - a[1], py = y - a[2], pz = z - a[3]
      if (ro && (ro[0] || ro[1] || ro[2])) {
        const cy = Math.cos(-ro[1]), sy = Math.sin(-ro[1]); [px, pz] = [px * cy + pz * sy, -px * sy + pz * cy]
        const cx = Math.cos(-ro[0]), sx = Math.sin(-ro[0]); [py, pz] = [py * cx - pz * sx, py * sx + pz * cx]
        const cz = Math.cos(-ro[2]), sz = Math.sin(-ro[2]); [px, py] = [px * cz - py * sz, px * sz + py * cz]
      }
      return [px, py, pz]
    }
    const p = local(x0, y0, z0), q = local(x1, y1, z1)
    const hx = Math.abs(s[0]) / 2, hy = Math.abs(s[1]) / 2, hz = Math.abs(s[2]) / 2
    const d2 = (u) => {
      const x = p[0] + (q[0] - p[0]) * u, y = p[1] + (q[1] - p[1]) * u, z = p[2] + (q[2] - p[2]) * u
      const dx = Math.max(Math.abs(x) - hx, 0), dy = Math.max(Math.abs(y) - hy, 0), dz = Math.max(Math.abs(z) - hz, 0)
      return dx * dx + dy * dy + dz * dz
    }
    let lo = 0, hi = 1
    for (let i = 0; i < 24; i++) { const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3; if (d2(m1) <= d2(m2)) hi = m2; else lo = m1 }
    if (Math.min(d2((lo + hi) / 2), d2(0), d2(1)) <= r * r) yield t
  }
}
