import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {EventEmitter} from 'node:events'
import {server} from './serve.mjs'
import {rows, sample, wallets, schedule, sampleWallet} from './sample.mjs'
import {newRun, apply, advance, piece, labels, describe, write, transactions, paymentKey, items, shops} from './model.mjs'
import {city, layout} from './city.mjs'

const read = file => readFileSync(new URL(file,import.meta.url),'utf8')
const summary = JSON.parse(read('data/out/summary.json'))
const plan = schedule(rows).map(({at,event},i) => ({at, e:{...event, run:1, seq:i+1}}))
const events = plan.map(step => step.e)
const fresh = () => newRun({run:1, source:'sample', wallets})
const total = (entries, fn) => entries.reduce((n,e) => n + fn(e),0)
const from = what => rows.filter(e => e.what === what)
const paid = from('paid')
const isPurchase = e => e.invoice && ['request','checked','paid','delivered'].includes(e.what)

// Run each assertion once against the real implementation and once with a
// particular fault injected. --break NAME runs that fault as an uncaught test.
const broken = process.argv[2] === '--break' && process.argv[3]
const checks = new Set()
function check(name, test) {
  checks.add(name)
  test(name === broken)
  assert.throws(() => test(true),assert.AssertionError,'Missed fault in '+name)
  console.log('PASS',name,'(fault caught)')
}

check('overlap', fault => {
  const active = new Map()
  let peak = 0, duringPayout = false
  for (const {at,e} of plan) {
    for (const [id,p] of active) if (p.end <= at) active.delete(id)
    if (e.what === 'payout' && active.size) duringPayout = true
    if (isPurchase(e)) {
      if (fault) active.clear()
      active.set(e.invoice,piece(e,at))
      peak = Math.max(peak, new Set([...active.values()].map(p => p.e.buyer ?? p.e.who)).size)
    }
  }
  assert.ok(peak >= 3,'Three different buyers must be in motion together')
  assert.ok(duringPayout)
  for (const payout of from('payout')) {
    const steps = plan.filter(x => x.e.invoice === payout.invoice)
    const delivery = steps.find(x => x.e.what === 'delivered')
    assert.ok(steps.at(-1).at > piece(delivery.e,delivery.at).end)
  }
})

check('refusal', fault => {
  const refused = events.filter(e => e.what === 'refused')
  assert.equal(refused.length,from('refused').length)
  for (const e of refused) {
    for (const step of events.filter(x => paymentKey(x)===paymentKey(e))) {
      assert.notEqual(fault ? 'coin' : piece(step,0).kind,'coin')
      for (const phone of [false,true]) {
        const board = layout(phone)
        assert.deepEqual(board.route(step).at(-1),board.positions['wallet-'+e.who])
      }
    }
    assert.match(describe(e),/^Refused · .+/)
  }
})

// Exercise the SVG renderer with a controllable frame clock, without a browser.
class Node {
  children = new Set()
  setAttribute(key,value) { this[key] = value }
  append(child) { this.children.add(child); child.parent = this }
  replaceChildren() { this.children.clear() }
  remove() { this.parent.children.delete(this) }
  *descendants() {
    for (const child of this.children) { yield child; yield* child.descendants() }
  }
}
check('delivery', fault => {
  const visitor = shops.flatMap(site => schedule(sampleWallet.buy(site),site).map(step=>step.event))
  const input = [...events,...visitor]
  assert.equal(input.filter(e=>e.what==='delivered').length,from('delivered').length+shops.length)
  let frame
  globalThis.document = {createElementNS:()=>new Node()}
  globalThis.requestAnimationFrame = fn => {frame=fn;return 1}
  globalThis.cancelAnimationFrame = () => {frame=undefined}
  try {
    for (const phone of [false,true]) for (const reduced of [false,true]) {
      globalThis.matchMedia = query => ({matches:query.includes('reduce') ? reduced : phone})
      const board = layout(phone), root = new Node(), map = city(root,()=>{})
      const at = ([x,y]) => 'translate('+x+' '+y+')'
      const cargo = () => [...root.descendants()].find(n=>n['data-kind']==='delivery')
      const label = () => [...root.descendants()].find(n=>n.textContent?.startsWith('Received:'))
      map.play(true)
      for (const e of input) {
        const rendered = fault && e.what==='delivered' ? {...e,buyer:'person'} : e
        map.add(rendered)
        if (e.what!=='delivered') {
          assert.ok(!label() && !cargo())
          map.clear()
          continue
        }
        const payer = input.find(p=>p.what==='paid' && paymentKey(p)===paymentKey(e))
        assert.equal(e.to,payer.who)
        const buyer = at(board.positions[payer.who])
        const {arrival} = board.motion(rendered,0,reduced)
        frame(0)
        if (!reduced) {
          assert.equal(cargo().transform,at(board.positions[e.who]))
          assert.ok(arrival>2000)
          frame(arrival-1)
          assert.ok(!label())
        } else assert.equal(arrival,0)
        for (const t of [arrival+1,arrival+999]) {
          frame(t)
          assert.equal(cargo().transform,buyer)
          assert.equal(label()?.textContent,'Received: '+items[e.item])
          assert.equal(label().parent.transform,buyer)
        }
        frame(arrival+1001)
        assert.ok(!label() && !cargo())
      }
    }
  } finally {
    for (const key of ['document','matchMedia','requestAnimationFrame','cancelAnimationFrame']) delete globalThis[key]
  }
})

function account(input) {
  const state = fresh()
  for (const e of input) apply(state,e)
  return state
}
check('totals', fault => {
  const s = account(events)
  if (fault) s.buyers['data-agent'].balance++
  for (const w of wallets) {
    const spending = paid.filter(e => e.who===w.name)
    const given = total(from('funded').filter(e => e.to===w.name),e=>e.zec)
    assert.equal(s.buyers[w.name].balance, w.balance+given-total(spending,e=>e.zec+e.fee))
    if (w.limit) assert.equal(s.buyers[w.name].used,total(spending,e=>e.zec+5000))
  }
  assert.equal(s.sales,from('delivered').length)
  assert.equal(s.zec,total(paid,e=>e.zec))
  assert.equal(s.usd,from('payout').reduce((n,e)=>n+BigInt(e.usd),0n))
  assert.equal(s.refusals,from('refused').length)
  for (const shop of summary.shops) {
    const store = s.stores[shop.name]
    assert.equal(store.sales,shop.sales)
    assert.equal(store.zec,Math.round(Number(shop.zec_in)*1e8))
    assert.equal(store.usd,BigInt(shop.usd_out.replace('.','')) * 10n**15n)
  }
  const w = s.buyers['data-agent']
  const {balance, used, limit} = w
  apply(s,{...sampleWallet.fund(w.name)[0],run:1,seq:events.length+1})
  assert.deepEqual([w.balance,w.used,w.limit],[balance+1000000,used,limit])
})

check('duplicates', fault => {
  const expected = account(events)
  const s = account([...events].reverse())
  for (const e of events) {
    if (fault) s.seen.delete(e.seq)
    apply(s,{...e})
    apply(s,{...e,run:0})
  }
  assert.equal(s.events.length,events.length)
  assert.deepEqual(s.stores,expected.stores)
  assert.deepEqual(s.payments,expected.payments)
  for (const [id,b] of Object.entries(s.buyers)) {
    assert.equal(b.balance,expected.buyers[id].balance)
    assert.equal(b.used,expected.buyers[id].used)
  }
  const split = s.payments.get('translator-6')
  assert.equal(split.filter(e=>e.what==='paid').length,2)
  assert.equal(split.filter(e=>e.what==='delivered').length,1)
})

check('markup', fault => {
  const input = '<img src=x onerror="alert(1)">'
  const target = {set innerHTML(_) {assert.fail('Markup parsed')}}
  const message = describe({what:'message',text:input})
  if (fault) target.innerHTML = message
  else write(target,message)
  assert.equal(target.textContent,input)
  for (const file of ['app.mjs','city.mjs','model.mjs']) {
    assert.doesNotMatch(read(file),/innerHTML|outerHTML|insertAdjacentHTML|document\.write/)
  }
  assert.deepEqual(transactions({invoice:'a',txid:input,bnb_tx_hash:'b'}),[['txid',input],['bnb_tx_hash','b']])
  assert.equal(events.flatMap(transactions).length,0)
})

function request(url,headers={}) {
  const res = Object.assign(new EventEmitter(),{
    chunks:[], setHeader(){},
    writeHead(status,fields){this.status=status;this.fields=fields;return this},
    write(data){this.chunks.push(data)}, end(body){this.body=body}
  })
  server.emit('request',{url,method:headers['x-session']?'POST':'GET',headers},res)
  return res
}
check('target', fault => {
  for (const target of ['//','//[','//example.org/events']) {
    assert.equal(request(fault ? '/' : target).status,400)
    assert.equal(request('/').status,200)
  }
})

check('scrollbars', fault => {
  const html = request('/').body
  assert.match(html,/<link rel="stylesheet" href="style\.css">/)
  const css = request('/style.css').body
  const preview = read('design/preview.html').match(/<style>([\s\S]*?)<\/style>/)[1]
  for (const source of [fault ? css.replace('#707988','white') : css,preview]) {
    const styles = source.replace(/\/\*[\s\S]*?\*\//g,'')
    const root = styles.match(/:root\s*\{([^}]*)\}/)?.[1] ?? ''
    assert.match(root,/color-scheme:\s*dark\s*;/)
    assert.match(root,/scrollbar-width:\s*thin\s*;/)
    assert.match(root,/scrollbar-color:\s*#707988\s+#0f1115\s*;/)
    assert.match(styles,/::-webkit-scrollbar-thumb:hover\s*\{[^}]*#98a2b3/)
  }
})
check('source', fault => {
  const stream = request('/events')
  try {
    const html = request('/').body
    assert.equal(stream.fields['Content-Type'],'text/event-stream')
    const meta = JSON.parse(stream.chunks[0].slice(6))
    assert.equal(meta.source,'sample')
    assert.deepEqual(labels,{
      sample:'Sample data. No payment happens here.',
      live:'Testnet. The characters are scripts. The coins have no value.',
      recording:'Recording of a testnet run.'
    })
    assert.ok(html.includes('id="label">'+labels[fault?'live':meta.source]+'</span>'))
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map(m=>m[1])
    assert.equal(new Set(ids).size,ids.length)
    const control = action => request('/control?action='+action,{'x-session':meta.session}).status
    assert.equal(control('pause'),204)
    assert.equal(control('resume'),204)
    assert.equal(control('fund&target=news-agent'),204)
    assert.equal(JSON.parse(stream.chunks.at(-1).slice(6)).what,'funded')
    assert.equal(control('buy&target=translator'),204)
    assert.equal(JSON.parse(stream.chunks.at(-1).slice(6)).what,'request')
  } finally { stream.emit('close') }
})

check('cleanup', fault => {
  // Drive the real loop with a virtual timer, including inter-run idle time.
  let now=0, next, run=0, count=0
  const clock = {
    now:()=>now,
    set(fn,ms){next=()=>{now+=ms;fn()}},
    clear(){next=null}
  }
  const active = new Set(), mounted = new Set()
  const boards = [layout(false),layout(true)]
  const stream = sample.open(e => {
    advance(active,now,()=>{},p=>{if(!fault) mounted.delete(p)})
    if (e.source) {
      if (run) assert.equal(count,events.length)
      assert.equal(active.size,0)
      assert.equal(mounted.size,0)
      count=0
      run=e.run
    } else if (run<=10) {
      count++
      for (const board of boards) assert.ok(board.route(e).flat().every(Number.isFinite))
      const p = piece(e,now)
      active.add(p)
      mounted.add(p)
    }
  },clock)
  for (let i=0;run<=10 && i<5000;i++) next()
  assert.equal(run,11)
  stream.close()
  assert.equal(next,null)
})
if (broken) assert.fail('Unknown check. Choose '+[...checks].join(', '))
