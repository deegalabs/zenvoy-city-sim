import {sample} from './sample.mjs'

// Runs the sample day inside the page, with no server. See feed.mjs.
export function connect(message) {
  let stream
  // Start after the page has finished setting up, as a real connection would.
  queueMicrotask(() => {
    stream = sample.open(e => message(structuredClone(e.source ? {...e, session:'page'} : e)))
  })
  return async (session, action, target) => {
    try { stream.control(action, target) }
    catch (error) {
      if (error instanceof RangeError) return false
      throw error
    }
    return true
  }
}
