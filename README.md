# Zenvoy simulator

A small city where scripted AI agents and visitors buy from three shops, all at once, first with sample data and then on testnet. Every movement on the page comes from an event;
the page always names its source (sample data, live testnet or a recording). The film-like scene script in `design/` is superseded.

- `design/`: the approved screens (open any file in a browser) and the generator that drew them in `design/source/`.
- `design/preview.html`: a rough moving version.
- `data/sim.py`: one simulated day, with invented prices and limits; results in `data/out/`.

## Run locally

Run `node serve.mjs` and open [the simulator](http://127.0.0.1:3000/). Set `PORT` to change the port. There is nothing to install.

With the default sample source, each connection gets its own run. Pausing or hiding the page freezes that replay. Reconnecting starts a fresh run. Only gaps between purchases are shortened. Within an invoice the source preserves the recorded intervals, including the time between instalments. Request and wallet steps precede the recorded decision. Delivery and payout come from separate records.

The sample starts a new purchase every 10 seconds. Blocks arrive every 25 seconds. A full payment enters the first block at least 20 seconds after it was sent. The shop receives its payout on the third confirmation. `data/sim.py` records the replay times and supplies the network parameters for visitor purchases. Regenerate both sample files with `(cd data && python3 sim.py)`.

The balance includes actual fees. The 24-hour limit reserves the maximum fee for each payment, as in `data/sim.py`. The sample adds 0.03006 ZEC to the person's opening balance to cover three 0.01 ZEC transfers and their fees. Visitor actions share the balance left after reserving the recorded purchases. Funding debits the person for the transfer and fee, credits the agent for the transfer and leaves its limit and usage unchanged.

## Static version

`node build.mjs` writes `dist/`: the same page with the sample day running inside it, so any static host can serve it. The build swaps two modules. `feed-sample.mjs` takes the place of `feed.mjs`, which talks to the server, and `day.mjs` holds the recorded day instead of reading it from disk. Everything else is the same file.

`vercel.json` sets the build and the security headers. The Vercel project is for previews behind a login. A live testnet feed needs a running server and cannot use this version.

## Visitor payments

`wallet.mjs` owns `available()` and `request({kind, to, zec, memo})`. The sample adapter uses the same dialog for both actions. The recipient is a shop or agent key and the amount is in zatoshis. Only an `approved` answer sends a sample command. A `cancelled` answer discards the request. An `unknown` answer blocks further requests for the run so the user can check their wallet.

**Missing adapter — live NoirWallet.** There is no extension integration. A future live adapter must implement that interface and report ambiguous answers as `unknown`. The live source must supply the resulting events.

For Buy, `checkout()` in `actions.mjs` shows a five-minute sample summary. A live source can open the hosted ZenvoyPay page there. After approval, the sample emits `paid` immediately and `delivered` eight seconds later. The map status follows the latest visitor purchase through delivery, final confirmation and payout. All purchases remain in history. Funding goes directly to the agent's wallet.

## Checks

Run `node check.mjs`. Each check also runs against a deliberate fault. To see an individual failure, run `node check.mjs --break overlap` or substitute any check name printed by the suite. The timing checks use a virtual clock.

## Event sources

- `SOURCE=sample` is the default for `node serve.mjs` and the only static build. It offers pause, fund and buy.
- `SOURCE=live FEED_FILE=run.jsonl node serve.mjs` follows appends without controls. New readers get up to the last 1,000 steps. Shrinking or replacing the file starts a new run. After 60 seconds without a valid line the page keeps its state and shows a stopped notice until the next valid line.
- `SOURCE=recording FEED_FILE=run.jsonl node serve.mjs` replays a saved run once per connection, with pause and resume. It preserves the gaps between recorded times.

Both file sources require a readable UTF-8 JSON Lines file. End each line with a newline and keep it within 4,096 bytes. The first line needs a positive `run` number and a `wallets` array with one entry per agent and one for `person`. Each entry has `name`, `balance` and optional `limit` and `maxFee` in integer zatoshis. The source supplies the page's `source`, `offers`, `controls` and step sequence numbers.

Each later line is an event with `what`, `who` and integer time `t` in seconds. Live draws events on arrival. A standalone `{"what":"heartbeat"}` keeps the feed alive without drawing anything. [events.mjs](events.mjs) defines the allowed fields and values. For example, a block and a confirmation can share a timestamp.

```jsonl
{"what":"block","who":"zcash","block":42,"t":120}
{"what":"confirmation","who":"zcash","block":42,"invoice":"newspaper-1","count":1,"required":3,"t":120}
```

Use a shop name followed by a dash and digits for `invoice`, or a local `group`. Send the final confirmation before the payout. Payout `usd` is a decimal digit string in units of 10^-18. Only `paid` may include a `txid` of 64 lowercase hex digits. Invalid lines are counted and discarded without logging their contents.

## Testnet agents

`node run.mjs settings.json` can spend testnet coins. The checks use fakes. Replace these example values and keep the file private.

```json
{
  "network": "testnet",
  "feed": "run.jsonl",
  "run": 1,
  "maxFeeZats": 10000,
  "pauseSeconds": 30,
  "retryWindowSeconds": 60,
  "limits": {"zats": 120000, "purchases": 10, "minutes": 5},
  "wallets": [
    {"name": "news-agent", "balance": 80000},
    {"name": "data-agent", "balance": 90000},
    {"name": "support-agent", "balance": 70000},
    {"name": "person", "balance": 0}
  ],
  "agents": {
    "news-agent": {"socket": "news.sock", "purchases": [
      {"site": "newspaper", "item": "article", "url": "https://paper.invalid/article", "maxZats": 5000}
    ]},
    "data-agent": {"socket": "data.sock", "purchases": [
      {"site": "data-shop", "item": "report", "url": "https://data.invalid/report", "maxZats": 8000}
    ]},
    "support-agent": {"socket": "support.sock", "purchases": [
      {"site": "translator", "item": "page", "url": "https://translate.invalid/page", "maxZats": 5000}
    ]}
  }
}
```

Use a new feed file and run number each time. Each agent needs a separate Unix socket and a synced, unpaused testnet daemon with spendable notes. Start the live reader after the runner creates the file.

Agents cycle through their lists concurrently, waiting `pauseSeconds` between orders. Base URLs may repeat. Each new HTTPS GET adds `zenvoy_order` with the run and order numbers. Two consecutive orders ending in unmapped errors stop that agent. A changed transaction ID or payment on an `expectRefusal` order stops the run.

**Match each daemon’s price caps, budgets and fee ceiling.** The runner cannot enforce prices at the shop. It reserves `maxZats + maxFeeZats` per order. Minute and final reports show `zats` paid and `counted` against the limit, including the maximum fee per payment and outstanding reservations. The daemon omits actual fees. An unexpected null payment increments `unpaid`, and the page shows only its request.

**Lost answers are never retried.** Unclear outcomes count as `unknown`. The runner repeats an identical request only for a retryable error with a pending transaction ID. `retryWindowSeconds` (1–80) counts from the first request, so a slow first reply leaves less time to repeat, or none. The limit assumes a daemon without `--tor` and with `--max-wait` of 120 seconds or more. With other options the daemon can forget a payment sooner, and a repeat can pay again: do not run the agents against such a daemon. If a repeat names another transaction, the run stops and counts both. An expired window counts as `unresolved`. Both `unknown` and `unresolved` stop that agent and keep its full reservation. Reconcile them before another run.

Use positive integers for limits, fees and times. A limit, SIGINT or SIGTERM stops new orders and allows up to one minute for outstanding calls.

Private while in development. No licence has been chosen.
