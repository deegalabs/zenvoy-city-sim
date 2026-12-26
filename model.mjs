// Common stream contract. Sequence numbers belong to a run, never to a chain.
export const labels = {
  sample: 'Sample data. No payment happens here.',
  live: 'Testnet. The characters are scripts. The coins have no value.',
  recording: 'Recording of a testnet run.'
}
export function labelFor(source) {
  if (typeof source !== 'string' || !Object.hasOwn(labels,source) || !labels[source]?.trim()) {
    throw Error('Unknown source or missing label')
  }
  return labels[source]
}
export const agents = ['news-agent', 'data-agent', 'support-agent']
export const shops = ['newspaper', 'data-shop', 'translator']
export const names = {
  zcash: 'Zcash network',
  'news-agent': 'News agent', 'data-agent': 'Data agent', 'support-agent': 'Support agent',
  newspaper: 'Newspaper', 'data-shop': 'Data shop', translator: 'Translator',
  person: 'A person', visitor: 'Visitor', scammer: 'Scammer', owner: 'Owner', 'scam-site': 'Scam site'
}
export const items = {article: 'article', 'price-table': 'price table', report: 'report', page: 'translation', prize: 'prize'}
export const rules = {
  Paused: 'Wallet paused', DomainNotAllowed: 'Shop not allowed', PayToMismatch: 'Wrong address',
  ExceedsPerCall: 'Price above limit', ExceedsResourcePrice: 'Item too costly',
  RateLimited: 'Too many requests', ExceedsDailyBudget: '24-hour limit', InsufficientFunds: 'Low balance'
}
export const zec = n => (n / 1e8).toFixed(8).replace(/0{1,4}$/, '') + ' ZEC'
export function dollars(n) {
  const s = String(n).padStart(19, '0')
  return '$' + s.slice(0,-18) + '.' + s.slice(-18).replace(/0{1,15}$/, '')
}

export const blockEvent = e => e.what === 'block' || e.what === 'confirmation'

export function newRun({run, source, wallets, offers, controls = [], hasBlocks = source === 'sample'}) {
  const label = labelFor(source)
  const buyers = Object.fromEntries(wallets.map(w => [w.name, {...w, used: 0, ledger: []}]))
  const stores = Object.fromEntries(shops.map(k => [k, {sales: 0, zec: 0, usd: 0n}]))
  return {run, source, label, controls, offers, buyers, stores, events: [], payments: new Map(), seen: new Set(),
    waiting: new Map(), block: null, hasBlocks,
    sales: 0, zec: 0, usd: 0n, refusals: 0, time: 0}
}

export function apply(state, e) {
  if (state.run !== e.run || state.seen.has(e.seq)) return false
  const key = paymentKey(e)
  const steps = state.payments.get(key) ?? []
  // A premature payout cannot move a piece or credit the till. Allow a retry.
  if (e.what === 'payout' && !steps.some(s => s.what === 'confirmation' &&
      s.seq < e.seq && s.count > 0 && s.count === s.required)) return false
  state.seen.add(e.seq)
  state.events.unshift(e)
  if (e.what === 'block') state.block = e.block
  const buyer = state.buyers[e.who]
  if (e.what === 'paid') {
    buyer.balance -= e.zec + (e.fee ?? 0)
    buyer.ledger.push({t: e.t, cost: e.zec + (buyer.maxFee ?? e.fee ?? 0)})
    state.stores[e.site].zec += e.zec
    state.zec += e.zec
  }
  if (e.what === 'funded') {
    if (e.who === 'person') buyer.balance -= e.zec + e.fee
    state.buyers[e.to].balance += e.zec
  }
  if (e.what === 'refused') state.refusals++
  if (e.what === 'paused') state.buyers[e.agent].paused = true
  if (e.what === 'delivered') {
    state.stores[e.who].sales++
    state.sales++
  }
  if (e.what === 'payout') {
    state.stores[e.who].usd += BigInt(e.usd)
    state.usd += BigInt(e.usd)
  }
  state.time = Math.max(state.time, e.t ?? 0)
  for (const w of Object.values(state.buyers)) {
    w.ledger = w.ledger.filter(entry => entry.t > state.time - 86400)
    w.used = w.ledger.reduce((sum, entry) => sum + entry.cost, 0)
  }
  state.payments.set(key, steps)
  steps.push(e)
  steps.sort((a,b) => a.seq - b.seq)
  if (!state.hasBlocks && blockEvent(e)) {
    state.hasBlocks = true
    // A live stream can start reporting blocks after the first deliveries.
    for (const [id,history] of state.payments) updateWaiting(state,id,history)
  } else updateWaiting(state,key,steps)
  return true
}

function updateWaiting(state,key,steps) {
  const last = steps.findLast(s => ['paid','underpaid','confirmation','payout'].includes(s.what) ||
    (!state.hasBlocks && s.what === 'delivered'))
  if (last?.what === 'paid' || last?.what === 'confirmation') {
    const paid = steps.findLast(s => s.what === 'paid')
    if (paid) state.waiting.set(key, {paid, status:confirmationText(last)})
  } else state.waiting.delete(key)
}

export const paymentKey = e => e.what === 'block' ? 'block-' + e.block : e.invoice ?? e.group ?? e.seq
export const confirmationText = e => e.what === 'confirmation' ? e.count+' of '+e.required : 'Waiting for block'
export const tone = what => ({
  block:'gold', confirmation:'gold',
  paid:'gold', funded:'gold', checked:'gold', payout:'blue', refused:'red', delivered:'delivery'
})[what] ?? ''

// Project the newest-first feed without changing the individual payment steps.
// Wallet-only requests accompany refusals and would split every burst.
export function activityRows(events, history=false) {
  const rows = [], blocks = new Map()
  for (const e of events) {
    if (e.what==='block' || (!history && e.walletOnly)) continue
    if (e.what==='confirmation') {
      if (!blocks.has(e.block)) {
        const advances = []
        rows.push({...e,advances})
        blocks.set(e.block,advances)
      }
      blocks.get(e.block).push(e)
    } else if (!history && e.what==='refused') {
      const prev = rows.at(-1)
      if (prev?.what==='refused' && prev.who===e.who && prev.reason===e.reason) prev.times++
      else rows.push({...e,times:1})
    } else rows.push(e)
  }
  return rows
}

export function describe(e) {
  const item = items[e.item] ?? e.item
  const product = (item === 'article' ? 'an ' : 'a ') + item
  switch (e.what) {
    case 'request': return 'Requested ' + product
    case 'checked': return e.who === 'person' ? 'Approved in NoirWallet' : 'Zenvoy402 checked the rules'
    case 'paid': return 'Sent ' + zec(e.zec)
    case 'delivered': {
      const recipient = e.buyer ?? e.to
      return 'Delivered '+product+' to '+(recipient==='person' ? e.visitor?'you':'a person' : names[recipient])
    }
    case 'block': return 'Block ' + e.block
    case 'confirmation': {
      const n = e.advances?.length
      return n ? 'Block '+e.block+' · '+n+(n===1?' payment':' payments')+' advanced'
        : confirmationText(e) + ' · Block ' + e.block
    }
    case 'payout': return 'Received ' + dollars(e.usd) + ' in test dollars'
    case 'refused': return 'Refused · ' + (rules[e.reason] ?? e.reason) + (e.times>1 ? ' · '+e.times+' times' : '')
    case 'funded': return 'Gave ' + zec(e.zec) + ' to ' + names[e.to]
    case 'paused': return 'Paused the news wallet'
    case 'message': return e.text
    case 'cancelled': return 'Cancelled the purchase'
    case 'underpaid': return 'Still needs ' + zec(e.missing)
  }
}

// Travel is purely visual. A delivery stays at its destination for one second.
export function piece(e, start, travelMs) {
  const kind = {request:'ask', checked:'check', paid:'coin', delivered:'delivery', payout:'usd',
    funded:'coin', refused:'stop', message:'page', paused:'pause', cancelled:'cancel', underpaid:'ask'}[e.what]
  const arrival = start + travelMs
  return {e, kind, start, arrival, end: arrival + (e.what === 'delivered' ? 1000 : 0)}
}
export function advance(pieces, now, render, remove) {
  for (const p of pieces) {
    if (now >= p.end) {
      remove(p)
      pieces.delete(p)
    } else render(p, now >= p.arrival ? 1 : (now-p.start)/(p.arrival-p.start))
  }
}

// All event copy and IDs go through the same text-only DOM operation.
export function write(element, value) {
  element.textContent = String(value)
  return element
}

export const el = (parent, tag, text, cls) => {
  const node = document.createElement(tag)
  if (text != null) write(node,text)
  if (cls) node.className = cls
  parent.append(node)
  return node
}

export function transactions(e) {
  return Object.entries(e).filter(([key,value]) =>
    typeof value === 'string' && value && /^(?:(?:zec|zcash|bnb|pay(?:out|ment)?)_?)?(?:tx|transaction)_?(?:id|hash)$/i.test(key))
}
