import {lstatSync, statSync} from 'node:fs'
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
