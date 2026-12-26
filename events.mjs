// The public JSON-lines format. Nothing from a file is spread into a step
// until every key and every value has passed its own check.
import {agents, shops, items, rules} from './model.mjs'

const oneOf = values => value => values.includes(value)
const matches = pattern => value => typeof value === 'string' && pattern.test(value)
const optional = check => value => value === undefined || check(value)
const integer = n => Number.isSafeInteger(n) && n >= 0
const positive = n => integer(n) && n > 0
const amount = n => integer(n) && n <= 21000000 * 1e8
const boolean = value => typeof value === 'boolean'
const people = [...agents,'person']
const buyer = oneOf(people), agent = oneOf(agents), shop = oneOf(shops)
const item = oneOf(Object.keys(items))
export const validTxid = matches(/^[0-9a-f]{64}$/)
const invoice = matches(new RegExp('^(' + shops.join('|') + ')-[0-9]{1,12}$'))
const local = matches(/^visitor-[0-9]{1,12}$/)
const group = value => integer(value) || invoice(value) || local(value)
const requestedSite = oneOf([...shops,'scam-site'])
const why = optional(oneOf(['told by its owner','hijacked','the shop raised its price',"the shop's answer was tampered with"]))

function exact(value, fields) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(key => Object.hasOwn(fields,key)) &&
    Object.entries(fields).every(([key,check]) => check(value[key]))
}

export function validHeader(value) {
  const wallet = w => exact(w,{name:buyer, balance:amount, limit:optional(amount), maxFee:optional(amount)})
  const wallets = list => Array.isArray(list) && list.length === people.length && list.every(wallet) &&
    new Set(list.map(w=>w.name)).size === people.length
  return exact(value,{run:positive, wallets, source:optional(oneOf(['live','recording'])),
    offers:optional(o=>exact(o,{}))})
}

const time = {t:integer, clock:optional(matches(/^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/))}
const order = {...time, invoice:optional(invoice), group:optional(group)}
const purchase = {...order, who:buyer, site:shop, item}
const network = {...time, who:oneOf(['zcash']), block:positive}
const visitor = optional(boolean)
const fields = {
  paid: {...purchase, zec:amount, fee:optional(amount), why, visitor, txid:optional(validTxid)},
  delivered: {...order, who:shop, item, buyer, to:optional(buyer), visitor},
  refused: {...order, who:agent, site:requestedSite, item, reason:oneOf(Object.keys(rules)), why},
  payout: {...order, who:shop, usd:matches(/^(0|[1-9][0-9]{0,35})$/), visitor},
  funded: {...time, group:optional(group), who:oneOf(['person','visitor']), to:agent, zec:amount, fee:optional(amount), visitor},
  paused: {...time, group:optional(group), who:oneOf(['owner']), agent},
  block: network,
  confirmation: {...order, ...network, count:positive, required:positive, visitor},
  request: {...purchase, site:requestedSite, walletOnly:optional(boolean)},
  checked: purchase,
  underpaid: {...order, who:shop, buyer, missing:amount},
  heartbeat: {t:optional(integer)}
}

export function validEvent(value) {
  const kind = value?.what
  if (typeof kind !== 'string' || !Object.hasOwn(fields,kind)) return false
  const {what,...data} = value
  if (!exact(data,fields[kind])) return false
  if (kind === 'request' && !data.walletOnly && !shop(data.site)) return false
  if (kind === 'delivered' && data.to !== undefined && data.to !== data.buyer) return false
  if (kind === 'funded' && data.who === 'person' && data.fee === undefined) return false
  if (kind === 'confirmation' && data.count > data.required) return false
  return true
}
