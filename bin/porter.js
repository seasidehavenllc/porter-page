#!/usr/bin/env node
// porter analyze <game folder>   what a Spawn game asks of the engine
// porter port <game folder>      everything: a web build plus Steam, Android and iOS shells
// porter assets <game folder>    download the game's store files (cdn/...) into the porter's cache
// porter rooms [port]            run the multiplayer room server
// porter games                   the Spawn account's games, as JSON (SPAWN_TOKEN)
// porter fetch <@owner/game> <folder>   a game's code from Spawn (SPAWN_TOKEN)
// porter github <port folder> --repo <name> [--public]   send a port to GitHub (PORTER_GH_TOKEN)
import { analyzeGame, printReport } from '../src/analyze.js'
import { fetchAssets } from '../src/assets.js'
import { port } from '../src/port.js'

const [cmd, dir] = process.argv.slice(2)
const opt = (k) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : undefined }
if (cmd === 'port' && dir) {
  await port(dir, { out: opt('out'), id: opt('id'), name: opt('name'), rooms: opt('rooms') })
} else if (cmd === 'games') {
  const { spawnAccount, gameList } = await import('../src/spawn.js')
  console.log(JSON.stringify(gameList(await spawnAccount()), null, 1))
} else if (cmd === 'fetch' && dir && process.argv[4]) {
  const { spawnAccount, cloneGame } = await import('../src/spawn.js')
  const w = cloneGame(await spawnAccount(), dir, process.argv[4])
  console.log(`${w.address} -> ${process.argv[4]}`)
} else if (cmd === 'github' && dir) {
  const { publishToGitHub } = await import('../src/github.js')
  const token = process.env.PORTER_GH_TOKEN
  if (!token) { console.error('No GitHub token (PORTER_GH_TOKEN).'); process.exit(1) }
  const r = await publishToGitHub({ token, dir, name: opt('repo') || 'game', private: !process.argv.includes('--public'), description: opt('description') || '', message: opt('message') || 'Port from Spawn', noWorkflows: process.argv.includes('--no-workflows'), log: (l) => console.log(l) })
  console.log(JSON.stringify(r))
} else if (cmd === 'rooms') {
  const { createRoomServer } = await import('../server/room.js')
  const s = await createRoomServer({ port: Number(dir || process.env.PORT || 8790) })
  console.log(`porter rooms on :${s.port}  (ws://localhost:${s.port}/?room=name)`)
} else if (cmd === 'assets' && dir) {
  const r = await fetchAssets(dir)
  console.log(`${r.names} store files, ${r.downloaded} downloaded now, ${r.failed.length} failed -> ${r.root}`)
  for (const [n, e] of r.failed.slice(0, 20)) console.log('  failed', n, e)
} else if (cmd === 'analyze' && dir) {
  const r = analyzeGame(dir)
  if (process.argv.includes('--json')) console.log(JSON.stringify({ ...r, cdn: [...r.cdn] }, null, 1))
  else console.log(printReport(r))
} else {
  console.log('usage: porter port <game folder> [--out dir] [--id com.you.game] [--name Title] [--rooms wss://server]\n       porter analyze <game folder> [--json]\n       porter assets <game folder>\n       porter rooms [port]\n       porter games | fetch <@owner/game> <folder> | github <port folder> --repo <name> [--public]')
  process.exit(1)
}
