import {pathToFileURL} from 'node:url'
import {createServer} from 'node:http'
import {randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {defs} from './design/source/city.mjs'
import {labelFor} from './model.mjs'
import {sample} from './sample.mjs'
import {live} from './live.mjs'
import {recording} from './recording.mjs'

// A source supplies name and open(send) -> {close(), control(action, target)}.
// Each stream begins with run metadata followed by uniquely sequenced steps.
export function selectSource({SOURCE = 'sample', FEED_FILE}) {
  const sources = {sample:()=>sample, live, recording}
  if (!Object.hasOwn(sources,SOURCE)) throw Error('Unknown SOURCE. Choose sample, live or recording.')
  labelFor(SOURCE)
  return sources[SOURCE](FEED_FILE)
}

// build.mjs imports the sample assets independently of the server environment.
const main = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url
const source = selectSource(main ? process.env : {})
export const policy = "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
const sessions = new Map()
const read = path => readFileSync(new URL(path, import.meta.url),'utf8')
const html = read('index.html').replace('<!--objects-->', defs).replace('<!--label-->', labelFor(source.name))
export const assets = new Map([['/', ['text/html', html]], ...['icon.svg','style.css','app.mjs','feed.mjs','actions.mjs','wallet.mjs','city.mjs','model.mjs'].map(path =>
  ['/'+path, [path.endsWith('svg') ? 'image/svg+xml' : path.endsWith('css') ? 'text/css' : 'text/javascript', read(path)]])])

export const server = createServer((req,res) => {
  if (!req.url.startsWith('/') || req.url.startsWith('//') || req.url.includes('\\')) return res.writeHead(400).end()
  let url
  try { url = new URL(req.url, 'http://127.0.0.1') }
  catch { return res.writeHead(400).end() }
  res.setHeader('Cache-Control','no-store')
  res.setHeader('Content-Security-Policy', policy)
  if (req.method === 'GET' && url.pathname === '/events') {
    res.writeHead(200, {'Content-Type':'text/event-stream', 'X-Accel-Buffering':'no'})
    const id = randomUUID()
    const stream = source.open(event => res.write('data: ' + JSON.stringify(event.source ? {...event, session:id} : event) + '\n\n'))
    sessions.set(id,stream)
    const heartbeat = setInterval(() => res.write(': connected\n\n'), 10000)
    res.on('close', () => {
      clearInterval(heartbeat)
      stream.close()
      sessions.delete(id)
    })
  } else if (req.method === 'POST' && url.pathname === '/control') {
    const stream = sessions.get(req.headers['x-session'])
    if (!stream) return res.writeHead(409).end()
    try {
      stream.control(url.searchParams.get('action'),url.searchParams.get('target'))
      res.writeHead(204).end()
    } catch (error) { res.writeHead(error instanceof RangeError ? 422 : 400).end() }
  } else if (req.method === 'GET' && assets.has(url.pathname)) {
    const [type, body] = assets.get(url.pathname)
    res.writeHead(200, {'Content-Type':type+'; charset=utf-8'}).end(body)
  } else res.writeHead(404).end()
})
if (main) server.listen(Number(process.env.PORT ?? 3000),'127.0.0.1', () =>
  console.log('City simulator at http://127.0.0.1:' + server.address().port))
