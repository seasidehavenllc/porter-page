// The GitHub step without GitHub: a stand-in API and local bare repositories. Sends a port twice
// (makes the repository, then an update that keeps a developer's own change).
//   node test/github-mock.js <ported folder>
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const dir = path.resolve(process.argv[2])
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ghmock-'))
const repos = new Map()
const api = http.createServer((req, res) => {
  const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json', 'x-oauth-scopes': 'repo, workflow' }); res.end(JSON.stringify(body)) }
  if (req.headers.authorization !== 'Bearer test-token') return send(401, { message: 'Bad credentials' })
  if (req.url === '/user') return send(200, { login: 'dev', name: 'A Developer' })
  const m = req.url.match(/^\/repos\/dev\/([\w.-]+)$/)
  if (m) { const r = repos.get(m[1]); if (!r) return send(404, {}); const size = execFileSync('git', ['-C', r, 'count-objects']).toString().startsWith('0 objects') ? 0 : 1; return send(200, { html_url: 'https://github.com/dev/' + m[1], size, permissions: { push: true } }) }
  if (req.url === '/user/repos' && req.method === 'POST') {
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
      const { name, private: p } = JSON.parse(b)
      const bare = path.join(root, 'dev', name + '.git')
      execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]); repos.set(name, bare)
      send(201, { html_url: 'https://github.com/dev/' + name, private: p, size: 0 })
    }); return
  }
  send(404, {})
})
await new Promise((r) => api.listen(0, r))
process.env.GITHUB_API = `http://localhost:${api.address().port}`
process.env.PORTER_GIT_BASE = 'file://' + root
const { publishToGitHub } = await import('../src/github.js')

const first = await publishToGitHub({ token: 'test-token', dir, name: 'My Game!', log: (l) => console.log('  ', l) })
console.log('first:', first)
// a developer edits the README and adds an Android project on GitHub
const work = path.join(root, 'work')
execFileSync('git', ['clone', '-q', repos.get('My-Game'), work])
fs.writeFileSync(path.join(work, 'README.md'), '# my own readme\n')
fs.mkdirSync(path.join(work, 'android')); fs.writeFileSync(path.join(work, 'android/mine.txt'), 'kept')
execFileSync('git', ['-C', work, 'add', '-A']); execFileSync('git', ['-C', work, '-c', 'user.name=d', '-c', 'user.email=d@x', 'commit', '-qm', 'my changes']); execFileSync('git', ['-C', work, 'push', '-q'])
// the game changes on Spawn, and is ported again
fs.appendFileSync(path.join(dir, 'game', 'world.yml'), '\n# changed on Spawn\n')
const second = await publishToGitHub({ token: 'test-token', dir, name: 'My Game!', message: 'Port again', log: (l) => console.log('  ', l) })
console.log('second:', second)
execFileSync('git', ['-C', work, 'pull', '-q'])
console.log('log:', execFileSync('git', ['-C', work, 'log', '--format=%s | %an', '-3']).toString().trim().split('\n'))
console.log('readme kept:', fs.readFileSync(path.join(work, 'README.md'), 'utf8').trim() === '# my own readme', '| android kept:', fs.existsSync(path.join(work, 'android/mine.txt')), '| spawn change arrived:', fs.readFileSync(path.join(work, 'game/world.yml'), 'utf8').includes('changed on Spawn'))
console.log('files:', fs.readdirSync(work).sort().join(' '), '| workflows:', fs.readdirSync(path.join(work, '.github/workflows')).join(' '))
const third = await publishToGitHub({ token: 'test-token', dir, name: 'My Game!', log: () => {} })
console.log('third changed:', third.changed)
api.close(); fs.rmSync(root, { recursive: true, force: true })
