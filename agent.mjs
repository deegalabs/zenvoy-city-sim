import {randomUUID} from 'node:crypto'
import {rules} from './model.mjs'
import {validTxid} from './events.mjs'

const reasons = new Map(Object.entries({
  paused:'Paused', merchant_not_allowed:'DomainNotAllowed', payee_mismatch:'PayToMismatch',
  price_not_allowed:'ExceedsPerCall', rate_limited:'RateLimited', budget_exhausted:'ExceedsDailyBudget'
}))
for (const reason of reasons.values()) {
  if (!Object.hasOwn(rules,reason)) throw Error('Invalid refusal mapping')
}
export const isRefusal = code => reasons.has(code)
const temporary = new Set(['unavailable','busy','too_many_requests'])
const noPayment = new Set([
  'invalid_request', 'unsupported_challenge', 'no_compatible_option',
  'policy_expired', 'response_too_large'
])
const pendingCodes = new Set(['not_accepted','payment_failed','fetch_failed'])

function orderUrl(url) {
  const id = randomUUID(), target = new URL(url)
  if (target.searchParams.has('zenvoy_order')) {
    target.searchParams.set('zenvoy_order',id)
    return target.href
  }
  return url + (url.includes('?') ? '&' : '?') + 'zenvoy_order=' + id
}

export async function agent(who, {socket,purchases}, run, daemon) {
  let busy = 0, errors = 0
  for (let i=0; purchases.length; i=(i+1)%purchases.length) {
    const {site,item,url,maxZats,expectRefusal} = purchases[i]
    const group = run.reserve(maxZats)
    if (!group) return
    const purchase = {who,site,item,group}
    const line = JSON.stringify({method:'pay_and_fetch',params:{url:orderUrl(url),method:'GET'}})+'\n'
    run.write({what:'request',...purchase})
    const {payment,refusal,hold,extra,transient,unmapped,unpaid} = await follow(daemon,socket,line,expectRefusal,run)

    const mismatch = expectRefusal && refusal !== expectRefusal
    if (mismatch) run.counts.mismatched++
    const label = who+' order='+group
    if (hold) run.details.push(label+' '+hold+(mismatch?' mismatched':''))
    else if (mismatch) run.print(label+' mismatched')
    if (unpaid) run.counts.unpaid++
    if (hold) {
      run.counts[hold]++
      // Another transaction may be another payment, so count its cost too.
      if (extra) run.count(maxZats)
      run.settle(maxZats)
      return
    }
    if (payment) {
      const {amount_zats:zec,txid} = payment
      run.settle(maxZats,zec)
      try {
        run.write({what:'paid',...purchase,zec,txid})
        run.write({what:'delivered',who:site,buyer:who,item,group})
      } catch (error) {
        run.details.push(label+' paid zats='+zec)
        throw error
      }
    } else {
      run.settle(maxZats,0)
      if (refusal) {
        run.write({what:'refused',...purchase,reason:reasons.get(refusal)})
        run.counts.refusals++
      }
    }
    busy = transient ? busy+1 : 0
    errors = unmapped ? errors+1 : 0
    if (busy === 5 || errors === 2) return
    await run.pause()
  }
}

const unknown = {hold:'unknown'}
const unresolved = {hold:'unresolved'}

function outcome(reply,pending,expectRefusal,run) {
  const error = reply?.ok === false && reply.error
  const payment = reply?.ok === true ? reply.result?.payment : undefined
  if (payment === null) return pending ? unresolved : {unpaid:!expectRefusal}
  const txid = error ? error.txid : payment?.txid
  if (pending && txid && txid !== pending) {
    run.fail('Changed transaction id')
    return {...unresolved,extra:true}
  }
  if (txid !== undefined && !validTxid(txid)) return unknown
  if (txid && !pending) {
    if (run.payments.has(txid)) {
      run.fail('Payment already counted')
      return unresolved
    }
    run.payments.add(txid)
    if (expectRefusal) run.fail('Expected a refusal but the daemon paid')
  }
  if (!error) {
    if (!txid || !Number.isSafeInteger(payment.amount_zats) || payment.amount_zats <= 0) return unknown
    return {payment}
  }

  const {code,retryable} = error
  const refusal = isRefusal(code)
  if (!refusal && code !== 'not_accepted') run.counts.unmapped++
  if (txid) {
    if (pendingCodes.has(code) && retryable === true) return {retry:txid}
    run.fail('Payment needs operator review')
    return unresolved
  }
  if (!pending && (code === 'fetch_failed' || (code === 'payment_failed' && retryable === true))) {
    return {unpaid:true,transient:true}
  }
  const transient = temporary.has(code)
  if (!refusal && !transient && !noPayment.has(code)) return unknown
  if (pending) return unresolved
  if (refusal) return {refusal:code}
  run.print(code)
  return transient ? {transient} : {unmapped:true}
}

async function follow(daemon,socket,line,expectRefusal,run) {
  let pending, delay = 1000
  // The payment is never earlier than the first request, so its lifetime cannot end before this window.
  const expires = daemon.now() + run.retryWindowSeconds*1000
  while (!daemon.signal.aborted) {
    const reply = await daemon.call(socket,line)
    if (reply === null && daemon.signal.reason === 'timeout') return unresolved
    const result = outcome(reply,pending,expectRefusal,run)
    if (!result.retry) return result
    pending = result.retry
    const remaining = expires - daemon.now()
    if (remaining <= 0) return unresolved
    await daemon.pause(Math.min(delay,remaining))
    if (daemon.now() >= expires || delay >= remaining) return unresolved
    delay = Math.min(delay*2,15000)
  }
  return unresolved
}
