// World bones for a person each frame: the rest skeleton (who.J), turned and moved by lib/motion's
// pose, placed at the thing (feet at the bottom of its size, turned by its rotation.y).
// Out: per bone two vec4s, [x, y, z, 0] and a quaternion [x, y, z, w].
import { PARENT, BONES, BI } from '../../lib/avatar/person.js'
import { poseOf } from '../../lib/motion.js'

const qmul = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
]
const qrot = (q, v) => {
  const tx = 2 * (q[1] * v[2] - q[2] * v[1]), ty = 2 * (q[2] * v[0] - q[0] * v[2]), tz = 2 * (q[0] * v[1] - q[1] * v[0])
  return [v[0] + q[3] * tx + (q[1] * tz - q[2] * ty), v[1] + q[3] * ty + (q[2] * tx - q[0] * tz), v[2] + q[3] * tz + (q[0] * ty - q[1] * tx)]
}
const axis = (x, y, z, a) => { const s = Math.sin(a / 2); return [x * s, y * s, z * s, Math.cos(a / 2)] }
// euler YXZ, as everywhere else
export const qeuler = (x, y, z) => qmul(qmul(axis(0, 1, 0, y), axis(1, 0, 0, x)), axis(0, 0, 1, z))

// The gait: a person whose clips leave the legs alone steps by itself as it moves, in the way it
// goes, and settles when it stops. Its shape was measured off a person walking and running at a
// few speeds (feet on a 1.8 m body, by the phase of a stride, from the left foot furthest ahead):
// [speed m/s, seconds a stride, foot height, foot behind (+z), foot pitch, hips' drop, hips' turn],
// each a short Fourier series a0, (cos k, sin k) for k 1..4.
const STRIDES = [
  [2.0, 0.818, [0.048,-0.0231,-0.0599,-0.0066,0.0291,0.0178,-0.0094,-0.0067,-0.0069], [-0.0073,-0.3811,0.0009,-0.0039,0.0752,0.0091,0.0005,-0.0006,0.0025], [-0.1247,0.3664,0.1638,0.0598,-0.2721,-0.041,-0.0291,-0.0033,-0.022], [-0.022,-0.0001,-0.0002,-0.017,-0.0015,0,-0.0001,-0.0015,0.0037], [0,-0.172,0.0138,-0.0001,-0.0001,-0.0021,-0.0012,-0.0001,-0.0001]],
  [3.5, 0.782, [0.1206,-0.0744,-0.1199,-0.0003,0.034,0.0143,-0.0022,0.0001,-0.0016], [0.1207,-0.4243,-0.0011,-0.0464,-0.0184,-0.0313,0.0019,0.0003,0.0076], [-0.6158,0.7742,0.5061,0.0105,-0.135,0.0837,-0.0721,0.0025,0.0193], [-0.0454,0,0,0.0261,-0.0048,-0.0002,0.0001,0.0012,-0.0024], [-0.0001,0.0411,-0.0317,0,0.0001,0.0019,0.0023,0.0001,-0.0003]],
  [5.4, 0.664, [0.1661,-0.0841,-0.1409,0.0319,0.0251,0.0057,-0.0072,0.0078,0.0031], [0.1219,-0.4238,-0.0092,-0.0531,-0.0889,-0.0265,-0.0067,0.002,-0.0053], [-0.6849,0.8135,0.4946,0.0075,0.025,0.0768,-0.102,0.0549,0.0682], [-0.0322,-0.0002,-0.0001,0.032,-0.0057,0,0,0.0021,-0.0015], [0,0.0476,-0.0205,0.0001,0.0001,-0.0003,0.0032,0.0002,0]],
  [6.8, 0.608, [0.2037,-0.0821,-0.167,0.0464,0.0277,0.0109,-0.0112,0.012,0.009], [0.1044,-0.4517,-0.0006,-0.0606,-0.1036,-0.0264,-0.0029,0.005,-0.0008], [-0.6849,0.8135,0.4946,0.0075,0.025,0.0768,-0.102,0.0549,0.0682], [-0.0269,0,0.0006,0.0291,-0.0026,-0.0016,0.002,0.0008,0.0025], [-0.0001,0.0493,-0.0152,-0.0003,-0.0008,-0.001,0.0023,0.0004,0.0003]]
]
const series = (c, ph) => { let v = c[0]; for (let k = 1; k * 2 < c.length; k++) { const a = 2 * Math.PI * k * ph; v += c[2 * k - 1] * Math.cos(a) + c[2 * k] * Math.sin(a) } return v }
// the stride at a speed: two measured ones mixed, and under the slowest or over the fastest its
// time and reach stretched so a planted foot still goes back as fast as the ground
function stride(v) {
  const S = STRIDES, n = S.length
  if (v <= S[0][0]) { const T = S[0][1] * Math.sqrt(S[0][0] / Math.max(v, 0.3)); return { T, rows: [[S[0], 1]], reach: (v * T) / (S[0][0] * S[0][1]), lift: v / S[0][0] } }
  if (v >= S[n - 1][0]) { const L = S[n - 1], T = L[1] * Math.sqrt(L[0] / v); return { T, rows: [[L, 1]], reach: (v * T) / (L[0] * L[1]), lift: 1 } }
  let i = 0; while (S[i + 1][0] < v) i++
  const u = (v - S[i][0]) / (S[i + 1][0] - S[i][0])
  return { T: S[i][1] * (1 - u) + S[i + 1][1] * u, rows: [[S[i], 1 - u], [S[i + 1], u]], reach: 1, lift: 1 }
}
const at = (st, col, ph) => st.rows.reduce((s, [r, w]) => s + w * series(r[col], ph), 0)
const gaits = new WeakMap()
const LEGS = ['leftUpperLeg', 'rightUpperLeg', 'leftLowerLeg', 'rightLowerLeg']
function gait(t, who, now, yaw, feet, pose, ms = 1) {
  const key = t.__raw || t
  let g = gaits.get(key)
  if (!g) gaits.set(key, (g = { x: feet[0], z: feet[2], at: now, phase: 0, w: 0, f: 0, r: 0, speed: 0 }))
  const dt = Math.min(0.1, Math.max(0, now - g.at)), dx = feet[0] - g.x, dz = feet[2] - g.z
  g.x = feet[0]; g.z = feet[2]; g.at = now
  if (LEGS.some((b) => pose.has(b))) { g.w = 0; return } // a clip poses the legs itself
  let dist = Math.hypot(dx, dz)
  if (dt <= 0 || dist > 2) dist = 0 // a teleport, or no time passed
  const air = !!t.motion?.move?.airborne
  const speed = dt > 0 ? dist / dt : g.speed, k = 1 - Math.exp(-dt * 10)
  g.speed += (speed - g.speed) * k
  g.w += ((air ? 0 : Math.min(1, g.speed / 0.6)) - g.w) * k
  if (dist > 1e-5) { // way of travel in the body's frame: f ahead (-z), r to the right (+x)
    const sy = Math.sin(yaw), cy = Math.cos(yaw)
    const f = (-dx * sy - dz * cy) / dist, r = (dx * cy - dz * sy) / dist
    g.f += (f - g.f) * k; g.r += (r - g.r) * k
  }
  // a body of another height strides as far for its size, in the same time
  const m = ms / 1.8, v = g.speed / m, st = stride(v)
  g.phase = (g.phase + dt * (dist > 0 ? 1 : 0) / st.T) % 1
  const J = who.J
  if (air) { // knees up in the air
    for (const side of ['left', 'right']) {
      put(pose, side + 'UpperLeg', [0.5, 0, 0]); put(pose, side + 'LowerLeg', [-0.8, 0, 0]); put(pose, side + 'Foot', [0.3, 0, 0])
    }
    return
  }
  // standing, the feet sit apart and the knees give a little; running, they come in under the body
  const n = Math.hypot(g.f, g.r) || 1, df = g.f / n, dr = g.r / n, w = g.w
  const rest = J[BI.hips][1] - J[0][1] - ms / 2 // the hips' height off the box's middle, unposed
  const lift = (at(st, 5, g.phase) * w + 0.071) * m - rest, spread = (0.142 - 0.06 * w) * m
  // a body turned at the chest stands to it: its weight over the back foot, the other foot ahead
  const twist = pose.get('chest')?.turn[1] || 0, lean = Math.max(-1, Math.min(1, -twist / 0.23)) * (1 - w)
  const sx = 0.057 * lean * m, sz = -0.016 * Math.abs(lean) * m
  const ahead = (side) => ((side === 'left') === (lean > 0) ? 0.103 : -0.032) * Math.abs(lean) * m
  for (const side of ['left', 'right']) {
    const ul = BI[side + 'UpperLeg'], ll = BI[side + 'LowerLeg'], fb = BI[side + 'Foot']
    const L1 = J[ul][1] - J[ll][1], L2 = J[ll][1] - J[fb][1], H = J[ul][1] - J[fb][1]
    const ph = (g.phase + (side === 'right' ? 0.5 : 0)) % 1
    const back = w ? at(st, 3, ph) * st.reach * w * m : 0, up = w ? Math.max(0, at(st, 2, ph)) * st.lift * w * m : 0
    const fwd = -back * df + ahead(side), out = -back * dr + (side === 'left' ? -spread : spread) - (J[fb][0] - J[0][0]) - sx
    const down = H + lift - up, vert = Math.hypot(down, out), d = Math.min(L1 + L2 - 1e-3, Math.hypot(vert, fwd))
    const arc = Math.atan2(fwd, vert), roll = Math.atan2(out, down)
    const a1 = Math.acos(Math.max(-1, Math.min(1, (L1 * L1 + d * d - L2 * L2) / (2 * L1 * d))))
    const knee = Math.PI - Math.acos(Math.max(-1, Math.min(1, (L1 * L1 + L2 * L2 - d * d) / (2 * L1 * L2))))
    // the foot's own pitch, as measured, toes down as it kicks back
    const pitch = w ? at(st, 4, ph) * w * df : 0
    put(pose, side + 'UpperLeg', [arc + a1, 0, roll])
    put(pose, side + 'LowerLeg', [-knee, 0, 0])
    put(pose, side + 'Foot', [knee - arc - a1 + pitch, 0, -roll])
  }
  // and over the planted foot the hips sway
  const sway = -0.018 * w * m * Math.sin(2 * Math.PI * (g.phase + 0.03))
  const h = pose.get('hips') || { turn: [0, 0, 0], move: [0, 0, 0] }
  pose.set('hips', { turn: [h.turn[0], h.turn[1] + (w ? at(st, 6, g.phase) * w * df : 0), h.turn[2]], move: [h.move[0] + (sway + sx) / ms, h.move[1] + lift / ms, h.move[2] + sz / ms] })
}
const put = (pose, b, turn) => { const e = pose.get(b); pose.set(b, { turn: e ? [e.turn[0] + turn[0], e.turn[1] + turn[1], e.turn[2] + turn[2]] : turn, move: e ? e.move : [0, 0, 0] }) }

export function bonesOf(t, who, now, out, o) {
  const a = t.at, s = t.size
  const feet = [a[1], a[2] - (s ? s[1] / 2 : 0.9), a[3]]
  const yaw = t.rotation ? t.rotation[1] : 0
  const pose = poseOf(t, now)
  // a clip's moves are in the box's measure (1 is its height), as its p.ik targets are
  const ms = s ? s[1] : 1
  gait(t, who, now, yaw, feet, pose, ms)
  const P = [], Q = []
  for (let b = 0; b < BONES.length; b++) {
    const e = pose.get(BONES[b])
    const local = e ? qeuler(e.turn[0], e.turn[1], e.turn[2]) : [0, 0, 0, 1]
    const mv = e ? e.move.map((x) => x * ms) : null
    if (b === 0) {
      Q[0] = qmul(axis(0, 1, 0, yaw), local)
      P[0] = mv ? [feet[0] + qrot(Q[0], mv)[0], feet[1] + mv[1], feet[2] + qrot(Q[0], mv)[2]] : feet
    } else {
      const p = PARENT[b], J = who.J
      const off = [J[b][0] - J[p][0] + (mv ? mv[0] : 0), J[b][1] - J[p][1] + (mv ? mv[1] : 0), J[b][2] - J[p][2] + (mv ? mv[2] : 0)]
      Q[b] = qmul(Q[p], local)
      const r = qrot(Q[p], off)
      P[b] = [P[p][0] + r[0], P[p][1] + r[1], P[p][2] + r[2]]
    }
  }
  ground(who, P, Q, feet[1])
  for (let b = 0; b < BONES.length; b++) out.set([P[b][0], P[b][1], P[b][2], b === 0 ? who.box || 1 : 0, Q[b][0], Q[b][1], Q[b][2], Q[b][3]], o + b * 8)
}

// Feet stay on the ground: a pose that would push a foot under the floor (a crouch held lower than
// its legs reach) bends that leg more instead, the knee keeping its way, the foot its turn.
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const len = (a) => Math.hypot(a[0], a[1], a[2])
const unit = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l] }
function fromTo(a, b) { // the shortest turn taking way a to way b
  a = unit(a); b = unit(b)
  const c = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], w = 1 + dot(a, b)
  if (w < 1e-6) return [1, 0, 0, 0]
  const l = Math.hypot(c[0], c[1], c[2], w); return [c[0] / l, c[1] / l, c[2] / l, w / l]
}
const UNDER = new Map() // a foot's bone: it and the bones that hang from it
function below(fb) {
  let u = UNDER.get(fb)
  if (!u) { u = [fb]; for (let b = fb + 1; b < BONES.length; b++) if (u.includes(PARENT[b])) u.push(b); UNDER.set(fb, u) }
  return u
}
function ground(who, P, Q, floor) {
  const J = who.J
  for (const side of ['left', 'right']) {
    const ul = BI[side + 'UpperLeg'], ll = BI[side + 'LowerLeg'], fb = BI[side + 'Foot']
    const least = floor + J[fb][1] - J[0][1], F = P[fb]
    if (F[1] >= least - 0.005) continue
    const H = P[ul], K = P[ll]
    if (H[1] - least < 0.3) continue // a body lying down, not a leg standing
    const T = [F[0], least, F[2]], L1 = len(sub(K, H)), L2 = len(sub(F, K))
    const toT = sub(T, H), d = Math.min(L1 + L2 - 1e-4, len(toT)), way = unit(toT)
    const kh = sub(K, H), along = dot(kh, way)
    let n = [kh[0] - way[0] * along, kh[1] - way[1] * along, kh[2] - way[2] * along]
    if (len(n) < 1e-5) continue
    n = unit(n)
    const a = Math.acos(Math.max(-1, Math.min(1, (L1 * L1 + d * d - L2 * L2) / (2 * L1 * d))))
    const K2 = [H[0] + (way[0] * Math.cos(a) + n[0] * Math.sin(a)) * L1, H[1] + (way[1] * Math.cos(a) + n[1] * Math.sin(a)) * L1, H[2] + (way[2] * Math.cos(a) + n[2] * Math.sin(a)) * L1]
    const T2 = [H[0] + way[0] * d, H[1] + way[1] * d, H[2] + way[2] * d]
    const r1 = fromTo(kh, sub(K2, H))
    Q[ul] = qmul(r1, Q[ul])
    const shin = qrot(r1, sub(F, K)), r2 = fromTo(shin, sub(T2, K2))
    Q[ll] = qmul(qmul(r2, r1), Q[ll])
    P[ll] = K2
    const dx = T2[0] - F[0], dy = T2[1] - F[1], dz = T2[2] - F[2]
    for (const b of below(fb)) P[b] = [P[b][0] + dx, P[b][1] + dy, P[b][2] + dz]
  }
}
export const BONE_FLOATS = BONES.length * 8
