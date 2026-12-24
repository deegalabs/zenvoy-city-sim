import {readFileSync} from 'node:fs'
import {agents, shops} from './model.mjs'

const read = name => readFileSync(new URL('./data/out/' + name, import.meta.url), 'utf8')
export const rows = read('events.jsonl').trim().split('\n').map(line =>
  JSON.parse(line.replace(/"usd": (\d+)/, '"usd": "$1"')))
const summary = JSON.parse(read('summary.json'))
const units = v => Math.round(Number(v) * 1e8)
export const wallets = summary.agents.map(a => ({
  name:a.name, balance:units(a.start), limit:units(a.limit), told:a.told, maxFee:5000
})).concat({name:'person', balance:units(summary.person.start)})

const offers = {funding:1000000}
for (const site of shops) {
  const {item, zec, fee} = rows.find(e => e.what === 'paid' && e.site === site)
  offers[site] = {item, price:zec, fee}
}

// Only the adapter knows how a visitor action becomes source events.
// A visitor purchase has a local grouping key and no invoice or transaction ID.
export const sampleWallet = {
  fund(to) {
    if (!agents.includes(to)) throw Error('Unknown agent')
    return [{who:'visitor', what:'funded', to, zec:offers.funding}]
  },
  buy(site) {
    if (!shops.includes(site)) throw Error('Unknown shop')
    const {item, price:zec, fee} = offers[site]
    return [
      {who:'person', what:'paid', site, item, zec, fee},
      {who:site, what:'delivered', to:'person', item},
      {who:site, what:'payout', usd:String(BigInt(zec) * 500000000000n)}
    ]
  }
}

// The generator owns the network parameters (seconds). Replay time is in ms.
const {firstBlock, blockInterval, confirmations} = summary.network
const period = blockInterval * 1000
const depthTime = (firstBlock + (confirmations - 1) * blockInterval) * 1000
const lead = 14000 // synthetic request and wallet steps before a recorded decision
const firstPulse = (lead + firstBlock * 1000) % period || period
const pulseAt = block => firstPulse + (block - 1) * period
const blockAt = at => 1 + (at - firstPulse) / period
const paymentSlot = earliest => lead + Math.ceil((earliest - lead) / period) * period

// Align full payments to one block clock. Within each invoice, translate
// all recorded times by a single offset, including any earlier instalment.
function purchases(input, group, start) {
  const queue = [], starts = new Map(), full = new Map()
  const add = (at, event) => queue.push({at, event})
  for (const row of input) if (row.what === 'paid') full.set(row.invoice ?? group, row)
  let cursor = start
  for (const [i,row] of input.entries()) {
    const {what, who, site, item, invoice, t, clock} = row
    const key = invoice ?? group ?? i
    const e = {...row, group:key}
    const request = {what:'request', who, site, item, invoice, group:key, t, clock}
    if (what === 'paid') {
      const final = full.get(key)
      if (!starts.has(key)) {
        const span = ((final.t ?? 0) - (t ?? 0)) * 1000
        const at = paymentSlot(cursor + lead + span)
        starts.set(key, {at, t:final.t, who})
        cursor = at - span - lead + 10000
      }
      const origin = starts.get(key)
      const at = t == null ? origin.at : origin.at + (t - origin.t) * 1000
      add(t == null ? start : at - lead, request)
      add(at - 4000, {...request, what:'checked'})
      add(at, e)
      if (row === final) {
        const first = blockAt(at + firstBlock * 1000)
        for (let count = 1; count <= confirmations; count++) {
          const block = first + count - 1
          add(pulseAt(block), {what:'confirmation', who:'zcash', invoice, group:key,
            block, count, required:confirmations})
        }
      }
    } else if (['delivered','underpaid','payout'].includes(what)) {
      const origin = starts.get(key)
      const payout = what === 'payout'
      const offset = t == null ? (payout ? depthTime : 0) : (t - origin.t) * 1000
      if (payout && offset < depthTime) {
        throw Error('Payout before confirmation depth for ' + key)
      }
      add(origin.at + offset, payout ? e : {...e, buyer:row.to ?? origin.who})
    } else if (what === 'refused') {
      add(cursor, {...request, walletOnly:true})
      add(cursor + 2000, e)
      cursor += row.why === 'hijacked' ? 2500 : 10000
    } else {
      add(cursor, e)
      cursor += 10000
    }
  }
  return queue
}

// Emit a pulse even on empty blocks. For ties, the block precedes its
// confirmations, and those precede any payouts on that block.
function order(queue, lastBlock = 0) {
  const end = Math.max(...queue.map(step => step.at))
  for (let block = lastBlock + 1; pulseAt(block) <= end; block++) {
    queue.push({at:pulseAt(block), event:{what:'block', who:'zcash', block}})
  }
  const priority = {block:0, confirmation:1}
  return queue.sort((a,b) => a.at-b.at || (priority[a.event.what] ?? 2) - (priority[b.event.what] ?? 2))
}

export function schedule(input, group) {
  return order(purchases(input, group, 0))
}

export const sample = {
  name:'sample',
  open(send, clock = {now:() => performance.now(), set:setTimeout, clear:clearTimeout}) {
    let available, run = 0, seq, queue, timer, last, elapsed, paused = false, visitor = 0
    function reset() {
      queue = schedule(rows)
      elapsed = 0
      last = clock.now()
      seq = 0
      // Keep enough of the sample NoirWallet balance for the recorded payments.
      available = units(summary.person.end)
      send({source:sample.name, run:++run, wallets, offers})
    }
    function tick() {
      clock.clear(timer)
      if (paused) return
      const now = clock.now()
      elapsed += now - last
      last = now
      if (!queue.length) reset()
      while (queue.length && queue[0].at <= elapsed) {
        send({...queue.shift().event, run, seq:++seq})
      }
      timer = clock.set(tick, queue.length ? queue[0].at - elapsed : 12000)
    }
    reset()
    tick()
    return {
      close() { clock.clear(timer) },
      control(action, target) {
        if (action === 'pause') {
          if (!paused) elapsed += clock.now() - last
          paused = true
          clock.clear(timer)
        } else if (action === 'resume') {
          last = clock.now()
          paused = false
          tick()
        } else {
          if (paused || !['fund','buy'].includes(action)) throw Error('Unavailable')
          const events = sampleWallet[action](target)
          if (action === 'buy') {
            const cost = events[0].zec + events[0].fee
            if (cost > available) throw new RangeError('Insufficient sample funds')
            available -= cost
          }
          const at = elapsed + clock.now() - last
          const lastBlock = queue.findLast(s => s.event.what === 'block')?.event.block ?? Math.floor(blockAt(at))
          for (const step of purchases(events, 'visitor-' + ++visitor, at)) {
            queue.push({at:step.at, event:{...step.event, visitor:true}})
          }
          order(queue, lastBlock)
          tick()
        }
      }
    }
  }
}
