import {closeSync, openSync, writeFileSync} from 'node:fs'
import {validEvent, validHeader} from './events.mjs'

function line(value, valid) {
  if (!valid(value)) throw Error('Invalid feed entry')
  return JSON.stringify(value)+'\n'
}

export function feedWriter(path, header) {
  const first = line(header,validHeader)
  let fd
  try { fd = openSync(path,'ax',0o600) }
  catch { throw Error('Cannot create feed. Use a new file.') }

  function write(text) {
    try { writeFileSync(fd,text) }
    catch { throw Error('Cannot write feed') }
  }
  function close() { closeSync(fd) }
  try { write(first) }
  catch (error) { close(); throw error }
  return {append:event=>write(line(event,validEvent)), close}
}
