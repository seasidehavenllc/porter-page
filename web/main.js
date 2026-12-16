// The porter's browser runtime: a Spawn game's files, unchanged, on the porter's engine.
import { modules, worldYml, ymls, gameName } from 'virtual:game'
import { createEngine } from '../runtime/engine.js'
import { createInputState, } from '../runtime/input.js'
import { createBoxes } from '../runtime/web/boxes.js'
import { attachInput } from '../runtime/web/platform.js'
import { having, spawn, time } from '../runtime/things.js'
import { createRenderer } from '../runtime/web/render/renderer.js'
import { connectRoom } from '../runtime/net.js'
import { bonesOf } from '../runtime/web/render/bones.js'
import { poseOf, clipsOf } from '../runtime/lib/motion.js'
import { rigOf, BI } from '../runtime/lib/avatar/person.js'

document.title = gameName
const canvasEl = document.getElementById('view')
const pointer = { x: 0, y: 0, dx: 0, dy: 0, down: false, buttons: 0, touch: false, wheel: 0 }
const pointers = [pointer] // every finger on the glass, or the mouse
const canvas = { width: innerWidth, height: innerHeight, safeArea: [0, 0, innerWidth, innerHeight] }
const input = createInputState()
const boxes = createBoxes(document.getElementById('boxes'))
const status = document.getElementById('status')
const engine = createEngine({
  input, pointer, pointers, canvas,
  beforeStep: () => boxes.beforeStep(),
  afterStep: () => platform.afterStep(),
  onError: (key) => console.warn('porter:', key),
  files: { bytes: async (p) => new Uint8Array(await (await fetch(p)).arrayBuffer()), open: async () => null },
  // room.join: reload the game in the other room ('main' is the public one)
  roomName: new URLSearchParams(location.search).get('room') || 'main',
  joinRoom: (name) => {
    const u = new URL(location.href)
    if (name === 'main' || name === 'dev') u.searchParams.delete('room'); else u.searchParams.set('room', name)
    location.replace(u)
  },
})
const platform = attachInput(input, canvasEl, pointer, canvas, pointers)

status.textContent = `Loading ${modules.length} files…`
await engine.load(modules, worldYml)
for (const [file, text] of ymls) engine.blocksFrom(file, text)
status.textContent = ''

// Multiplayer: ?room=<name> joins a room (on ?server=, the build's PORTER_ROOMS, or this page's
// own host at /rooms when it is served from one). A build made with PORTER_ROOMS joins 'public'
// unless ?solo. Without a server (the store apps when no PORTER_ROOMS) the room is local: the game
// still sees its name, so a custom match plays solo with bots.
const q = new URLSearchParams(location.search)
const baked = typeof __PORTER_ROOMS__ === 'string' ? __PORTER_ROOMS__ : ''
const native = !!globalThis.Capacitor?.isNativePlatform?.() || location.protocol === 'file:'
const roomName = q.has('solo') ? null : q.get('room') || (baked ? 'public' : null)
const server = q.get('server') || baked || (native ? '' : `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/rooms`)
if (roomName && server) {
  let key = localStorage.getItem('porter.id')
  if (!key) localStorage.setItem('porter.id', (key = crypto.randomUUID()))
  engine.me.name = q.get('name') || localStorage.getItem('porter.name') || engine.me.name
  let hide = 0
  engine.net = connectRoom(engine, { url: server, room: roomName, id: key, onStatus: (s) => { status.textContent = s; clearTimeout(hide); hide = setTimeout(() => (status.textContent = ''), 4000) } })
}
// When the 3D view cannot start or breaks, say why on screen: on a phone there is no console to read.
const shown = new Set()
function renderProblem(m) {
  console.warn('porter render:', m)
  if (shown.size >= 4 || shown.has(m)) return
  shown.add(m)
  let el = document.getElementById('render-problem')
  if (!el) {
    el = document.createElement('div'); el.id = 'render-problem'
    el.style.cssText = 'position:fixed;left:8px;right:8px;top:40%;z-index:9;color:#ffb4a8;background:#0b0f14cc;font:12px/1.4 monospace;padding:8px;white-space:pre-wrap;pointer-events:none'
    document.body.append(el)
  }
  el.textContent += (el.textContent ? '\n' : `3D view problem (secure ${globalThis.isSecureContext}, gpu ${!!navigator.gpu}, ${location.protocol}):\n`) + m
}
let renderer = null
try { renderer = await createRenderer(canvasEl, { mods: engine.mods, onError: renderProblem }) } catch (e) { renderProblem('could not start: ' + e.message) }

// Fixed 60 steps a second; boxes and input every frame.
const DT = 1 / 60
let last = performance.now(), acc = 0
function frame(now) {
  requestAnimationFrame(frame)
  const frameDt = Math.min(Math.max((now - last) / 1000, 0), 0.1) // the real time this picture covers
  acc = Math.min(acc + (now - last) / 1000, 0.25)
  last = now
  platform.poll()
  // Lock the mouse while the game is aiming with it.
  let aim = false
  for (const [name, def] of engine.mods) if (def.schema && typeof def.schema === 'object' && Object.values(def.schema).includes('aim')) for (const t of having(name)) for (const [f, type] of Object.entries(def.schema)) if (type === 'aim' && t[name][f]?.locked) aim = true
  input.wantLock = aim
  if (!aim && document.pointerLockElement) document.exitPointerLock()
  while (acc >= DT) { engine.step(DT); engine.net?.tick(DT); acc -= DT }
  engine.frame(now / 1000, frameDt) // games move the camera (and some, their player) by the picture's own time
  try { renderer?.frame(engine.me) } catch (e) { renderProblem('stopped: ' + e.message); renderer = null }
  boxes.draw()
  stickRing()
  platform.endFrame()
}
// The stick's ring on a phone's glass, for a game with input/control: the game says where it rests
// (x, y, radius: parts of the glass's short edge, y up from the bottom; x below 0 hides it), the
// porter keeps where the walking thumb landed and where it is now, and draws a ring and a knob.
const ringEl = document.createElement('div'), knobEl = document.createElement('div')
ringEl.style.cssText = 'position:fixed;display:none;pointer-events:none;z-index:1;border-radius:50%;box-sizing:border-box;border:3px solid rgba(214,251,68,.85);background:rgba(4,12,22,.35);box-shadow:0 0 0 2px rgba(2,8,16,.8)'
knobEl.style.cssText = 'position:absolute;left:50%;top:50%;width:45%;height:45%;border-radius:50%;background:rgba(171,240,14,.7);box-shadow:0 0 0 2px rgba(2,8,16,.85);transform:translate(-50%,-50%)'
ringEl.append(knobEl); document.body.append(ringEl)
function stickRing() {
  if (!engine.mods.has('input/control') || !pointer.touch) return
  let t = having('input/control').next().value
  if (!t) t = spawn({ 'input/control': { x: -1 } })
  const k = t['input/control'], st = input.stick
  input.ring = k.x >= 0 && k.radius > 0 ? { x: k.x, y: k.y, r: k.radius } : null
  k.dx = st?.dx || 0; k.dy = st?.dy || 0; k.tx = st?.tx || 0; k.ty = st?.ty || 0; k.by = st ? 1 : 0
  if (!input.ring) { ringEl.style.display = 'none'; return }
  const s = Math.min(innerWidth, innerHeight), r = k.radius * s
  const cx = (k.x + k.dx) * s, cy = innerHeight - (k.y + k.dy) * s
  let kx = k.tx * s, ky = -k.ty * s; const n = Math.hypot(kx, ky); if (n > r) { kx *= r / n; ky *= r / n }
  Object.assign(ringEl.style, { display: 'block', left: cx - r + 'px', top: cy - r + 'px', width: 2 * r + 'px', height: 2 * r + 'px', opacity: String(Math.max(0.3, k.alpha || 0)) })
  knobEl.style.transform = `translate(calc(-50% + ${kx}px), calc(-50% + ${ky}px))`
}
requestAnimationFrame(frame)
window.__porter = { ...(window.__porter || {}), engine, boxes, having, bonesOf, rigOf, BI, time, spawn, poseOf, clipsOf, get renderer() { return renderer } }
