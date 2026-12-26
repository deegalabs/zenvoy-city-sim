import {feedFile, timer} from './feed-file.mjs'

export const historyLimit = 1000

// All connections observe the same run, sequence numbers and silence timer.
export function live(path, clock = timer) {
  const readers = new Set(), history = []
  let meta, seq = 0, last = clock.now(), stopped = false, timeout
  function broadcast(e) {
    for (const send of readers) send(e)
  }
  function status(value) {
    if (stopped === value) return
    stopped = value
    broadcast({what:'heartbeat', stopped, run:meta?.run, seq:++seq})
  }
  const file = feedFile(path, ({run,wallets}) => {
    last = clock.now()
    stopped = false
    history.length = seq = 0
    meta = {source:'live', run:Math.max(run,(meta?.run ?? 0)+1), wallets, offers:{}, controls:[]}
    broadcast(meta)
  }, event => {
    last = clock.now()
    if (event.what === 'heartbeat') return
    const step = {...event, run:meta.run, seq:++seq}
    if (history.length === historyLimit) history.shift()
    history.push(step)
    broadcast(step)
  })
  function refresh() {
    file.poll()
    status(clock.now() - last >= 60000)
  }
  function poll() {
    refresh()
    if (readers.size) timeout = clock.set(poll,250)
  }
  return {
    name:'live',
    get dropped() { return file.dropped },
    open(send) {
      refresh()
      if (!readers.size) timeout = clock.set(poll,250)
      readers.add(send)
      if (meta) {
        send(meta)
        for (const step of history) send(step)
      }
      if (stopped) send({what:'heartbeat', stopped, run:meta?.run, seq})
      return {
        close() {
          readers.delete(send)
          if (!readers.size) clock.clear(timeout)
        },
        control() { throw Error('Unavailable') }
      }
    }
  }
}
