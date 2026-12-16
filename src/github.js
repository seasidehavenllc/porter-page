// Sends a port to the developer's own GitHub: makes the repository the first time, and after that
// pushes a new commit with what changed. Porter owns web/, game/ and PORT-REPORT.md and replaces
// them each time; everything else (package.json, the store projects, the workflows, the README)
// is written only when missing, so a developer's own changes to them stay. Workflows Porter wrote
// are replaced too while they keep Porter's mark on their first line.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn as run } from 'node:child_process'

const API = () => process.env.GITHUB_API || 'https://api.github.com'
const GIT = () => process.env.PORTER_GIT_BASE || 'https://github.com'
const OWNED = ['web', 'game', 'native', 'PORT-REPORT.md']
const NEVER = new Set(['.git', 'downloads', 'node_modules', 'release', 'android', 'ios'])

// a workflow Porter wrote keeps its first-line mark until the developer deletes it to keep their own changes
export const MARK = '# Made by Porter, which replaces this file on each port. Delete this line to keep your own changes.'
const porterOwns = (f) => f.includes(`${path.sep}.github${path.sep}workflows${path.sep}`) && fs.readFileSync(f, 'utf8').startsWith(MARK)

export const repoName = (s) => String(s).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 100) || 'game'

async function gh(token, method, url, body) {
  const r = await fetch(API() + url, {
    method,
    headers: { authorization: 'Bearer ' + token, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'porter', ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  const j = await r.json().catch(() => ({}))
  return { status: r.status, body: j, scopes: r.headers.get('x-oauth-scopes') }
}

// Who a token belongs to, and whether it can make repositories and push workflows.
export async function githubUser(token) {
  const r = await gh(token, 'GET', '/user')
  if (r.status === 401) throw Object.assign(new Error('GitHub did not accept that token.'), { status: 401 })
  if (r.status !== 200) throw Object.assign(new Error(`GitHub answered ${r.status}.`), { status: 502 })
  const scopes = r.scopes == null ? null : r.scopes.split(',').map((s) => s.trim()).filter(Boolean)
  const missing = scopes && scopes.length ? ['repo', 'workflow'].filter((s) => !scopes.includes(s)) : []
  return { login: r.body.login, name: r.body.name || r.body.login, avatarUrl: r.body.avatar_url, missing }
}

function git(args, { cwd, env, log }) {
  return new Promise((resolve, reject) => {
    const p = run('git', args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    const take = (b) => { out += b; for (const l of String(b).split(/\r?\n/)) if (l.trim()) log?.(l.replace(/(gh[pousr]_|github_pat_)[A-Za-z0-9_]+/g, '$1…')) }
    p.stdout.on('data', take); p.stderr.on('data', take)
    p.on('error', reject)
    p.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error('git ' + args.find((a) => !a.startsWith('-') && !a.includes('=')) + ' stopped (' + code + ')'))))
  })
}

export async function publishToGitHub({ token, dir, name, description = '', private: priv = true, message = 'Port from Spawn', noWorkflows = false, log = () => {} }) {
  const me = await githubUser(token)
  name = repoName(name)
  let repo = await gh(token, 'GET', `/repos/${me.login}/${name}`)
  let created = false
  if (repo.status === 404) {
    log(`Making ${me.login}/${name} on GitHub (${priv ? 'private' : 'public'})`)
    repo = await gh(token, 'POST', '/user/repos', { name, description: description.slice(0, 350), private: priv, has_wiki: false })
    if (repo.status !== 201) throw new Error(`GitHub would not make the repository: ${repo.body.message || repo.status}${repo.status === 403 || repo.status === 404 ? ' (the token needs permission to make repositories)' : ''}`)
    created = true
  } else if (repo.status !== 200) throw new Error(`GitHub answered ${repo.status} for ${me.login}/${name}`)
  else if (repo.body.permissions && !repo.body.permissions.push) throw new Error(`You can't push to ${me.login}/${name}.`)
  else log(`Updating ${me.login}/${name} on GitHub`)

  const remote = `${GIT()}/${me.login}/${name}.git`
  const env = { ...process.env, PORTER_GH_TOKEN: token, GIT_TERMINAL_PROMPT: '0', GIT_AUTHOR_NAME: me.name, GIT_AUTHOR_EMAIL: `${me.login}@users.noreply.github.com`, GIT_COMMITTER_NAME: 'Porter', GIT_COMMITTER_EMAIL: 'porter@users.noreply.github.com' }
  const auth = ['-c', 'credential.helper=', '-c', 'credential.helper=!f() { echo username=x-access-token; echo password=$PORTER_GH_TOKEN; }; f']
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'porter-gh-'))
  try {
    // empty: nothing pushed yet (GitHub's size stays 0 a while after the first push, so ask for its branches)
    const empty = created || (await gh(token, 'GET', `/repos/${me.login}/${name}/branches?per_page=1`)).body?.length === 0
    if (empty) {
      await git(['init', '-q', '-b', 'main', work], { env })
    } else {
      await git([...auth, 'clone', '-q', '--depth', '1', remote, work], { env, log })
    }
    // what Porter owns: replaced whole
    for (const f of OWNED) {
      fs.rmSync(path.join(work, f), { recursive: true, force: true })
      if (fs.existsSync(path.join(dir, f))) fs.cpSync(path.join(dir, f), path.join(work, f), { recursive: true })
    }
    // builds that run in a public repository: Porter's workflows leave this one, so it runs none
    if (noWorkflows) {
      const wf = path.join(work, '.github', 'workflows')
      if (fs.existsSync(wf)) for (const f of fs.readdirSync(wf)) if (porterOwns(path.join(wf, f))) fs.rmSync(path.join(wf, f))
    }
    // the rest: only where missing
    const fill = (from, to) => {
      for (const e of fs.readdirSync(from, { withFileTypes: true })) {
        if (NEVER.has(e.name) || (from === dir && OWNED.includes(e.name))) continue
        if (noWorkflows && from === dir && e.name === '.github') continue
        const a = path.join(from, e.name), b = path.join(to, e.name)
        if (e.isDirectory()) { fs.mkdirSync(b, { recursive: true }); fill(a, b) }
        else if (!fs.existsSync(b) || porterOwns(b)) fs.copyFileSync(a, b)
      }
    }
    fill(dir, work)
    await git(['add', '-A'], { cwd: work, env })
    const status = await git(['status', '--porcelain'], { cwd: work, env })
    let changed = !!status.trim()
    if (changed) {
      await git(['commit', '-q', '-m', message], { cwd: work, env })
      log('Pushing to GitHub')
      await git([...auth, 'push', '-q', remote, 'HEAD:main'], { cwd: work, env, log })
    } else log('Nothing changed since the last push')
    const url = repo.body.html_url || `https://github.com/${me.login}/${name}`
    return { owner: me.login, name, url, actions: url + '/actions', created, changed }
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
}
