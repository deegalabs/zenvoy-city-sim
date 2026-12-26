import {blockEvent} from './model.mjs'
import {feedFile, timer} from './feed-file.mjs'

export function recording(path) {
  let meta, start
  const steps = []
  const file = feedFile(path, ({run,wallets}) => {
    meta = {source:'recording', run, wallets, offers:{}, controls:['pause']}
  }, event => {
    start ??= event.t
    if (event.what !== 'heartbeat') steps.push({...event, run:meta.run, seq:steps.length+1})
  })
  if (!meta) throw Error('Recording needs a complete, valid FEED_FILE header')
  meta.hasBlocks = steps.some(blockEvent)
  return {
    name:'recording', dropped:file.dropped,
    open(send, clock = timer) {
      let index = 0, origin = clock.now(), paused, timeout, closed = false
      function tick() {
        while (index < steps.length && paused === undefined && !closed) {
          const step = steps[index]
          const wait = (step.t - start)*1000 - (clock.now() - origin)
          if (wait > 0) {
            timeout = clock.set(tick,Math.min(wait,2147483647))
            return
          }
          index++
          send(step)
        }
      }
      send(meta)
      tick()
      return {
        close() { closed = true; clock.clear(timeout) },
        control(action) {
          if (closed) throw Error('Unavailable')
          if (action === 'pause') {
            paused ??= clock.now()
            clock.clear(timeout)
          } else if (action === 'resume') {
            if (paused === undefined) return
            origin += clock.now() - paused
            paused = undefined
            tick()
          } else throw Error('Unavailable')
        }
      }
    }
  }
}
