// Two devices in one room: each a node process running the game headless, joined through the
// porter's room server. Prints what each sees of the other.
//   node test/two-devices.js <game folder> [seconds]
import { fork } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createRoomServer } from '../server/room.js'

const [game, seconds = '8'] = process.argv.slice(2)
if (process.env.PORTER_DEVICE) {
  const { boot } = await import('../runtime/headless.js')
  const { connectRoom } = await import('../runtime/net.js')
  const T = await import('../runtime/things.js')
  const name = process.env.PORTER_DEVICE
  let net
  const { engine } = await boot(game, {
    seconds: Number(seconds), quiet: true,
    // ALPHA walks its player east; BRAVO raises the first round block's mode (a world thing: only
    // the host's write should hold).
    script: (now, input, engine) => {
      for (const t of T.having('player')) if (t.player === engine.me && t.at) { if (name === 'ALPHA') t.at.x = 3 + now; else t.at.z = 5 }
      if (name === 'ALPHA' && Math.abs(now - 6) < 0.008) for (const t of T.having('player')) if (t.player !== engine.me) console.log(`[ALPHA] sees ${t.player.name}'s ${t.name}: at ${[...t.at].map((v) => +v.toFixed(2)).join(',')}`)
      if (name === 'ALPHA' && now > 5) for (const t of T.having('round')) if (t.name === 'horde') t.round.mode = 77
    },
    onLoaded: async (engine) => {
      engine.me.name = name
      net = engine.net = connectRoom(engine, { url: process.env.ROOM_URL, room: 'test', name, onStatus: (s) => console.log(`[${name}] ${s}`) })
      while (!net.id) await new Promise((r) => setTimeout(r, 20))
    },
  })
  const mine = [...T.having('player')].filter((t) => t.player === engine.me).length
  const theirs = [...T.having('player')].filter((t) => t.player && t.player !== engine.me)
  console.log(`[${name}] id ${net.id} host ${net.host}: my player things ${mine}, others' ${theirs.length} (${[...new Set(theirs.map((t) => t.player.name))].join(', ')})`)
  for (const t of theirs.slice(0, 3)) console.log(`[${name}]   ${t.name || t.__nid}: at ${t.at ? [...t.at].map((v) => +v.toFixed(2)).join(',') : '-'}  props ${[...t.__raw.__props].length}`)
  console.log(`[${name}] sent ${net.stats.sent} (${(net.stats.bytesOut / 1024).toFixed(0)} KB), received ${net.stats.received} (${(net.stats.bytesIn / 1024).toFixed(0)} KB), remote things ${net.stats.remote}, time ${T.time.now.toFixed(2)}`)
  console.log(`[${name}] horde round mode: ${[...T.having('round')].find((t) => t.name === 'horde')?.round.mode}`)
  console.log(`[${name}] errors: ${[...engine.errors.keys()].slice(0, 5).join(' | ') || 'none'}`)
  await new Promise((r) => setTimeout(r, 300)); net.close(); process.exit(0)
} else {
  const server = await createRoomServer({ port: 0, log: () => {} })
  const url = `ws://localhost:${server.port}`
  const self = fileURLToPath(import.meta.url)
  const run = (name, delay) => new Promise((done) => setTimeout(() => fork(self, [game, seconds], { execArgv: ['--import', './runtime/register.js'], env: { ...process.env, PORTER_DEVICE: name, ROOM_URL: url } }).on('exit', done), delay))
  await Promise.all([run('ALPHA', 0), run('BRAVO', 1500)])
  server.close()
}
