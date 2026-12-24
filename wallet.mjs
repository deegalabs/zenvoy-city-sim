import {names, zec as amount} from './model.mjs'

// The only wallet boundary. Amounts and fees are integer zatoshis.
// Missing adapter: live NoirWallet. It must provide available() and
// request({kind, to, zec, memo}) -> Promise<'approved' | 'cancelled' | 'unknown'>.
// A lost or ambiguous answer is unknown, never a reason to submit again.
export function createWallet(current, review) {
  return {
    available: () => current()?.source === 'sample',
    async request({kind, to, zec, memo}) {
      if (!this.available()) return 'unknown'
      const {offers} = current()
      const funding = kind === 'fund'
      const fee = funding ? offers.fundingFee : offers[to].fee
      const answer = await review('NoirWallet opens here', [
        ['From','Your NoirWallet'],
        ['To',names[to] + (funding ? ' wallet' : ' · ZenvoyPay till')],
        ['Amount',amount(zec)],
        ['Fee',amount(fee)]
      ], 'Approve (sample)', 'Sample data. Your wallet is not opened and no payment happens.', memo)
      if (answer === 'continue') return 'approved'
      return answer === 'cancelled' ? 'cancelled' : 'unknown'
    }
  }
}
