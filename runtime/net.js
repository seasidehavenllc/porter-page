// Multiplayer: every device runs the whole game, as on Spawn. What each device's things are is
// sent to the room; what the others' are is written over this device's copies.
//
// Who says what a thing is (its owner):
//   - a thing with a player: that player's device (their acts: their hands, their requests).
//   - a world thing (a .yml block, or one the files made while loading): the room's host, the
//     device that runs the world's rules. When the host leaves, the next device takes over.
//   - a thing made while playing: the device that made it. On a device that isn't the host, one
//     made with no player stays this device's own (sparks, sounds, local effects) and isn't sent.
// Never sent: things with a local property, boxes (style/class), fields a file lists as local,
// and the player's hands (button, stick and aim fields: on other devices they read 0).
import * as T from './things.js'

const SEND_EVERY = 1 / 20
const BOX = ['style', 'class', 'children', 'press', 'scroll']

export function connectRoom(engine, { url, room = 'lobby', name, id, onStatus = () => {}, WebSocketImpl = globalThis.WebSocket } = {}) {
  const me = engine.me
  const players = new Map() // id -> player object (me included)
  const playerIds = new WeakMap()
  const byNid = new Map() // network id -> thing
  const ownerOf = new Map() // network id -> device id, for things others send
  const lastSent = new Map() // nid -> Map(prop -> json)
  let host = 0, myId = 0, ws = null, clock = 0, closed = false
  const stats = { sent: 0, received: 0, bytesOut: 0, bytesIn: 0, things: 0, remote: 0 }

  const loaded = [...T.world.things]
  loaded.forEach((t, i) => { if (!t.__nid && !t.__block) t.__nid = 'l:' + i })
  // What the world's things are when loaded: the same on every device, so never sent as such.
  let baseline = null

  const isHost = () => myId && host === myId
  const nidOf = (t) => {
    if (t.__nid) return t.__nid
    if (t.__block) return (t.__nid = t.player === me ? `p:${myId}:${t.__block}` : 'b:' + t.__block)
    return (t.__nid = `s:${myId}:${t.__id}`)
  }
  const localThing = (t) => {
    const raw = t.__raw
    for (const p of BOX) if (raw.__props.has(p)) return true
    for (const p of raw.__props) if (T.world.defs.get(p)?.local === true) return true
    return false
  }
  // Does this device say what t is?
  const mine = (t) => {
    if (t.__remote) return false
    if (t.player === me) return true
    if (t.player && t.player !== me) return false
    if (t.__block || t.__nid?.startsWith('l:') || t.__nid?.startsWith('b:')) return isHost()
    return isHost() // made while playing with no player: the host's world things; elsewhere, local
  }

  // ---- values over the wire ----
  const enc = (v, depth = 0) => {
    if (v === null || v === undefined) return v
    const ty = typeof v
    if (ty === 'number') return Number.isFinite(v) ? Math.round(v * 1e5) / 1e5 : 0
    if (ty === 'string' || ty === 'boolean') return v
    if (ty !== 'object' || depth > 6) return undefined
    if (v.__raw) return v.__alive ? { $t: nidOf(v) } : null
    if (v === me || playerIds.has(v)) return { $p: v === me ? myId : playerIds.get(v) }
    if (ArrayBuffer.isView(v)) return Array.from(v, (x) => enc(x))
    if (Array.isArray(v)) return Array.from(v, (x) => enc(x, depth + 1))
    const o = {}
    for (const k in v) { const e = enc(v[k], depth + 1); if (e !== undefined) o[k] = e }
    return o
  }
  const dec = (v) => {
    if (v === null || typeof v !== 'object') return v
    if (Array.isArray(v)) return v.map(dec)
    if ('$t' in v) return byNid.get(v.$t) || null
    if ('$p' in v) return v.$p === myId ? me : players.get(v.$p) || null
    const o = {}
    for (const k in v) o[k] = dec(v[k])
    return o
  }

  // The fields of property p that are sent.
  const sendable = (p) => {
    const def = T.world.defs.get(p)
    const schema = def?.schema
    const skip = new Set(Array.isArray(def?.local) ? def.local : [])
    if (schema && typeof schema === 'object') for (const [f, ty] of Object.entries(schema)) if (T.INPUT_TYPES.has(ty)) skip.add(f)
    return skip
  }
  const skipCache = new Map()
  const encodeProp = (t, p) => {
    let skip = skipCache.get(p)
    if (!skip) skipCache.set(p, (skip = sendable(p)))
    const v = t.__raw[p]
    if (!skip.size || !v || typeof v !== 'object' || Array.isArray(v)) return enc(v)
    const o = {}
    for (const k in v) if (!skip.has(k)) { const e = enc(v[k], 1); if (e !== undefined) o[k] = e }
    return o
  }

  // ---- sending ----
  let full = true
  function takeBaseline() {
    baseline = new Map()
    for (const t of loaded) {
      if (!t.__alive || t.player || localThing(t)) continue
      const m = new Map()
      for (const p of t.__raw.__props) { if (p === 'player') continue; const e = encodeProp(t, p); if (e !== undefined) m.set(p, JSON.stringify(e)) }
      baseline.set(nidOf(t), m)
    }
  }
  takeBaseline()
  function collect() {
    if (full) {
      // A device joined: what this device says differs from load, sent again from the start.
      lastSent.clear()
      if (isHost()) for (const [nid, m] of baseline) lastSent.set(nid, new Map(m))
      full = false
    }
    const s = [], d = []
    const seen = new Set()
    for (const t of T.world.things) {
      if (!t.__alive || !mine(t) || localThing(t)) continue
      const nid = nidOf(t)
      seen.add(nid)
      let last = lastSent.get(nid)
      const fresh = !last
      if (fresh) lastSent.set(nid, (last = new Map()))
      const props = {}, gone = []
      let any = false
      for (const p of t.__raw.__props) {
        if (p === 'player') continue
        const e = encodeProp(t, p)
        if (e === undefined) continue
        const j = JSON.stringify(e)
        if (last.get(p) === j) continue
        last.set(p, j); props[p] = e; any = true
      }
      for (const p of last.keys()) if (!t.__raw.__props.has(p)) { gone.push(p); last.delete(p) }
      if (any || gone.length || fresh) {
        const entry = [nid, props]
        if (t.player || fresh) entry.push(t.player ? (t.player === me ? myId : playerIds.get(t.player) || 0) : 0)
        if (gone.length) { while (entry.length < 3) entry.push(0); entry.push(gone) }
        s.push(entry)
      }
    }
    for (const nid of lastSent.keys()) if (!seen.has(nid)) { const t = byNid.get(nid); if (!t?.__alive || !mine(t)) { d.push(nid); lastSent.delete(nid) } }
    return { s, d }
  }

  function send() {
    if (!ws || ws.readyState !== 1 || !myId) return
    for (const t of T.world.things) if (t.__alive && mine(t)) byNid.set(nidOf(t), t)
    const { s, d } = collect()
    if (!s.length && !d.length && !isHost()) return
    const m = { t: 'state', s, d }
    if (isHost()) m.now = T.time.now
    const text = JSON.stringify(m)
    ws.send(text)
    stats.sent++; stats.bytesOut += text.length
  }

  // ---- receiving ----
  function apply(m) {
    if (typeof m.now === 'number' && m.from === host) {
      const lag = m.now - T.time.now
      if (Math.abs(lag) > 0.5) T.time.now = m.now
      else T.time.now += lag * 0.1
    }
    // things first, so references within the message find them
    const made = []
    for (const entry of m.s || []) {
      const [nid, , pid] = entry
      let t = byNid.get(nid)
      if (t && !t.__alive) { byNid.delete(nid); t = null }
      if (!t) {
        if (nid.startsWith('b:') || nid.startsWith('l:')) t = [...T.world.things].find((x) => x.__nid === nid || (x.__block && 'b:' + x.__block === nid && !x.player))
        if (!t) { t = T.spawn({}); t.__nid = nid; if (nid.startsWith('p:')) t.name = nid.split(':').pop(); made.push(t) }
        byNid.set(nid, t)
      }
      if (t.player !== me) t.__remote = true
      ownerOf.set(nid, m.from)
      if (pid) t.player = pid === myId ? me : players.get(pid) || null
    }
    for (const entry of m.s || []) {
      const [nid, props, , gone] = entry
      const t = byNid.get(nid)
      if (!t || t.player === me) continue
      for (const p in props) {
        const v = dec(props[p])
        // where things are and which way they face: eased toward, so 20 sends a second look smooth
        if ((p === 'at' || p === 'rotation') && Array.isArray(v) && t.__raw.__props.has(p) && (p !== 'at' || t.__raw.at[0] === v[0])) {
          const far = p === 'at' && Math.hypot(v[1] - t.__raw.at[1], v[2] - t.__raw.at[2], v[3] - t.__raw.at[3]) > 4
          if (!far) { (t.__ease ||= {})[p] = v; continue }
        }
        if (t.__ease) delete t.__ease[p]
        try {
          const cur = t.__raw[p]
          if (cur && typeof cur === 'object' && !Array.isArray(cur) && !ArrayBuffer.isView(cur) && v && typeof v === 'object' && !Array.isArray(v)) {
            // keep this device's own fields (hands, local fields) and write the rest
            if (!t.__raw.__props.has(p)) t[p] = v
            else for (const k in v) cur[k] = v[k]
          } else t[p] = v
        } catch (e) { engine.record('net ' + p, e) }
      }
      if (gone) for (const p of gone) delete t[p]
    }
    for (const nid of m.d || []) { const t = byNid.get(nid); if (t && t.player !== me) T.destroy(t); byNid.delete(nid); ownerOf.delete(nid) }
    stats.received++
  }

  function leave(id, newHost) {
    const was = isHost()
    host = newHost
    const p = players.get(id)
    for (const [nid, owner] of ownerOf) {
      if (owner !== id) continue
      const t = byNid.get(nid)
      ownerOf.delete(nid)
      if (!t) continue
      if (p && t.player === p) { T.destroy(t); byNid.delete(nid) }
      else if (isHost()) { t.__remote = false; ownerOf.delete(nid) } // the world is this device's to run now
      else ownerOf.set(nid, host)
    }
    players.delete(id)
    if (!was && isHost()) { full = true; onStatus(`host: you (${players.size} here)`) }
  }

  function playerObj(info) {
    let p = players.get(info.id)
    if (!p) { p = { id: info.id, name: info.name, guest: info.guest, person: info.person || '', builds: false, god: false, picture: async () => new Uint8Array() }; players.set(info.id, p); playerIds.set(p, info.id) }
    else Object.assign(p, { name: info.name, person: info.person || p.person })
    if (info.person) for (const t of T.having('avatar')) if (t.player === p && t.avatar) t.avatar.drawn = info.person
    return p
  }

  function open() {
    if (closed) return
    const q = new URLSearchParams({ room, name: name || me.name || '', id: id || '' })
    ws = new WebSocketImpl(url + (url.includes('?') ? '&' : '?') + q)
    onStatus('connecting…')
    ws.onmessage = (ev) => {
      const text = typeof ev.data === 'string' ? ev.data : String(ev.data)
      stats.bytesIn += text.length
      let m
      try { m = JSON.parse(text) } catch { return }
      if (m.t === 'welcome') {
        myId = m.id; host = m.host
        me.id = myId; players.set(myId, me); playerIds.set(me, myId)
        engine.room.name = m.room
        for (const info of m.players) if (info.id !== myId) playerObj(info)
        for (const t of T.world.things) if (t.__block && t.player === me) t.__nid = undefined
        ws.send(JSON.stringify({ t: 'me', person: me.person, name: me.name }))
        full = true
        onStatus(isHost() ? `host: you (${players.size} here)` : `joined: ${players.size} here`)
      } else if (m.t === 'join') { playerObj(m.player); full = true; onStatus(`${m.player.name} joined (${players.size} here)`) }
      else if (m.t === 'player') playerObj(m.player)
      else if (m.t === 'leave') { const n = players.get(m.id)?.name; leave(m.id, m.host); onStatus(`${n || 'a player'} left (${players.size} here)`) }
      else if (m.t === 'state') apply(m)
      else if (m.t === 'full') onStatus('the room is full')
    }
    ws.onclose = () => {
      if (closed) return
      onStatus('disconnected: retrying…')
      for (const id of [...players.keys()]) if (id !== myId) leave(id, 0)
      myId = 0; host = 0
      setTimeout(open, 2000)
    }
    ws.onerror = () => {}
  }
  open()

  return {
    stats,
    players,
    get id() { return myId },
    get host() { return host },
    get isHost() { return isHost() },
    // call after each step
    tick(dt) {
      // On a device that isn't the host, a world thing it made itself (a world rule's: a wave of
      // zombies, a pickup) is the host's to make: this device's copy goes, and the host's comes.
      // Short-lived ones (with ends: sparks, shells) stay as this device's own.
      if (myId && !isHost()) {
        for (const t of T.world.things) {
          const raw = t.__raw
          if (raw.__seen) continue
          raw.__seen = true
          if (raw.__nid || raw.__block || raw.__remote || t.player || raw.__props.has('ends') || localThing(t)) continue
          T.destroy(t)
          stats.dropped = (stats.dropped || 0) + 1
        }
      } else for (const t of T.world.things) t.__raw.__seen = true
      const k = 1 - Math.exp(-dt * 18)
      for (const t of byNid.values()) {
        const e = t.__ease
        if (!e || !t.__alive) continue
        for (const p in e) {
          const cur = t.__raw[p], v = e[p]
          if (!cur) continue
          for (let i = p === 'at' ? 1 : 0; i < v.length; i++) {
            let d = v[i] - cur[i]
            if (p === 'rotation') d = Math.atan2(Math.sin(d), Math.cos(d))
            if (Math.abs(d) > 1e-4) cur[i] += d * k
          }
        }
      }
      clock += dt
      if (clock < SEND_EVERY) return
      clock = 0
      try { send() } catch (e) { engine.record('net send', e) }
      stats.things = [...T.world.things].filter((t) => t.__alive && mine(t)).length
      stats.remote = ownerOf.size
    },
    close() { closed = true; ws?.close() },
  }
}
