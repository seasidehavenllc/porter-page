// Runs a Spawn game's own files with no screen and lists every error by file and line: how much of
// a game runs on the porter as it stands.
//   node --import ./runtime/register.js runtime/headless.js <game folder> [seconds]
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import * as T from './things.js'
import { createEngine } from './engine.js'
import { createInputState } from './input.js'

export function gameFiles(root) {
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

export async function boot(root, { seconds = 10, dt = 1 / 60, quiet = false, input = createInputState(), script, onLoaded } = {}) {
  root = path.resolve(root)
  // No screen: canvases that draw nothing.
  if (!globalThis.OffscreenCanvas) globalThis.OffscreenCanvas = class { constructor(w, h) { this.width = w; this.height = h } getContext() { return new Proxy({}, { get: (o, k) => (k in o ? o[k] : () => ({ data: new Uint8ClampedArray(4) })), set: (o, k, v) => ((o[k] = v), true) }) } }
  const engine = createEngine({ input, files: { bytes: async (p) => fs.readFileSync(path.join(root, p)), open: async () => null } })
  const { js, yml } = gameFiles(root)
  const rel = (f) => path.relative(root, f).replace(/\\/g, '/').replace(/\.js$/, '')
  await engine.load(js.map((f) => [rel(f), () => import(pathToFileURL(f).href)]), fs.readFileSync(path.join(root, 'world.yml'), 'utf8'))
  for (const f of yml) engine.blocksFrom(path.basename(f), fs.readFileSync(f, 'utf8'))

  await onLoaded?.(engine)
  const steps = Math.round(seconds / dt)
  const t0 = performance.now()
  for (let i = 0; i < steps; i++) { script?.(i * dt, input, engine); engine.step(dt); engine.frame(i * dt, dt); engine.net?.tick(dt); if (engine.net) { const ahead = i * dt * 1000 - (performance.now() - t0); await new Promise((r) => (ahead > 1 ? setTimeout(r, ahead) : setImmediate(r))) } }
  const ms = performance.now() - t0

  const counts = {}
  for (const [p, s] of T.world.byProp) if (s.size) counts[p] = s.size
  const report = {
    files: js.length, loaded: engine.mods.size, properties: T.world.defs.size, tools: engine.toolSteps.length, propertySteps: engine.propSteps.length,
    blocks: engine.blocks, things: T.world.things.size, simulated: seconds, ms: Math.round(ms),
    errors: [...engine.errors].sort((a, b) => b[1] - a[1]),
    topProps: Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 25),
  }
  if (!quiet) {
    console.log(`Loaded ${report.loaded}/${js.length} files, ${report.properties} properties, ${report.blocks} blocks.`)
    console.log(`Stepped ${report.tools} tools and ${report.propertySteps} property steps for ${seconds}s in ${report.ms} ms. Things now: ${report.things}.`)
    console.log(`Most common properties: ${report.topProps.map(([k, v]) => `${k} ${v}`).join(', ')}`)
    console.log(`Distinct errors: ${report.errors.length}`)
    for (const [k, n] of report.errors.slice(0, 30)) console.log(`  ${String(n).padStart(5)}×  ${k}`)
  }
  return { report, engine }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await boot(process.argv[2], { seconds: Number(process.argv[3] || 10) })
}
