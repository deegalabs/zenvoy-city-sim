import {readFileSync} from 'node:fs'
import {agents, shops, duration} from './model.mjs'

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

// Compress idle gaps. Derive request and approval only from a recorded
// decision. Delivery and settlement each require their own input row.
export function schedule(input, group) {
  const queue = [], starts = new Map()
  let cursor = 0
  const add = (at, event) => queue.push({at, event})
  for (const [i,row] of input.entries()) {
    const {what, who, site, item, invoice, t, clock} = row
    const key = invoice ?? group ?? i
    const e = {...row, group:key}
    const request = {what:'request', who, site, item, invoice, group:key, t, clock}
    if (what === 'paid') {
      starts.set(key, cursor)
      add(cursor, request)
      add(cursor + duration.request, {...request, what:'checked'})
      add(cursor + duration.request + duration.checked, e)
      cursor += i < 24 ? 650 : 1600
    } else if (['delivered','underpaid','payout'].includes(what)) {
      const sent = starts.get(key) + duration.request + duration.checked + duration.paid
      const buyer = what === 'payout' ? undefined : row.to ?? input[i-1].who
      add(sent + (what === 'payout' ? duration.delivered + 1700 : 0), {...e, buyer})
      // Keep both instalments of the same invoice causally ordered.
      if (what === 'underpaid') cursor = sent + duration.underpaid
    } else if (what === 'refused') {
      add(cursor, {...request, walletOnly:true})
      add(cursor + duration.request, e)
      cursor += row.why === 'hijacked' && row.reason !== 'DomainNotAllowed' ? 600 : 1500
    } else {
      add(cursor, e)
      cursor += 1800
    }
  }
  return queue.sort((a,b) => a.at-b.at)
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
      timer = clock.set(tick, queue.length ? queue[0].at - elapsed : 3000)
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
          for (const step of schedule(events, 'visitor-' + ++visitor)) {
            queue.push({at:at + step.at, event:{...step.event, visitor:true}})
          }
          queue.sort((a,b) => a.at-b.at)
          tick()
        }
      }
    }
  }
}
