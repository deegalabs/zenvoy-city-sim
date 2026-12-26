import {createConnection} from 'node:net'

// One connection per line. A broken or unreadable reply has no known outcome.
export function socketTransport(path, line, answer) {
  const socket = createConnection({path})
  const chunks = []
  let size = 0
  socket.on('connect',()=>socket.write(line))
  socket.on('error',()=>answer())
  socket.on('close',()=>answer())
  socket.on('data',chunk=>{
    const end = chunk.indexOf(10)
    const part = end < 0 ? chunk : chunk.subarray(0,end)
    size += part.length
    if (size > 64*1024*1024) return answer()
    chunks.push(part)
    if (end >= 0) answer(Buffer.concat(chunks).toString('utf8'))
  })
  return ()=>socket.destroy()
}

export function client(clock, transport, signal) {
  function wait(ms, until = signal, start) {
    return new Promise(resolve=>{
      if (until.aborted) return resolve()
      let cancel, done = false
      const timeout = clock.set(finish,ms)
      until.addEventListener('abort',abort)
      function abort() { finish() }
      function finish(value) {
        if (done) return
        done = true
        clock.clear(timeout)
        until.removeEventListener('abort',abort)
        cancel?.()
        resolve(value)
      }
      try { cancel = start?.(finish) }
      catch { finish() }
    })
  }
  async function call(path, line, ms = 1200000) {
    const reply = await wait(ms,signal,answer=>transport(path,line,answer))
    try { return JSON.parse(reply) }
    catch { return null }
  }
  return {call, pause:wait, signal, now:()=>clock.now()}
}

export async function ready(socket, call) {
  const reply = await call(socket,'{"method":"status"}\n',10000)
  if (reply?.ok !== true) throw Error('Daemon status unavailable')
  const status = reply.result
  if (!status?.network) throw Error('Daemon status does not name the network')
  if (status.network !== 'testnet') throw Error('Daemon is not on testnet')
  if (status.paused !== false || status.synced !== true ||
      !Number.isSafeInteger(status.spendable_notes) || status.spendable_notes < 1) {
    throw Error('Daemon is not ready')
  }
}
