// Node module hooks: a game's files import './name' without '.js', and 'lib/<name>' from the
// engine's library. Both resolve here; the library goes to the porter's own modules.
import { fileURLToPath, pathToFileURL } from 'node:url'
import fs from 'node:fs'
import path from 'node:path'

const LIB = path.join(path.dirname(fileURLToPath(import.meta.url)), 'lib')

export async function resolve(spec, context, next) {
  if (spec.startsWith('lib/')) {
    const name = spec.slice(4)
    for (const f of [path.join(LIB, name + '.js'), path.join(LIB, name, 'index.js')]) if (fs.existsSync(f)) return { url: pathToFileURL(f).href, shortCircuit: true }
    return { url: 'porter-missing:' + spec, shortCircuit: true }
  }
  if ((spec.startsWith('./') || spec.startsWith('../')) && context.parentURL?.startsWith('file:') && !path.extname(spec)) {
    const base = path.resolve(path.dirname(fileURLToPath(context.parentURL)), spec)
    for (const f of [base + '.js', path.join(base, 'index.js')]) if (fs.existsSync(f)) return { url: pathToFileURL(f).href, shortCircuit: true }
  }
  return next(spec, context)
}

export async function load(url, context, next) {
  if (url.startsWith('porter-missing:')) {
    // A library module the porter has no version of yet: every name it is asked for is a no-op.
    return { format: 'module', shortCircuit: true, source: `export default new Proxy(function(){},{get:()=>()=>{}});\nconsole.warn('porter: no library module ${url.slice(15)}')` }
  }
  // Game files are ES modules whatever their folder's package.json says.
  if (url.startsWith('file:') && url.endsWith('.js') && !url.includes('/node_modules/') && !url.includes('/porter/runtime/')) {
    const r = await next(url, { ...context, format: 'module' })
    return { ...r, format: 'module' }
  }
  return next(url, context)
}
