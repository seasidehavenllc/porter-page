// lib/sound, the porter's own. sound(name, where, how) plays a store sound ("cdn/...") or a file of
// the game: where is a thing (followed as it moves), [space, x, y, z], or none (in no place);
// how is { gain, rate, loop, group }. It answers a handle: .gain .rate .playing .stop(seconds).
// In a browser it plays through WebAudio, heard from mainCamera; headless it is only recorded.
export const played = []
const AC = typeof AudioContext !== 'undefined' ? AudioContext : typeof webkitAudioContext !== 'undefined' ? globalThis.webkitAudioContext : null
let ctx = null, master = null
const groups = new Map() // name -> GainNode
const buffers = new Map() // name -> Promise<AudioBuffer>
const live = new Set()

function audio() {
  if (ctx || !AC) return ctx
  ctx = new AC()
  master = ctx.createGain()
  master.connect(ctx.destination)
  // browsers start audio only after a gesture
  const wake = () => { if (ctx.state !== 'running') ctx.resume() }
  for (const ev of ['pointerdown', 'keydown', 'touchend']) addEventListener(ev, wake, { capture: true })
  return ctx
}
function group(name = 'sfx') {
  let g = groups.get(name)
  if (!g) { g = ctx.createGain(); g.connect(master); groups.set(name, g) }
  return g
}
// volumes a settings screen can set: porterVolume('music', .5)
export function volume(name, v) { if (!audio()) return; (name === 'master' ? master : group(name)).gain.value = v }
globalThis.porterVolume = volume

function load(name) {
  let p = buffers.get(name)
  if (!p) {
    p = fetch(String(name)).then((r) => { if (!r.ok) throw new Error(r.status + ' ' + name); return r.arrayBuffer() }).then((b) => ctx.decodeAudioData(b))
    p.catch(() => {})
    buffers.set(name, p)
  }
  return p
}

function placeOf(where) {
  if (!where) return null
  if (Array.isArray(where)) return where
  const a = where.at
  return a ? [a[0], a[1], a[2], a[3]] : null
}

export function sound(name, where, how = {}) {
  const h = {
    name, where, loop: !!how.loop, group: how.group || 'sfx', _gain: how.gain ?? 1, _rate: how.rate ?? 1, playing: true,
    get gain() { return this._gain }, set gain(v) { this._gain = v; if (this.g) this.g.gain.setTargetAtTime(v, ctx.currentTime, 0.02) },
    get rate() { return this._rate }, set rate(v) { this._rate = v; if (this.src) this.src.playbackRate.setTargetAtTime(v, ctx.currentTime, 0.02) },
    stop(seconds = 0) {
      if (!this.playing) return
      this.playing = false
      live.delete(this)
      if (!this.src) { this.cancelled = true; return }
      const t = ctx.currentTime
      this.g.gain.cancelScheduledValues(t); this.g.gain.setValueAtTime(this.g.gain.value, t); this.g.gain.linearRampToValueAtTime(0, t + Math.max(0.005, seconds))
      try { this.src.stop(t + Math.max(0.005, seconds) + 0.01) } catch {}
    },
  }
  played.push(h)
  if (played.length > 64) played.shift()
  globalThis.__porter?.onSound?.(h)
  if (!audio()) return h
  live.add(h)
  load(name).then((buf) => {
    if (h.cancelled || !h.playing) return
    const src = ctx.createBufferSource()
    src.buffer = buf; src.loop = h.loop; src.playbackRate.value = h._rate
    const g = ctx.createGain(); g.gain.value = h._gain
    let tail = g
    if (where) { h.pan = ctx.createPanner(); h.pan.panningModel = 'equalpower'; h.pan.distanceModel = 'inverse'; h.pan.refDistance = 2; h.pan.maxDistance = 200; h.pan.rolloffFactor = 1; g.connect(h.pan); tail = h.pan }
    tail.connect(group(h.group))
    src.connect(g)
    h.src = src; h.g = g
    place(h)
    src.onended = () => { if (!h.loop) { h.playing = false; live.delete(h) } }
    src.start()
  }, () => { h.playing = false; live.delete(h) })
  return h
}

let space = 0
function place(h) {
  if (!h.pan) return
  const p = placeOf(h.where)
  if (!p) return
  const far = p[0] !== space // another place: not heard
  h.pan.positionX.value = p[1]; h.pan.positionY.value = p[2]; h.pan.positionZ.value = p[3]
  if (h.g) h.g.gain.value = far ? 0 : h._gain
}

// each frame: the listener at the camera; sounds on things follow them
function frame() {
  if (!ctx) return
  const cam = globalThis.mainCamera
  if (cam?.at) {
    const L = ctx.listener, a = cam.at, f = cam.forward || [0, 0, -1], u = cam.up || [0, 1, 0]
    space = a[0]
    if (L.positionX) { L.positionX.value = a[1]; L.positionY.value = a[2]; L.positionZ.value = a[3]; L.forwardX.value = f[0]; L.forwardY.value = f[1]; L.forwardZ.value = f[2]; L.upX.value = u[0]; L.upY.value = u[1]; L.upZ.value = u[2] }
    else { L.setPosition(a[1], a[2], a[3]); L.setOrientation(f[0], f[1], f[2], u[0], u[1], u[2]) }
  }
  for (const h of live) place(h)
}
globalThis.on?.('frame', frame)

