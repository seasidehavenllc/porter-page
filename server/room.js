// The porter's room server: a relay. It runs no game code. Each device runs the game; the server
// gives each one a player id, names the room's host (the device that runs the world's rules),
// and passes along what each device's things are now.
//
//   node server/room.js [port]          (PORT also works; default 8790)
//
// A device joins with   ws://host:port/?room=<name>&name=<player name>&id=<lasting id>
// and then sends JSON:  {t:'state', ...}  passed to the room's other devices with from: its id.
import { WebSocketServer } from 'ws'
import http from 'node:http'

// server: an http server to share (a dev server); then only upgrades to path are rooms.
export function createRoomServer({ port = 8790, server, path = '/rooms', maxPlayers = 0, log = console.log } = {}) {
  const rooms = new Map() // name -> { players: Map(id -> {ws, info}), host, nextId }
  const http_ = server || http.createServer((req, res) => {
    if (req.url === '/health') { res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' }); return res.end(JSON.stringify({ rooms: rooms.size, players: [...rooms.values()].reduce((n, r) => n + r.players.size, 0) })) }
    res.writeHead(404); res.end()
  })
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4 << 20 })
  http_.on('upgrade', (req, socket, head) => {
    const p = new URL(req.url, 'http://x').pathname
    if (server && p !== path) return // someone else's (the dev server's own reload socket)
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req))
  })

  const send = (ws, m) => { if (ws.readyState === 1) ws.send(typeof m === 'string' ? m : JSON.stringify(m)) }
  const everyone = (room, m, except) => { const s = JSON.stringify(m); for (const [id, p] of room.players) if (id !== except) send(p.ws, s) }

  wss.on('connection', (ws, req) => {
    const q = new URL(req.url, 'http://x').searchParams
    const name = (q.get('room') || 'lobby').slice(0, 64)
    let room = rooms.get(name)
    if (!room) rooms.set(name, (room = { players: new Map(), host: 0, nextId: 1 }))
    if (maxPlayers && room.players.size >= maxPlayers) { send(ws, { t: 'full' }); return ws.close() }
    const id = room.nextId++
    const info = { id, name: (q.get('name') || 'PLAYER ' + id).slice(0, 32), key: (q.get('id') || '').slice(0, 64), guest: !q.get('id'), person: '' }
    room.players.set(id, { ws, info })
    if (!room.host) room.host = id
    send(ws, { t: 'welcome', id, host: room.host, room: name, players: [...room.players.values()].map((p) => p.info) })
    everyone(room, { t: 'join', player: info }, id)
    log(`room ${name}: ${info.name} (#${id}) joined, ${room.players.size} here, host #${room.host}`)

    ws.on('message', (data) => {
      let m
      try { m = JSON.parse(data) } catch { return }
      if (m.t === 'state') { m.from = id; everyone(room, m, id) }
      else if (m.t === 'to' && room.players.has(m.to)) { m.from = id; send(room.players.get(m.to).ws, m) }
      else if (m.t === 'me') { // a device tells the room who its player is (their person, name)
        if (typeof m.person === 'string') info.person = m.person.slice(0, 1 << 16)
        if (typeof m.name === 'string') info.name = m.name.slice(0, 32)
        everyone(room, { t: 'player', player: info }, id)
      }
    })
    ws.on('close', () => {
      room.players.delete(id)
      if (room.host === id) room.host = room.players.keys().next().value || 0
      everyone(room, { t: 'leave', id, host: room.host })
      log(`room ${name}: #${id} left, ${room.players.size} here, host #${room.host}`)
      if (!room.players.size) rooms.delete(name)
    })
  })

  return new Promise((resolve) => {
    if (server) return resolve({ wss, rooms, close: () => wss.close() })
    http_.listen(port, () => resolve({ wss, rooms, port: http_.address().port, close: () => { wss.close(); http_.close() } }))
  })
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.argv[2] || process.env.PORT || 8790)
  createRoomServer({ port, maxPlayers: Number(process.env.MAX_PLAYERS || 0) }).then((s) => console.log(`porter rooms on :${s.port}`))
}
