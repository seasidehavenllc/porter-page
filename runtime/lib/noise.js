// lib/noise: smooth 2D value noise, -1..1.
function h(x, y) { let n = Math.imul(x, 374761393) + Math.imul(y, 668265263); n = Math.imul(n ^ (n >>> 13), 1274126177); return ((n ^ (n >>> 16)) >>> 0) / 4294967295 }
const s = (t) => t * t * (3 - 2 * t)
export function noise2(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y), fx = s(x - xi), fy = s(y - yi)
  const a = h(xi, yi), b = h(xi + 1, yi), c = h(xi, yi + 1), d = h(xi + 1, yi + 1)
  return (a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy) * 2 - 1
}
