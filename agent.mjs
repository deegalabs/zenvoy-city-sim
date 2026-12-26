import {rules} from './model.mjs'
import {validTxid} from './events.mjs'

const reasons = new Map(Object.entries({
  paused:'Paused', merchant_not_allowed:'DomainNotAllowed', payee_mismatch:'PayToMismatch',
  price_not_allowed:'ExceedsPerCall', rate_limited:'RateLimited', budget_exhausted:'ExceedsDailyBudget'
}))
for (const reason of reasons.values()) {
  if (!Object.hasOwn(rules,reason)) throw Error('Invalid refusal mapping')
}
const noPayment = new Set([
  ...reasons.keys(), 'invalid_request', 'unsupported_challenge', 'no_compatible_option',
  'policy_expired', 'response_too_large', 'unavailable', 'busy', 'too_many_requests'
])
const pendingCodes = new Set(['not_accepted','payment_failed','fetch_failed'])

export async function agent(who, {socket,purchases}, run, daemon) {
  let consecutiveErrors = 0
  for (let i=0; purchases.length; i=(i+1)%purchases.length) {
    const {site,item,url,maxZats,expectRefusal} = purchases[i]
    const group = run.reserve(maxZats)
    if (!group) return
    const purchase = {who,site,item,group}
    const target = url + (url.includes('?') ? '&' : '?') + 'zenvoy_order=' + run.number + '-' + group
    const line = JSON.stringify({method:'pay_and_fetch',params:{url:target,method:'GET'}})+'\n'
    run.write({what:'request',...purchase})
    const {payment,reason,hold,extra,unmapped} = await follow(daemon,socket,line,expectRefusal,run)

    if (payment === null && !expectRefusal) run.counts.unpaid++
    if (hold) {
      run.counts[hold]++
      // Another transaction may be another payment, so count its cost too.
      if (extra) run.count(maxZats)
      run.settle(maxZats)
      return
    }
    if (payment) {
      const {amount_zats:zec,txid} = payment
      run.write({what:'paid',...purchase,zec,txid})
      run.settle(maxZats,zec)
      run.write({what:'delivered',who:site,buyer:who,item,group})
    } else {
      run.settle(maxZats,0)
      if (reason) {
        run.write({what:'refused',...purchase,reason})
        run.counts.refusals++
      }
    }
    consecutiveErrors = unmapped ? consecutiveErrors+1 : 0
    if (consecutiveErrors === 2) return
    await run.pause()
  }
}

const unknown = {hold:'unknown'}
const unresolved = {hold:'unresolved'}

function outcome(reply,pending,expectRefusal,run) {
  const error = reply?.ok === false && reply.error
  const payment = reply?.ok === true ? reply.result?.payment : undefined
  if (payment === null) return pending ? {...unresolved,payment} : {payment}
  const txid = error ? error.txid : payment?.txid
  if (pending && txid && txid !== pending) {
    run.stop('Changed transaction id')
    return {...unresolved,extra:true}
  }
  if (txid !== undefined && !validTxid(txid)) return unknown
  if (txid && expectRefusal) run.stop('Expected a refusal but the daemon paid')
  if (!error) {
    if (!txid || !Number.isSafeInteger(payment.amount_zats) || payment.amount_zats <= 0) return unknown
    return {payment}
  }

  const {code,retryable} = error
  const reason = reasons.get(code)
  if (!reason && code !== 'not_accepted') {
    run.counts.unmapped++
    run.print(typeof code === 'string' && /^[a-z][a-z0-9_]{0,47}$/.test(code) ? code : 'invalid_code')
  }
  if (txid) {
    if (pendingCodes.has(code) && retryable === true) return {retry:txid}
    run.stop('Payment needs operator review')
    return unresolved
  }
  if (!noPayment.has(code)) return unknown
  if (pending) return unresolved
  return reason ? {reason} : {unmapped:true}
}

async function follow(daemon,socket,line,expectRefusal,run) {
  let pending, delay = 1000
  // The payment is never earlier than the first request, so its lifetime cannot end before this window.
  const expires = daemon.now() + run.retryWindowSeconds*1000
  while (!daemon.signal.aborted) {
    const reply = await daemon.call(socket,line)
    const result = outcome(reply,pending,expectRefusal,run)
    if (!result.retry) return result
    pending = result.retry
    const remaining = expires - daemon.now()
    if (remaining <= 0) return unresolved
    await daemon.pause(Math.min(delay,remaining))
    if (daemon.now() >= expires || delay >= remaining) return unresolved
    delay = Math.min(delay*2,15000)
  }
  run.stop('Payment still pending. Amount unavailable.')
  return unresolved
}
