import {readFileSync} from 'node:fs'

// The simulated day written by data/sim.py. The static build replaces this
// module with one that holds the same text.
const read = name => readFileSync(new URL('./data/out/' + name, import.meta.url), 'utf8')
export const events = read('events.jsonl')
export const summary = read('summary.json')
