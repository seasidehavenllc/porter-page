// Store surfaces ("cdn/texture-....png.pbr.json") as three texture arrays, one layer a surface:
// color (sRGB), normal, and roughness/metalness/height packed in r, g, b. Mipmapped on the CPU.
export const SIZE = 512

async function bitmap(url) {
  const r = await fetch(url)
  if (!r.ok) throw new Error(r.status + ' ' + url)
  return createImageBitmap(await r.blob(), { resizeWidth: SIZE, resizeHeight: SIZE, resizeQuality: 'high', colorSpaceConversion: 'none' })
}
function pixels(img) {
  const c = new OffscreenCanvas(SIZE, SIZE), g = c.getContext('2d', { willReadFrequently: true })
  g.drawImage(img, 0, 0, SIZE, SIZE)
  return g.getImageData(0, 0, SIZE, SIZE).data
}
const levels = Math.log2(SIZE) + 1

function upload(device, tex, layer, data) {
  // box-filtered mip chain
  let w = SIZE, cur = data
  for (let l = 0; l < levels; l++) {
    device.queue.writeTexture({ texture: tex, mipLevel: l, origin: [0, 0, layer] }, cur, { bytesPerRow: w * 4, rowsPerImage: w }, [w, w, 1])
    if (w === 1) break
    const n = w >> 1, next = new Uint8ClampedArray(n * n * 4)
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) for (let k = 0; k < 4; k++) {
      const i = ((y * 2) * w + x * 2) * 4 + k
      next[(y * n + x) * 4 + k] = (cur[i] + cur[i + 4] + cur[i + w * 4] + cur[i + w * 4 + 4] + 2) >> 2
    }
    cur = next; w = n
  }
}

export function emptySurfaces(device, count) {
  const make = (format) => device.createTexture({ size: [1, 1, Math.max(1, count)], format, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST, dimension: '2d' })
  const color = make('rgba8unorm-srgb'), normal = make('rgba8unorm'), orm = make('rgba8unorm')
  for (let i = 0; i < Math.max(1, count); i++) {
    device.queue.writeTexture({ texture: color, origin: [0, 0, i] }, new Uint8Array([110, 112, 118, 255]), { bytesPerRow: 4 }, [1, 1, 1])
    device.queue.writeTexture({ texture: normal, origin: [0, 0, i] }, new Uint8Array([128, 128, 255, 255]), { bytesPerRow: 4 }, [1, 1, 1])
    device.queue.writeTexture({ texture: orm, origin: [0, 0, i] }, new Uint8Array([217, 0, 128, 255]), { bytesPerRow: 4 }, [1, 1, 1])
  }
  return { color, normal, orm, loaded: 0 }
}

// paths: [name, "cdn/....pbr.json" | picture] in layer order
export async function loadSurfaces(device, paths, onError = () => {}) {
  const n = Math.max(1, paths.length)
  const make = (format) => device.createTexture({ size: [SIZE, SIZE, n], mipLevelCount: levels, format, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST, dimension: '2d' })
  const color = make('rgba8unorm-srgb'), normal = make('rgba8unorm'), orm = make('rgba8unorm')
  let loaded = 0
  await Promise.all(paths.map(async ([name, path], layer) => {
    const flat = (r, g, b) => { const d = new Uint8ClampedArray(SIZE * SIZE * 4); for (let i = 0; i < d.length; i += 4) { d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = 255 } return d }
    let c = flat(110, 112, 118), nm = flat(128, 128, 255), o = flat(217, 0, 128)
    try {
      if (/\.json$/.test(path)) {
        const j = await (await fetch(path)).json()
        const base = path.slice(0, path.lastIndexOf('/') + 1)
        const at = (u) => (/^https?:|^\//.test(u) ? u : base + u)
        const m = j.maps || {}
        const [bc, nn, rr, mm, hh] = await Promise.all(['basecolor', 'normal', 'roughness', 'metalness', 'height'].map((k) => (m[k] ? bitmap(at(m[k])).then(pixels).catch(() => null) : null)))
        if (bc) c = bc
        if (nn) nm = nn
        for (let i = 0; i < o.length; i += 4) { o[i] = rr ? rr[i] : 217; o[i + 1] = mm ? mm[i] : 0; o[i + 2] = hh ? hh[i] : 128 }
      } else c = pixels(await bitmap(path))
      loaded++
    } catch (e) { onError(`surface ${name}: ${e.message}`) }
    upload(device, color, layer, c); upload(device, normal, layer, nm); upload(device, orm, layer, o)
  }))
  return { color, normal, orm, loaded }
}
