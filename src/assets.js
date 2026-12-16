// porter assets <game>: a game's store files (the "cdn/..." names its code writes) downloaded once
// into the porter's cache, so a port carries them and runs with no connection to Spawn.
// Surfaces (.pbr.json) bring their maps; the copy names them by local paths.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const STORE = process.env.PORTER_STORE || 'https://spawn.co/'
const NAME = /cdn\/[A-Za-z0-9][A-Za-z0-9._\-]*\.(?:mp3|ogg|wav|png|jpg|jpeg|webp|gif|glb|gltf|ttf|otf|woff2?|json|zip|mp4|webm)/g

export function cachePath(gameDir) {
  const slug = path.basename(path.resolve(gameDir)).replace(/[^\w.-]/g, '_')
  return path.resolve(process.env.PORTER_CACHE || path.join(path.dirname(new URL(import.meta.url).pathname), '..', '.cache'), slug)
}

// every store name written in the game's code and yml
export function storeNames(gameDir) {
  const names = new Set()
  const visit = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'standalone') continue
      const p = path.join(dir, e.name)
      if (e.isDirectory()) visit(p)
      else if (/\.(js|ya?ml|json|css|html)$/.test(e.name)) for (const m of fs.readFileSync(p, 'utf8').match(NAME) || []) names.add(m)
    }
  }
  visit(gameDir)
  return [...names].sort()
}

async function get(url, tries = 3) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { redirect: 'follow' })
      if (!r.ok) throw new Error(`${r.status} ${url}`)
      return new Uint8Array(await r.arrayBuffer())
    } catch (e) {
      if (i + 1 >= tries) throw e
      await new Promise((res) => setTimeout(res, 500 * 2 ** i))
    }
  }
}

export async function fetchAssets(gameDir, { log = console.log, concurrency = 8 } = {}) {
  const root = cachePath(gameDir)
  const out = path.join(root, 'cdn')
  fs.mkdirSync(path.join(out, 'maps'), { recursive: true })
  const names = storeNames(gameDir)
  let done = 0, got = 0, failed = []
  const queue = [...names]
  const work = async () => {
    while (queue.length) {
      const name = queue.shift()
      const file = path.join(root, name)
      try {
        if (!fs.existsSync(file)) {
          const bytes = await get(STORE + name)
          if (name.endsWith('.pbr.json')) {
            // fetch the surface's maps, name them by content
            const j = JSON.parse(new TextDecoder().decode(bytes))
            for (const [k, u] of Object.entries(j.maps || {})) {
              if (typeof u !== 'string' || !/^https?:/.test(u)) continue
              const ext = path.extname(new URL(u).pathname) || '.png'
              const local = 'maps/' + crypto.createHash('sha1').update(u).digest('hex').slice(0, 20) + ext
              if (!fs.existsSync(path.join(out, local))) fs.writeFileSync(path.join(out, local), await get(u))
              j.maps[k] = local
            }
            fs.writeFileSync(file, JSON.stringify(j, null, 1))
          } else fs.writeFileSync(file, bytes)
          got++
        }
      } catch (e) { failed.push([name, e.message]) }
      if (++done % 25 === 0) log(`  ${done}/${names.length}`)
    }
  }
  await Promise.all(Array.from({ length: concurrency }, work))
  fs.writeFileSync(path.join(root, 'assets.json'), JSON.stringify({ names, failed: failed.map(([n]) => n), at: new Date().toISOString() }, null, 1))
  return { root, names: names.length, downloaded: got, failed }
}
