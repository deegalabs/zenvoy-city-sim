import {createServer} from 'node:http'
import {randomBytes, randomUUID, timingSafeEqual} from 'node:crypto'
import {readFileSync, realpathSync, statSync} from 'node:fs'
import {basename, dirname, isAbsolute, join, resolve} from 'node:path'
import {defs} from './design/source/city.mjs'
import {labelFor} from './model.mjs'
import {sample} from './sample.mjs'
import {live} from './live.mjs'
import {recording} from './recording.mjs'
import {requestStop} from './stop-file.mjs'

// A source supplies name and open(send) -> {close(), control(action, target)}.
// Each stream begins with run metadata followed by uniquely sequenced steps.
export function selectSource({SOURCE = 'sample', FEED_FILE}) {
  const sources = {sample:()=>sample, live, recording}
  if (!Object.hasOwn(sources,SOURCE)) throw Error('Unknown SOURCE. Choose sample, live or recording.')
  labelFor(SOURCE)
  return sources[SOURCE](FEED_FILE)
}

function stopToken(path,feed) {
  if (!isAbsolute(path)) throw Error('STOP_FILE must be an absolute path')
  const conflict = Error('STOP_FILE must be separate from FEED_FILE')
  if (resolve(path) === resolve(feed)) throw conflict
  let dir
  try {
    dir = realpathSync.native(dirname(path))
    if (!statSync(dir).isDirectory()) throw Error()
  } catch { throw Error('STOP_FILE needs an existing directory') }
  // Resolve directory aliases without following the final stop-file entry.
  if (join(dir,basename(path)) === realpathSync.native(feed)) throw conflict
  return Buffer.from(randomBytes(32).toString('hex'))
}

// build.mjs imports the sample assets independently of the server environment.
const env = import.meta.main ? process.env : {}
const stopFile = env.STOP_FILE
let source, token
try {
  if (stopFile !== undefined && env.SOURCE !== 'live') throw Error('STOP_FILE requires SOURCE=live')
  source = selectSource(env)
  if (stopFile !== undefined) token = stopToken(stopFile,env.FEED_FILE)
} catch (error) {
  console.error(error.message)
  process.exit(1)
}
export const policy = "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
const sessions = new Map()
const read = path => readFileSync(new URL(path, import.meta.url),'utf8')
const html = read('index.html').replace('<!--objects-->', defs).replace('<!--label-->', labelFor(source.name))
export const assets = new Map([['/', ['text/html', html]], ...['icon.svg','style.css','app.mjs','feed.mjs','actions.mjs','wallet.mjs','city.mjs','model.mjs'].map(path =>
  ['/'+path, [path.endsWith('svg') ? 'image/svg+xml' : path.endsWith('css') ? 'text/css' : 'text/javascript', read(path)]])])

if (token) assets.set('/stop-button.mjs',['text/javascript',read('stop-button.mjs')])

function single(req,name) {
  const values = req.headersDistinct[name]
  if (values?.length === 1) return values[0]
}
function localHost(req) {
  const host = single(req,'host'), port = req.socket.localPort
  if (host === '127.0.0.1:'+port || host === 'localhost:'+port) return host
}
function stopStatus(req) {
  if (req.method !== 'POST') return 405
  const host = localHost(req), {headers} = req
  if (!host || single(req,'origin') !== 'http://'+host) return 403
  if (headers['transfer-encoding'] !== undefined || (headers['content-length'] ?? '0') !== '0') return 403
  const supplied = Buffer.from(single(req,'x-stop-token') ?? '')
  if (supplied.length !== token.length || !timingSafeEqual(supplied,token)) return 403
  try { requestStop(stopFile); return 204 }
  catch { return 500 }
}

// Handle a missing Host here so /stop can return the same empty 403.
export const server = createServer({requireHostHeader:!token},(req,res) => {
  if (!req.url.startsWith('/') || req.url.startsWith('//') || req.url.includes('\\')) return res.writeHead(400).end()
  let url
  try { url = new URL(req.url, 'http://127.0.0.1') }
  catch { return res.writeHead(400).end() }
  res.setHeader('Cache-Control','no-store')
  res.setHeader('Content-Security-Policy', policy)
  if (token && req.url === '/stop') return res.writeHead(stopStatus(req)).end()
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
    let [type, body] = assets.get(url.pathname)
    if (token && req.url === '/' && localHost(req)) {
      body = body.replace('<!--local-controls-->',
        `<button id="stop-run" data-stop-token="${token}">Stop the run</button>
    <script type="module" src="stop-button.mjs"></script>`)
    }
    res.writeHead(200, {'Content-Type':type+'; charset=utf-8'}).end(body)
  } else res.writeHead(404).end()
})
// Keep the HTTP byte limit, but don't silently discard late duplicate headers.
if (token) server.maxHeadersCount = 0
if (import.meta.main) server.listen(Number(env.PORT ?? 3000),'127.0.0.1', () =>
  console.log('City simulator at http://127.0.0.1:' + server.address().port))
