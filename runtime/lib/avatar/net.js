// lib/avatar/net, the porter's own: drawn(m, who, options) writes a person's cubes into a mesh,
// each vertex in its bone's frame, with the bone and part in its `what` attribute.
import { form as defaultForm } from './voxel.js'

const FACES = [ // bit, normal, four corners (unit cube, -.5..5)
  [1, [1, 0, 0], [[1, -1, -1], [1, 1, -1], [1, 1, 1], [1, -1, 1]]],
  [2, [-1, 0, 0], [[-1, -1, 1], [-1, 1, 1], [-1, 1, -1], [-1, -1, -1]]],
  [4, [0, 1, 0], [[-1, 1, -1], [-1, 1, 1], [1, 1, 1], [1, 1, -1]]],
  [8, [0, -1, 0], [[-1, -1, 1], [-1, -1, -1], [1, -1, -1], [1, -1, 1]]],
  [16, [0, 0, 1], [[1, -1, 1], [1, 1, 1], [-1, 1, 1], [-1, -1, 1]]],
  [32, [0, 0, -1], [[-1, -1, -1], [-1, 1, -1], [1, 1, -1], [1, -1, -1]]],
]

export function drawn(m, who, opts = {}, _lod) {
  if (!m || typeof m.vertex !== 'function' || !who?.J) return false
  const cubes = []
  const make = { cubes: (list) => { for (const c of list || []) cubes.push(c) }, parts: [] }
  ;(opts.form || defaultForm)(who, make)
  for (const c of cubes) {
    const j = who.J[c.bone] || [0, 0, 0], h = (c.size || 0.04) / 2
    const col = c.color || [1, 0, 1]
    const co = Math.cos(c.tilt || 0), si = Math.sin(c.tilt || 0), r = (x, y) => [x * co - y * si, x * si + y * co]
    for (const [bit, n0, q] of FACES) {
      if (c.faces !== undefined && !(c.faces & bit)) continue
      const nr = r(n0[0], n0[1]), n = [nr[0], nr[1], n0[2]]
      const v = q.map(([x, y, z]) => { const [rx, ry] = r(x * h, y * h); return [c.p[0] - j[0] + rx, c.p[1] - j[1] + ry, c.p[2] - j[2] + z * h] })
      for (const i of [0, 1, 2, 0, 2, 3]) m.vertex(v[i][0], v[i][1], v[i][2], n[0], n[1], n[2], col[0], col[1], col[2], 1, c.bone, c.kind || 0, 0, 0)
    }
  }
  m.who = who
  return true
}
