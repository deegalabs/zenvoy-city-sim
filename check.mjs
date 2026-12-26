import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {openSync, closeSync, chmodSync, mkdirSync, linkSync, symlinkSync, statSync, lstatSync, existsSync,
  readFileSync, writeFileSync, appendFileSync, readdirSync, mkdtempSync, renameSync, rmSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {relative, resolve} from 'node:path'
import {createServer} from 'node:net'
import {socketTransport} from './daemon.mjs'
import {settings} from './settings.mjs'
import {EventEmitter, once} from 'node:events'
import {server, policy, selectSource} from './serve.mjs'
import {live, historyLimit} from './live.mjs'
import {recording} from './recording.mjs'
import {validEvent} from './events.mjs'
import {feedWriter} from './feed-writer.mjs'
import {runAgents} from './run.mjs'
import {mayContinue} from './stop-file.mjs'
import {files} from './build.mjs'
import {connect} from './feed-sample.mjs'
import {rows, sample, wallets, schedule, visitorEvents} from './sample.mjs'
import {agents, newRun, apply, advance, piece, labels, describe, write, transactions, paymentKey, items, shops, names, activityRows} from './model.mjs'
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
  let now = 0
  const timers = new Set()
  return {
    now:()=>now,
    get scheduled() { return timers.size > 0 },
    set(fn,ms) {
      const timer = {fn,at:now+ms}
      timers.add(timer)
      return timer
    },
    clear(timer) { timers.delete(timer) },
    until(end) {
      while (timers.size) {
        const timer = [...timers].sort((a,b)=>a.at-b.at)[0]
        if (timer.at > end) break
        timers.delete(timer)
        now = timer.at
        timer.fn()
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
async function checkAsync(name, run) {
  checks.add(name)
  await run(name===broken)
  await assert.rejects(run(true),assert.AssertionError,'Missed fault in '+name)
  console.log('PASS',name,'(fault caught)')
}

function checkAction(name, test) {
  return checkAsync(name,async fault=>{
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
  })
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

const host = '127.0.0.1:3141', local = 'localhost:3141'
function request(url,headers={},method=headers['x-session']?'POST':'GET',target=server,localPort=3141) {
  const res = Object.assign(new EventEmitter(),{
    chunks:[], headers:{}, setHeader(key,value){this.headers[key]=value},
    writeHead(status,fields){this.status=status;this.fields=fields;return this},
    write(data){this.chunks.push(data)}, end(body){this.body=body}
  })
  const headersDistinct = {}
  headers = {host,...headers}
  for (const [key,value] of Object.entries(headers)) {
    if (value === undefined) continue
    const values = headersDistinct[key] = [].concat(value)
    headers[key] = key==='host' ? values[0] : values.join(', ')
  }
  target.emit('request',{url,method,headers,headersDistinct,socket:{localPort}},res)
  return res
}
check('reader-host',fault=>{
  for (const value of ['other:3141',undefined,[host,host],'localhost','127.0.0.1','LOCALHOST:3141','127.0.0.1:3142']) {
    for (const url of ['/events','/','/style.css','/control','/missing']) {
      const res = request(url,{host:fault?host:value},url==='/control'?'POST':'GET')
      res.emit('close')
      assert.equal(res.status,403)
    }
  }
  assert.equal(request('/',{host:local}).status,200)
})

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

// Capture the real CLI's listen arguments without binding a socket.
function readerCLI(path,SOURCE,STOP_FILE,status) {
  const preload = `import {Server} from 'node:http'
    Server.prototype.listen = function(port,host,ready) {
      console.log(JSON.stringify([host,port,this.maxHeadersCount,this.requireHostHeader]))
      this.address = ()=>({port})
      ready()
    }`
  const fd = openSync(path+'.log','w')
  try {
    const env = {SOURCE,FEED_FILE:path,STOP_FILE,PORT:'3141'}
    const result = spawnSync(process.execPath,['--import','data:text/javascript,'+encodeURIComponent(preload),'serve.mjs'],
      {env,stdio:['ignore',fd,fd],timeout:5000})
    assert.ifError(result.error)
    assert.equal(result.status,status)
    return readFileSync(path+'.log','utf8')
  } finally { closeSync(fd) }
}

fileCheck('reader-listen',(fault,path)=>{
  for (const stop of [resolve(path+'.stop'),undefined]) {
    const [options,...lines] = readerCLI(path,'live',stop,0).trimEnd().split('\n')
    assert.deepEqual(JSON.parse(options),[fault?'0.0.0.0':'127.0.0.1',3141,0,false])
    if (stop) assert.ok(lines.includes('Stop file '+stop))
  }
})

fileCheck('stop-config',(fault,path)=>{
  const stop = resolve(path+'.stop')
  symlinkSync('.',path+'.alias')
  symlinkSync('missing',stop+'.link')
  writeFileSync(stop,'keep')
  const taken = /new run needs a stop file that does not exist yet/i
  for (const [SOURCE,STOP_FILE,reason] of [
    ['sample',stop,/live/],['recording',stop,/live/],[undefined,stop,/live/],
    ['live','',/absolute/],['live',path+'.stop',/absolute/],
    ['live',stop,taken],['live',stop+'.link',taken],['live',resolve(path+'.alias'),taken],
    ['live',stop+'.new/',/absolute/],['live',stop+'/missing/STOP',/directory/],['live',resolve(path)+'/STOP',/directory/],
    ['live',resolve(path)+'/../run',/FEED_FILE/],['live',resolve(path+'.alias/run'),/FEED_FILE/]
  ]) {
    const output = readerCLI(path,SOURCE,fault?undefined:STOP_FILE,1)
    assert.match(output,/^[^\n]*STOP_FILE[^\n]*\n$/)
    assert.match(output,reason)
  }
})

const tokenOf = html => html?.match(/data-stop-token="([a-f0-9]{64})"/)?.[1]
// Supply just the CLI environment to a copy, without listening.
async function reader(dir,env,mutation) {
  const changes = [['new URL(path, import.meta.url)',"new URL('../'+path, import.meta.url)"]]
  if (mutation) {
    if (mutation[0]==='stop-file.mjs') {
      await mutate(dir,...mutation)
      changes.push(["'../stop-file.mjs'","'./stop-file.mjs'"])
    } else changes.push(mutation)
  }
  const {server} = await mutate(dir,'serve.mjs','import.meta.main ? process.env : {}',JSON.stringify(env),...changes)
  return server
}
function stopCheck(name,test,mutation) {
  return checkAsync('button-'+name,async fault=>{
    const dir = mkdtempSync('./.button-'), feed = dir+'/feed', path = resolve(dir+'/orders/STOP')
    mkdirSync(dir+'/orders')
    writeFileSync(feed,line(header)+line(block(1)))
    const servers = []
    async function start(SOURCE='live',enabled=true) {
      const env = {SOURCE,FEED_FILE:feed,STOP_FILE:enabled ? path : undefined}
      const server = await reader(dir,env,fault && mutation)
      servers.push(server)
      return (url,headers={host},method='GET',port)=>request(url,headers,method,server,port)
    }
    try {
      const get = await start()
      const page = get('/')
      const token = tokenOf(page.body)
      assert.ok(token)
      const post = (change={},method='POST')=>get('/stop',{host,origin:'http://'+host,'x-stop-token':token,...change},method)
      await test({get,post,page,token,path,start,dir},fault)
    } finally {
      for (const server of servers) server.emit('close')
      rmSync(dir,{recursive:true})
    }
  })
}

await stopCheck('off',async ({start,get,token},fault)=>{
  function checkPublic(body) {
    assert.doesNotMatch(body,/Stop the run|Stop requested|Stop not confirmed|stop-token|stop-run|['"]\/stop|stop-button\.mjs/)
    assert.ok(!body.includes(token))
  }
  for (const source of ['sample','recording','live']) {
    const off = fault ? get : await start(source,false)
    for (const method of ['GET','POST']) assert.equal(off('/stop',{host},method).status,404)
    assert.equal(off('/stop-button.mjs').status,404)
    for (const file of files.keys()) checkPublic(off(file==='index.html'?'/':'/'+file).body ?? '')
  }
  for (const body of files.values()) checkPublic(body)
})

await stopCheck('private',async ({get,page,token,path,start})=>{
  assert.equal(page.headers['Content-Security-Policy'],policy)
  assert.equal(page.headers['Cache-Control'],'no-store')
  assert.ok(!page.body.includes(path))
  assert.equal(page.body.split(token).length,2)
  assert.match(page.body,/<div class="actions">\s*<button [^>]*>Stop the run<\/button>/)
  assert.match(page.body,/<script type="module" src="stop-button.mjs"><\/script>/)
  assert.doesNotMatch(page.body,/<script(?![^>]* src=)/)
  const other = get('/',{host:local})
  assert.equal(other.status,200)
  assert.doesNotMatch(other.body,/stop-token|Stop the run|stop-button/)
  assert.equal(get('/stop-button.mjs',{host:local}).status,404)
  assert.ok(!get('/?other').body.includes(token))
  const next = tokenOf((await start())('/').body)
  assert.ok(next && next!==token)
  for (const value of [undefined,'other:3141','LOCALHOST:3141','127.0.0.1:3142',[host,host]]) {
    const body = get('/',{host:value}).body ?? ''
    assert.ok(!body.includes(token) && !body.includes('Stop the run'))
  }
  const stream = get('/events')
  try {
    assert.ok(stream.chunks.length)
    assert.ok(!stream.chunks.join('').includes(token))
  } finally { stream.emit('close') }
  assert.equal(get('/stop-button.mjs').status,200)
  for (const file of [...files.keys(),'stop-button.mjs','missing']) {
    assert.ok(!(get('/'+file).body ?? '').includes(token),file)
  }
},["host.startsWith('127.0.0.1')","true"])

for (const [name,changes,mutation] of [
  ['method',['GET','PUT'],["req.method !== 'POST'",'false']],
  ['host',[local,undefined,[host,host],'example.org:3141','localhost:3000','LOCALHOST:3141','127.0.0.1'],["const host = single(req,'host')","const host = req.headers.host"]],
  ['origin',[undefined,['http://'+host,'http://'+host],'https://'+host,'http://'+local,'http://'+host+'/'],["origin !== 'http://'+host",'false']],
  ['token',[undefined,'short','f'.repeat(64)],['!timingSafeEqual(supplied,token)','false']],
  ['body',[{'content-length':'1'},{'transfer-encoding':'chunked'}],["headers['transfer-encoding']",'undefined']]
]) {
  await stopCheck(name,async ({post,path})=>{
    for (const value of changes) {
      let change = {[name]:value}
      if (name==='host') change = {host:value,origin:'http://'+(Array.isArray(value)?host:value)}
      if (name==='token') change = {'x-stop-token':value}
      if (name==='body') change = value
      const res = name==='method' ? post({},value) : post(change)
      assert.equal(res.status,name==='method'?405:403)
      assert.equal(res.body,undefined)
      assert.ok(mayContinue(path))
    }
  },mutation)
}

await stopCheck('port-80',async ({get,token})=>{
  for (const suffix of ['',':80']) {
    const host = '127.0.0.1'+suffix
    assert.equal(tokenOf(get('/',{host},'GET',80).body),token)
    const local = get('/',{host:'localhost'+suffix},'GET',80)
    assert.equal(local.status,200)
    assert.equal(tokenOf(local.body),undefined)
    const headers = {host,origin:'http://127.0.0.1','x-stop-token':token}
    assert.equal(get('/stop',headers,'POST',80).status,204)
    assert.equal(get('/stop',{...headers,host:'localhost'+suffix,origin:'http://localhost'},'POST',80).status,403)
  }
},['port === 80','false'])

await stopCheck('create',async ({post,path})=>{
  assert.ok(mayContinue(path))
  assert.equal(post({'content-length':'0'}).status,204)
  assert.equal(lstatSync(path).mode & 0o777,0o600)
  assert.equal(mayContinue(path),false)
},['stop-file.mjs','0o600','0o400'])

await stopCheck('existing',async ({post,path})=>{
  writeFileSync(path,'keep')
  const {ino} = lstatSync(path)
  assert.equal(post().status,500)
  assert.equal(lstatSync(path).ino,ino)
  assert.equal(readFileSync(path,'utf8'),'keep')
},['stop-file.mjs',"'wx'","'w'"])

await stopCheck('retry',async ({post,path})=>{
  assert.equal(post().status,204)
  const {ino} = lstatSync(path)
  assert.equal(post().status,204)
  assert.equal(lstatSync(path).ino,ino)
  rmSync(path)
  writeFileSync(path,'replacement')
  assert.equal(post().status,500)
  assert.equal(readFileSync(path,'utf8'),'replacement')
},['stop-file.mjs','current.ino !== created.ino','false'])

for (const kind of ['symlink','dangling','directory','missing']) {
  await stopCheck(kind,async ({post,path,dir})=>{
    const target = path+'.target'
    if (kind==='symlink') {
      assert.equal(post().status,204)
      renameSync(path,target)
      writeFileSync(target,'keep')
    }
    if (kind==='missing') rmSync(dir+'/orders',{recursive:true})
    else if (kind==='directory') mkdirSync(path)
    else symlinkSync(target,path)
    const res = post()
    assert.equal(res.status,500)
    assert.equal(res.body,undefined)
    if (kind==='symlink' || kind==='dangling') assert.ok(lstatSync(path).isSymbolicLink())
    if (kind==='symlink') assert.equal(readFileSync(target,'utf8'),'keep')
    else assert.ok(!existsSync(target))
  },kind==='symlink' ? ['stop-file.mjs','current = lstatSync','current = statSync']
    : ['catch { return 500 }','catch { return 204 }'])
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
      {zec:1.2},{zec:-1},{zec:2100000000000001},{fee:'1'},{fee:null}].map(change=>({...payment,...change})),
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

check('live-block',fault=>{
  for (const source of ['live','sample']) {
    const state = newRun({...header,source})
    const sizes = [payment,delivery,block(1,200)].map((e,i)=>{
      if (!fault || e.what!=='block') apply(state,{...e,run:header.run,seq:i+1})
      return state.waiting.size
    })
    assert.deepEqual(sizes,source==='live'?[1,0,1]:[1,1,1])
  }
})

fileCheck('delivery-waiting',(fault,path,clock)=>{
  appendFileSync(path,line(payment)+line(delivery))
  for (const source of [live(path,clock),recording(path)]) {
    const run = replay(source,clock)
    if (source.name==='recording') run.until(clock.now()+100000)
    run.close()
    renderMaps(({map,root})=>{
      const state = newRun(run.log[0].e)
      for (const {e} of run.log.slice(1)) {
        apply(state,e)
        if (!fault || e.what!=='delivered') map.add(e,state.waiting)
        assert.equal(state.waiting.size,e.what==='paid'?1:0)
      }
      assert.ok(![...root.descendants()].some(node=>node.textContent==='Waiting for block'))
    })
  }
  appendFileSync(path,line(block(1,200)))
  const run = replay(recording(path),clock)
  run.until(clock.now()+100000)
  run.close()
  const state = newRun(run.log[0].e)
  for (const {e} of run.log.slice(1)) apply(state,e)
  assert.equal(state.sales,1)
  assert.equal(state.waiting.size,1)
})

fileCheck('feed-writer',(fault,path)=>{
  const output = path+'.new'
  assert.throws(()=>feedWriter(path,header),/new file/)
  assert.throws(()=>feedWriter(output,{...header,memo:'private'}),/^Error: Invalid feed entry$/)
  const writer = feedWriter(output,header)
  try {
    writer.append(beat)
    assert.throws(()=>writer.append(fault?beat:{...beat,memo:'private'}),/^Error: Invalid feed entry$/)
    assert.equal(statSync(output).mode & 0o777,0o600)
    assert.equal(readFileSync(output,'utf8'),line(header)+line(beat))
  } finally { writer.close() }
})

// Load a copy with a rule changed. Keep the fixtures and the real modules intact.
function mutate(dir,file,from,to,...changes) {
  let source = read(file).replaceAll("from './","from '../")
  for (const [rule,replacement] of [[from,to],...changes]) {
    if (!source.includes(rule)) throw Error('Missing fault target in '+file)
    source = source.replace(rule,replacement)
  }
  writeFileSync(dir+'/'+file,source)
  return import(dir+'/'+file+'?'+crypto.randomUUID())
}

async function checkSocket() {
  const dir = mkdtempSync('./.socket-'), path = dir+'/daemon'
  const server = createServer(socket=>{
    socket.on('error',error=>{ if (error.code!=='EPIPE' && error.code!=='ECONNRESET') throw error })
    socket.once('data',data=>{
      switch (data[0]) {
        case 1:
          socket.write('{"ok":')
          setTimeout(()=>socket.end('true}\nignored'),10)
          break
        case 2: socket.end('partial'); break
        case 3:
          const chunk = Buffer.alloc(1024*1024,32)
          for (let n=0;n<64;n++) socket.write(chunk)
          socket.end('1\n')
      }
    })
  })
  try {
    try {
      server.listen(path)
      await once(server,'listening')
    } catch (error) {
      if (error.code!=='EPERM') throw error
      checks.add('socket-transport')
      console.log('SKIP socket-transport (listen EPERM)')
      return
    }
    await checkAsync('socket-transport',async fault=>{
      const transport = fault ? (await mutate(dir,'daemon.mjs','64*1024*1024','Infinity')).socketTransport : socketTransport
      const read = n=>new Promise(resolve=>{
        const cancel = transport(path,String.fromCharCode(n)+'\n',reply=>{ cancel(); resolve(reply) })
      })
      assert.equal(await read(1),'{"ok":true}')
      assert.equal(await read(2),undefined)
      assert.ok(await read(3) === undefined)
    })
  } finally {
    if (server.listening) server.close()
    rmSync(dir,{recursive:true})
  }
}
await checkSocket()

const readyStatus = {network:'testnet',paused:false,synced:true,spendable_notes:2}
const txid = 'ab'.repeat(32)
const success = (amount_zats=7,id=txid)=>({ok:true,result:{status:200,payment:{amount_zats,txid:id}}})
const denial = (code,extra)=>({ok:false,error:{code,...extra}})
const free = {ok:true,result:{payment:null}}
const purchaseUrl = call=>JSON.parse(call.request).params.url
const orderId = call=>new URL(purchaseUrl(call)).searchParams.get('zenvoy_order')
const orderField = call=>' zenvoy_order='+orderId(call)
const pending = denial('not_accepted',{txid,retryable:true})
const flush = ()=>new Promise(resolve=>setImmediate(resolve))

function agentCheck(name,test,mutation) {
  return checkAsync(name,async fault=>{
    const dir = mkdtempSync(resolve('.agents-test-')), file = dir+'/settings', feed = dir+'/feed'
    const clock = virtualClock(), signals = new EventEmitter()
    const lines = [], calls = [], statuses = []
    const plans = Object.fromEntries(agents.map(who=>[who,{socket:dir+'/'+who,purchases:[]}]))
    for (const plan of Object.values(plans)) writeFileSync(plan.socket,'')
    const limits = {zats:100,purchases:10,minutes:3}
    const stopFile = dir+'/stop'
    const config = {network:'testnet',stopFile,run:7,wallets:header.wallets,feed,agents:plans,limits,
      maxFeeZats:2,pauseSeconds:1,retryWindowSeconds:80}
    function add(i,change={}) {
      const plan = plans[agents[i]]
      plan.purchases.push({site:shops[i],item:'article',maxZats:10,
        url:'https://private.invalid/'+i+'/'+plan.purchases.length,...change})
    }
    add(0)
    let runner = runAgents
    function start(shop, status=()=>readyStatus) {
      writeFileSync(file,JSON.stringify(config))
      function transport(socket,request,answer) {
        const {method} = JSON.parse(request)
        const send = value=>answer(typeof value === 'string' ? value : JSON.stringify(value))
        if (method === 'status') {
          statuses.push(socket)
          return send({ok:true,result:status(socket)})
        }
        calls.push({socket,request,at:clock.now()})
        return shop(send,calls.length)
      }
      return runner(file,{clock,signals,transport,print:text=>lines.push(text)})
    }
    const rows = ()=>readFileSync(feed,'utf8').trimEnd().split('\n').map(s=>JSON.parse(s))
    const steps = ()=>rows().slice(1).filter(e=>e.what!=='heartbeat')
    const until = async t=>{ clock.until(t); await flush() }
    try {
      if (fault && mutation) {
        const [target] = mutation
        let changed = await mutate(dir,...mutation)
        if (target!=='run.mjs') changed = await mutate(dir,'run.mjs',"'../"+target+"'","'./"+target+"'")
        runner = changed.runAgents
      }
      await test({dir,file,stopFile,add,config,limits,plans,clock,signals,lines,calls,statuses,start,steps,rows,feed,until},fault)
      assert.equal(clock.scheduled,false)
      assert.deepEqual(signals.eventNames(),[])
    } finally { rmSync(dir,{recursive:true}) }
  })
}

// Run the real CLI even when the sandbox forbids listening on a Unix socket.
function child({dir,config,file},reply,setup='') {
  const folder = mkdtempSync(dir+'/child-')
  writeFileSync(file,JSON.stringify({...config,feed:folder+'/feed'}))
  const preload = folder+'/socket.mjs'
  writeFileSync(preload,`
    import net from 'node:net'
    import fs from 'node:fs'
    import {syncBuiltinESMExports} from 'node:module'
    import {EventEmitter} from 'node:events'
    net.createConnection = ()=>{
      const socket = new EventEmitter()
      socket.destroy = ()=>{}
      socket.write = line=>{
        const status = JSON.parse(line).method==='status'
        if (!status) console.log(line.trim())
        ${setup}
        const answer = status ? ${JSON.stringify({ok:true,result:readyStatus})} : ${JSON.stringify(reply)}
        socket.emit('data',Buffer.from(JSON.stringify(answer)+'\\n'))
      }
      queueMicrotask(()=>socket.emit('connect'))
      return socket
    }
    syncBuiltinESMExports()
  `)
  const log = folder+'/log'
  const fd = openSync(log,'w')
  try {
    const result = spawnSync(process.execPath,['--import',preload,'run.mjs',file],{stdio:['ignore',fd,fd],timeout:5000})
    assert.ifError(result.error)
    return {folder,status:result.status,stdout:readFileSync(log,'utf8')}
  } finally { closeSync(fd) }
}

await agentCheck('separate-runners',async (ctx,fault)=>{
  ctx.limits.purchases = 1
  const order = ()=>{
    const {status,stdout} = child(ctx,free)
    assert.equal(status,0,stdout)
    const request = stdout.split('\n').find(line=>line.startsWith('{'))
    return new URL(purchaseUrl({request})).searchParams.get('zenvoy_order')
  }
  const first = order()
  assert.ok(first)
  assert.notEqual(first,fault ? first : order())
})

await agentCheck('closed-terminal',async (ctx,fault)=>{
  ctx.add(1)
  ctx.limits.purchases = 2
  const {status,stdout,folder} = child(ctx,success(),`
    if (!status) for (const stream of [process.stdout,process.stderr]) {
      if (${fault}) stream.on('error',error=>{ if (error.code==='ENOSPC') throw error })
      for (const code of ['EPIPE','EIO','ENOSPC']) stream.emit('error',Object.assign(Error(code),{code}))
    }
    if (!status && line.includes('private.invalid/1/')) return socket.emit('data',Buffer.from('${JSON.stringify(free)}\\n'))
  `)
  assert.equal(status,0,stdout)
  const report = readFileSync(folder+'/run7.report.txt','utf8')
  assert.match(report,/purchases=2 .*unpaid=1 .*zats=7 counted=9\n$/)
  for (const line of report.trimEnd().split('\n')) assert.ok(stdout.split('\n').includes(line))
})

await agentCheck('paid-feed-failure',async (ctx,fault)=>{
  const {status,folder,stdout} = child(ctx,success(fault?8:7),`
    if (!status) {
      const write = fs.writeFileSync
      fs.writeFileSync = (fd,text)=>{
        if (text.includes('"what":"paid"')) throw Error('disk full')
        write(fd,text)
      }
      syncBuiltinESMExports()
    }
  `)
  assert.equal(status,1)
  assert.equal(stdout.split('\n').filter(line=>line.includes('Cannot write feed')).length,1)
  assert.match(stdout,/zats=7 counted=9/)
  const report = readFileSync(folder+'/run7.report.txt','utf8')
  assert.match(report,/Stopping on Cannot write feed/)
  assert.match(report,/news-agent order=1 paid zats=7/)
  assert.match(report,/zats=7 counted=9\n$/)
})

await agentCheck('report-before-off',async ({start,signals,limits,dir})=>{
  limits.purchases = 1
  const off = signals.off
  signals.off = (signal,handler)=>{
    assert.ok(statSync(dir+'/run7.report.txt').size > 0,'Empty report at '+signal+' removal')
    off.call(signals,signal,handler)
  }
  await start(send=>send(free))
},['run.mjs','report(totals())','signals.off(...handlers[0])\n    report(totals())'])

await agentCheck('report-failure',async (ctx,fault)=>{
  ctx.limits.purchases = 1
  for (const amount of [11,7]) {
    const {status,stdout} = child(ctx,success(amount),`
      if (!status) {
        const write = fs.writeFileSync
        process.once('exit',()=>{
          for (const signal of ['SIGINT','SIGTERM','SIGHUP']) {
            if (process.listenerCount(signal)) console.error('Still handling '+signal)
          }
        })
        fs.writeFileSync = (fd,text)=>{
          if (text.includes('${fault?'missing':'purchases='}')) throw Error('disk full')
          write(fd,text)
        }
        syncBuiltinESMExports()
      }
    `)
    assert.equal(status,1)
    assert.doesNotMatch(stdout,/Still handling/)
    if (amount===11) assert.match(stdout,/\nDaemon payment exceeded the configured maximum\n$/)
    const reports = stdout.split('\n').filter(line=>line.includes('disk full'))
    assert.deepEqual(reports,['Cannot write run report (disk full)'])
  }
})

await agentCheck('exit-code',async (ctx,fault)=>{
  ctx.limits.purchases = 1
  ctx.config.retryWindowSeconds = 1
  for (const [name,reply,code] of [['clean',free,0],['unknown',{},1],['unresolved',pending,1],['mismatched',free,1]]) {
    if (name==='mismatched' && !fault) ctx.plans[agents[0]].purchases[0].expectRefusal = 'paused'
    const {status,stdout} = child(ctx,reply)
    assert.equal(status,code,name)
    if (code) assert.match(stdout,new RegExp(name+'=1'))
  }
})

// Each half lists no transaction, a retryable transaction and a final transaction.
await agentCheck('daemon-codes',async ({dir,config,limits,start,calls,lines,clock,until})=>{
  const cases = {
    //                      First call                        Repeat
    paused:               'refusals review review             unresolved review review',
    merchant_not_allowed: 'refusals review review             unresolved review review',
    payee_mismatch:       'refusals review review             unresolved review review',
    price_not_allowed:    'refusals review review             unresolved review review',
    rate_limited:         'refusals review review             unresolved review review',
    budget_exhausted:     'refusals review review             unresolved review review',
    invalid_request:      'unmapped review review             unresolved review review',
    unsupported_challenge:'unmapped review review             unresolved review review',
    no_compatible_option: 'unmapped review review             unresolved review review',
    policy_expired:       'unmapped review review             unresolved review review',
    response_too_large:   'unmapped review review             unresolved review review',
    unavailable:          'unmapped review review             unresolved review review',
    busy:                 'unmapped review review             unresolved review review',
    too_many_requests:    'unmapped review review             unresolved review review',
    not_accepted:         'unknown retry review               unknown retry review',
    payment_failed:       'unknown retry review               unknown retry review',
    fetch_failed:         'unpaid retry review                unknown retry review',
    new_code:             'unknown review review              unknown review review'
  }
  limits.purchases = 1
  for (const [code,row] of Object.entries(cases)) {
    for (const [i,expected] of row.split(/\s+/).entries()) {
      const repeat = i>=3, variant = i%3, label = code+' column '+(i+1)
      const reply = denial(code,variant ? {txid,retryable:variant===1} : {})
      config.feed = dir+'/feed'+(++config.run)
      calls.length = lines.length = 0
      const done = start((send,n)=>send(repeat && n===1 ? pending : n===1+Number(repeat) ? reply : success()))
      const result = expected==='review' ? assert.rejects(done,/operator review/) : done
      await flush()
      const t = clock.now()
      await until(t+1000)
      await until(t+3000)
      const counts = await result
      assert.equal(calls.length,1+Number(repeat)+Number(expected==='retry'),label)
      if (expected==='review') assert.match(lines.at(-1),/unresolved=1 .*counted=12$/,label)
      else {
        assert.equal(counts[expected==='retry'?'purchases':expected],1,label)
        assert.equal(counts.counted,expected==='retry'?9:['unknown','unresolved'].includes(expected)?12:0,label)
      }
    }
  }
},['agent.mjs', "!pending && (code", "(code"])

check('incomplete-report-warning',fault=>{
  const section = read('README.md').split('run<N>.report.txt')[1]?.split('\n#')[0] ?? ''
  const text = fault ? section.replace('may be paid','was not paid') : section
  assert.ok(text.includes('A report without the totals line is incomplete. Every `request` in the feed without a later `paid` or `refused` may be paid.'))
})

await agentCheck('private-report',async ({start,limits,dir,add,lines,config,until,calls,feed})=>{
  add(1)
  limits.purchases = 2
  config.retryWindowSeconds = 1
  const done = start((send,n)=>send(n===1 ? undefined : pending))
  await flush()
  await until(1000)
  await done
  const path = dir+'/run7.report.txt'
  assert.ok(existsSync(path))
  assert.equal(statSync(path).mode & 0o777,0o600)
  assert.deepEqual(lines.slice(1),[
    'Stopping on purchase limit','news-agent order=1 unknown'+orderField(calls[0]),
    'data-agent order=2 unresolved txid='+txid+orderField(calls[1]),lines.at(-1)
  ])
  assert.equal(readFileSync(path,'utf8'),lines.slice(1).join('\n')+'\n')
  const publicText = readFileSync(feed,'utf8')
  for (const call of calls) assert.ok(orderId(call) && !publicText.includes(orderId(call)))
},['run.mjs',"'.report.txt'","'.wrong'"])

await agentCheck('report-failure-after-stop',async ({start,limits,lines,dir})=>{
  limits.purchases = 1
  await assert.rejects(start(send=>send(success(11))),/exceeded/)
  const report = readFileSync(dir+'/run7.report.txt','utf8')
  assert.match(report,/Stopping on purchase limit\nDaemon payment exceeded the configured maximum\n/)
  assert.equal(report,lines.slice(1).join('\n')+'\n')
},['run.mjs','report(message)','print(message)'])

await agentCheck('run-lock',async ({start,dir,config,calls,limits})=>{
  limits.purchases = 1
  const first = start(send=>send(free))
  config.feed += '.other'
  const both = await Promise.allSettled([first,start(send=>send(free))])
  assert.deepEqual(both.map(r=>r.status).sort(),['fulfilled','rejected'])
  const lock = dir+'/run7.lock'
  assert.ok(existsSync(lock))
  assert.equal(statSync(lock).mode & 0o777,0o600)
  config.feed += '.later'
  await assert.rejects(start(send=>send(free)),/lock/)
  assert.equal(calls.length,1)
},['run.mjs', "'wx'", "'w'"])

await agentCheck('existing-report',async ({start,dir,limits,feed,calls})=>{
  limits.purchases = 1
  const report = dir+'/run7.report.txt'
  writeFileSync(report,'keep')
  await assert.rejects(start(send=>send(free)),/Cannot create run report/)
  assert.equal(readFileSync(report,'utf8'),'keep')
  assert.ok(!existsSync(feed) && !existsSync(dir+'/run7.lock'))
  assert.equal(calls.length,0)
},['run.mjs',"openSync(report,'wx'","openSync(report,'w'"])

await agentCheck('lock-errors',async ({start,feed,config,limits,dir})=>{
  limits.purchases = 1
  writeFileSync(feed,'taken')
  config.feed = feed+'/child'
  await assert.rejects(start(),{message:'Could not create the lock for run 7'})
  config.feed = feed
  await assert.rejects(start(),/create feed/)
  assert.ok(!existsSync(dir+'/run7.lock'))
  config.feed += '.new'
  await start(send=>send(free))
  await assert.rejects(start(),/Use a new run number/)
},['run.mjs',"error.code === 'EEXIST'","true"])

await agentCheck('stop-start',async ({start,config,statuses,stopFile,limits,feed})=>{
  limits.purchases = 1
  const refuse = async ()=>{
    assert.equal(mayContinue(config.stopFile),false)
    await assert.rejects(start(send=>send(free)),/stopFile/)
    assert.deepEqual(statuses,[])
    assert.ok(!existsSync(feed))
  }
  writeFileSync(stopFile,'stop')
  await refuse()
  chmodSync(stopFile,0)
  await refuse()
  rmSync(stopFile)
  symlinkSync('missing',stopFile)
  await refuse()
  rmSync(stopFile)
  mkdirSync(stopFile)
  await refuse()
  config.stopFile += '/missing/stop'
  await refuse()
  symlinkSync('loop',stopFile+'/loop')
  config.stopFile = stopFile+'/loop/stop'
  await refuse()
},['settings.mjs','newStopPath(stopFile)',''])

await agentCheck('stop-path-error',async ({start,config,dir,limits,statuses})=>{
  limits.purchases = 1
  config.stopFile = dir+'/'+ 'x'.repeat(300)
  await assert.rejects(start(send=>send(free)),/stopFile/)
  assert.deepEqual(statuses,[])
},['settings.mjs','newStopPath(stopFile)',''])

await agentCheck('stop-is-feed',async ({start,config,feed,limits})=>{
  limits.purchases = 1
  config.stopFile = feed
  await assert.rejects(start(send=>send(free)),/separate stopFile/)
  assert.ok(!existsSync(feed))
},['run.mjs','report,join(dir,basename(feed))','report'])

for (const [name,suffix] of [['lock','.lock'],['report','.report.txt']]) {
  await agentCheck('stop-is-'+name,async ({start,config,dir,feed,limits})=>{
    limits.purchases = 1
    config.stopFile = dir+'/run7'+suffix
    await assert.rejects(start(send=>send(free)),/separate stopFile/)
    assert.ok(!existsSync(feed) && !existsSync(config.stopFile))
  },['run.mjs','[lock,report,','['+(name==='lock'?'report':'lock')+','])
}

await agentCheck('stop-reserve',async ({start,add,stopFile,calls,until,lines})=>{
  add(1)
  add(2)
  const done = start(send=>send(free))
  await flush()
  assert.equal(calls.length,3)
  assert.ok(!existsSync(stopFile))
  writeFileSync(stopFile,'stop')
  await until(1000)
  assert.equal(calls.length,3)
  assert.equal((await done).purchases,3)
  assert.equal(readFileSync(stopFile,'utf8'),'stop')
  assert.equal(lines[1],'Stopping on stopFile')
},['run.mjs', "if (!mayContinue(stopFile)) return stop('stopFile')", ''])

await agentCheck('stop-heartbeat',async ({config,start,stopFile,until,clock})=>{
  config.pauseSeconds = 90
  const done = start(send=>send(free))
  await flush()
  mkdirSync(stopFile)
  await until(20000)
  assert.ok(!clock.scheduled)
  assert.equal((await done).purchases,1)
},['run.mjs', "if (!mayContinue(stopFile)) stop('stopFile')", ''])

for (const [name,cause] of [['file','stopFile'],['limit','purchase limit']]) {
  await agentCheck('ctrl-c-after-'+name,async ({start,signals,clock,lines,limits,stopFile,until})=>{
    if (cause==='purchase limit') limits.purchases = 1
    const done = start(()=>{})
    await flush()
    if (cause==='stopFile') {
      writeFileSync(stopFile,'stop')
      await until(20000)
    }
    assert.equal(lines.at(-1),'Stopping on '+cause)
    signals.emit('SIGINT')
    await flush()
    assert.ok(clock.scheduled)
    const hint = 'Press Ctrl+C again to end the wait.'
    assert.equal(lines.at(-1),hint)
    signals.emit('SIGINT')
    await flush()
    assert.ok(!clock.scheduled)
    assert.equal((await done).unknown,1)
    assert.equal(lines.filter(line=>line===hint).length,1)
  },['run.mjs',"signal === 'SIGINT'","signal === 'SIGTERM'"])
}

await agentCheck('second-signal',async ({start,signals,clock,lines,stopFile,calls})=>{
  const done = start(()=>{})
  await flush()
  signals.emit('SIGHUP')
  signals.emit('SIGHUP')
  await flush()
  assert.ok(clock.scheduled)
  signals.emit('SIGINT')
  await flush()
  assert.ok(!clock.scheduled)
  assert.equal((await done).unknown,1)
  assert.deepEqual(lines.slice(0,-1),['Stop file '+stopFile,'Stopping on SIGHUP','news-agent order=1 unknown'+orderField(calls[0])])
},['run.mjs', ",'SIGHUP'", ''])

await agentCheck('second-term',async ({start,signals,clock})=>{
  const done = start(()=>{})
  await flush()
  signals.emit('SIGINT')
  await flush()
  assert.ok(clock.scheduled)
  signals.emit('SIGTERM')
  await flush()
  assert.ok(!clock.scheduled)
  assert.equal((await done).unknown,1)
},['run.mjs',"signal !== 'SIGHUP'","signal === 'SIGINT'"])

await agentCheck('slow-payment',async ({start,signals,until,clock,steps})=>{
  let finish
  const done = start((send,n)=>{ if (n===1) send(pending); else finish = send })
  await flush()
  signals.emit('SIGINT')
  await until(1000)
  await until(370000)
  assert.ok(clock.scheduled)
  finish(success())
  assert.equal((await done).zats,7)
  assert.equal(steps().at(-1).what,'delivered')
},['run.mjs', '400000', '60000'])

const notSent = denial('payment_failed',{retryable:true})
await agentCheck('not-sent',async ({start,limits,calls,steps,until})=>{
  limits.purchases = 2
  const done = start((send,n)=>send(n===1?notSent:success()))
  await flush()
  await until(1000)
  assert.equal(new Set(calls.map(purchaseUrl)).size,2)
  const counts = await done
  assert.deepEqual([counts.unpaid,counts.unknown,counts.zats,counts.counted],[1,0,7,9])
  assert.deepEqual(steps().map(e=>e.what),['request','request','paid','delivered'])
},['agent.mjs',"code === 'payment_failed'","false"])

for (const [code,count] of [['busy',5],['fetch_failed',5],['invalid_request',2],['private-code',1]]) {
  await agentCheck('stop-'+code,async ({start,until,dir,lines,calls})=>{
    const done = start(send=>send(denial(code)))
    await flush()
    for (let i=1;i<count;i++) await until(i*1000)
    await done
    const report = readFileSync(dir+'/run7.report.txt','utf8')
    const reason = 'news-agent stopped on '+(code==='private-code'?'unrecognised code':code)
    assert.equal(calls.length,count)
    assert.doesNotMatch(report+lines.join('\n'),/private-code/)
    assert.ok(report.includes(reason),report)
    assert.ok(lines.includes(reason))
  },['agent.mjs',"run.report(who+' stopped on '","run.print(who+' stopped on '"])
}

await agentCheck('temporary-errors',async ({add,start,plans,limits,calls,until})=>{
  add(1)
  limits.purchases = 18
  const errors = [denial('busy'),denial('too_many_requests'),denial('unavailable'),notSent,denial('fetch_failed')]
  let n = 0
  const done = start(send=>{
    if (calls.at(-1).socket===plans[agents[0]].socket && ++n!==3) send(errors[n%errors.length])
    else send(free)
  })
  await flush()
  for (let t=1000;t<=10000;t+=1000) await until(t)
  const times = calls.filter(c=>c.socket===plans[agents[0]].socket).map(c=>c.at)
  assert.deepEqual(times,[0,1000,2000,3000,4000,5000,6000,7000])
  assert.equal((await done).purchases,18)
},['agent.mjs', 'busy === 5', 'busy === 2'])

await agentCheck('expected-code',async ({start,plans,lines,until,dir,calls})=>{
  plans[agents[0]].purchases[0].expectRefusal = 'price_not_allowed'
  const replies = [denial('price_not_allowed'),denial('payee_mismatch'),free,denial('new_code',{message:'private'})]
  const done = start((send,n)=>send(replies[n-1]))
  await flush()
  for (let t=1000;t<=3000;t+=1000) await until(t)
  const counts = await done
  assert.deepEqual([counts.mismatched,counts.refusals,counts.unknown],[3,2,1])
  assert.deepEqual(lines.slice(1,-1),['news-agent order=2 mismatched','news-agent order=3 mismatched',
    'news-agent order=4 unknown mismatched'+orderField(calls[3]),'news-agent stopped on unrecognised code'])
  assert.equal(readFileSync(dir+'/run7.report.txt','utf8'),lines.slice(1).join('\n')+'\n')
},['agent.mjs', 'refusal !== expectRefusal', '!refusal'])

await agentCheck('missing-socket',async ({plans,start,statuses},fault)=>{
  const name = agents[1]
  rmSync(plans[fault?agents[0]:name].socket)
  await assert.rejects(start(),{message:name+' daemon is not running'})
  assert.deepEqual(statuses,[])
})

await agentCheck('socket-error',async ({plans,start,statuses},fault)=>{
  const name = agents[2], plan = plans[name]
  plan.socket += fault ? '-missing' : '/child'
  await assert.rejects(start(),{message:'Cannot check the socket for '+name})
  assert.deepEqual(statuses,[])
})

await agentCheck('absolute-paths',async ({config,start,limits,statuses})=>{
  limits.purchases = 1
  for (const key of ['feed','stopFile']) {
    const saved = config[key]
    config[key] = relative('.',saved)
    await assert.rejects(start(send=>send(free)),new RegExp(key+'.*absolute'))
    config[key] = saved
  }
  assert.deepEqual(statuses,[])
},['settings.mjs','!isAbsolute(feed)','false'])

await agentCheck('refused-settings',async ({config,limits,plans,file,dir},fault)=>{
  const validate = fault ? (await mutate(dir,'settings.mjs','realpathSync.native','String')).settings : settings
  const plan = plans[agents[0]], order = plan.purchases[0]
  symlinkSync(agents[1],dir+'/alias')
  symlinkSync(agents[1],dir+'/other')
  plans[agents[1]].socket = dir+'/other'
  const cases = [
    [config,'network','mainnet'], [config,'run',0], [config,'wallets',[]],
    [config,'stopFile',dir],[config,'stopFile',dir+'/missing/stop'],
    [config,'feed',''], [config,'stopFile',undefined], [config,'stopFile',''], [config,'stopFile',dir+'/'],
    ...['maxFeeZats','pauseSeconds','retryWindowSeconds'].flatMap(key=>
      [undefined,0,1.5,-1].map(value=>[config,key,value])),
    [config,'pauseSeconds',2147484], [config,'retryWindowSeconds',81],
    ...Object.keys(limits).map(key=>[limits,key,undefined]),
    [limits,'minutes',35792], [limits,'zats',0], [limits,'purchases',1.5],
    [plans,agents[2],undefined], [plan,'purchases',{}], [plan,'socket',''],
    [plan,'socket',plans[agents[1]].socket], [plan,'socket',dir+'/alias'],
    [order,'site','other'], [order,'item','other'], [order,'maxZats',0], [order,'maxZats',1.5],
    [order,'expectRefusal',true], [order,'expectRefusal','busy'],
    ...['http://shop.invalid/','https://shop.invalid:443/','https://shop.invalid:8888/',
      'https://user@shop.invalid/','https://shop.invalid/#part','https://127.0.0.1/',
      'https://[::1]/','https://127.1/','https://\\/[::1]/'].map(url=>[order,'url',url]),
    ...[config,limits,plans,plan,order].map(obj=>[obj,'extra',true])
  ]
  for (const [obj,key,value] of cases) {
    const saved = obj[key]
    obj[key] = value
    writeFileSync(file,JSON.stringify(config))
    assert.throws(()=>validate(file),Error,key+'='+value)
    if (saved===undefined) delete obj[key]
    else obj[key] = saved
  }
  writeFileSync(file,JSON.stringify(config))
  assert.doesNotThrow(()=>validate(file))
})

for (const [key,cause] of [['zats','spending limit'],['purchases','purchase limit']]) {
  await agentCheck('limit-'+key,async ({limits,start,lines})=>{
    limits[key] = key==='zats' ? 12 : 1
    await start(send=>send(success(10)))
    assert.equal(lines[1],'Stopping on '+cause)
  },['run.mjs',") stop('"+cause+"')",") stop('time limit')"])
}

await agentCheck('run-total',async ({add,limits,start,calls,steps,until,lines},fault)=>{
  add(1)
  add(2)
  limits.zats = fault ? 45 : 44
  const replies = []
  const done = start(send=>{ replies.push(send) })
  await flush()
  assert.equal(new Set(calls.map(c=>c.socket)).size,3)
  replies[0](success())
  await flush()
  await until(1000)
  // 9 spent and two reservations of 12 leave only 11 for another order.
  assert.equal(calls.length,3)
  assert.equal(lines[1],'Stopping on spending limit')
  replies[1](success(10,'bc'.repeat(32)))
  replies[2](success(10,'cd'.repeat(32)))
  const counts = await done
  assert.deepEqual([counts.zats,counts.counted],[27,33])
  assert.match(lines.at(-1),/zats=27 counted=33$/)
  assert.equal(steps().filter(e=>e.what==='paid').length,3)
})

await agentCheck('continuous',async ({add,plans,config,limits,start,until,calls,feed,clock})=>{
  const url = 'https://private.invalid/report?edition=a%20b'
  plans[agents[0]].purchases[0].url = url
  for (let i=0;i<3;i++) add(i,{url})
  config.pauseSeconds = 30
  Object.assign(limits,{minutes:60,purchases:500,zats:5000})
  const shop = (send,n)=>send(success(7,n.toString(16).padStart(64,'0')))
  const done = start(shop)
  await flush()
  for (let t=30000;t<=3600000;t+=30000) await until(t)
  const counts = await done
  assert.equal(clock.now(),3600000)
  assert.deepEqual([counts.purchases,counts.zats,counts.counted],[360,2520,3240])
  for (const plan of Object.values(plans)) {
    const times = calls.filter(c=>c.socket===plan.socket).map(c=>c.at)
    assert.deepEqual(times,Array.from({length:120},(_,i)=>i*30000))
  }
  config.feed = feed+'.next'
  config.run++
  limits.purchases = 3
  await start(shop)
  const urls = calls.map(purchaseUrl)
  assert.ok(urls.every(target=>target.startsWith(url+'&')))
  for (const target of urls) {
    const id = new URL(target).searchParams.get('zenvoy_order')
    assert.match(id,/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
  }
  assert.equal(new Set(urls).size,363)
},['agent.mjs', 'randomUUID()', "'00000000-0000-4000-8000-000000000000'"])

await agentCheck('order-parameter',async ({plans,limits,start,calls},fault)=>{
  limits.purchases = 1
  plans[agents[0]].purchases[0].url += '?edition=1&zenvoy_order=old'
  await start(send=>send(free))
  const params = new URL(purchaseUrl(calls[0])).searchParams
  if (fault) params.append('zenvoy_order','old')
  assert.equal(params.get('edition'),'1')
  assert.equal(params.getAll('zenvoy_order').length,1)
  assert.notEqual(params.get('zenvoy_order'),'old')
})

await agentCheck('stop-payment',async ({add,start,signals,until,calls,steps},fault)=>{
  add(0)
  const done = start((send,n)=>send(n===1?pending:success(7,n===2?txid:'ba'.repeat(32))))
  await flush()
  if (!fault) signals.emit('SIGINT')
  await until(1000)
  await until(2000)
  assert.equal(calls.length,2)
  assert.equal((await done).purchases,1)
  assert.deepEqual(steps().map(e=>e.what),['request','paid','delivered'])
})

await agentCheck('run-deadline',async ({start,until,lines,rows,limits,add,calls},fault)=>{
  add(0)
  limits.minutes = 1
  const done = start(()=>{})
  await flush()
  await until(60000)
  assert.equal(lines.length,3)
  assert.equal(lines[1],'Stopping on time limit')
  assert.equal(rows().filter(e=>e.what==='heartbeat').length,3)
  await until(460000)
  const counts = await done
  if (fault) counts.unresolved = 0
  assert.equal(counts.unresolved,1)
  assert.equal(calls.length,1)
  assert.equal(lines.filter(l=>l.startsWith('purchases=')).length,8)
})

await agentCheck('lost-answer',async ({add,limits,start,until,calls,steps,plans},fault)=>{
  add(1)
  limits.zats = 33
  const lost = plans[agents[0]].socket
  const done = start((send,n)=>{
    if (calls.at(-1).socket===lost) send(fault && n===1 ? pending : undefined)
    else send(success(7,String(n).padStart(64,'0')))
  })
  await flush()
  await until(1000)
  await until(2000)
  assert.equal(calls.filter(c=>c.socket===lost).length,1)
  assert.equal(calls.length,3)
  const counts = await done
  assert.deepEqual([counts.unknown,counts.purchases,counts.zats,counts.counted],[1,3,14,30])
  assert.equal(steps().filter(e=>e.what==='paid').length,2)
})

await agentCheck('unknown-outcome',async ({add,start,until,calls,steps},fault)=>{
  add(1)
  add(2)
  const answers = ['{', {ok:true,result:{}}, denial(fault?'busy':'payment_failed',{retryable:'true'})]
  const done = start((send,n)=>send(answers[n-1]))
  await flush()
  await until(1000)
  assert.equal(calls.length,3)
  const counts = await done
  assert.deepEqual([counts.unknown,counts.counted],[3,36])
  assert.ok(steps().every(e=>e.what==='request'))
})

await agentCheck('uncertain-code',async ({add,start,until,calls},fault)=>{
  add(1)
  add(2)
  const codes = ['payment_failed','new_code',fault?'unavailable':'not_accepted']
  const done = start((send,n)=>send(denial(codes[n-1],{retryable:n!==1})))
  await flush()
  await until(1000)
  assert.equal(calls.length,3)
  const counts = await done
  assert.deepEqual([counts.unknown,counts.counted],[3,36])
})

await agentCheck('answer-timeout',async ({start,until,calls,limits},fault)=>{
  limits.minutes = 21
  const done = start(send=>{ if (fault) send(free) })
  await flush()
  await until(1200000)
  await until(1201000)
  assert.equal(calls.length,1)
  assert.equal((await done).unknown,1)
})

await agentCheck('retry-window',async ({config,start,until,calls,lines},fault)=>{
  // Counted from the first request, not from its reply at 5 seconds.
  config.retryWindowSeconds = fault ? 20 : 9
  let first
  const done = start((send,n)=>{
    if (n===1) first = send
    else send(pending)
  })
  await flush()
  await until(5000)
  first(pending)
  await flush()
  await until(6000)
  await until(8000)
  await until(12000)
  assert.deepEqual(calls.map(c=>c.at),[0,6000,8000])
  const counts = await done
  assert.deepEqual([counts.unknown,counts.unresolved,counts.counted],[0,1,12])
  assert.match(lines.at(-1),/unresolved=1/)
})

await agentCheck('late-retry',async ({config,add,limits,start,until,calls,plans},fault)=>{
  add(1)
  config.retryWindowSeconds = 5
  config.pauseSeconds = 6
  limits.purchases = 3
  const done = start((send,n)=>send(n===1 ? pending : denial('paused')))
  await flush()
  // The one-second timer fires, but the agent resumes after the deadline.
  if (fault) await until(1000)
  await until(6000)
  const counts = await done
  assert.deepEqual(calls.map(c=>c.socket),[plans[agents[0]].socket,plans[agents[1]].socket,plans[agents[1]].socket])
  assert.deepEqual([counts.unresolved,counts.refusals,counts.counted],[1,2,12])
})

await agentCheck('pending-outcome',async ({start,add,until,calls,dir},fault)=>{
  add(1)
  add(2)
  const errors = ['not_accepted','payment_failed','fetch_failed']
  const answers = errors.map((code,i)=>denial(code,{txid:String(i).repeat(64),retryable:true}))
  answers.push(undefined,denial('busy'),fault ? success(7,'2'.repeat(64)) : free)
  const done = start((send,n)=>send(answers[n-1]))
  await flush()
  await until(1000)
  await until(3000)
  assert.equal(calls.length,6)
  const counts = await done
  assert.deepEqual([counts.unknown,counts.unresolved,counts.counted],[1,2,36])
  assert.deepEqual(calls.slice(0,3).map(purchaseUrl),calls.slice(3).map(purchaseUrl))
  const report = readFileSync(dir+'/run7.report.txt','utf8')
  for (const {error} of answers.slice(0,3)) assert.ok(report.includes('txid='+error.txid))
})

for (const [name,reply,rule] of [
  ['invalid-id',success(7,''),'!validTxid(txid)) return unknown(pending)'],
  ['unknown-code',denial('private-code'),'!noPayment.has(code)) return unknown(pending)']
]) {
  await agentCheck('pending-'+name,async ({start,until,dir})=>{
    const done = start((send,n)=>send(n===1 ? pending : reply))
    await flush()
    await until(1000)
    assert.equal((await done).unknown,1)
    const report = readFileSync(dir+'/run7.report.txt','utf8')
    assert.ok(report.includes('unknown txid='+txid))
  },['agent.mjs',rule,rule.replace('unknown(pending)','unknown()')])
}

await agentCheck('invalid-changed-id',async ({start,clock,dir,lines})=>{
  const done = start((send,n)=>send(n===1 ? pending : success(7,'private-changed-id')))
  await flush()
  clock.until(1000)
  await assert.rejects(done,/transaction id/)
  const report = readFileSync(dir+'/run7.report.txt','utf8')
  assert.ok(report.includes('unresolved txid='+txid))
  assert.doesNotMatch(report+lines.join('\n'),/private-changed-id|changed=/)
},['agent.mjs','validTxid(changed)','changed'])

await agentCheck('changed-txid',async ({start,clock,steps,limits,lines,dir,calls})=>{
  limits.purchases = 1
  const changed = 'cd'.repeat(32)
  const done = start((send,n)=>send(n===1?pending:success(7,changed)))
  await flush()
  clock.until(1000)
  await assert.rejects(done,/transaction id/)
  assert.match(lines.at(-1),/counted=24$/)
  assert.ok(!steps().some(e=>e.what==='paid'))
  const detail = 'news-agent order=1 unresolved txid='+txid+' changed='+changed+orderField(calls[0])
  assert.ok(lines.includes(detail))
  assert.ok(readFileSync(dir+'/run7.report.txt','utf8').includes(detail))
},['agent.mjs','unresolved(pending,txid)','unresolved(pending,pending)'])

await agentCheck('null-payment',async ({add,limits,start,steps,until,lines},fault)=>{
  add(0,{expectRefusal:'price_not_allowed'})
  limits.purchases = 2
  limits.zats = 12
  const done = start((send,n)=>send(fault && n===1 ? success() : free))
  await flush()
  await until(1000)
  const counts = await done
  assert.equal(counts.purchases,2)
  assert.equal(counts.unpaid,1)
  assert.match(lines.at(-1),/unpaid=1/)
  assert.equal(counts.counted,0)
  assert.deepEqual(steps().map(e=>e.what),['request','request'])
})

await agentCheck('pending-payment',async ({start,until,calls,steps,limits},fault)=>{
  limits.purchases = 1
  const done = start((send,n)=>send(n<3?pending:success()))
  await flush()
  assert.deepEqual(steps().map(e=>e.what),['request'])
  await until(1000)
  await until(3000)
  assert.deepEqual(calls.map(c=>c.at),[0,1000,3000])
  assert.equal(new Set(calls.map(c=>c.request)).size,1)
  const counts = await done
  if (fault) counts.zats += 7
  assert.equal(counts.zats,7)
  assert.deepEqual(steps().map(e=>e.what),['request','paid','delivered'])
})

await agentCheck('payment-drain',async ({start,signals,until,steps,lines,clock,calls})=>{
  const done = start((send,n)=>{ if (n===1) send(pending) })
  await flush()
  signals.emit('SIGTERM')
  await until(1000)
  await until(399999)
  assert.ok(clock.scheduled)
  await until(400000)
  assert.equal(clock.scheduled,false)
  const counts = await done
  assert.deepEqual(steps().map(e=>e.what),['request'])
  assert.equal(counts.unresolved,1)
  assert.equal(lines.at(-2),'news-agent order=1 unresolved txid='+txid+orderField(calls[0]))
  assert.match(lines.at(-1),/zats=0 counted=12$/)
},['run.mjs', '400000', '400001'])

await agentCheck('duplicate-pending',async ({start,add,limits,until,lines,calls})=>{
  add(1)
  limits.purchases = 2
  const done = start((send,n)=>send(n===1 ? success() : n===2 ? pending : free))
  const check = assert.rejects(done,/already counted/)
  await Promise.all([check,flush().then(()=>until(1000))])
  assert.ok(lines.includes('data-agent order=2 unresolved txid='+txid+orderField(calls[1])))
},['agent.mjs', 'run.payments.has(txid)', 'payment && run.payments.has(txid)'])

await agentCheck('repeated-txid',async ({limits,start,steps,clock},fault)=>{
  limits.purchases = 2
  const done = start((send,n)=>send(success(7,fault && n===2?'cd'.repeat(32):txid)))
  await flush()
  clock.until(1000)
  await assert.rejects(done,/already counted/)
  assert.equal(steps().filter(e=>e.what==='paid').length,1)
})

await agentCheck('over-price',async ({limits,start,steps,lines},fault)=>{
  limits.purchases = 1
  await assert.rejects(start((send,n)=>send(success(fault?10:11,n===1?txid:'ef'.repeat(32)))),/exceeded/)
  assert.equal(steps().filter(e=>e.what==='request').length,1)
  assert.match(lines.at(-1),/zats=11 counted=13$/)
})

await agentCheck('daemon-amount',async ({start,steps,limits,add,calls},fault)=>{
  limits.purchases = 1
  add(0)
  const reply = success(fault?10:4)
  reply.result.amount_zats = 9
  const counts = await start(send=>send(reply))
  const [,paid] = steps()
  assert.equal(calls.length,1)
  assert.match(calls[0].request,/^\{.*\}\n$/)
  assert.equal(JSON.parse(calls[0].request).method,'pay_and_fetch')
  assert.deepEqual([counts.zats,paid.zec,paid.txid,'fee' in paid],[4,4,txid,false])
  const state = fresh(), wallet = state.buyers[paid.who], before = wallet.balance
  apply(state,{...paid,run:1,seq:1})
  assert.equal(wallet.balance,before-4)
  assert.ok(Number.isFinite(wallet.used))
})

await agentCheck('consecutive-errors',async ({start,until,calls})=>{
  const done = start((send,n)=>send(n===2 ? success() : denial('invalid_request')))
  await flush()
  for (let t=1000;t<=3000;t+=1000) await until(t)
  assert.equal(calls.length,4)
  assert.equal((await done).unmapped,3)
},['agent.mjs','errors+1 : 0','errors+1 : errors'])

await agentCheck('bad-payment',async ({start,add,steps,limits})=>{
  add(1)
  add(2)
  limits.purchases = 3
  const replies = [success(0),success(-1,'cd'.repeat(32)),success(7,'invalid')]
  const counts = await start((send,n)=>send(replies[n-1]))
  assert.deepEqual([counts.unknown,counts.zats,counts.counted],[3,0,36])
  assert.ok(steps().every(e=>e.what==='request'))
},['agent.mjs','payment.amount_zats <= 0','payment.amount_zats < 0'])

await agentCheck('unmapped-code',async ({add,start,steps,lines,until,calls},fault)=>{
  add(0,{expectRefusal:'price_not_allowed'})
  add(0,{expectRefusal:'payee_mismatch'})
  add(0)
  const codes = ['busy','price_not_allowed','payee_mismatch','response_too_large',fault?'paused':'invalid_request']
  const done = start((send,n)=>send(denial(codes[n-1])))
  await flush()
  for (let t=1000;t<=5000;t+=1000) await until(t)
  assert.equal(calls.length,5)
  const counts = await done
  assert.deepEqual(steps().filter(e=>e.what==='refused').map(e=>e.reason),['ExceedsPerCall','PayToMismatch'])
  assert.deepEqual([counts.unmapped,counts.refusals,counts.counted],[3,2,0])
  assert.deepEqual(lines.slice(1,-1),['busy','response_too_large','invalid_request','news-agent stopped on invalid_request'])
})

await agentCheck('unexpected-payment',async ({plans,limits,start,calls,steps,lines},fault)=>{
  plans[agents[0]].purchases[0].expectRefusal = fault ? undefined : 'price_not_allowed'
  limits.purchases = 1
  await assert.rejects(start(send=>send(success())),/Expected a refusal/)
  assert.equal(calls.length,1)
  assert.equal(steps()[1].what,'paid')
  assert.ok(lines.includes('news-agent order=1 mismatched'))
})

await agentCheck('testnet-only',async ({limits,start,feed,calls,statuses},fault)=>{
  limits.purchases = 1
  for (const change of [{network:undefined},{paused:true},{synced:false},{spendable_notes:0},{network:fault?'testnet':'mainnet'}]) {
    statuses.length = 0
    await assert.rejects(start(send=>send(success()),socket=>
      socket.endsWith(agents.at(-1))?{...readyStatus,...change}:readyStatus),/network|testnet|ready/)
    assert.equal(new Set(statuses).size,3)
    assert.equal(calls.length,0)
    assert.ok(!existsSync(feed))
  }
})

await agentCheck('agent-live',async ({add,start,feed,clock,steps,until,limits},fault)=>{
  limits.purchases = 3
  add(1)
  add(2)
  const done = start((send,n)=>send(n===1?pending:n===2?denial('paused'):success(5,n===3?'ef'.repeat(32):txid)))
  await flush()
  const source = live(feed,clock), stream = replay(source,clock)
  await until(1000)
  await done
  if (fault) appendFileSync(feed,'{}\n')
  await until(1250)
  assert.equal(source.dropped,0)
  assert.equal(stream.log[0].e.run,7)
  const state = newRun(stream.log[0].e)
  for (const {e} of stream.log.slice(1)) apply(state,e)
  assert.equal(state.sales,2)
  assert.equal(state.waiting.size,0)
  assert.equal(steps().length,8)
  assert.deepEqual(stream.log.slice(1).map(s=>s.e),steps().map((e,i)=>({...e,run:7,seq:i+1})))
  stream.close()
})

await agentCheck('agent-privacy',async ({add,start,feed,lines,until},fault)=>{
  const hidden = {address:'private-address',headers:{Accept:'private-header'},memo:'private-memo',
    body_base64:'private-body',message:'private-message',url:'https://private.invalid/'}
  add(0)
  add(0)
  const reply = success()
  Object.assign(reply.result,hidden)
  Object.assign(reply.result.payment,hidden)
  const answers = [reply,denial('busy',hidden),success('private-value','cd'.repeat(32))]
  const done = start((send,n)=>send(answers[n-1]))
  await flush()
  await until(1000)
  await until(2000)
  assert.equal((await done).unknown,1)
  if (fault) lines.push(hidden.memo)
  assert.doesNotMatch(readFileSync(feed,'utf8')+lines.join('\n'),/private/)
})

function labCheck(name,test,mutation) {
  check('lab-'+name,fault=>{
    const root = mkdtempSync('/tmp/lab-'), dir = root+'/demo'
    let script = 'lab.mjs'
    function replaceRule(from,to) {
      const source = read(script).replace("'./events.mjs'",JSON.stringify(resolve('events.mjs')))
      if (!source.includes(from)) throw Error('Missing fault target in '+script)
      mkdirSync(root+'/script',{recursive:true})
      script = root+'/script/lab.mjs'
      writeFileSync(script,source.replace(from,to))
    }
    function lab(command,path=dir,...args) {
      const out = openSync(root+'/out','w'), err = openSync(root+'/err','w')
      try {
        const {status,error} = spawnSync(process.execPath,[script,command,path,...args],{stdio:['ignore',out,err]})
        assert.ifError(error)
        const stdout = readFileSync(root+'/out','utf8'), stderr = readFileSync(root+'/err','utf8')
        assert.doesNotMatch(stdout+stderr,/uview|privatekey|mainnet|--tor/i)
        return {status,stdout,stderr}
      } finally { closeSync(out); closeSync(err) }
    }
    function ok(...args) {
      const {status,stdout,stderr} = lab(...args)
      assert.equal(status,0,stderr)
      return stdout.trimEnd().split('\n')
    }
    try {
      if (fault && mutation) replaceRule(...mutation)
      test({dir,lab,ok,replaceRule},fault)
    } finally { rmSync(root,{recursive:true}) }
  })
}

labCheck('create',({dir,ok},fault)=>{
  const lines = ok('create')
  const paths = ['tills','shops','agents','runs']
  const wallets = [...shops.map(s=>'tills/'+s),...agents.map(a=>'agents/'+a)]
  paths.push(...wallets,...shops.map(s=>'shops/'+s))
  assert.deepEqual(readdirSync(dir,{recursive:true}).sort(),paths.sort())
  for (const path of ['',...paths]) assert.equal(statSync(dir+'/'+path).mode & 0o777,0o700)
  if (fault) lines.shift()
  let last = -1
  function next(command) {
    const i = lines.indexOf(command)
    assert.ok(i>last,command)
    last = i
  }
  for (const path of wallets) {
    next('zenvoyd --dir '+dir+'/'+path+' init')
    next('zenvoyd --dir '+dir+'/'+path+' run --once --target-notes 1')
  }
  for (const shop of shops) next(`zenvoyd --dir ${dir}/tills/${shop} address > ${dir}/shops/${shop}/address.txt`)
  for (const agent of agents) next(`zenvoyd --dir ${dir}/agents/${agent} address > ${dir}/agents/${agent}/fund-address.txt`)
  for (const shop of shops) next(`zenvoy-demo-merchant --dir ${dir}/shops/${shop} cert --host ${shop}.test`)
  for (const [i,shop] of shops.entries()) next(`127.0.0.${11+i} ${shop}.test`)
  next('node lab.mjs finish '+dir)
  assert.ok(!files.has('lab.mjs'))
})

labCheck('checkout',({dir,lab},fault)=>{
  const root = mkdtempSync(resolve('.lab-'))
  try {
    const result = lab('create',fault ? dir : root+'/demo')
    assert.equal(result.status,1)
    assert.match(result.stderr,/checkout/)
    assert.deepEqual(readdirSync(root),[])
  } finally { rmSync(root,{recursive:true}) }
})

labCheck('socket-length',({dir,lab,ok},fault)=>{
  const longest = '/agents/support-agent/zenvoyd.sock'
  const limit = dir.padEnd(107-longest.length,'x')
  const result = lab('create',fault ? dir : limit+'x')
  assert.equal(result.status,1)
  assert.match(result.stderr,/107 bytes/)
  assert.ok(!existsSync(limit+'x'))
  ok('create',limit)
})

labCheck('paths',({dir,lab,ok},fault)=>{
  for (const path of [relative('.',dir),dir+' space',dir+';bad',dir+'\n']) {
    const result = lab('create',fault ? dir : path)
    assert.equal(result.status,1)
    assert.match(result.stderr,/absolute/)
    assert.ok(!existsSync(path))
  }
  mkdirSync(dir,{mode:0o755})
  symlinkSync(dir,dir+'-link')
  assert.equal(lab('create',dir+'-link').status,1)
  ok('create')
  assert.equal(statSync(dir).mode & 0o777,0o700)
  assert.equal(lab('create').status,1)
  assert.ok(existsSync(dir+'/runs'))
})

for (const part of ['mainnet','--tor']) {
  labCheck('path-'+part,({dir,lab})=>{
    const path = dir+'/'+part
    assert.equal(lab('create',path).status,1)
    assert.ok(!existsSync(path))
  },['|'+part,''])
}

labCheck('parent',({dir,lab})=>{
  mkdirSync(dir)
  symlinkSync(dir,dir+'-link')
  assert.equal(lab('create',dir+'-link/child').status,1)
  assert.deepEqual(readdirSync(dir),[])
},['directory(dirname(path),missing)',''])

function fakeLab({dir,ok}) {
  ok('create')
  return shops.map((site,i)=>{
    const shop = dir+'/shops/'+site, wallet = dir+'/agents/'+agents[i], till = dir+'/tills/'+site
    const db = till+'/wallet.sqlite', key = 'uviewtest1privatekey'+i
    const address = 'utest1shop'+i, fund = 'utest1agent'+i
    for (const [path,ufvk,value] of [[till,key,address],[wallet,'uviewtest1agent'+i,fund]]) {
      const sql = new DatabaseSync(path+'/wallet.sqlite')
      sql.exec('CREATE TABLE accounts(ufvk TEXT); CREATE TABLE addresses(address TEXT)')
      sql.prepare('INSERT INTO accounts VALUES (?)').run(ufvk)
      sql.prepare('INSERT INTO addresses VALUES (?), (?)').run(value,value+'new')
      sql.close()
    }
    for (const path of [wallet,till]) writeFileSync(path+'/policy.toml','network = "testnet"\n')
    writeFileSync(shop+'/address.txt',address+'\n')
    writeFileSync(wallet+'/fund-address.txt',' '+fund+'\n')
    writeFileSync(wallet+'/zenvoyd.sock','')
    return {shop,wallet,till,db,key,address,fund}
  })
}

const minimums = [320000,200000,440000]
// The split into 4 notes pays a fee, so the balance left is below the amount sent.
const spendable = [300000,180000,420000]
labCheck('funding',(ctx,fault)=>{
  const rows = fakeLab(ctx), lines = ctx.ok('finish')
  const start = lines.indexOf('Fund these testnet addresses.')
  assert.ok(start>=0)
  if (fault) lines.splice(start+1,1)
  const limits = lines.indexOf('These policies use the lab limits, not the ones from init. Review them before you accept.')
  assert.ok(limits>=0 && limits<lines.findIndex(line=>line.endsWith(' policy-check')))
  const runs = [], statuses = []
  for (const [i,{wallet,shop,fund}] of rows.entries()) {
    const size = [75000,45000,105000][i]
    assert.equal(lines[start+i+1],agents[i]+' '+fund+' at least '+minimums[i]+' zats in one payment')
    runs.push(lines.indexOf(`zenvoyd --dir ${wallet} run --max-wait 120 --extra-root-ca ${shop}/ca.pem --min-note-zats ${size}`))
    statuses.push(lines.indexOf(`zenvoyd --dir ${wallet} status --min-note-zats ${size}`))
  }
  assert.ok(Math.min(...runs)>start+3)
  assert.ok(Math.min(...statuses)>Math.max(...runs))
  assert.match(lines.at(-2),/10 confirmations.*about 4 minutes.*split.*once.*4 spendable notes/)
})

labCheck('finish',(ctx,fault)=>{
  const rows = fakeLab(ctx), lines = ctx.ok('finish')
  const outputs = new Map()
  function contents(path) {
    assert.equal(statSync(path).mode & 0o777,0o600)
    const text = readFileSync(path,'utf8')
    outputs.set(path,text)
    return text
  }
  for (const [i,{shop,till,wallet,key,address,fund}] of rows.entries()) {
    const host = shops[i]+'.test', price = [50000,20000,80000][i]
    assert.ok(contents(shop+'/merchant.ufvk').trim()===key)
    for (const dir of [till,wallet]) {
      const check = lines.indexOf('zenvoyd --dir '+dir+' policy-check')
      assert.ok(check>=0 && lines[check+1].startsWith('zenvoyd --dir '+dir+' policy-accept --sha256 '))
      const policy = contents(dir+'/policy.toml')
      const agent = dir===wallet, max = agent ? price : 1000000
      for (const line of ['network = "testnet"','max_fee_zats = 25000','max_internal_per_day = 24',
        'max_per_call_zats = '+max,'max_price_zats = '+max,'max_payments_per_minute = '+(agent?10:2),
        'daily_budget_zats = '+(agent?20*(price+25000):2050000),
        '[domains."'+(agent?host:agents[i]+'.test')+'"]','pay_to = "'+(agent?address:fund)+'"']) {
        assert.ok(policy.split('\n').includes(line),line)
      }
      assert.equal(policy.match(/\[domains/g).length,1)
      assert.equal(policy.includes('allow_private_addresses = true'),agent)
    }
    assert.ok(lines.includes(`zenvoy-demo-merchant --dir ${shop} serve --listen 127.0.0.${11+i}:443 --host ${host} --price ${price} --rogue-pay-to ${rows[(i+1)%3].address}`))
  }
  assert.ok(lines.at(-1).startsWith('node lab.mjs settings '+ctx.dir+' '))
  assert.deepEqual(ctx.ok('finish'),lines)
  if (fault) appendFileSync(rows[2].wallet+'/policy.toml','extra')
  for (const [path,text] of outputs) assert.ok(readFileSync(path,'utf8')===text)
})

function refuseFinish(name,file,change,step,repeat=false) {
  labCheck(name,(ctx,fault)=>{
    const rows = fakeLab(ctx)
    if (repeat) ctx.ok('finish')
    const path = file(rows.at(-1),rows)
    const restore = !fault && change(path,rows)
    function snapshot() {
      return readdirSync(ctx.dir,{recursive:true}).sort().map(name=>{
        const {ino,size,mode,mtimeNs} = lstatSync(ctx.dir+'/'+name,{bigint:true})
        return [name,ino,size,mode,mtimeNs]
      })
    }
    const before = snapshot()
    try {
      const {status,stdout,stderr} = ctx.lab('finish')
      assert.equal(status,1)
      assert.equal(stdout,'')
      assert.ok(stderr.includes(path),stderr)
      assert.match(stderr,step)
      assert.doesNotMatch(stderr,/utest1/)
      assert.deepEqual(snapshot(),before)
    } finally { if (restore) restore() }
  })
}

for (const [name,sql] of [
  ['two-accounts',"INSERT INTO accounts VALUES ('uviewtest1other')"],
  ['no-account','DELETE FROM accounts'],
  ['null-key','UPDATE accounts SET ufvk=NULL'],
  ['wrong-network',"UPDATE accounts SET ufvk='uview1privatekey'"],
  ['duplicate-key',"UPDATE accounts SET ufvk='uviewtest1privatekey0'"]
]) {
  refuseFinish(name,r=>r.db,path=>{
    const db = new DatabaseSync(path)
    db.exec(sql)
    db.close()
  },/run --once/)
}

const shopAddress = r=>r.shop+'/address.txt'
refuseFinish('repeat-address',shopAddress,(path,rows)=>writeFileSync(path,rows[0].address),/zenvoyd.*address/)
refuseFinish('two-addresses',shopAddress,path=>appendFileSync(path,'utest1extra'),/zenvoyd.*address/)
refuseFinish('fund-address',r=>r.wallet+'/fund-address.txt',path=>writeFileSync(path,'u1bad'),/zenvoyd.*address/)
refuseFinish('mnemonic',r=>r.shop+'/mnemonic.txt',path=>writeFileSync(path,''),/finish/)
refuseFinish('address-link',shopAddress,path=>{
  renameSync(path,path+'.real')
  symlinkSync(path+'.real',path)
},/zenvoyd.*address/)

refuseFinish('edited-policy',r=>r.wallet+'/policy.toml',path=>{
  const old = readFileSync(path,'utf8')
  writeFileSync(path,old.replace(/daily_budget_zats = \d+/, 'daily_budget_zats = 120000\nexpires_at = 1900000000'))
},/edits would be lost.*move .*aside.*repeat finish/i,true)

refuseFinish('foreign-policy',r=>r.till+'/policy.toml',path=>{
  writeFileSync(path,'network = "testnet"\n  [ domains."other.test" ]\n')
},/finish/)
refuseFinish('policy-link',r=>r.wallet+'/policy.toml',path=>{
  renameSync(path,path+'.real')
  symlinkSync(path+'.real',path)
},/finish/)
refuseFinish('key-link',r=>r.shop+'/merchant.ufvk',path=>symlinkSync('missing',path),/finish/)
const fundAddress = r=>r.wallet+'/fund-address.txt'
for (const repeat of [false,true]) {
  refuseFinish(repeat?'swap-address':'first-swap',(_,rows)=>shopAddress(rows[1]),(path,rows)=>{
    writeFileSync(shopAddress(rows[2]),rows[1].address)
    writeFileSync(path,rows[2].address)
  },/zenvoyd.*tills.*address/,repeat)
}
refuseFinish('swap-till-agent',shopAddress,(path,rows)=>{
  writeFileSync(path,rows[2].fund)
  writeFileSync(fundAddress(rows[2]),rows[2].address)
},/zenvoyd.*tills.*address/)
refuseFinish('shared-wallet',fundAddress,(path,rows)=>{
  writeFileSync(path,rows[0].fund+'new')
},/zenvoyd.*agents.*address/)
refuseFinish('unknown-address',shopAddress,path=>writeFileSync(path,'utest1lost'),/zenvoyd.*tills.*address/)
refuseFinish('missing-addresses',fundAddress,(path,rows)=>{
  const db = new DatabaseSync(rows[2].wallet+'/wallet.sqlite')
  db.exec('DROP TABLE addresses')
  db.close()
},/zenvoyd.*agents.*address/)

labCheck('new-address',(ctx,fault)=>{
  const [row] = fakeLab(ctx)
  ctx.ok('finish')
  for (const [file,value] of [[shopAddress,row.address],[fundAddress,row.fund]]) {
    writeFileSync(file(row),fault ? value : value+'new')
  }
  ctx.ok('finish')
  for (const [dir,value] of [[row.wallet,row.address],[row.till,row.fund]]) {
    assert.ok(readFileSync(dir+'/policy.toml','utf8').includes('pay_to = "'+value+'new"'))
  }
})

labCheck('settings',(ctx,fault)=>{
  const {dir,ok} = ctx
  const rows = fakeLab(ctx)
  ok('finish')
  const lines = ok('settings',dir,'9',...spendable)
  const file = dir+'/runs/settings9.json'
  assert.equal(statSync(file).mode & 0o777,0o600)
  const actual = settings(file)
  const agentsPlan = {}
  for (const [i,{wallet}] of rows.entries()) {
    const site = shops[i], item = ['article','price-table','page'][i], maxZats = [50000,20000,80000][i]
    const url = path=>'https://'+site+'.test/'+path+'/report'
    const order = {site,item,maxZats,url:url('premium')}
    const purchases = [order]
    if (i!==1) purchases.push(order,{...order,url:url(i?'pricey':'rogue'),expectRefusal:i?'price_not_allowed':'payee_mismatch'})
    agentsPlan[agents[i]] = {socket:wallet+'/zenvoyd.sock',purchases}
  }
  if (fault) actual.agents[agents[2]].purchases.pop()
  assert.deepEqual(actual,{
    run:9,network:'testnet',feed:dir+'/runs/run9.jsonl',stopFile:dir+'/runs/STOP',
    maxFeeZats:25000,pauseSeconds:30,retryWindowSeconds:60,limits:{zats:1000000,purchases:12,minutes:30},
    wallets:[...agents,'person'].map((name,i)=>({name,balance:[...spendable,0][i]})),agents:agentsPlan
  })
  assert.ok(lines.includes('node run.mjs '+file))
  assert.ok(lines.some(line=>line.includes('Ctrl+C') && line.includes(actual.stopFile)))
})

labCheck('existing-settings',({dir,ok,lab},fault)=>{
  ok('create')
  const file = dir+'/runs/settings4.json'
  if (!fault) writeFileSync(file,'keep')
  const {status,stderr} = lab('settings',dir,4,...minimums)
  assert.equal(status,1)
  assert.ok(stderr.includes(file))
  assert.equal(readFileSync(file,'utf8'),'keep')
})

for (const [i,agent] of agents.entries()) {
  labCheck('minimum-'+agent,({dir,ok,lab},fault)=>{
    ok('create')
    const balances = [...spendable]
    if (!fault) balances[i]--
    const {status,stderr} = lab('settings',dir,1,...balances)
    assert.equal(status,1)
    assert.ok(stderr.includes(agent) && stderr.includes(String(spendable[i])),stderr)
    assert.deepEqual(readdirSync(dir+'/runs'),[])
  })
}

labCheck('numbers',({dir,ok,lab},fault)=>{
  ok('create')
  for (const args of [[0,...minimums],[1,320000,200000],[1,320000,-1,440000],[1,320000,200000,'440000.5'],
    [1,'4e5',200000,440000],[1,320000,200000,2100000000000001]]) {
    assert.equal(lab('settings',dir,...(fault?[1,...minimums]:args)).status,1)
    assert.deepEqual(readdirSync(dir+'/runs'),[])
  }
})

labCheck('extra-argument',({dir,lab,ok})=>{
  ok('create')
  assert.equal(lab('settings',dir,1,...minimums,1).status,1)
  assert.deepEqual(readdirSync(dir+'/runs'),[])
},['balances.length!==rows.length || ',''])

labCheck('hard-link',ctx=>{
  const [row] = fakeLab(ctx)
  linkSync(shopAddress(row),ctx.dir+'/alias')
  const result = ctx.lab('finish')
  assert.equal(result.status,1)
  assert.ok(result.stderr.includes(shopAddress(row)))
},[' && info.nlink===1',''])

labCheck('live-wal',ctx=>{
  const [row] = fakeLab(ctx)
  const db = new DatabaseSync(row.db)
  try {
    db.exec("PRAGMA journal_mode=WAL; UPDATE accounts SET ufvk='uviewtest1new'; INSERT INTO addresses VALUES ('utest1live')")
    writeFileSync(shopAddress(row),'utest1live')
    ctx.ok('finish')
    assert.equal(readFileSync(row.shop+'/merchant.ufvk','utf8'),'uviewtest1new\n')
  } finally { db.close() }
},['wal?.size || journal?.size','false'])

labCheck('failed-write',ctx=>{
  fakeLab(ctx)
  ctx.replaceRule('writeFileSync(stage+', "if (i===1) throw Error('full')\n      writeFileSync(stage+")
  const result = ctx.lab('finish')
  assert.equal(result.status,1)
  assert.match(result.stderr,/Cannot write/)
  assert.ok(!readdirSync(ctx.dir).some(name=>name.startsWith('.finish-')))
},['if (stage) rmSync','if (false) rmSync'])

refuseFinish('wal',r=>r.db,path=>{
  const db = new DatabaseSync(path)
  db.exec('PRAGMA journal_mode=WAL; DELETE FROM accounts')
  db.close()
},/run --once/)
refuseFinish('side-file-link',r=>r.db,path=>symlinkSync('missing',path+'-shm'),/run --once/)
refuseFinish('orphan-wal',r=>r.db,path=>{
  const db = new DatabaseSync(path)
  db.exec('PRAGMA journal_mode=WAL; DELETE FROM accounts')
  const wal = readFileSync(path+'-wal')
  db.close()
  writeFileSync(path+'-wal',wal)
},/run --once/)
refuseFinish('read-only',r=>r.till+'/policy.toml',(path,rows)=>{
  const {till} = rows.at(-1)
  chmodSync(till,0o500)
  return ()=>chmodSync(till,0o700)
},/finish/)

// Drive app.mjs through its real message handler without opening a socket.
async function checkPage() {
  let stream
  const nodes = new Map()
  const node = () => Object.assign(new Node(),{
    classList:{toggle(){}},dataset:{},contains:()=>false,matches:()=>false,
    focus(){if (!this.disabled) document.activeElement=this}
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
    fileCheck('page-reconnect',(fault,path)=>{
      const label = get('#notice'), said = 'Reconnected. A new run has started.'
      const reopen = (source,session) => {
        label.textContent = ''
        stream.onmessage({data:JSON.stringify({...header,source,session})})
        return label.textContent
      }
      for (const source of ['sample','recording']) {
        reopen(source,source)
        assert.equal(reopen(source,source+'-again'),fault ? '' : said)
      }
      reopen('live','live')
      assert.equal(reopen('live','live-again'),'')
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
    const button = get('#stop-run'), dialog = get('dialog')
    let prompts
    function readyButton(token) {
      prompts = 0
      Object.assign(button,{dataset:{stopToken:token},disabled:false,textContent:'Stop the run'})
      send(header)
    }
    Object.assign(dialog,{
      showModal(){prompts++;this.open=true},close(){this.open=false},
      querySelector:selector=>[...dialog.children].find(n=>'.'+n.className===selector)
    })
    function find(text) {
      const child = [...dialog.children].find(n=>n.textContent===text)
      assert.ok(child,text)
      return child
    }
    globalThis.window = {scrollY:0,scrollTo(){}}
    button.textContent = 'Stop the run'
    await import('./stop-button.mjs')
    await checkAsync('button-dialog',async fault=>{
      const calls = [], token = 'ab'.repeat(32)
      readyButton(token)
      const original = {fetch,setTimeout,clearTimeout}, timeout = AbortSignal.timeout
      const clock = virtualClock()
      globalThis.setTimeout = clock.set
      globalThis.clearTimeout = clock.clear
      AbortSignal.timeout = ms=>{
        const controller = new AbortController()
        clock.set(()=>controller.abort(),ms)
        return controller.signal
      }
      globalThis.fetch = async (url,options)=>{
        calls.push({url,...options})
        if (fault) calls.push({url})
        if (calls.length===1) return new Promise((_,reject)=>options.signal?.addEventListener('abort',reject))
        if (calls.length===2) throw Error('offline')
        return {status:calls.length===3?500:204}
      }
      try {
        button.onclick()
        button.onclick()
        assert.ok(dialog.open)
        assert.equal(prompts,1)
        find('Stop new orders?')
        find('Payments already sent are still followed.')
        assert.ok(read('index.html').includes('<div role="status"><span id="notice" hidden>'))
        const cancel = find('Keep running'), confirm = find('Stop the run')
        assert.ok(document.activeElement===cancel)
        for (const shiftKey of [false,true]) {
          for (const target of [confirm,cancel]) {
            let prevented = false
            dialog.onkeydown({key:'Tab',shiftKey,preventDefault(){prevented=true}})
            assert.ok(prevented && document.activeElement===target)
          }
        }
        dialog.oncancel({preventDefault(){}})
        await flush()
        assert.ok(!dialog.open && !button.disabled && document.activeElement===button)
        button.onclick()
        find('Keep running').onclick()
        await flush()
        assert.ok(!dialog.open && document.activeElement===button)
        assert.equal(calls.length,0)
        for (let attempt=1;attempt<=4;attempt++) {
          button.onclick()
          button.onclick()
          assert.ok(dialog.open)
          assert.equal(prompts,attempt+2)
          const confirm = find('Stop the run')
          confirm.onclick()
          confirm.onclick()
          await flush()
          assert.ok(!dialog.open)
          assert.equal(calls.length,attempt)
          assert.equal(calls.at(-1).url,'/stop')
          assert.equal(calls.at(-1).method,'POST')
          assert.equal(calls.at(-1).headers['x-stop-token'],token)
          assert.equal(calls.at(-1).body,undefined)
          assert.equal(get('#connection').textContent,'')
          const dismiss = get('#hide-notice')
          assert.ok(document.activeElement===dismiss && !dismiss.hidden)
          if (attempt===1) {
            clock.until(4999)
            await flush()
            assert.ok(button.disabled)
            clock.until(5000)
            await flush()
          }
          clock.until(clock.now()+6000)
          assert.ok(!get('#notice').hidden && document.activeElement===dismiss && !dismiss.hidden)
          if (attempt<4) {
            assert.ok(!button.disabled && !get('#notice').hidden)
            assert.equal(get('#notice').textContent,"Stop not confirmed. Press Ctrl+C in the runner's terminal or create the stop file by hand. If the reader was restarted, reload the page.")
            dismiss.onclick()
            assert.ok(get('#notice').hidden && document.activeElement===button)
          }
        }
        assert.ok(button.disabled && !get('#notice').hidden)
        assert.equal(get('#notice').textContent,'Stop requested. The runner confirms it in its terminal.')
        assert.equal(button.textContent,'Stop requested')
        stream.onerror()
        send(header)
        assert.ok(button.disabled)
        assert.equal(get('#notice').textContent,'Stop requested. The runner confirms it in its terminal.')
        assert.equal(button.textContent,'Stop requested')
        get('#hide-notice').onclick()
        assert.ok(get('#notice').hidden && document.activeElement===get('#history'))
        send({...header,run:header.run+1})
        assert.equal(button.textContent,'Stop the run')
        assert.ok(!button.disabled)

        const late = Promise.withResolvers()
        globalThis.fetch = ()=>late.promise
        const previous = button.onclick()
        find('Stop the run').onclick()
        await flush()
        assert.ok(button.disabled)
        send({...header,run:header.run+2})
        late.resolve({status:204})
        await previous
        assert.equal(button.textContent,'Stop the run')
        assert.ok(!button.disabled && get('#notice').hidden)
        assert.ok(document.activeElement===button)
      } finally {
        Object.assign(globalThis,original)
        AbortSignal.timeout = timeout
      }
    })
    await agentCheck('button-runner',async ({dir,feed,stopFile,start,calls,until,limits,lines})=>{
      limits.purchases = 2
      const done = start(send=>send(free))
      await flush()
      assert.equal(calls.length,1)
      const server = await reader(dir,{SOURCE:'live',FEED_FILE:feed,STOP_FILE:stopFile})
      const original = globalThis.fetch
      try {
        readyButton(tokenOf(request('/',{host},'GET',server).body))
        globalThis.fetch = async (url,{headers,method})=>request(url,{host,origin:'http://'+host,...headers},method,server)
        const click = button.onclick()
        find('Stop the run').onclick()
        await click
        assert.equal(button.textContent,'Stop requested')
        await until(1000)
        assert.equal(calls.length,1)
        assert.equal((await done).purchases,1)
        assert.equal(lines[1],'Stopping on stopFile')
      } finally {
        server.emit('close')
        globalThis.fetch = original
      }
    },['run.mjs',"if (!mayContinue(stopFile)) return stop('stopFile')",''])
  } finally {
    for (const key of ['document','window','matchMedia','cancelAnimationFrame','requestAnimationFrame','ResizeObserver','EventSource']) delete globalThis[key]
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
if (broken && !checks.has(broken)) assert.fail('Unknown check. Choose '+[...checks].join(', '))
