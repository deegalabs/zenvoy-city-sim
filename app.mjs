import {agents, names, items, newRun, apply, paymentKey, activityRows, confirmationText, zec, dollars, describe, tone, write, el, transactions} from './model.mjs'
import {visitorActions} from './actions.mjs'
import {city} from './city.mjs'
import {connect} from './feed.mjs'

const $ = selector => document.querySelector(selector)
const paths = {
  confirmation:'M4 12l4 4L18 6M12 16l2 2 8-9',
  request:'M5 11a7 7 0 1 1 14 0 7 7 0 1 1-14 0M16 16l5 5',
  checked:'m5 12 5 5 9-10', paid:'M5 19 19 5M6 5h13v13',
  payout:'M19 5 5 19M5 6v13h13', refused:'m6 6 12 12M18 6 6 18',
  delivered:'M5 3h10l4 4v14H5zM14 3v6h5M9 13h6M9 17h4',
  paused:'M9 5v14M15 5v14',funded:'M5 12h14M12 5v14',
  message:'M3 4h18v14H9l-6 3z',cancelled:'M5 12h14',underpaid:'M12 5v9m0 4v1'
}
function icon(path) {
  const node = document.createElementNS('http://www.w3.org/2000/svg','svg')
  node.setAttribute('class','icon')
  node.setAttribute('viewBox','0 0 24 24')
  const edge = document.createElementNS(node.namespaceURI,'path')
  edge.setAttribute('d',path)
  node.append(edge)
  return node
}

let state, session, paused=false, pending=[], stack=[], opener
const map = city($('#city'), target => show({target}))
const content = $('#content')
const latest = $('#events')
const send = connect(message, lost)
const running = () => Boolean(session) && !paused && !document.hidden

function eventRow(parent,e,interactive=true,status) {
  const row = el(parent, interactive?'button':'div',undefined,'row')
  const color = tone(e.what)
  el(row,'span',undefined,'symbol '+color).append(icon(paths[e.what]))
  const info = el(row,'span')
  const actor = e.visitor && e.who==='person' ? 'You' : names[e.who] ?? e.who
  el(info,'b',status ? actor+' → '+names[e.site] : actor)
  el(info,'span',status ?? describe(e), color)
  if (status) el(info,'small',paymentKey(e)+' · '+zec(e.zec))
  if (e.what==='confirmation' && interactive && !e.advances) el(info,'small',paymentKey(e))
  if (e.what==='delivered' && !interactive) el(info,'small','Sent when the payment was seen')
  if (interactive) {
    if (parent===content && e.clock) el(info,'small',e.clock)
    row.append(icon('m9 6 6 6-6 6'))
    row.onclick = () => show(e.advances ? {block:e.block} : {payment:paymentKey(e)})
  } else {
    if (['paid','funded'].includes(e.what) && e.fee != null) el(info,'small','Fee · '+zec(e.fee))
    if (e.what==='checked' && e.who !== 'person') el(info,'small','Shop, address, price, request rate and 24-hour limit passed.')
    if (e.why && e.why!=='told by its owner') el(info,'small',e.why)
    for (const [name,id] of transactions(e)) {
      el(info,'small','Transaction ID · '+name)
      el(info,'code',id)
    }
  }
  return row
}

function recent() {
  // A focused row keeps its identity even as the stream advances.
  if (!state || $('#latest').hidden || latest.contains(document.activeElement) || latest.matches(':active')) return
  const fragment = document.createDocumentFragment()
  for (const e of activityRows(state.events).slice(0,10)) eventRow(el(fragment,'li'),e)
  latest.replaceChildren(fragment)
  // Keep only whole rows, including padding and any wrapped lines.
  while (latest.childElementCount>1 && latest.scrollHeight>latest.clientHeight) latest.lastChild.remove()
}
new ResizeObserver(recent).observe(latest)
latest.onpointerup = () => requestAnimationFrame(recent)
latest.onfocusout = () => requestAnimationFrame(recent)

function show(view) {
  if (!state) return
  if (!stack.length) opener = latest.contains(document.activeElement) ? $('#history') : document.activeElement
  stack.push(view)
  $('#latest').hidden = true
  $('#detail').hidden = false
  details()
  $('#return').focus({preventScroll:true})
  if (matchMedia('(max-width: 950px)').matches) $('aside').scrollIntoView({block:'nearest'})
}
function back(all=false) {
  if (!stack.length) return
  if (all) stack.length = 0
  else stack.pop()
  if (stack.length) {
    details()
    $('#return').focus()
  } else {
    $('#detail').hidden = true
    $('#latest').hidden = false
    opener?.focus()
    recent()
  }
}
$('#return').onclick = () => back()
$('#dismiss').onclick = () => back(true)
$('#history').onclick = () => show({history:true})
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !$('dialog').open) back()
})

function details() {
  if (!stack.length) return
  const {target,payment,history,block} = stack.at(-1)
  const focused = content.querySelector('button:focus')
  if (content.view === stack.at(-1) && (focused || content.matches(':active'))) return
  const sameView = content.view === stack.at(-1)
  content.view = stack.at(-1)
  const scroller = getComputedStyle(content).overflowY === 'visible' ? document.scrollingElement : content
  const top = sameView ? scroller.scrollTop : 0
  const height = content.scrollHeight
  content.replaceChildren()
  const head = text => el(content,'h2',text)
  const note = text => el(content,'p',text)
  const field = (name,value,color) => {
    const row = el(content,'div',undefined,'field')
    el(row,'span',name)
    el(row,'b',value,color)
  }
  const rows = events => {
    if (!events.length) note('None this run.')
    for (const e of events) eventRow(content,e)
  }
  if (history) {
    head('Run history')
    note('Run '+state.run+' · Latest first')
    rows(activityRows(state.events,true))
  } else if (block!=null) {
    head('Block '+block)
    for (const step of state.events.filter(e=>e.what==='confirmation' && e.block===block)) {
      const paid = state.payments.get(paymentKey(step)).findLast(e=>e.what==='paid')
      if (paid) eventRow(content,paid,true,confirmationText(step)+' confirmations')
      else eventRow(content,step)
    }
  } else if (target==='zcash') {
    head(names.zcash)
    if (state.block != null) field('Latest block',state.block)
    field('Pending payments',state.waiting.size,'gold')
    for (const {paid,status} of state.waiting.values()) eventRow(content,paid,true,status)
  } else if (target) {
    head(names[target])
    const shop = state.stores[target]
    if (shop) {
      const brand = note('Zenvoy')
      el(brand,'span','Pay','gold')
      brand.append(' till · This run')
      field('Sales',shop.sales)
      field('ZEC received',zec(shop.zec),'gold')
      field('Test dollars',dollars(shop.usd),'blue')
      el(content,'h3','Recent sales')
      rows(state.events.filter(e => e.who===target && e.what==='delivered').slice(0,6))
    } else {
      const wallet = state.buyers[target]
      if (wallet.limit) {
        const brand = note('Zenvoy')
        el(brand,'span','402','gold')
        brand.append(wallet.paused ? ' · Paused' : ' wallet')
      } else note('NoirWallet · Manual approval')
      field('Balance',zec(wallet.balance),'gold')
      if (wallet.limit) {
        field('24-hour limit used',Math.round(100*wallet.used/wallet.limit)+'%','gold')
        const bar = el(content,'progress')
        bar.max = wallet.limit
        bar.value = wallet.used
        bar.setAttribute('aria-label','24-hour limit used')
        note(zec(wallet.used)+' of '+zec(wallet.limit)+', including the maximum fee per purchase.')
        if (wallet.told) {
          el(content,'h3','Owner instructions')
          note(wallet.told)
        }
      }
      el(content,'h3','Received this run')
      rows(state.events.filter(e => e.what==='delivered' && e.buyer===target))
      for (const kind of wallet.limit ? ['paid','refused'] : ['paid']) {
        el(content,'h3',kind==='paid'?'Last purchases':'Last refusals')
        rows(state.events.filter(e => e.who===target && e.what===kind).slice(0,4))
      }
    }
  } else {
    const steps = state.payments.get(payment)
    const first = steps[0]
    head(first.item ? (items[first.item] ?? first.item) : names[first.who])
    if (first.site) note((first.visitor?'You':names[first.who])+' → '+names[first.site])
    if (first.clock) note('Run time · '+first.clock)
    if (first.invoice) field('Invoice',first.invoice)
    if (state.waiting.has(payment)) field('Confirmations',state.waiting.get(payment).status,'gold')
    if (agents.includes(first.who) && steps.some(e=>e.what==='paid')) {
      note('The agent paid without a checkout page: Zenvoy402 read the price and checked the rules.')
    }
    if (first.visitor) note(first.what==='funded' ? 'Direct transfer from your NoirWallet.' : 'ZenvoyPay checkout · Approved in NoirWallet')
    el(content,'h3',first.item?'Payment steps':'Event details')
    for (const e of steps) eventRow(content,e,false)
  }
  scroller.scrollTop = history && top > 0 ? top + content.scrollHeight - height : top
}
content.onpointerup = () => requestAnimationFrame(details)
content.onfocusout = () => requestAnimationFrame(details)
function totals() {
  write($('#run'),state.run)
  write($('#sales'),state.sales)
  write($('#zec'),zec(state.zec).split(' ')[0])
  write($('#dollars'),dollars(state.usd))
  write($('#refusals'),state.refusals)
}
// Follow the most recently approved order. Earlier orders remain in history.
let order
$('#hide-progress').onclick = () => {
  order = undefined
  $('#progress').hidden = true
}
function progress(e) {
  if (!e.visitor) return
  const key = paymentKey(e)
  if (e.what==='paid') order = key
  if (key !== order) return
  const steps = state.payments.get(key)
  const paid = steps.find(s=>s.what==='paid')
  const product = items[paid.item]
  const title = product[0].toUpperCase()+product.slice(1)
  write($('#order'),names[paid.site]+' · '+title)
  write($('#received'),steps.some(s=>s.what==='delivered') ? title+' received' : '')
  const done = [true,steps.some(s=>s.what==='confirmation' && s.count===s.required),steps.some(s=>s.what==='payout')]
  for (const [i,node] of [...document.querySelectorAll('.milestones span')].entries()) {
    node.classList.toggle('done',done[i])
  }
  $('#progress').hidden = false
}
function receive(e) {
  if (!apply(state,e)) return
  map.add(e,state.waiting)
  progress(e)
  totals()
  // Leave an inspected payment alone while unrelated events arrive.
  const view = stack.at(-1)
  if (view?.payment != null && view.payment !== paymentKey(e)) return
  recent()
  details()
}
const offers = action => state?.controls.includes(action)
function controls() {
  $('#toggle').hidden = !offers('pause')
  $('#toggle').disabled = !session || !offers('pause')
  $('#toggle').classList.toggle('paused',paused)
  write($('#toggle span'),paused?'Resume':'Pause')
  for (const action of ['fund','buy']) {
    const button = $('#'+action)
    button.hidden = !offers(action)
    button.disabled = button.hidden || !running() || !actions.available()
  }
  map.play(running())
}
function message(e) {
  if (!e.what || 'source' in e) {
    const next = newRun(e)
    const changed = state?.run !== next.run
    const reconnect = state && e.session !== session && (next.source !== 'live' || changed)
    session = e.session
    pending = []
    actions.reset()
    order = undefined
    $('#progress').hidden = true
    map.clear()
    back(true)
    if (latest.contains(document.activeElement)) $('#history').focus({preventScroll:true})
    latest.replaceChildren()
    state = next
    if (changed) actions.onNewRun?.()
    if (!offers('pause')) paused = false
    write($('#connection'),'')
    write($('#label'),state.label)
    $('#timing').hidden = state.source !== 'sample'
    totals()
    controls()
    if (offers('pause') && !running()) command('pause')
    if (reconnect) notice('Reconnected. A new run has started.')
  } else if (e.what === 'heartbeat') {
    write($('#connection'),e.stopped ? 'The live testnet run has stopped.' : '')
  } else if (session) {
    if (running() || !offers('pause')) receive(e)
    else pending.push(e)
  }
}
function lost() {
  session = undefined
  controls()
  actions.reset()
  write($('#connection'),'Connection lost. Reconnecting…')
}

let commands = Promise.resolve()
function command(action,target='') {
  const id = session
  commands = commands.then(async () => {
    if (!id || id !== session) return
    if (!await send(id,action,target)) return notice('Not enough sample ZEC left for that payment.')
    if (action==='fund') notice('Balance increased. Limit unchanged.')
  }).catch(() => notice('Could not apply that action.'))
}
function playback() {
  controls()
  if (!session) return
  if (offers('pause')) command(running()?'resume':'pause')
  if (running()) {
    for (const e of pending) receive(e)
    pending = []
  }
}
$('#toggle').onclick = () => { paused = !paused; playback() }
document.addEventListener('visibilitychange',playback)
let noticeTimer, noticeOpener
export function notice(text,returnFocus) {
  clearTimeout(noticeTimer)
  const dismiss = $('#hide-notice')
  if (!returnFocus && document.activeElement === dismiss) {
    if (noticeOpener.disabled) $($('#latest').hidden ? '#return' : '#history').focus()
    else noticeOpener.focus()
  }
  noticeOpener = returnFocus
  dismiss.hidden = !returnFocus
  if (!text) return $('#notice').hidden = true
  write($('#notice'),text).hidden = false
  if (!returnFocus) {
    noticeTimer = setTimeout(() => notice(),4000)
    return
  }
  dismiss.onclick = () => notice()
  return dismiss
}

export const actions = visitorActions({
  dialog:$('dialog'), current:()=>state, map, command, notice,
  setBlocked(blocked) {
    for (const button of [$('#buy'),$('#fund')]) button.ariaDisabled = blocked ? 'true' : null
  }
})
$('#fund').onclick = e => actions.open(e.currentTarget,false)
$('#buy').onclick = e => actions.open(e.currentTarget,true)
