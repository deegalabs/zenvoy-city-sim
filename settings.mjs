import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {agents, items, shops} from './model.mjs'
import {validHeader} from './events.mjs'

const positive = n => Number.isSafeInteger(n) && n > 0
const path = s => typeof s === 'string' && s.length > 0 && !s.includes('\0')
const fields = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).every(k=>keys.includes(k))

function validPlan(plan) {
  if (!fields(plan,['socket','purchases']) || !path(plan.socket) || !Array.isArray(plan.purchases)) return false
  for (const order of plan.purchases) {
    if (!fields(order,['site','item','url','maxZats','expectRefusal']) ||
        !shops.includes(order.site) || typeof order.item !== 'string' || !Object.hasOwn(items,order.item) ||
        !positive(order.maxZats) || (order.expectRefusal !== undefined && typeof order.expectRefusal !== 'boolean')) return false
    if (typeof order.url !== 'string' || !/^https:\/\/[^/:@?#\s]+(?:[/?]|$)/.test(order.url)) return false
    const url = URL.parse(order.url)
    if (!url || order.url.includes('#') || url.username || url.password || url.port) return false
  }
  return true
}

export function settings(file) {
  let data
  try { data = JSON.parse(readFileSync(file,'utf8')) }
  catch { throw Error('Cannot read settings JSON') }
  if (data?.network !== 'testnet') throw Error('Settings must specify testnet')
  const {run,wallets,feed,limits,agents:plans,maxFeeZats,pauseSeconds,retryWindowSeconds} = data
  if (!fields(data,['network','run','wallets','feed','limits','agents','maxFeeZats','pauseSeconds','retryWindowSeconds']) ||
      !validHeader({run,wallets}) || !path(feed)) throw Error('Invalid feed settings')
  if (!positive(maxFeeZats)) throw Error('Set maxFeeZats to the daemon fee ceiling in positive integer zats')
  if (!positive(pauseSeconds) || pauseSeconds*1000 > 2147483647) throw Error('Set pauseSeconds within timer range')
  if (!positive(retryWindowSeconds) || retryWindowSeconds > 100) throw Error('Set retryWindowSeconds from 1 to 100')
  if (!fields(limits,['zats','purchases','minutes']) || !positive(limits.zats) ||
      !positive(limits.purchases) || !positive(limits.minutes) || limits.minutes*60000 > 2147483647) {
    throw Error('Set positive integer limits for zats, purchases and minutes within timer range')
  }
  if (!fields(plans,agents) || !agents.every(name=>validPlan(plans[name])) ||
      new Set(agents.map(name=>resolve(plans[name].socket))).size !== agents.length) {
    throw Error('Invalid agent plans or duplicate sockets')
  }
  return data
}
