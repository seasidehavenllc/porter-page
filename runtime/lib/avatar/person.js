// lib/avatar/person, the porter's own: a person's skeleton and colors from their JSON description.
// read(text, shape) -> who: { person, tall, J: rest joints in meters (feet at 0, facing -z),
// palette, hide }; rigOf(t) -> the skeleton a thing's bones move. Arms rest 45 degrees out and down. Bone order: root, hips, spine, chest, neck, head, then each arm (upper, lower,
// hand) left then right, then each leg (upper, lower, foot) left then right. Left is -x.

export const BONES = ['root', 'hips', 'spine', 'chest', 'neck', 'head', 'leftUpperArm', 'leftLowerArm', 'leftHand', 'rightUpperArm', 'rightLowerArm', 'rightHand', 'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'rightUpperLeg', 'rightLowerLeg', 'rightFoot']
export const BI = Object.fromEntries(BONES.map((n, i) => [n, i]))
export const PARENT = [-1, 0, 1, 2, 3, 4, 3, 6, 7, 3, 9, 10, 1, 12, 13, 1, 15, 16]

// The skeleton, measured: a person's bones are segment lengths. A 1.7 m person with every body
// number at 1 has the BASE lengths; each body number scales its own segments by a power, and every
// other segment by the power that keeps the whole person their height (EXP: below 1, above 1).
// tall scales all of it. These are a person in a 1.8 m box; a box of another height scales the
// skeleton with it (rigOf).
const BASE = { spine: 0.1075, chest: 0.1505, neck: 0.2688, head: 0.0919, shx: 0.1909, shy: 0.1774, upper: 0.2354, lower: 0.2066, hipx: 0.1089, hipdrop: 0.0253, thigh: 0.3905, shin: 0.4234, ankle: 0.0881, footx: 0.0153 }
const SEGS = Object.keys(BASE)
const every = (v, over = {}) => Object.fromEntries(SEGS.map((k) => [k, k in over ? over[k] : v]))
const EXP = {
  legs: [every(-0.41, { thigh: 0.59, shin: 0.589, ankle: -0.439, footx: 0.587 }), every(-0.486, { thigh: 0.514, shin: 0.516, ankle: -0.515, footx: 0.521 })],
  torso: [every(-0.297, { spine: 0.703, chest: 0.703, neck: 0.703, shy: 0.703, head: 0.498 }), every(-0.365, { spine: 0.635, chest: 0.635, neck: 0.635, shy: 0.635, head: 0.476 })],
  neck: [every(-0.033, { head: 0.748 }), every(-0.051, { head: 0.798 })],
  head: [every(-0.125, { head: 0.258 }), every(-0.137, { head: -0.619, shin: -0.124, ankle: 0.234, footx: -0.343 })],
  wide: [every(0, { shx: 1, hipx: 0.566, footx: 0.562, ankle: -0.021, shin: -0.005 }), every(-0.02, { shx: 0.98, hipx: 0.62, footx: 0.622, head: 0.075, ankle: -0.138, shin: -0.021 })],
  bulk: [every(0), every(0.037, { head: 0.268, shx: 0.067, upper: 0.016, lower: 0.015, hipx: 0.299, hipdrop: -0.005, thigh: -0.15, shin: -0.149, footx: 0.051, ankle: 0.146 })],
  arms: [every(0, { upper: 1, lower: 1 }), every(0, { upper: 1, lower: 1 })],
  feet: [every(-0.03, { ankle: 0.532, footx: -0.538 }), every(-0.03, { ankle: 0.532, footx: -0.538 })],
}
// The rig a player's own body has when no person is given: fixed, a little over a 1.7 m person.
const PLAYER = { spine: 0.1123, chest: 0.1574, neck: 0.281, head: 0.0963, shx: 0.2064, shy: 0.1854, upper: 0.2459, lower: 0.2158, hipx: 0.1168, hipdrop: 0.0265, thigh: 0.4154, shin: 0.4506, ankle: 0.0909, footx: 0.0167 }

export function segments(body = {}) {
  const tall = Number(body.tall) || 1.7, out = {}
  for (const k of SEGS) {
    let v = BASE[k] * tall / 1.7
    for (const [p, [lo, hi]] of Object.entries(EXP)) {
      const x = Number(body[p])
      if (x > 0 && x !== 1) v *= Math.pow(x, (x < 1 ? lo : hi)[k])
    }
    out[k] = v
  }
  return out
}

// joints from segment lengths, scaled by k: feet at 0, facing -z, arms resting 45 degrees out and down
const SH = 0.858
export function joints(g, k = 1) {
  const hipY = g.ankle + g.shin + g.thigh + g.hipdrop, R = Math.SQRT1_2
  const spineY = hipY + g.spine, chestY = spineY + g.chest, neckY = chestY + g.neck, headY = neckY + g.head
  // posed, the shoulders sit in from where a bare skeleton shows them (SH): measured off people
  // whose clips turn their trunk and arms
  const shx = g.shx * SH, shY = chestY + g.shy * SH, legY = hipY - g.hipdrop
  const arm = (s) => [[s * shx, shY, 0], [s * (shx + g.upper * R), shY - g.upper * R, 0], [s * (shx + (g.upper + g.lower) * R), shY - (g.upper + g.lower) * R, 0]]
  const leg = (s) => [[s * g.hipx, legY, 0], [s * g.hipx, legY - g.thigh, 0], [s * (g.hipx - g.footx), g.ankle, 0]]
  return [[0, 0, 0], [0, hipY, 0], [0, spineY, 0], [0, chestY, 0], [0, neckY, 0], [0, headY, 0], ...arm(-1), ...arm(1), ...leg(-1), ...leg(1)]
    .map((p) => p.map((x) => x * k))
}

// The skeleton a thing's bones move: its person's (avatar.person, else what it is drawn as), or a
// player's own rig when it has no person; scaled by the height of its box against 1.8 m.
const rigs = new Map(), last = new WeakMap()
export function rigOf(t) {
  const av = t.avatar || {}, raw = t.__raw || t, seen = last.get(raw), sy = t.size ? t.size[1] : 1.8
  if (seen && seen.p === av.person && seen.d === av.drawn && seen.y === sy && seen.pl === t.player) return seen.r
  const own = t.player != null && !av.person
  const text = own ? '' : typeof av.person === 'string' && av.person.trim().startsWith('{') ? av.person : av.drawn || ''
  const k = sy / 1.8
  const key = (own ? 'P' : text) + '|' + k
  let r = rigs.get(key)
  if (!r) {
    let body = {}
    if (!own) try { body = (typeof text === 'string' ? JSON.parse(text || '{}') : text)?.body || {} } catch { body = {} }
    if (rigs.size > 256) rigs.clear()
    { const g = own ? PLAYER : segments(body); rigs.set(key, (r = { J: joints(g, k), box: k })) }
  }
  last.set(raw, { p: av.person, d: av.drawn, y: sy, pl: t.player, r })
  return r
}

const hex = (h, d = [0.5, 0.5, 0.5]) => {
  if (typeof h !== 'string' || !/^#?[0-9a-f]{6}/i.test(h)) return d
  const s = h.replace('#', '')
  return [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16) / 255)
}

export function read(text, shape = {}) {
  let person = {}
  try { person = typeof text === 'string' ? JSON.parse(text || '{}') || {} : text || {} } catch { person = {} }
  const b = { ...(shape || {}), ...(person.body || {}) }
  const tall = Number(b.tall) || 1.7
  const s = tall / 1.75
  const J = joints(segments({ ...b, tall }))
  const wear = Array.isArray(person.wear) ? person.wear : []
  const worn = (k) => wear.find((w) => w && w.kind === k)
  const skin = hex(person.skin?.tone, [0.84, 0.6, 0.41])
  const top = worn('top'), bottoms = worn('legs'), shoes = worn('shoes'), gloves = worn('gloves')
  const skull = person.head?.like === 'skull'
  const palette = {
    skin,
    head: skull ? hex(person.head.tone, skin) : skin,
    eye: skull ? hex(person.head.tone3, [1, 0.3, 0.2]) : [0.08, 0.07, 0.07],
    mouth: skull ? hex(person.head.tone2, [0.2, 0.15, 0.2]) : [0.45, 0.25, 0.22],
    hair: skull ? hex(person.head.tone2, [0.2, 0.16, 0.2]) : hex(person.hair?.tone, [0.16, 0.11, 0.08]),
    top: top ? hex(top.tone) : [0.3, 0.36, 0.45],
    trim: top?.trim ? hex(top.trim) : null,
    legs: bottoms ? hex(bottoms.tone) : [0.2, 0.23, 0.3],
    shoes: shoes ? hex(shoes.tone) : [0.1, 0.1, 0.12],
    gloves: gloves ? hex(gloves.tone) : null,
    moss: [0.32, 0.45, 0.22],
  }
  return {
    person, tall, scale: s, J, palette, skull,
    sleeve: top ? top.sleeve || 'short' : 'none',
    body: { legs: Number(b.legs) || 1, arms: Number(b.arms) || 1, torso: Number(b.torso) || 1, wide: Number(b.wide) || 1, neck: Number(b.neck) || 1, head: Number(b.head) || 1, bulk: Number(b.bulk) || 1, hands: Number(b.hands) || 1, feet: Number(b.feet) || 1 },
    hide: new Set(Array.isArray(person.hide) ? person.hide : []),
    over: Array.isArray(person.skin?.over) ? person.skin.over : [],
  }
}

// A person for someone who has none, rolled from a number.
export function rolled(n = 0) {
  const r = (k) => { const x = Math.sin((n + 1) * 12.9898 + k * 78.233) * 43758.5453; return x - Math.floor(x) }
  const tones = ['#f1c7a5', '#d59869', '#a87350', '#7b4a2e', '#5a3420']
  const pick = (a, k) => a[Math.floor(r(k) * a.length)]
  return JSON.stringify({
    skin: { tone: pick(tones, 1) }, hair: { tone: pick(['#1c140f', '#3b2416', '#7a5a33', '#c9a06a', '#222'], 2) },
    wear: [{ kind: 'top', tone: pick(['#2d5c8a', '#8a2d3c', '#3c6e47', '#6b5a2d', '#444c56'], 3), sleeve: r(4) > 0.5 ? 'long' : 'short' }, { kind: 'legs', tone: pick(['#25303d', '#4a3c2c', '#2f2f35'], 5) }, { kind: 'shoes', tone: '#151519' }],
  })
}
