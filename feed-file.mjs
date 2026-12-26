import {closeSync, constants, fstatSync, openSync, readSync} from 'node:fs'
import {validHeader, validEvent} from './events.mjs'

export const timer = {
  now:() => performance.now(), set:(fn,ms) => setTimeout(fn,ms), clear:id => clearTimeout(id)
}

// Keep byte offsets, including across a split UTF-8 character. Once a line
// overflows, discard through its newline without growing the buffer.
export function feedFile(path, header, event) {
  const chunk = Buffer.alloc(65536), line = Buffer.alloc(4096)
  let identity, modified, tail = Buffer.alloc(0)
  let offset = 0, length = 0, first = true, ready = false, dropped = 0
  function finish() {
    let value
    if (length <= line.length) {
      try { value = JSON.parse(line.toString('utf8',0,length)) }
      catch {} // Count only. Even parser error messages can contain private data.
    }
    length = 0
    if (first) {
      first = false
      ready = validHeader(value)
      if (ready) return header(value)
    } else if (ready && validEvent(value)) return event(value)
    dropped++
  }
  function read(fd) {
    const stat = fstatSync(fd)
    if (!stat.isFile()) {
      if (identity) return
      throw Error('FEED_FILE must be a regular file')
    }
    const id = [stat.dev,stat.ino,stat.birthtimeMs].join('/')
    if (identity === id && stat.size === offset && stat.mtimeMs === modified) return
    // A truncate and rewrite can already be past our offset by the next poll.
    if (identity !== id || stat.size < offset ||
        readSync(fd,chunk,0,tail.length,offset-tail.length) !== tail.length ||
        !chunk.subarray(0,tail.length).equals(tail)) {
      identity = id
      offset = length = 0
      first = true
      ready = false
    }
    modified = stat.mtimeMs
    while (offset < stat.size) {
      const n = readSync(fd,chunk,0,Math.min(chunk.length,stat.size-offset),offset)
      if (!n) break
      offset += n
      for (let i=0;i<n;i++) {
        if (chunk[i] === 10) finish()
        else if (length < line.length) line[length++] = chunk[i]
        else length = line.length + 1
      }
    }
    tail = Buffer.alloc(Math.min(128,offset))
    readSync(fd,tail,0,tail.length,offset-tail.length)
  }
  function poll() {
    let fd
    try {
      fd = openSync(path,constants.O_RDONLY | constants.O_NONBLOCK)
      read(fd)
    } catch (error) {
      if (!error.syscall && fd !== undefined) throw error
      if (!identity) throw Error('FEED_FILE must point to a readable regular file')
      // Temporary read failure during rotation. Keep the last good state.
    } finally {
      if (fd !== undefined) closeSync(fd)
    }
  }
  poll()
  return {poll, get dropped() { return dropped }}
}
