import assert from 'node:assert/strict'
import {readFileSync, writeFileSync, appendFileSync, mkdtempSync, renameSync, rmSync} from 'node:fs'
import {EventEmitter} from 'node:events'
import {server, policy, selectSource} from './serve.mjs'
import {live, historyLimit} from './live.mjs'
import {recording} from './recording.mjs'
import {validEvent} from './events.mjs'
import {files} from './build.mjs'
import {connect} from './feed-sample.mjs'
import {rows, sample, wallets, schedule, visitorEvents} from './sample.mjs'
import {newRun, apply, advance, piece, labels, describe, write, transactions, paymentKey, items, shops, names, activityRows} from './model.mjs'
import {visitorActions} from './actions.mjs'
import {city, layout} from './city.mjs'

const read = file => readFileSync(new URL(file,import.meta.url),'utf8')
const summary = JSON.parse(read('data/out/summary.json'))
const plan = schedule(rows).map(({at,event},i) => ({at, e:{...event, run:1, seq:i+1}}))
const events = plan.map(step => step.e)
const fresh = () => newRun({run:1, source:'sample', wallets})
const total = (entries, fn) => entries.reduce((n,e) => n + fn(e),0)
const from = what => rows.filter(e => e.what === what)
const paid = from('paid')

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

check('opening', fault => {
  const run = replay()
  run.until(45000)
  run.close()
  const buyers = new Set(run.log.filter(({e}) => e.what==='paid' && !(fault && e.who==='person')).map(({e}) => e.who))
  assert.deepEqual(buyers,new Set(wallets.map(w=>w.name)))
})

check('overlap', fault => {
  const active = new Map()
  let peak = 0, duringPayout = false
  for (const {e} of plan) {
    if (e.what === 'payout') {
      active.delete(e.invoice)
      if (active.size) duringPayout = true
    }
    if (e.what === 'paid') {
      if (fault) active.clear()
      active.set(e.invoice,e.who)
      // Up to 95 seconds to payout at the fastest cadence, plus the split invoice.
      assert.ok(active.size <= Math.ceil(95000/8000) + 1)
      assert.ok(new Set(active.values()).size <= 4)
      peak = Math.max(peak, new Set(active.values()).size)
    }
  }
  assert.ok(peak >= 3,'Three different buyers must have purchases in progress together')
  assert.ok(duringPayout)
  assert.equal(active.size,0)
})

const travels = e => !['block','confirmation'].includes(e.what)
check('travel', fault => {
  for (const phone of [false,true]) {
    const board = layout(phone)
    for (const e of events.filter(travels)) {
      const {points,start,arrival} = board.motion(e,1234,false)
      let distance = 0
      for (let i=1;i<points.length;i++) {
        distance += Math.hypot(points[i][0]-points[i-1][0],points[i][1]-points[i-1][1])
      }
      const expected = Math.max(1500,distance / 140 * 1000)
      assert.ok(Math.abs(arrival-start-(fault?2000:expected))<1e-6,e.what)
    }
  }
})

// Drive the same source and control methods used by SSE, including time spent paused.
function virtualClock() {
  let now = 0, timer
  return {
    now:()=>now,
    get scheduled() { return Boolean(timer) },
    set(fn,ms) { timer = {fn,at:now+ms} },
    clear() { timer = null },
    until(end) {
      while (timer && timer.at <= end) {
        const {at,fn} = timer
        timer = null
        now = at
        fn()
      }
      now = end
    }
  }
}
function replay(source = sample, clock = virtualClock()) {
  const log = []
  const stream = source.open(e => log.push({at:clock.now(),e}),clock)
  return {log,until:clock.until,...stream}
}

function day() {
  const run = replay()
  run.until(plan.at(-1).at)
  run.close()
  return run.log.slice(1)
}

for (const [field,minimum] of [['who',3],['site',2]]) {
  check(field==='who'?'active-buyers':'active-shops', fault => {
    const state = fresh(), log = day()
    const hijack = log.find(s=>s.e.why==='hijacked' && s.e.site==='newspaper').at
    const sends = log.filter(s=>s.e.what==='paid')
    // A sliding window can lose activity only when an event leaves its left edge.
    let cursor = 0
    for (const start of [0,...new Set(log.map(s=>s.at+1))]) {
      if (start+60000>hijack) break
      while (log[cursor].at<start) apply(state,log[cursor++].e)
      const active = [...state.waiting.values()].map(w=>w.paid)
      for (const {at,e} of sends) if (at>=start && at<start+60000) active.push(e)
      if (fault && start>150000) active.fill(active[0])
      assert.ok(new Set(active.map(e=>e[field])).size>=minimum,field+' at '+start)
    }
  })
}

check('cadence', fault => {
  const starts = new Map()
  for (const {at,e} of day()) {
    if (e.what==='paid' && !starts.has(e.invoice)) starts.set(e.invoice,at)
  }
  const times = [...starts.values()]
  if (fault) times[2] += 3000
  for (let i=1;i<times.length;i++) {
    const gap = times[i]-times[i-1]
    assert.ok(gap>=8000 && gap<=12000,'Purchase gap '+gap)
  }
  assert.deepEqual([...starts.keys()],[...new Set(paid.map(e=>e.invoice))])
  const ordinary = paid.filter(e=>e.who==='person' && e.invoice!==from('underpaid')[0].invoice)
  assert.deepEqual(new Set(ordinary.map(e=>e.site)),new Set(shops))
  assert.ok(total(paid.filter(e=>e.who==='person'),e=>e.zec+e.fee)<=wallets.find(w=>w.name==='person').balance)
})

check('burst', fault => {
  const log = day()
  const attempts = log.filter(({e})=>e.why==='hijacked' && e.site==='newspaper')
  assert.equal(attempts.length,40)
  if (fault) attempts[3].at += 1500
  for (let i=1;i<attempts.length;i++) assert.equal(attempts[i].at-attempts[i-1].at,1000)
  const others = log.filter(({at,e})=>at>attempts[0].at && at<attempts.at(-1).at && e.what==='paid')
  assert.equal(new Set(others.map(s=>s.e.who)).size,3)
})

check('depth', fault => {
  const state = fresh()
  const paidOut = new Set()
  for (const e of events) {
    if (e.what==='confirmation' && e.count===3 && fault) continue
    if (e.what==='payout') {
      const steps = state.payments.get(paymentKey(e))
      assert.deepEqual(steps.filter(s=>s.what==='confirmation').map(s=>s.count),[1,2,3])
      paidOut.add(e.invoice)
    }
    assert.ok(apply(state,e))
    if (e.what==='paid') {
      const payout = events.find(p=>p.what==='payout' && p.invoice===e.invoice)
      assert.equal(apply(state,payout),false)
      assert.equal(state.waiting.get(e.invoice).status,'Waiting for block')
    }
  }
  assert.equal(paidOut.size,from('payout').length)
  assert.equal(state.waiting.size,0)
  assert.throws(()=>schedule(rows.map(e=>e.what==='payout'?{...e,t:e.t-1}:e)),/before confirmation/)
})

check('intervals', fault => {
  const log = day()
  for (const payout of from('payout')) {
    const steps = log.filter(s=>s.e.invoice===payout.invoice)
    const payment = steps.findLast(s=>s.e.what==='paid')
    const sent = steps.find(s=>s.e.what==='payout')
    if (fault) sent.at -= 1000
    assert.equal(sent.at-payment.at,(payout.t-payment.e.t)*1000)
    for (const {at,e} of steps.filter(s=>['paid','underpaid','delivered','payout'].includes(s.e.what))) {
      assert.equal(at-payment.at,(e.t-payment.e.t)*1000)
    }
    const delivery = steps.find(s=>s.e.what==='delivered')
    assert.equal(delivery.at,payment.at)
    const {item,to} = delivery.e
    const recipient = to==='person' ? 'a person' : names[to]
    assert.equal(describe(delivery.e),'Delivered '+(item==='article'?'an ':'a ')+items[item]+' to '+recipient)
  }
  // A later row must move the event by the same amount, even with identical routes.
  const first = rows.filter(e=>e.invoice===paid[0].invoice)
  const delay = what => first.map(e=>e.what===what?{...e,t:e.t+7}:e)
  const later = schedule(delay('delivered'))
  assert.equal(later.find(s=>s.event.what==='delivered').at-later.find(s=>s.event.what==='paid').at,7000)
  assert.throws(()=>schedule(delay('payout')),/off block/)
})

check('blocks', fault => {
  const run = replay()
  run.until(1234)
  run.control('buy','newspaper')
  run.until(plan.at(-1).at)
  run.close()
  let pulse, count = 0
  const first = new Map()
  for (const {e,at} of run.log) {
    const key = paymentKey(e)
    if (e.what==='block') {
      if (pulse) assert.equal(at-pulse.at,25000)
      pulse = {at,block:e.block}
    }
    if (e.what==='confirmation') {
      assert.equal(e.required,3)
      assert.equal(e.block,pulse.block)
      assert.equal(fault?at+1:at,pulse.at)
      if (e.count===1) first.set(key,at)
      assert.equal(at-first.get(key),(e.count-1)*25000)
      count++
    }
    if (e.what==='payout') assert.equal(at,first.get(key)+50000)
  }
  assert.equal(count,3*(from('payout').length+1))
})

check('mining', fault => {
  const run = replay()
  // A visitor just on the cutoff and another one millisecond too late.
  for (const at of [30000,30001]) {
    run.until(at)
    run.control('buy','newspaper')
  }
  run.until(plan.at(-1).at)
  run.close()
  const sent = new Map(), waits = []
  for (const {at,e} of run.log) {
    const key = paymentKey(e)
    if (e.what==='paid') sent.set(key,at)
    if (e.what!=='confirmation' || e.count!==1) continue
    const age = at - sent.get(key) + (fault ? 25000 : 0)
    assert.ok(age>=20000 && age<=45000,'Mining delay '+age)
    assert.equal(at,Math.ceil((sent.get(key)+20000)/25000)*25000)
    waits.push(age)
  }
  assert.equal(waits.length,from('delivered').length+2)
  assert.ok(waits.includes(20000) && waits.includes(44999))
})

check('payout-block', fault => {
  const final = new Map()
  let pulse, count = 0
  for (const {at,e} of day()) {
    if (e.what==='block') pulse = {at,block:e.block}
    if (e.what==='confirmation' && e.count===3 && e.required===3) {
      final.set(e.invoice,{at,block:e.block})
    }
    if (e.what==='payout') {
      assert.deepEqual(final.get(e.invoice),pulse)
      assert.equal(fault ? at+1 : at,pulse.at)
      final.delete(e.invoice)
      count++
    }
  }
  assert.equal(count,from('delivered').length)
  assert.equal(final.size,0)
})

check('pause', fault => {
  const run = replay()
  const first = plan.find(s=>s.e.what==='confirmation').at
  run.until(first-1)
  const before = run.log.length
  if (!fault) run.control('pause')
  run.until(first+59999)
  assert.equal(run.log.length,before)
  run.control('resume')
  run.until(first+60000)
  assert.deepEqual(run.log.slice(before,before+2).map(s=>s.e.what),['block','confirmation'])
  run.until(first+110000)
  const sent = run.log.find(s=>s.e.what==='payout')
  assert.equal(sent.at,plan.find(s=>s.e.what==='payout').at+60000)
  run.close()
})

check('joined-refusals', fault => {
  const state = fresh()
  let largest = 0
  for (const {e} of day()) {
    apply(state,e)
    if (e.what!=='refused') continue
    const list = activityRows(state.events).filter(r=>r.what==='refused')
    if (fault && list[0].times>1) list[0].times--
    assert.equal(total(list,r=>r.times),state.refusals)
    largest = Math.max(largest,list[0].times)
    if (list[0].times>1) assert.equal(describe(list[0]),describe(e)+' · '+list[0].times+' times')
  }
  assert.ok(largest>1)
  assert.equal(state.refusals,from('refused').length)
  const refusal = from('refused')[0]
  const different = [refusal,{...refusal,who:'data-agent'},refusal,{...refusal,reason:'Paused'},refusal,paid[0],refusal]
  assert.equal(activityRows(different).length,different.length)
})

check('joined-confirmations', fault => {
  const state = account(day().map(s=>s.e))
  const list = activityRows(state.events)
  assert.ok(!list.some(e=>e.what==='block'))
  const groups = list.filter(e=>e.what==='confirmation')
  const confirmations = state.events.filter(e=>e.what==='confirmation')
  assert.equal(groups.length,new Set(confirmations.map(e=>e.block)).size)
  assert.ok(groups.some(e=>e.advances.length>1))
  if (fault) groups[0].advances.pop()
  for (const group of groups) {
    const expected = confirmations.filter(e=>e.block===group.block)
    assert.deepEqual(group.advances,expected)
    const n = expected.length
    assert.equal(describe(group),'Block '+group.block+' · '+n+(n===1?' payment':' payments')+' advanced')
  }
})

check('refusal', fault => {
  const refused = events.filter(e => e.what === 'refused')
  assert.equal(refused.length,from('refused').length)
  for (const e of refused) {
    for (const step of events.filter(x => paymentKey(x)===paymentKey(e))) {
      assert.notEqual(fault ? 'coin' : piece(step,0,0).kind,'coin')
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
  removeAttribute(key) { delete this[key] }
  append(child) { this.children.add(child); child.parent = this }
  replaceChildren() { this.children.clear() }
  remove() { this.parent.children.delete(this) }
  *descendants() {
    for (const child of this.children) { yield child; yield* child.descendants() }
  }
}
function renderMaps(test) {
  let frame
  globalThis.document = {createElementNS:()=>new Node()}
  globalThis.requestAnimationFrame = fn => {frame=fn;return 1}
  globalThis.cancelAnimationFrame = () => {frame=undefined}
  try {
    for (const phone of [false,true]) for (const reduced of [false,true]) {
      globalThis.matchMedia = query => ({matches:query.includes('reduce') ? reduced : phone})
      const board = layout(phone), root = new Node(), map = city(root,()=>{})
      test({board,root,map,reduced,frame:t=>frame?.(t)})
    }
  } finally {
    for (const key of ['document','matchMedia','requestAnimationFrame','cancelAnimationFrame']) delete globalThis[key]
  }
}

check('pulse', fault => {
  renderMaps(({map,root,frame}) => {
    const state = fresh()
    const network = [...root.descendants()].find(n=>n['aria-label']?.startsWith('Zcash network'))
    const ring = [...network.descendants()].find(n=>n.opacity===0)
    const shows = text => [...network.descendants()].some(n=>n.textContent?.includes(text))
    map.play(true)
    for (const e of events) {
      assert.ok(apply(state,e))
      if (!fault || e.what!=='block') map.add(e,state.waiting)
      if (e.what==='paid' && state.waiting.size===1) assert.ok(shows('Waiting for block'))
      if (e.what==='confirmation' && e.invoice===paid[0].invoice) {
        assert.ok(shows(e.count+' of 3'))
        assert.equal(ring.opacity,1)
      }
      if (e.what==='payout' && e.invoice===paid[1].invoice) break
    }
    assert.equal(state.block,4)
    assert.ok(shows('Block 4') && shows(state.waiting.size+' waiting') && shows('3 of 3 confirmations'))
    frame(0)
    frame(500)
    map.play(false)
    frame(60000)
    assert.equal(ring.opacity,.75)
    assert.ok(shows('3 of 3'))
    map.play(true)
    frame(60000)
    frame(63000)
    assert.equal(ring.opacity,0)
    assert.ok(shows('next: 2 of 3 confirmations'))
    map.clear()
    assert.ok(!shows('waiting') && !shows('Block 4') && !shows('2 of 3'))
  })
})

check('delivery', fault => {
  const visitor = shops.flatMap(site => schedule(visitorEvents.buy(site),site).map(step=>step.event))
  const input = [...events,...visitor]
  assert.equal(input.filter(e=>e.what==='delivered').length,from('delivered').length+shops.length)
  renderMaps(({map,root,board,reduced,frame}) => {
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
  })
})

// Drive the real dialog controls and sample stream without opening a socket.
async function checkAction(name, test) {
  checks.add(name)
  async function run(fault) {
    const stream = replay()
    const state = newRun(stream.log[0].e)
    const dialog = Object.assign(new Node(), {
      dataset:{}, showModal(){this.open=true}, close(){this.open=false}
    })
    const button = {focus(){this.focused=true}}
    const lights = []
    let message
    const actions = visitorActions({
      dialog, current:()=>state, command:stream.control, notice:text=>message=text,
      setBlocked:value=>button.blocked=value,
      map:{highlight:target=>lights.push(target)},
      walletFactory:name==='unknown' ? ()=>({available:()=>true,request:async()=>fault?'approved':'unknown'}) : undefined
    })
    const find = text => [...dialog.descendants()].find(n=>n.textContent===text)
    const click = async (node,twice=false) => {
      assert.ok(node?.onclick)
      node.onclick()
      if (twice) node.onclick()
      await new Promise(resolve=>setImmediate(resolve))
    }
    const visitor = () => stream.log.map(s=>s.e).filter(e=>e.visitor)
    async function start(buy) {
      lights.length = 0
      const card = [...dialog.children].find(n=>n.className==='choice')
      await click(card)
      if (buy) {
        assert.ok(find('ZenvoyPay checkout') && find('Time left'))
        assert.equal(lights.at(-1),'newspaper')
      } else {
        assert.ok(find('24-hour limit') && find('Balance'))
        assert.ok(!find('ZenvoyPay checkout') && !lights.some(Boolean))
      }
      await click(find(buy?'Pay with NoirWallet':'Continue to NoirWallet'))
      if (name!=='unknown') {
        assert.ok(find('NoirWallet opens here') && find('Approve (sample)'))
        for (const field of ['From','To','Amount','Fee']) assert.ok(find(field))
        assert.equal(lights.at(-1),'person')
      }
    }
    globalThis.document = {createElement:()=>Object.assign(new Node(),{focus(){}})}
    globalThis.window = {scrollY:0, scrollTo(){}}
    globalThis.matchMedia = ()=>({matches:false})
    try {
      await test({actions,dialog,button,stream,state,find,click,visitor,start,lights,notice:()=>message},fault)
    } finally {
      actions.reset()
      stream.close()
      for (const key of ['document','window','matchMedia']) delete globalThis[key]
    }
  }
  await run(name===broken)
  await assert.rejects(run(true),assert.AssertionError,'Missed fault in '+name)
  console.log('PASS',name,'(fault caught)')
}

await checkAction('approval',async ({actions,button,stream,start,visitor,dialog},fault)=>{
  for (const buy of [true,false]) {
    const done = actions.open(button,buy)
    assert.equal(visitor().length,0)
    await start(buy)
    if (fault) stream.control('buy','newspaper')
    stream.until(30000)
    assert.equal(visitor().length,0)
    dialog.oncancel({preventDefault(){}})
    await done
    assert.ok(!dialog.open && button.focused)
    assert.equal(visitor().length,0)
  }
})
await checkAction('cancel',async ({actions,button,start,click,find,visitor,lights,notice},fault)=>{
  for (const buy of [false,true]) {
    const done = actions.open(button,buy)
    await start(buy)
    await click(find(fault?'Approve (sample)':'Cancel'))
    await done
    assert.equal(visitor().length,0)
    assert.equal(notice(),'Cancelled. Nothing was paid.')
    assert.equal(lights.at(-1),undefined)
  }
})
await checkAction('unknown',async ({actions,button,start,click,find,visitor,dialog},fault)=>{
  const done = actions.open(button,true)
  await start(true)
  await done
  assert.equal(visitor().length,0)
  assert.ok(find('Check your wallet before trying again'))
  assert.deepEqual([...dialog.children].filter(n=>n.onclick).map(n=>n.textContent),['Close'])
  await click(find('Close'))
  actions.open(button,true)
  assert.ok(!dialog.open && button.blocked)
})
await checkAction('funding',async ({actions,button,start,click,find,visitor,state},fault)=>{
  const agent = state.buyers['news-agent']
  const {balance,limit,used} = agent
  const source = state.buyers.person.balance
  const done = actions.open(button,false)
  await start(false)
  await click(find('Approve (sample)'),true)
  await done
  assert.equal(visitor().length,1)
  const [e] = visitor()
  assert.ok(apply(state,e))
  if (fault) agent.limit += e.zec
  assert.deepEqual([agent.balance,agent.limit,agent.used],[balance+state.offers.funding,limit,used])
  assert.equal(state.buyers.person.balance,source-e.zec-state.offers.fundingFee)
  assert.equal(state.zec,0)
  for (const phone of [true,false]) {
    const board = layout(phone), route = board.route(e)
    assert.deepEqual(route[0],board.positions['wallet-person'])
    assert.deepEqual(route.at(-1),board.positions['wallet-news-agent'])
    assert.ok(!route.includes(board.positions.pay))
  }
})
await checkAction('double-approve',async ({actions,button,start,click,find,visitor,stream},fault)=>{
  const done = actions.open(button,true)
  await start(true)
  await click(find('Approve (sample)'),true)
  await done
  if (fault) stream.control('buy','newspaper')
  assert.equal(visitor().length,1)
  assert.equal(visitor()[0].what,'paid')
  stream.until(120000)
  assert.deepEqual(visitor().map(e=>e.what),['paid','delivered','confirmation','confirmation','confirmation','payout'])
  assert.equal(new Set(visitor().map(paymentKey)).size,1)
})

check('shared-service',fault=>{
  const board = layout(true)
  const [x,y] = board.positions.pay
  for (const site of shops) {
    const coin = board.motion({what:'paid',site,who:'person'},0,false)
    assert.deepEqual(coin.points[0],board.positions['wallet-person'])
    for (let i=0;i<=1000;i++) {
      const [cx,cy] = fault ? [x,y+74] : coin.position(i/1000)
      // Both captions plus the coin radius, in phone viewBox units.
      assert.ok(Math.abs(cx-x)>65 || cy<y+30 || cy>y+96)
    }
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
  apply(s,{...visitorEvents.fund(w.name)[0],run:1,seq:events.length+1})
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
  const split = s.payments.get(from('underpaid')[0].invoice)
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
  for (const file of ['app.mjs','feed.mjs','feed-sample.mjs','actions.mjs','wallet.mjs','city.mjs','model.mjs']) {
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
    assert.match(labels.sample,/Sample data/)
    assert.match(labels.live,/Testnet/)
    assert.match(labels.recording,/Recording/)
    assert.ok(html.includes('id="label">'+labels[fault?'live':meta.source]+'</span>'))
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map(m=>m[1])
    assert.equal(new Set(ids).size,ids.length)
    const control = action => request('/control?action='+action,{'x-session':meta.session}).status
    assert.equal(control('pause'),204)
    assert.equal(control('resume'),204)
    assert.equal(control('fund&target=news-agent'),204)
    assert.equal(JSON.parse(stream.chunks.at(-1).slice(6)).what,'funded')
    assert.equal(control('buy&target=translator'),204)
    assert.equal(JSON.parse(stream.chunks.at(-1).slice(6)).what,'paid')
  } finally { stream.emit('close') }
})

const header = {source:'live', run:7, wallets:wallets.map(({told,...w})=>w), offers:{}}
const line = e => JSON.stringify(e)+'\n'
const block = (block,t=0) => ({what:'block',who:'zcash',block,t})
const beat = {what:'heartbeat'}
const {replay:unused,...payment} = paid[0]
const delivery = {what:'delivered',who:payment.site,buyer:payment.who,item:payment.item,invoice:payment.invoice,t:80}
function fileCheck(name,test) {
  check(name,fault=>{
    const dir = mkdtempSync('./.feed-'), path = dir+'/run'
    try {
      writeFileSync(path,line(header))
      test(fault,path,virtualClock())
    } finally { rmSync(dir,{recursive:true}) }
  })
}

fileCheck('selection',(fault,path)=>{
  assert.equal(selectSource({}),sample)
  for (const SOURCE of ['live','recording']) {
    assert.equal(selectSource({SOURCE,FEED_FILE:path}).name,SOURCE)
    for (const FEED_FILE of [undefined,path+'/missing','.']) {
      assert.throws(()=>selectSource({SOURCE,FEED_FILE}),/FEED_FILE/)
    }
  }
  for (const SOURCE of ['','unknown','constructor']) {
    assert.throws(()=>selectSource({SOURCE:fault?'sample':SOURCE}),/SOURCE/)
  }
})

fileCheck('missing-label',(fault,path)=>{
  for (const SOURCE of Object.keys(labels)) {
    const label = labels[SOURCE]
    try {
      if (!fault) delete labels[SOURCE]
      assert.throws(()=>selectSource({SOURCE,FEED_FILE:path}),/label/)
      assert.throws(()=>newRun({...header,source:SOURCE}),/label/)
    } finally { labels[SOURCE] = label }
  }
  for (const source of [undefined,'unknown','toString']) assert.throws(()=>newRun({...header,source}),/source/)
})

// Derive examples from the sample, omitting its private scheduling and payout fields.
fileCheck('event-format',(fault,path,clock)=>{
  const examples = Object.values(Object.groupBy(events,e=>e.what))
    .filter(([e])=>!['message','cancelled'].includes(e.what))
    .map(([{run,seq,replay,mined,contract,to,...e}],t)=>({...e,t,...(to && e.what!=='payout' ? {to} : {})}))
  const hash = 'af'.repeat(32)
  examples.find(e=>e.what==='paid').txid = hash
  for (const e of [...examples,beat]) {
    assert.ok(validEvent(fault?{...e,extra:0}:e),e.what)
    assert.ok(!validEvent({...e,memo:'private'}))
    assert.ok(!validEvent({...e,who:'unknown'}))
  }
  appendFileSync(path,examples.map(line).join('')+line(beat))
  const source = live(path,clock), run = replay(source,clock)
  assert.deepEqual(run.log.slice(1).map(s=>s.e),examples.map((e,i)=>({...e,run:7,seq:i+1})))
  assert.equal(source.dropped,0)
  run.close()
})

fileCheck('private-fields',(fault,path,clock)=>{
  const address = 'zs1'+'x'.repeat(75)
  const bad = [
    {what:'message',text:'hi'}, {what:'constructor'}, {what:['paid']}, {what:'heartbeat',memo:'secret'},
    ...[{address},{memo:'private'},{who:'unknown'},{site:'person'},{item:address},{why:'hi'},{invoice:address},
      {group:address},{clock:'hello'},{visitor:1},{t:null},{txid:'A'.repeat(64)},{txid:'a'.repeat(63)},{txid:'g'.repeat(64)},
      {zec:1.2},{zec:-1},{zec:2100000000000001},{fee:'1'},{fee:undefined}].map(change=>({...payment,...change})),
    {...delivery,to:'person'}, {what:'funded',who:'person',to:payment.who,zec:1,t:0},
    {what:'request',who:payment.who,site:'scam-site',item:'prize',t:0},
    {...block(1),what:'confirmation',count:3,required:2},
    {...delivery,buyer:'owner'}, {...block(2),txid:'a'.repeat(64)}, {...block(2),who:'person'},
    ...[123,'1.5','-1',address].map(usd=>({what:'payout',who:payment.site,t:2,usd})),
    {what:'refused',who:payment.who,site:payment.site,item:payment.item,t:1,reason:address}
  ]
  appendFileSync(path,bad.map(line).join('')+'{private\n'+line(block(1)))
  const original = console
  const logged = []
  try {
    globalThis.console = new Proxy(original,{get:()=> (...args)=>logged.push(args)})
    for (const source of [live(path,clock),recording(path)]) {
      const run = replay(source,clock)
      run.until(5000)
      if (fault) run.log.push({e:bad[4]})
      assert.deepEqual(run.log.map(s=>s.e.what),[undefined,'block'])
      assert.equal(source.dropped,bad.length+1)
      run.close()
    }
  } finally { globalThis.console = original }
  assert.doesNotMatch(JSON.stringify(logged),/private|secret|zs1/)
  writeFileSync(path,line({...header,wallets:header.wallets.map(w=>({...w,address}))})+line(payment))
  assert.throws(()=>recording(path),/header/)
  const invalid = replay(live(path,clock),clock)
  assert.equal(invalid.log.length,0)
  invalid.close()
})

fileCheck('lines',(fault,path,clock)=>{
  const source = live(path,clock), run = replay(source,clock)
  appendFileSync(path,line(payment).slice(0,-1))
  run.until(1000)
  assert.equal(run.log.length,1)
  assert.equal(source.dropped,0)
  appendFileSync(path,'\n'+JSON.stringify(block(1)).padEnd(4096)+'\n'+JSON.stringify(block(2)).padEnd(fault?4096:4097)+'\n'+'x'.repeat(70000))
  run.until(1500)
  appendFileSync(path,line(block(3))+line(block(4,99999)))
  run.until(2000)
  assert.deepEqual(run.log.slice(1).map(s=>s.e.block),[undefined,1,4])
  assert.equal(source.dropped,2)
  run.close()
  assert.equal(clock.scheduled,false)
  appendFileSync(path,line(block(5)))
  run.until(3000)
  assert.equal(run.log.length,4)
})

fileCheck('rotation',(fault,path,clock)=>{
  appendFileSync(path,line(block(1))+'partial')
  const source = live(path,clock), run = replay(source,clock)
  writeFileSync(path,line(header))
  run.until(500)
  appendFileSync(path,line(block(2)))
  run.until(1000)
  writeFileSync(path+'.next',line(header)+line(block(2))+line(block(4)))
  if (!fault) renameSync(path+'.next',path)
  run.until(1500)
  const late = replay(source,clock)
  assert.deepEqual(run.log.map(({e})=>[e.run,e.seq,e.block]),[
    [7,undefined,undefined],[7,1,1],[8,undefined,undefined],[8,1,2],[9,undefined,undefined],[9,1,2],[9,2,4]])
  assert.deepEqual(late.log.map(s=>s.e),run.log.slice(-3).map(s=>s.e))
  late.close()
  writeFileSync(path,line(header)+line(block(5))+line(block(6))+line(block(7)))
  run.until(2000)
  assert.equal(run.log.at(-1).e.run,10)
  run.close()
})

fileCheck('late-reader',(fault,path,clock)=>{
  const source = live(path,clock), run = replay(source,clock)
  appendFileSync(path,Array.from({length:historyLimit+3},(_,i)=>line(block(i+1))).join(''))
  run.until(500)
  const late = replay(source,clock)
  assert.deepEqual(late.log[0].e,run.log[0].e)
  assert.equal(late.log.length,historyLimit+1)
  assert.deepEqual(late.log.slice(1).map(s=>s.e),run.log.slice(fault?3:4).map(s=>s.e))
  run.close()
  appendFileSync(path,line(block(5000)))
  late.until(1000)
  assert.equal(late.log.at(-1).e.block,5000)
  late.close()
})

fileCheck('recording',(fault,path,clock)=>{
  appendFileSync(path,line(payment)+line(beat)+line(delivery)+line(block(100,80)))
  const source = recording(path), run = replay(source,clock)
  assert.equal(run.log[0].e.source,'recording')
  assert.deepEqual(run.log[0].e.controls,['pause'])
  for (const action of ['fund','buy']) assert.throws(()=>run.control(action),/Unavailable/)
  run.until(1250)
  if (!fault) run.control('pause')
  assert.equal(clock.scheduled,false)
  run.until(101250)
  assert.equal(run.log.length,2)
  run.control('resume')
  run.until(200000)
  const due = (delivery.t-payment.t)*1000+100000
  assert.deepEqual(run.log.slice(1).map(({at,e})=>[at,e.what,e.seq]),[
    [0,'paid',1],[due,'delivered',2],[due,'block',3]])
  run.close()
  const next = replay(source,clock)
  next.close()
  next.until(300000)
  assert.equal(next.log.length,2)
})

// Drive app.mjs through its real message handler without opening a socket.
async function checkPage() {
  let stream
  const nodes = new Map()
  const node = () => Object.assign(new Node(),{
    classList:{toggle(){}},dataset:{},contains:()=>false,matches:()=>false
  })
  function get(selector) {
    if (!nodes.has(selector)) nodes.set(selector,node())
    return nodes.get(selector)
  }
  globalThis.document = {querySelector:get,createElement:node,createElementNS:node,
    createDocumentFragment:node,addEventListener(){}}
  globalThis.matchMedia = ()=>({matches:false})
  globalThis.cancelAnimationFrame = ()=>{}
  globalThis.requestAnimationFrame = ()=>1
  globalThis.ResizeObserver = class {observe(){}}
  globalThis.EventSource = class {constructor(){ stream = this }}
  const send = e => stream.onmessage({data:JSON.stringify(e.source ? {...e,session:'test'} : e)})
  const visible = () => ['toggle','fund','buy'].filter(id=>!get('#'+id).hidden)
  try {
    await import('./app.mjs')
    fileCheck('page-source',(fault,path,clock)=>{
      const run = replay(sample,clock)
      send(run.log[0].e)
      run.close()
      assert.deepEqual(visible(),['toggle','fund','buy'])
      assert.equal(get('#timing').hidden,false)
      recording(path).open(send,clock).close()
      assert.equal(get('#label').textContent,labels.recording)
      assert.deepEqual(visible(),['toggle'])
      assert.equal(get('#toggle').disabled,false)
      assert.throws(()=>send({...header,source:fault?'live':'unknown'}),/source/)
      assert.equal(get('#label').textContent,labels.recording)
    })
    fileCheck('live-stopped',(fault,path,clock)=>{
      const source = live(path,clock), run = source.open(send)
      assert.deepEqual(visible(),[])
      assert.equal(get('#timing').hidden,true)
      for (const action of ['pause','resume','fund','buy']) assert.throws(()=>run.control(action),/Unavailable/)
      appendFileSync(path,line(payment)+line(delivery))
      clock.until(500)
      assert.equal(get('#sales').textContent,'1')
      const connection = get('#connection')
      clock.until(40000)
      if (!fault) appendFileSync(path,line(beat))
      clock.until(100249)
      assert.equal(connection.textContent,'')
      clock.until(100250)
      assert.equal(connection.textContent,'The live testnet run has stopped.')
      clock.until(200000)
      assert.equal(get('#label').textContent,labels.live)
      assert.equal(get('#sales').textContent,'1')
      assert.equal(get('#dollars').textContent,'$0.000')
      appendFileSync(path,line(beat))
      clock.until(200500)
      assert.equal(connection.textContent,'')
      assert.equal(get('#sales').textContent,'1')
      run.close()
    })
  } finally {
    for (const key of ['document','matchMedia','cancelAnimationFrame','requestAnimationFrame','ResizeObserver','EventSource']) delete globalThis[key]
  }
}
await checkPage()

// The static build runs the same sample without a server.
const inPage = []
const send = connect(e => inPage.push(e))
await null
const sent = await send('page','fund','news-agent')
const funded = inPage.at(-1)
let left = true
for (let i=0; left && i<1000; i++) left = await send('page','buy','newspaper')
await send('page','pause')
check('static', fault => {
  assert.deepEqual(day(),plan)
  const output = new Map(files)
  if (fault) output.set('sample.mjs',"import 'node:fs'")
  assert.equal(output.get('index.html'),request('/').body)
  assert.ok(output.get('index.html').includes(labels.sample))
  for (const [path,body] of output) {
    if (!path.endsWith('.mjs')) continue
    assert.doesNotMatch(body,/node:|EventSource|fetch\(/,path)
    for (const [,name] of body.matchAll(/from '\.\/([^']+)'/g)) assert.ok(output.has(name),name)
  }
  const {headers} = JSON.parse(read('vercel.json')).headers[0]
  assert.equal(headers.find(h => h.key==='Content-Security-Policy').value,policy)
  assert.deepEqual(inPage[0].controls,['pause','fund','buy'])
  assert.equal(inPage[0].source,'sample')
  assert.equal(inPage[0].session,'page')
  assert.equal(sent,true)
  assert.equal(funded.what,'funded')
  assert.equal(left,false)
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
      if (!travels(e)) return
      for (const board of boards) assert.ok(board.route(e).flat().every(Number.isFinite))
      const p = boards[0].motion(e,now,false)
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
