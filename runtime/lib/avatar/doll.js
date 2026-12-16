// lib/avatar/doll, the porter's own: a person as voxel parts. doll(who, make, cube) gives each part
// as a grid G: { part: { name, half, bone, o }, n: [w, h, d], tone, ix, center, set, palette }.
// tone holds an index into G.palette, or -1 for empty. toned(G) turns a grid into cubes.
import { BI } from './person.js'

function grid(part, n, cube, palette) {
  const [w, h, d] = n
  const tone = new Int16Array(w * h * d).fill(-1)
  const G = {
    part, n, cube, palette, tone,
    ix: (i, j, k) => i + w * (j + h * k),
    center: (i, j, k) => [(i - (w - 1) / 2) * cube, (j + 0.5) * cube, (k - (d - 1) / 2) * cube],
    set(i, j, k, v) {
      if (i < 0 || j < 0 || k < 0 || i >= w || j >= h || k >= d) return
      if (v == null) { tone[G.ix(i, j, k)] = -1; return }
      let p = palette.indexOf(v)
      if (p < 0) { palette.push(v); p = palette.length - 1 }
      tone[G.ix(i, j, k)] = p
    },
    get: (i, j, k) => (i < 0 || j < 0 || k < 0 || i >= w || j >= h || k >= d ? -1 : tone[G.ix(i, j, k)]),
  }
  return G
}

// The parts: name, bone, the box below or above its joint (meters), and how each voxel is colored.
export function* doll(who, make, cube = 0.04) {
  const { J, palette: P, body, scale: s } = who
  const C = (m) => Math.max(1, Math.round(m / cube))
  const parts = []
  const box = (name, half, bone, size, from, paint, tilt = 0) => parts.push({ name, half, bone, size, from, paint, tilt })
  const wide = body.wide, bulk = body.bulk
  const hipY = J[BI.hips][1], spineY = J[BI.spine][1], chestY = J[BI.chest][1], neckY = J[BI.neck][1], headY = J[BI.head][1]
  const trunkW = 0.34 * wide * s, trunkD = 0.2 * bulk * s
  const top = P.top, sleeveLong = who.sleeve === 'long'
  // trunk: hips, belly (spine), chest, each from its own joint upward
  box('hips', 'hips', BI.hips, [trunkW * 0.95, spineY - hipY + 0.06 * s, trunkD * 0.95], [0, -0.06 * s, 0], () => P.legs)
  box('trunk', 'belly', BI.spine, [trunkW * 0.92, chestY - spineY, trunkD], [0, 0, 0], (u, v) => (P.trim && v < 0.15 ? P.trim : top))
  box('trunk', 'chest', BI.chest, [trunkW, neckY - chestY + 0.02 * s, trunkD * 1.05], [0, 0, 0], () => top)
  box('neck', 'neck', BI.neck, [0.09 * s * body.neck, headY - neckY, 0.09 * s], [0, 0, 0], () => P.skin)
  const hw = 0.22 * s * body.head, hh = 0.25 * s * body.head, hd = 0.24 * s * body.head
  box('head', 'head', BI.head, [hw, hh, hd], [0, 0, 0], (u, v, w, face) => {
    if (face && v > 0.45 && v < 0.62 && (Math.abs(u - 0.28) < 0.1 || Math.abs(u - 0.72) < 0.1)) return P.eye
    if (face && v > 0.2 && v < 0.3 && u > 0.35 && u < 0.65) return P.mouth
    if (!who.skull && (v > 0.8 || (w > 0.7 && v > 0.3))) return P.hair
    return P.head
  })
  for (const side of ['left', 'right']) {
    const sg = side === 'left' ? -1 : 1
    const arm = 0.09 * s * bulk, leg = 0.13 * s * bulk
    const ua = BI[side + 'UpperArm'], la = BI[side + 'LowerArm'], ha = BI[side + 'Hand']
    // arms are drawn hanging from their joint, then tilted out to the rest pose's 45 degrees
    const len = (a, b) => Math.hypot(J[a][0] - J[b][0], J[a][1] - J[b][1])
    const tilt = (sg * Math.PI) / 4, up = len(ua, la), lo = len(la, ha)
    box(side + 'UpperArm', null, ua, [arm, up + 0.04 * s, arm], [0, -up - 0.02 * s, 0], () => (who.sleeve === 'none' ? P.skin : top), tilt)
    box(side + 'LowerArm', null, la, [arm * 0.9, lo, arm * 0.9], [0, -lo, 0], (u, v) => (sleeveLong ? (P.trim && v < 0.12 ? P.trim : top) : P.skin), tilt)
    box(side + 'Hand', null, ha, [0.08 * s * body.hands, 0.1 * s * body.hands, 0.05 * s * body.hands], [0, -0.1 * s * body.hands, 0], () => P.gloves || P.skin, tilt)
    const ul = BI[side + 'UpperLeg'], ll = BI[side + 'LowerLeg'], f = BI[side + 'Foot']
    box(side + 'UpperLeg', null, ul, [leg, J[ul][1] - J[ll][1] + 0.03 * s, leg * 1.05], [0, -(J[ul][1] - J[ll][1]), 0], () => P.legs)
    box(side + 'LowerLeg', null, ll, [leg * 0.85, J[ll][1] - J[f][1], leg * 0.9], [0, -(J[ll][1] - J[f][1]), 0], () => P.legs)
    box(side + 'Foot', null, f, [0.1 * s * body.feet, 0.08 * s, 0.24 * s * body.feet], [0, -J[f][1], -0.05 * s], () => P.shoes)
    void sg
  }
  const moss = who.over.find((o) => o.kind === 'moss')
  for (const p of parts) {
    if (who.hide.has(p.half) || who.hide.has(p.name) || who.hide.has(Object.keys(BI)[p.bone])) continue
    // a hidden forearm takes its hand along, and a hidden head its neck
    if (/Hand$/.test(p.name) && who.hide.has(p.name.replace('Hand', 'LowerArm'))) continue
    if (p.name === 'neck' && who.hide.has('head')) continue
    const n = p.size.map(C)
    const palette = []
    const G = grid({ name: p.name, half: p.half, bone: p.bone, j: J[p.bone], from: p.from, tilt: p.tilt, o: [J[p.bone][0] + p.from[0], J[p.bone][1] + p.from[1], J[p.bone][2] + p.from[2]] }, n, cube, palette)
    for (let k = 0; k < n[2]; k++) for (let j = 0; j < n[1]; j++) for (let i = 0; i < n[0]; i++) {
      const u = (i + 0.5) / n[0], v = (j + 0.5) / n[1], w = (k + 0.5) / n[2]
      let c = p.paint(u, v, w, k === 0)
      if (moss && /Arm/.test(p.name) && hash3(i, j, k + p.bone * 31) < (moss.much ?? 0.3) * 0.5) c = who.palette.moss
      G.set(i, j, k, c)
    }
    if (make?.parts) make.parts.push(G)
    yield G
  }
}
const hash3 = (a, b, c) => { const x = Math.sin(a * 127.1 + b * 311.7 + c * 74.7) * 43758.5453; return x - Math.floor(x) }

// cubes of a grid in the person's space, each with the faces that show
export function toned(G) {
  const out = []
  const [w, h, d] = G.n
  for (let k = 0; k < d; k++) for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const t = G.get(i, j, k)
    if (t < 0) continue
    let faces = 0
    if (G.get(i + 1, j, k) < 0) faces |= 1
    if (G.get(i - 1, j, k) < 0) faces |= 2
    if (G.get(i, j + 1, k) < 0) faces |= 4
    if (G.get(i, j - 1, k) < 0) faces |= 8
    if (G.get(i, j, k + 1) < 0) faces |= 16
    if (G.get(i, j, k - 1) < 0) faces |= 32
    if (!faces) continue
    const c = G.center(i, j, k), a = G.part.tilt || 0
    let p = [c[0] + G.part.o[0], c[1] + G.part.o[1], c[2] + G.part.o[2]]
    if (a) { // turned about z at the joint
      const J = G.part.j, x = c[0] + G.part.from[0], y = c[1] + G.part.from[1], co = Math.cos(a), si = Math.sin(a)
      p = [J[0] + x * co - y * si, J[1] + x * si + y * co, J[2] + c[2] + G.part.from[2]]
    }
    out.push({ p, color: G.palette[t], bone: G.part.bone, kind: G.part.name === 'head' ? 1 : 0, faces, size: G.cube, tilt: a })
  }
  return out
}
