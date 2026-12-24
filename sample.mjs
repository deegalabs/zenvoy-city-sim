import {readFileSync} from 'node:fs'
import {agents, shops} from './model.mjs'

const read = name => readFileSync(new URL('./data/out/' + name, import.meta.url), 'utf8')
export const rows = read('events.jsonl').trim().split('\n').map(line =>
  JSON.parse(line.replace(/"usd": (\d+)/, '"usd": "$1"')))
const summary = JSON.parse(read('summary.json'))
const units = v => Math.round(Number(v) * 1e8)
// Leave room for one visitor transfer per agent alongside the scripted day.
const offers = {funding:1000000, fundingFee:rows.find(e => e.what === 'paid').fee}
const extra = agents.length * (offers.funding + offers.fundingFee)
export const wallets = summary.agents.map(a => ({
  name:a.name, balance:units(a.start), limit:units(a.limit), told:a.told, maxFee:5000
})).concat({name:'person', balance:units(summary.person.start) + extra})

for (const site of shops) {
  const {item, zec, fee} = rows.find(e => e.what === 'paid' && e.site === site)
  offers[site] = {item, price:zec, fee}
}

// Source events for actions already approved in the visitor dialog.
// A visitor purchase has a local grouping key and no invoice or transaction ID.
export const visitorEvents = {
  fund(to) {
    if (!agents.includes(to)) throw Error('Unknown agent')
    return [{who:'person', what:'funded', to, zec:offers.funding, fee:offers.fundingFee}]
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
const {minAge, blockInterval, confirmations} = summary.network
const period = blockInterval * 1000
const lead = summary.requestLead * 1000
const pulseAt = block => block * period
const blockAt = at => at / period

// Only visitor payments need a new mining time. Recorded purchases carry
// their own start and mining times. Translate the whole invoice together.
function purchases(input, group, start) {
  const queue = [], starts = new Map()
  const add = (at, event) => queue.push({at, event})
  for (const [i,row] of input.entries()) {
    const {what, who, site, item, invoice, t, clock} = row
    const key = invoice ?? group ?? i
    const e = {...row, group:key}
    const request = {what:'request', who, site, item, invoice, group:key, t, clock}
    const recorded = t != null
    const at = recorded ? row.replay * 1000 : start
    if (what === 'paid') {
      if (!starts.has(key)) starts.set(key, {at, t, who})
      const origin = starts.get(key)
      const sent = origin.at + (recorded ? (t - origin.t) * 1000 : 0)
      // Visitors have already requested the item and approved it in the dialog.
      if (recorded) {
        add(sent - lead, request)
        add(sent - 4000, {...request, what:'checked'})
      }
      add(sent, e)
    } else if (['delivered','underpaid','payout'].includes(what)) {
      const origin = starts.get(key)
      const time = recorded ? origin.at + (t - origin.t) * 1000 : origin.at
      if (what === 'payout') {
        if (recorded && time !== origin.due) throw Error('Payout before confirmation depth or off block for ' + key)
        add(origin.due, e)
        continue
      }
      // Allow the visitor's coin to reach the till before the shop sends the item.
      add(recorded ? time : time + 8000, {...e, buyer:row.to ?? origin.who})
      if (what === 'delivered') {
        const first = recorded ? blockAt(origin.at + (row.mined - origin.t) * 1000)
          : Math.ceil(blockAt(time + minAge * 1000))
        for (let count = 1; count <= confirmations; count++) {
          const block = first + count - 1
          add(pulseAt(block), {what:'confirmation', who:'zcash', invoice, group:key,
            block, count, required:confirmations})
        }
        origin.due = pulseAt(first + confirmations - 1)
      }
    } else {
      if (what === 'refused') add(at - 2000, {...request, walletOnly:true})
      add(at, e)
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
      available = units(summary.person.end) + extra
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
          const events = visitorEvents[action](target)
          const cost = events[0].zec + events[0].fee
          if (cost > available) throw new RangeError('Insufficient sample funds')
          available -= cost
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
