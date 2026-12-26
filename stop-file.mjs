import {closeSync, lstatSync, openSync, statSync} from 'node:fs'
import {dirname} from 'node:path'

export function mayContinue(path) {
  try { lstatSync(path) }
  catch (error) {
    // ENOENT can also mean a parent directory disappeared.
    if (error.code === 'ENOENT') {
      try { return statSync(dirname(path)).isDirectory() }
      catch { return false }
    }
  }
  return false
}

export function requestStop(path) {
  try { closeSync(openSync(path,'wx',0o600)) }
  catch (error) {
    // Other entries also block mayContinue, but only a file is a successful request.
    if (error.code !== 'EEXIST' || !lstatSync(path).isFile()) throw error
  }
}
