import {mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {assets} from './serve.mjs'
import * as day from './day.mjs'

// The static site: the served page with the sample day running inside it.
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')
export const files = new Map([...assets].map(([path, [, body]]) => [path === '/' ? 'index.html' : path.slice(1), body]))
files.set('feed.mjs', read('feed-sample.mjs'))
files.set('sample.mjs', read('sample.mjs'))
files.set('day.mjs', Object.entries(day).map(([name, text]) => `export const ${name} = ${JSON.stringify(text)}\n`).join(''))

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const out = new URL('dist/', import.meta.url)
  rmSync(out, {recursive:true, force:true})
  mkdirSync(out)
  for (const [path, body] of files) writeFileSync(new URL(path, out), body)
  console.log('Wrote dist: ' + [...files.keys()].join(', '))
}
