import {createServer} from 'node:http'
import {randomBytes, randomUUID, timingSafeEqual} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {defs} from './design/source/city.mjs'
import {labelFor} from './model.mjs'
import {sample} from './sample.mjs'
import {live} from './live.mjs'
import {recording} from './recording.mjs'
import {stopWriter} from './stop-file.mjs'

// A source supplies name and open(send) -> {close(), control(action, target)}.
// Each stream begins with run metadata followed by uniquely sequenced steps.
export function selectSource({SOURCE = 'sample', FEED_FILE}) {
  const sources = {sample:()=>sample, live, recording}
  if (!Object.hasOwn(sources,SOURCE)) throw Error('Unknown SOURCE. Choose sample, live or recording.')
  labelFor(SOURCE)
  return sources[SOURCE](FEED_FILE)
}

// build.mjs imports the sample assets independently of the server environment.
const env = import.meta.main ? process.env : {}
const stopFile = env.STOP_FILE
let source, token, writer
try {
  if (stopFile !== undefined && env.SOURCE !== 'live') throw Error('STOP_FILE requires SOURCE=live')
  source = selectSource(env)
  if (stopFile !== undefined) {
    writer = stopWriter(stopFile,env.FEED_FILE)
    token = Buffer.from(randomBytes(32).toString('hex'))
  }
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
  for (const name of ['127.0.0.1','localhost']) {
    if (host === name+':'+port || (port === 80 && host === name)) return host
  }
}
function stopStatus(req,host) {
  if (req.method !== 'POST') return 405
  const {headers} = req
  const origin = single(req,'origin')
  if (origin !== 'http://'+host && origin !== new URL('http://'+host).origin) return 403
  if (headers['transfer-encoding'] !== undefined || (headers['content-length'] ?? '0') !== '0') return 403
  const supplied = Buffer.from(single(req,'x-stop-token') ?? '')
  if (supplied.length !== token.length || !timingSafeEqual(supplied,token)) return 403
  try { writer.request(); return 204 }
  catch { return 500 }
}

// Handle a missing Host here so every invalid Host gets the same empty 403.
export const server = createServer({requireHostHeader:false},(req,res) => {
  const host = localHost(req)
  if (!host) return res.writeHead(403).end()
  if (!req.url.startsWith('/') || req.url.startsWith('//') || req.url.includes('\\')) return res.writeHead(400).end()
  let url
  try { url = new URL(req.url, 'http://127.0.0.1') }
  catch { return res.writeHead(400).end() }
  res.setHeader('Cache-Control','no-store')
  res.setHeader('Content-Security-Policy', policy)
  const enabled = token && host.startsWith('127.0.0.1')
  if (!enabled && url.pathname === '/stop-button.mjs') return res.writeHead(404).end()
  if (token && req.url === '/stop') return res.writeHead(enabled ? stopStatus(req,host) : 403).end()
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
    if (enabled && req.url === '/') {
      body = body.replace('<!--local-controls-->',
        `<button id="stop-run" data-stop-token="${token}">Stop the run</button>
    <script type="module" src="stop-button.mjs"></script>`)
    }
    res.writeHead(200, {'Content-Type':type+'; charset=utf-8'}).end(body)
  } else res.writeHead(404).end()
})
if (writer) server.on('close',writer.close)
// Keep the HTTP byte limit, but don't silently discard late duplicate headers.
server.maxHeadersCount = 0
if (import.meta.main) server.listen(Number(env.PORT ?? 3000),'127.0.0.1', () => {
  console.log('City simulator at http://127.0.0.1:' + server.address().port)
  if (writer) console.log('Stop file '+stopFile)
})
