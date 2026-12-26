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

**The live wallet adapter is missing.** There is no extension integration. A future live adapter must implement that interface and report ambiguous answers as `unknown`. The live source must supply the resulting events.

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
  "stopFile": "STOP",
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

### Before you start

Use a new feed file and a new run number each time. Keep the feeds in the same directory. The runner creates a private lock there, such as `run1.lock`. It keeps the lock when it exits. A second run with that number in that directory cannot place orders. Leave the locks in place. Start the live reader after the runner creates the feed.

Use positive integers for limits, prices, fees and times. Use HTTPS URLs with a host name. Leave out ports, credentials and fragments. Give each agent a separate Unix socket. Two links to the same socket count as one. Each daemon must be on testnet, synced and unpaused with at least one spendable note.

**Set each daemon's price caps, budget and fee ceiling before you start.** Match the runner settings to them. Run without `--tor` and set `--max-wait` to at least 120 seconds. With other settings the daemon can forget a payment sooner. A repeat could then pay twice.

Choose a separate path for `stopFile`. Its directory must exist. The runner refuses to start if the file exists or it cannot check the path. It also refuses invalid settings, a failed daemon check or a failure to create the lock or feed.

### Orders and reports

Agents cycle through their lists at the same time. Each waits `pauseSeconds` between orders. Base URLs may repeat. Each new GET adds `zenvoy_order` with the run and order numbers.

To test a refusal, add a field such as `"expectRefusal": "price_not_allowed"` to an order. The choices are `paused`, `merchant_not_allowed`, `payee_mismatch`, `price_not_allowed`, `rate_limited` and `budget_exhausted`. Any other result, including a different refusal or a free answer, increments `mismatched`. The runner prints the agent and order number.

The runner reserves `maxZats + maxFeeZats` for each order. Minute and final reports show the price paid in `zats`. The `counted` total includes the maximum fee for each payment and all open reservations. The daemon omits actual fees. Its own note splits also pay fees the runner cannot see. **The runner sees a price above the maximum only after payment.** Orders already in flight can push the total past the limit.

An unexpected free answer counts as `unpaid`. So does a first reply of `fetch_failed` without a transaction ID. On a repeat that reply proves nothing about the earlier payment. The page shows only the request for an unpaid order. In a feed without blocks or confirmations, delivery takes a payment off the waiting list.

**A lost answer is never retried.** The runner repeats the same request only for a retryable `not_accepted`, `payment_failed` or `fetch_failed` with a pending transaction ID. The retry window starts at the first request. Set `retryWindowSeconds` from 1 to 80. A slow reply may leave no time to repeat.

### What stops one agent

- A lost or unclear answer leaves the order `unknown`.
- A pending payment that cannot be settled, including when the retry window expires, leaves the order `unresolved`.
- Five consecutive replies of `busy`, `unavailable` or `too_many_requests` stop that agent. The usual pause applies between orders.
- Two consecutive orders ending in other unmapped errors stop that agent. These are `invalid_request`, `unsupported_challenge`, `no_compatible_option`, `policy_expired` and `response_too_large`.

An empty list places no orders. The run ends when all agents finish.

### What stops the whole run

- The time or purchase limit is reached. The spending limit is reached or the next reservation would exceed it.
- You create `stopFile`, or the runner cannot check it. The runner checks before every reservation and every 20 seconds. Only you create or remove the file.
- You send SIGINT, SIGTERM or SIGHUP.
- A repeat gives a different transaction ID, or two orders share one ID. If the ID changes, the runner counts both reservations.
- A payment exceeds `maxZats`, needs operator review or occurs on an order that expected a refusal.
- A feed write fails or an agent raises an unexpected error.

A stop prevents new orders. The runner follows orders already sent for up to 240 seconds. The daemon may poll the shop for 120 seconds. The extra time allows for a fetch and the retry window. A second signal ends the wait immediately. The same final report applies.

**An unknown or unresolved order may still be paid.** Each keeps its full reservation. The runner prints one line per open order with the agent and order number. It exits with a nonzero status if any remain. Check those payments before another run.

Private while in development. No licence has been chosen.
