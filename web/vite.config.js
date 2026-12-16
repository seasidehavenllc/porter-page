// The porter's web build. GAME=<folder of a Spawn game> picks the game.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const LIB = path.resolve(here, '../runtime/lib')
const GAME = path.resolve(process.env.GAME || '../game')
const slug = path.basename(GAME).replace(/[^\w.-]/g, '_')
const CACHE = path.resolve(process.env.PORTER_CACHE || path.join(here, '..', '.cache'), slug)

// the game's store files, from `porter assets`: served at ./cdn/ and copied into the build
function store() {
  const serve = (req, res, next) => {
    const u = decodeURIComponent((req.url || '').split('?')[0])
    const i = u.indexOf('/cdn/')
    if (i < 0) return next()
    const f = path.join(CACHE, u.slice(i + 1))
    if (!f.startsWith(CACHE) || !fs.existsSync(f)) return next()
    const types = { '.mp3': 'audio/mpeg', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json', '.ttf': 'font/ttf', '.glb': 'model/gltf-binary' }
    res.setHeader('Content-Type', types[path.extname(f)] || 'application/octet-stream')
    fs.createReadStream(f).pipe(res)
  }
  return {
    name: 'porter-store',
    configureServer(s) { s.middlewares.use(serve) },
    configurePreviewServer(s) { s.middlewares.use(serve) },
    closeBundle() {
      const from = path.join(CACHE, 'cdn')
      if (!fs.existsSync(from)) { console.warn('porter: no store files for this game yet: run `porter assets ' + GAME + '`'); return }
      fs.cpSync(from, path.join(outDir, 'cdn'), { recursive: true })
    },
  }
}

// multiplayer while developing: the room server on the dev and preview servers' own port, at /rooms
function rooms() {
  const attach = async (s) => { if (!s.httpServer) return; const { createRoomServer } = await import('../server/room.js'); createRoomServer({ server: s.httpServer, path: '/rooms' }) }
  return { name: 'porter-rooms', configureServer: attach, configurePreviewServer: attach }
}

function gameFiles(root) {
  const js = [], yml = []
  const visit = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'standalone') continue
      const p = path.join(dir, e.name)
      if (e.isDirectory()) visit(p)
      else if (p.endsWith('.js')) js.push(p)
      else if (dir === root && /\.ya?ml$/.test(e.name) && !/^world(\.config)?\.ya?ml$/.test(e.name)) yml.push(p)
    }
  }
  visit(root)
  return { js, yml }
}

function game() {
  return {
    name: 'porter-game',
    enforce: 'pre',
    resolveId(id) {
      if (id === 'virtual:game') return '\0virtual:game'
      if (id.startsWith('lib/')) {
        const name = id.slice(4)
        for (const f of [path.join(LIB, name + '.js'), path.join(LIB, name, 'index.js')]) if (fs.existsSync(f)) return f
        return '\0missing:' + id
      }
    },
    load(id) {
      if (id.startsWith('\0missing:')) return `export default new Proxy(function(){},{get:()=>()=>{}});console.warn('porter: no library module ${id.slice(9)}')`
      if (id !== '\0virtual:game') return
      const { js, yml } = gameFiles(GAME)
      const rel = (f) => path.relative(GAME, f).replace(/\\/g, '/').replace(/\.js$/, '')
      const cfg = fs.existsSync(path.join(GAME, 'world.config.yaml')) ? fs.readFileSync(path.join(GAME, 'world.config.yaml'), 'utf8') : ''
      const name = cfg.match(/^name:\s*(.+)$/m)?.[1]?.trim() || path.basename(GAME)
      return [
        `export const gameName = ${JSON.stringify(name)}`,
        `export const worldYml = ${JSON.stringify(fs.readFileSync(path.join(GAME, 'world.yml'), 'utf8'))}`,
        `export const ymls = ${JSON.stringify(yml.map((f) => [path.basename(f), fs.readFileSync(f, 'utf8')]))}`,
        `export const modules = [${js.map((f) => `[${JSON.stringify(rel(f))}, () => import(${JSON.stringify(f)})]`).join(',\n')}]`,
      ].join('\n')
    },
  }
}

const outDir = path.resolve(process.env.OUT || path.join(here, '../dist'))
export default {
  root: here,
  base: './',
  plugins: [game(), store(), rooms()],
  define: { __PORTER_ROOMS__: JSON.stringify(process.env.PORTER_ROOMS || '') },
  server: { fs: { allow: [GAME, path.resolve(here, '..')] } },
  build: { outDir, emptyOutDir: true, target: 'es2022', chunkSizeWarningLimit: 4000, minify: process.env.PORTER_NOMINIFY ? false : undefined },
  optimizeDeps: { exclude: ['yaml'] },
}
