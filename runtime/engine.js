// The parts of the engine every platform shares: the globals a game's files call, loading their
// properties and blocks, input onto the player's things, and the step order.
import YAML from 'yaml'
import * as T from './things.js'
import { applyInput } from './input.js'
import { rolled } from './lib/avatar/person.js'
import { initPhysics, stepPhysics, setLand, physicsStats, solidList, moveThing, raycast } from './physics.js'

export function createEngine(platform = {}) {
  const errors = new Map()
  const record = (where, e) => {
    const frame = (e?.stack || '').split('\n').find((l) => /\.js[:?]/.test(l) && !l.includes('/runtime/')) || ''
    const at = frame.match(/([^/\\]+\.js)(?:\?[^:]*)?:(\d+)/)
    const key = `${at ? at[1] + ':' + at[2] : where}  ${String(e?.message || e).slice(0, 160)}`
    errors.set(key, (errors.get(key) || 0) + 1)
    if (errors.get(key) === 1) platform.onError?.(key, e)
  }
  const frameHandlers = []
  const me = platform.me || { name: 'PLAYER', guest: false, builds: false, god: false, id: 1, picture: async () => new Uint8Array(), person: '' }
  if (!me.person) me.person = rolled(me.id || 1)
  const canvas = platform.canvas || { width: 1280, height: 720, safeArea: [0, 0, 1280, 720] }
  const pointer = platform.pointer || { x: 0, y: 0, dx: 0, dy: 0, down: false, buttons: 0, touch: false, wheel: 0 }
  // room.join(name) moves to another room (a custom match, back to 'main'): the platform reloads the
  // game there; without one it only renames the room.
  const room = { name: platform.roomName || 'main', build: 0, maxPlayers: 0, reset: () => T.reset(), join: (name) => (platform.joinRoom ? platform.joinRoom(String(name)) : (room.name = String(name))) }
  const engine = { me, canvas, pointer, room, errors, record, mods: new Map(), tools: [], blocks: 0, input: platform.input }

  // The globals the reference lists, and four names FAULTLINE uses that it doesn't.
  Object.assign(globalThis, {
    having: T.having, changed: T.changed, near: T.near, spawn: T.spawn, destroy: T.destroy, gone: T.gone,
    time: T.time, on: (ev, fn) => { if (ev === 'frame') frameHandlers.push(fn) },
    me, room, canvas, pointer, pointers: platform.pointers || [pointer], detail: 1,
    gpu: platform.gpu || { writeBuffer() {}, mesh: async () => {} }, files: platform.files || { bytes: async () => new Uint8Array(), open: async () => null },
    page: platform.page || { moment() {}, open() {} },
    intersecting: T.intersecting,
    open: platform.open || (() => {}),
    haptic: platform.haptic || (() => {}),
  })
  // mainCamera: this device's camera, a thing with camera that is local or its player's: its at,
  // rotation and camera (the fov) read through, with .thing and the directions it looks along.
  engine.cameraThing = () => {
    let best = null
    for (const t of T.having('camera')) {
      const local = [...(t.__props || [])].some((p) => T.world.defs.get(p)?.local)
      if (local || (me && t.player === me)) return t
      best ||= t
    }
    return best
  }
  let camView = null, camOf = null
  Object.defineProperty(globalThis, 'mainCamera', {
    configurable: true,
    get() {
      const t = engine.cameraThing()
      if (!t) return null
      if (camOf !== t) {
        camOf = t
        const dir = (f) => { const r = t.rotation || [0, 0, 0]; return f(r[0], r[1]) }
        camView = new Proxy(t, {
          get(o, k) {
            switch (k) {
              case 'thing': return t
              case 'fov': return t.camera
              case 'space': return t.at?.space
              case 'forward': return dir((x, y) => [-Math.sin(y) * Math.cos(x), Math.sin(x), -Math.cos(y) * Math.cos(x)])
              case 'right': return dir((x, y) => [Math.cos(y), 0, -Math.sin(y)])
              case 'up': return dir((x, y) => [Math.sin(y) * Math.sin(x), Math.cos(x), Math.cos(y) * Math.sin(x)])
              case 'resolution': return [canvas.width, canvas.height]
              case 'time': return T.time.now % 3600
              case 'detail': return globalThis.detail
              case 'peak': return 1
            }
            return t[k]
          },
        })
      }
      return camView
    },
  })
  globalThis.__porter = { engine, world: T.world, physics: physicsStats, solidList, moveThing, raycast, ...(globalThis.__porter || {}) }

  // modules: [[name, () => import(...)]] in any order. Imported one by one, after the globals.
  engine.load = async (modules, worldYml) => {
    await initPhysics()
    // Math.random: the same on every device. Seeded, so what the files make while loading is the
    // same everywhere and multiplayer need not send it.
    let seed = 0x9e3779b9
    Math.random = () => { seed = (seed + 0x6d2b79f5) | 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
    const world = YAML.parse(worldYml || '') || {}
    engine.tools = (world.tools || []).filter((t) => !t.startsWith('lib/'))
    for (const [name, load] of modules) {
      try {
        const m = await load()
        engine.mods.set(name, m)
        if ('schema' in m) T.defineProperty(name, m)
      } catch (e) { record(name + '.js (load)', e) }
    }
    setLand(engine.mods.get('land/ground'))
    // lib/motion/move is a property with no file of the game's: its shape comes from the library.
    if (!T.world.defs.has('motion/move')) T.defineProperty('motion/move', await import('./lib/motion/move.js'))
    engine.toolSteps = engine.tools.map((n) => [n, engine.mods.get(n)?.step]).filter(([, s]) => typeof s === 'function')
    engine.propSteps = [...engine.mods].filter(([n, m]) => 'schema' in m && typeof m.step === 'function' && !engine.tools.includes(n))
  }

  // Blocks: each key of a .yml is a thing; per: player makes one for this player.
  engine.blocksFrom = (file, text) => {
    const doc = YAML.parse(text) || {}
    for (const [key, props] of Object.entries(doc)) {
      try {
        const { per, ...rest } = props || {}
        const t = T.spawn(rest)
        t.name = key
        t.__block = file.replace(/\.ya?ml$/, '') + ':' + key // the same thing on every device
        if (per === 'player') t.player = me
        engine.blocks++
      } catch (e) { record(`${file}:${key}`, e) }
    }
  }

  engine.step = (dt) => {
    T.time.now += dt * T.time.scale
    platform.beforeStep?.()
    if (engine.input) applyInput(engine.input, me, dt)
    for (const [n, step] of engine.toolSteps) { T.world.site = n; try { step(dt) } catch (e) { record(n + '.js', e) } }
    for (const [n, m] of engine.propSteps) {
      T.world.site = n
      for (const t of T.having(n)) { try { m.step(t, dt) } catch (e) { record(n + '.js', e); break } }
    }
    try { stepPhysics(dt) } catch (e) { record('physics', e) }
    // lib/avatar: whom each person is drawn as: their own person, their player's, or one rolled for them
    for (const t of T.having('avatar')) {
      const a = t.avatar
      if (a && typeof a === 'object' && !a.drawn) a.drawn = a.person || t.player?.person || rolled(t.__id || 0)
    }
    T.settle()
    engine.input?.endStep?.()
    platform.afterStep?.()
  }
  engine.frame = (now, dt) => { for (const fn of frameHandlers) { try { fn(now, dt) } catch (e) { record('on(frame)', e) } } }
  return engine
}
