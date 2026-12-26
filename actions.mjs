import {agents, shops, names, items, zec, write, el} from './model.mjs'
import {createWallet} from './wallet.mjs'

export function visitorActions({dialog, current, map, command, notice, setBlocked, walletFactory = createWallet}) {
  const wallet = walletFactory(current, review)
  let opener, cancel, previousScroll, uncertain = false

  function light(target) {
    dialog.dataset.step = target === 'person' ? 'wallet' : 'checkout'
    const marker = map.highlight(target)
    if (!matchMedia('(max-width:950px),(max-height:600px)').matches) return
    // Keep the lit object in the space above or below the sheet.
    const box = dialog.getBoundingClientRect()
    const center = target === 'person' ? box.top/2 : (box.bottom+innerHeight)/2
    const {top,height} = marker.getBoundingClientRect()
    window.scrollBy(0,top+height/2-center)
  }
  function step(title) {
    dialog.replaceChildren()
    const heading = el(dialog,'h2',title)
    heading.id = 'title'
    heading.tabIndex = -1
    if (dialog.open) heading.focus()
  }
  function close(scroll = previousScroll) {
    map.highlight()
    dialog.onkeydown = null
    if (dialog.open) dialog.close()
    if (opener) {
      opener.focus({preventScroll:true})
      window.scrollTo(0,scroll)
    }
    delete dialog.dataset.step
    opener = undefined
    cancel = undefined
  }
  // Keep a double click from selecting a map object after the dialog closes.
  dialog.onclick = first => {
    if (!first.detail) return
    const guard = event => {
      if (!dialog.open && event.detail && Math.hypot(event.clientX-first.clientX,event.clientY-first.clientY)<6) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    const options = {capture:true, signal:AbortSignal.timeout(350)}
    document.addEventListener('mousedown',guard,options)
    document.addEventListener('click',guard,options)
  }
  dialog.oncancel = event => {
    event.preventDefault()
    cancel?.()
  }

  // Each step gets fresh controls and a single answer, even on double clicks.
  function ask(build, cancelText='Cancel') {
    return new Promise(resolve => {
      cancel = () => resolve('cancelled')
      build(resolve)
      el(dialog,'button',cancelText,'cancel').onclick = cancel
    })
  }
  function choose(buy, state) {
    step(buy ? 'Buy' : 'Fund an agent')
    el(dialog,'p',buy ? 'Choose a shop and item.' : "This adds balance. It does not raise the agent's limit.")
    return ask(resolve => {
      for (const to of buy ? shops : agents) {
        const card = el(dialog,'button',null,'choice')
        const info = el(card,'span')
        el(info,'b',names[to])
        if (buy) {
          const {item,price} = state.offers[to]
          el(info,'small',items[item])
          el(card,'b',zec(price),'gold')
        } else {
          const {balance,limit} = state.buyers[to]
          el(info,'small','Balance · '+zec(balance))
          el(info,'small','24-hour limit · '+zec(limit))
        }
        el(card,'span','›','arrow').setAttribute('aria-hidden','true')
        card.onclick = () => resolve(to)
      }
    })
  }
  function review(title, fields, action, explanation, memo, cancelText) {
    step(title)
    if (memo) el(dialog,'p',memo)
    for (const [key,value] of fields) {
      const row = el(dialog,'div',null,'field')
      el(row,'span',key)
      if (typeof value === 'string') el(row,'b',value,key==='Amount' ? 'gold' : '')
      else row.append(value)
    }
    if (explanation) el(dialog,'p',explanation)
    return ask(resolve => {
      el(dialog,'button',action,'primary').onclick = () => resolve('continue')
    },cancelText)
  }

  // A live source can open the hosted ZenvoyPay checkout here.
  async function checkout({to,zec:price,memo}) {
    const time = document.createElement('b')
    const deadline = Date.now() + 5*60*1000
    const answer = review('ZenvoyPay checkout', [
      ['Shop',names[to]], ['Item',memo], ['Amount',zec(price)], ['Time left',time]
    ], 'Pay with NoirWallet')
    light(to)
    function tick() {
      const seconds = Math.ceil((deadline-Date.now())/1000)
      if (seconds <= 0) cancel()
      else write(time, Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0'))
    }
    tick()
    const timer = setInterval(tick,1000)
    try {
      const result = await answer
      return Date.now() >= deadline ? 'expired' : result
    } finally { clearInterval(timer) }
  }

  async function open(button, buy) {
    if (uncertain) return notice('Check your wallet before trying again')
    if (opener || !wallet.available()) return
    opener = button
    previousScroll = window.scrollY
    const state = current()
    const choice = choose(buy,state)
    dialog.showModal()
    const to = await choice
    const active = () => opener === button && current() === state
    if (!active()) return
    let result = 'cancelled'
    if (to !== 'cancelled') {
      const {offers,buyers} = state
      const request = buy
        ? {kind:'buy', to, zec:offers[to].price, memo:items[offers[to].item]}
        : {kind:'fund', to, zec:offers.funding, memo:'Fund '+names[to]}
      result = buy ? await checkout(request) : await review('Fund an agent', [
        ['Agent',names[to]], ['Balance',zec(buyers[to].balance)],
        ['24-hour limit',zec(buyers[to].limit)], ['Amount',zec(request.zec)]
      ], 'Continue to NoirWallet', "This adds balance. It does not raise the agent's limit.")
      if (!active()) return
      if (result === 'continue') {
        try {
          const answer = wallet.request(request)
          light('person')
          result = await answer
        } catch { result = 'unknown' }
      }
    }
    if (!active()) return
    if (result === 'approved') {
      close(0)
      command(buy ? 'buy' : 'fund',to)
    } else if (result === 'cancelled' || result === 'expired') {
      close()
      notice(result === 'expired' ? 'Checkout expired. Nothing was paid.' : 'Cancelled. Nothing was paid.')
    } else {
      uncertain = true
      setBlocked(true)
      map.highlight()
      delete dialog.dataset.step
      step('Check your wallet before trying again')
      cancel = () => close()
      el(dialog,'button','Close').onclick = cancel
    }
  }
  return {
    open,
    async confirm(button,title,explanation,cancelText) {
      if (opener) return false
      opener = button
      previousScroll = window.scrollY
      const answer = review(title,[],button.textContent,explanation,undefined,cancelText)
      const keep = dialog.querySelector('.cancel')
      const proceed = dialog.querySelector('.primary')
      keep.autofocus = true
      // With two choices, Tab and Shift+Tab both move to the other one.
      dialog.onkeydown = event => {
        if (event.key !== 'Tab') return
        event.preventDefault()
        const next = document.activeElement === keep ? proceed : keep
        next.focus()
      }
      dialog.showModal()
      keep.focus()
      const result = await answer
      if (opener !== button) return false
      close()
      return result === 'continue'
    },
    available: wallet.available,
    reset() {
      uncertain = false
      setBlocked(false)
      cancel?.()
      close()
    }
  }
}
