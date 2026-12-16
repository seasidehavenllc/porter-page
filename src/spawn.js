// Spawn: the account's games, and a game's code by git. The token comes from SPAWN_TOKEN (or is
// given); it is never printed. git reads it from the environment of the one clone that needs it.
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

export const ORIGIN = (process.env.SPAWN_ORIGIN || 'https://www.spawn.co').replace(/\/$/, '')

export async function spawnAccount(token = process.env.SPAWN_TOKEN) {
  if (!token) throw new Error('No Spawn token (SPAWN_TOKEN).')
  const get = async (url) => {
    const r = await fetch(url, { headers: { authorization: 'Bearer ' + token } })
    if (r.status === 401 || r.status === 403) throw Object.assign(new Error('Spawn did not accept the token.'), { status: 401 })
    if (!r.ok) throw new Error(`Spawn answered ${r.status}.`)
    return r.json()
  }
  const me = await get(ORIGIN + '/api/agent/v1/me')
  let worlds = me.worlds || [], next = me.worldsNext
  for (let i = 0; next && i < 20; i++) {
    const j = await get(typeof next === 'string' && next.startsWith('http') ? next : ORIGIN + '/api/agent/v1/worlds?cursor=' + encodeURIComponent(next))
    worlds = worlds.concat(j.worlds || j.items || [])
    next = j.worldsNext || j.next
  }
  return { ...me, worlds }
}

// what the page shows of each game: the ones the account makes or builds in, not ones it can only view
export const isMine = (s) => s === 'owner' || s === 'admin'
export const gameList = (me) => me.worlds.filter((w) => isMine(w.standing) || w.standing === 'editor').map((w) => ({
  name: w.name, address: w.address, standing: w.standing, appId: w.appId,
  engine: w.engine?.era || '', portable: !!w.git,
}))

export function cloneGame(me, address, dir, token = process.env.SPAWN_TOKEN) {
  const w = me.worlds.find((x) => x.address === address)
  if (!w) throw new Error(`${address} is not one of this account's games.`)
  if (!w.git) throw new Error(`${address} is on an engine before 6.0, which has no git repository.`)
  const env = { ...process.env, PORTER_SPAWN_USER: me.username, PORTER_SPAWN_TOKEN: token, GIT_TERMINAL_PROMPT: '0' }
  const auth = ['-c', 'credential.helper=', '-c', 'credential.helper=!f() { echo username=$PORTER_SPAWN_USER; echo password=$PORTER_SPAWN_TOKEN; }; f']
  const args = fs.existsSync(path.join(dir, '.git')) ? [...auth, '-C', dir, 'pull', '--ff-only', '--quiet'] : [...auth, 'clone', '--quiet', '--depth', '1', w.git, dir]
  const r = spawnSync('git', args, { env, stdio: 'inherit' })
  if (r.status !== 0) throw new Error('git could not get the game from Spawn.')
  return w
}
