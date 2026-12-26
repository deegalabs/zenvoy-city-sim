import {closeSync, fstatSync, lstatSync, openSync, realpathSync, statSync} from 'node:fs'
import {basename, dirname, isAbsolute, join, resolve} from 'node:path'

// Resolve directory aliases without following the final entry, even a dangling link.
export function newStopPath(path,name='stopFile',feed) {
  if (typeof path !== 'string' || !isAbsolute(path) || path.includes('\0') || path.endsWith('/')) {
    throw Error(name+' must be an absolute file path')
  }
  const conflict = name+' must be separate from FEED_FILE'
  if (feed && resolve(path) === resolve(feed)) throw Error(conflict)
  let entry, dir
  try {
    entry = lstatSync(path,{throwIfNoEntry:false})
    // A missing entry can also mean the parent disappeared. Check it last.
    dir = realpathSync.native(dirname(path))
    if (!statSync(dir).isDirectory()) throw Error()
  } catch { throw Error('Cannot check '+name+' or its directory') }
  const file = join(dir,basename(path))
  if (feed && file === realpathSync.native(feed)) throw Error(conflict)
  if (entry) throw Error(name+' already exists. A new run needs a stop file that does not exist yet.')
  return file
}

export function mayContinue(path) {
  try { newStopPath(path); return true }
  catch { return false }
}

export function stopWriter(path,feed) {
  newStopPath(path,'STOP_FILE',feed)
  // Keep the inode in use so unlinking and recreating cannot look like a retry.
  let fd
  function close() {
    if (fd !== undefined) closeSync(fd)
    fd = undefined
  }
  function request() {
    let next
    try { next = openSync(path,'wx',0o600) }
    catch (error) {
      if (error.code !== 'EEXIST' || fd === undefined) throw error
    }
    if (next !== undefined) {
      close()
      fd = next
    }
    const created = fstatSync(fd,{bigint:true}), current = lstatSync(path,{bigint:true})
    if (current.dev !== created.dev || current.ino !== created.ino) throw Error('Stop file replaced')
  }
  return {request,close}
}
