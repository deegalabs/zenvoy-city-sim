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

`vercel.json` sets the build and the security headers. The public page at https://zenvoy-simulator.vercel.app shows sample data only. A live testnet feed needs a running server and cannot use this version.

## Visitor payments

`wallet.mjs` owns `available()` and `request({kind, to, zec, memo})`. The sample adapter uses the same dialog for both actions. The recipient is a shop or agent key and the amount is in zatoshis. Only an `approved` answer sends a sample command. A `cancelled` answer discards the request. An `unknown` answer blocks further requests for the run so the user can check their wallet.

**The live wallet adapter is missing.** There is no extension integration. A future live adapter must implement that interface and report ambiguous answers as `unknown`. The live source must supply the resulting events.

For Buy, `checkout()` in `actions.mjs` shows a five-minute sample summary. A live source can open the hosted ZenvoyPay page there. After approval, the sample emits `paid` immediately and `delivered` eight seconds later. The map status follows the latest visitor purchase through delivery, final confirmation and payout. All purchases remain in history. Funding goes directly to the agent's wallet.

## Checks

Run `node check.mjs`. Each check also runs against a deliberate fault. To see an individual failure, run `node check.mjs --break overlap` or substitute any check name printed by the suite. The timing checks use a virtual clock. The exit code checks start real Node processes with fake daemons. If the system blocks Unix socket listening, the socket check reports a skip, including with `--break socket-transport`.

## Event sources

- `SOURCE=sample` is the default for `node serve.mjs` and the only static build. It offers pause, fund and buy.
- `SOURCE=live FEED_FILE=run.jsonl node serve.mjs` follows appends without controls by default. New readers get up to the last 1,000 steps. Shrinking or replacing the file starts a new run. After 60 seconds without a valid line the page keeps its state and shows a stopped notice until the next valid line.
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
  "feed": "/home/alex/feeds/run1.jsonl",
  "stopFile": "/home/alex/feeds/STOP",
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

**Use only one runner at a time per daemon.** Two runners can reach the same daemon from different directories. Their spending limits add up.

Use separate absolute paths for `feed` and `stopFile`. Both directories must exist. Keep the feeds in the same directory and use a new feed name and run number for each run. The runner keeps a private lock such as `run1.lock` in that directory. Leave it in place. If the lock exists, use a new run number. If only the feed name is taken, choose another name and keep the run number. Start the live reader after the runner creates the feed.

Use positive integers for limits, prices, fees and times. Use HTTPS URLs with a host name. Leave out ports, credentials and fragments. Give each agent a separate Unix socket. Two links to the same socket count as one. Each daemon must be on testnet, synced and unpaused with at least one spendable note. If a socket is missing, the runner names the agent whose daemon is not running.

**Set each daemon's price caps, budget and fee ceiling before you start.** Match the runner settings to them. Run without `--tor` and set `--max-wait` to at least 120 seconds. With other settings the daemon can forget a payment sooner. A repeat could then pay twice.

Keep `stopFile` separate from the lock and report. The runner refuses to start if the stop file exists or it cannot check the path. It also refuses invalid settings, a failed daemon check or a failure to create the lock, report or feed. At startup it prints the full stop file path.

### Orders and reports

Agents cycle through their lists at the same time. An empty list places no orders. Each agent waits `pauseSeconds` between orders. The run ends when all agents finish. Base URLs may repeat. Each order adds a fresh random UUID as `zenvoy_order`. A retry sends the same request, including that UUID.

To test a refusal, add a field such as `"expectRefusal": "price_not_allowed"` to an order. The choices are `paused`, `merchant_not_allowed`, `payee_mismatch`, `price_not_allowed`, `rate_limited` and `budget_exhausted`. Any other result, including a different refusal or a free answer, increments `mismatched`. The runner prints the agent and order number.

The runner reserves `maxZats + maxFeeZats` for each order. Minute and final reports show the price paid in `zats`. The `counted` total includes the maximum fee for each payment and all open reservations. The daemon omits actual fees. Its own note splits also pay fees the runner cannot see. **The runner sees a price above the maximum only after payment.** Orders already in flight can push the total past the limit.

The runner counts a payment before writing it to the feed. It requires a positive integer amount and a valid transaction ID. If the feed write fails, the final report still lists the paid order and includes its price in the totals.

An unexpected free answer counts as `unpaid`. If the first reply has no transaction ID, `fetch_failed` means nothing was sent. The same applies to `payment_failed` only when `retryable` is the boolean `true`. Both are temporary failures and count as `unpaid`. Any other `payment_failed` without a transaction ID leaves the order `unknown`. On a repeat, neither failure rules out an earlier payment.

The page shows only the request for an unpaid order. Delivery clears the waiting list entry in a feed without blocks or confirmations. If a live feed later reports a block, the payment returns to the list. The sample keeps delivered orders on the list while they await confirmation.

**The runner never repeats an order without a transaction ID.** The runner repeats the same request only for a retryable `not_accepted`, `payment_failed` or `fetch_failed` with a pending transaction ID. The retry window starts at the first request. Set `retryWindowSeconds` from 1 to 80. A slow reply may leave no time to repeat.

### What stops one agent

- A lost or unclear answer leaves the order `unknown`.
- A pending payment that cannot be settled, including when the retry window expires, leaves the order `unresolved`.
- Five temporary failures in a row stop that agent. The two unpaid failures above count alongside `busy`, `unavailable` and `too_many_requests`. A success resets the count.
- Two consecutive orders ending in other unmapped errors stop that agent. These are `invalid_request`, `unsupported_challenge`, `no_compatible_option`, `policy_expired` and `response_too_large`.

### What stops the whole run

- The time or purchase limit is reached. The spending limit is reached or the next reservation would exceed it.
- `stopFile` exists, or the runner cannot check it. The runner checks before every reservation and every 20 seconds.
- You send SIGINT, SIGTERM or SIGHUP.
- A repeat gives a different transaction ID, or two orders share one ID. If the ID changes, the runner counts both reservations.
- A payment exceeds `maxZats`, needs operator review or occurs on an order that expected a refusal.
- A feed write fails or an agent raises an unexpected error.

When a stop begins, the runner prints one line giving the reason and stops placing orders. The first SIGHUP works like SIGINT or SIGTERM. The runner waits for orders already sent. After the first signal, only SIGINT or SIGTERM ends the wait early. Further SIGHUP signals never shorten the wait.

The runner waits up to 400 seconds because one daemon call can take about 370 seconds, or longer if it has to wait for a wallet sync. Any order still open then is reported as `unresolved` and the runner exits with code 1.

**An unknown or unresolved order may still be paid.** Each keeps its full reservation. Check those payments before another run.

The runner prints and saves the reason for a stop or failure, open and mismatched orders, and final totals. Each order line names the agent and order number. Open orders include the `zenvoy_order` ID and any known transaction ID. If the transaction ID changed, both valid IDs appear. The feed omits `zenvoy_order`. When an error code stops an agent, the report names the agent and gives the code. It prints `unrecognised code` for unknown codes. The runner saves the report in the feed directory as `run<N>.report.txt` with mode `0600`. Closing the terminal does not prevent the runner from saving the report.

A report without the totals line is incomplete. Every `request` in the feed without a later `paid` or `refused` may be paid.

The exit code is 1 if `unknown`, `unresolved` or `mismatched` is above zero, or if the run fails. A clean run exits with code 0.

### Stop the run from this machine

To enable **Stop the run**, start the live reader with the runner's feed. Set `STOP_FILE` to the same path as `stopFile` in the runner's settings. Both programs print the absolute path at startup. A new run needs a stop file that does not exist yet.

```sh
SOURCE=live FEED_FILE=/home/alex/feeds/run1.jsonl STOP_FILE=/home/alex/feeds/STOP node serve.mjs
```

Open `http://127.0.0.1:3000/` to use the button. The page at `localhost` is read-only for live runs. **Any program or account on this computer that can reach the port can also stop the run.** If you restart the reader, reload the page.

Confirming asks the reader to create the stop file. Removing it before the runner checks again (up to 20 seconds) cancels the stop. Wait for `Stopping on stopFile` in the runner's terminal. You can also create the file by hand or press Ctrl+C once in that terminal to stop without a file.

The reader does not start with `STOP_FILE` while that file exists. To restart it during a stop, wait for `Stopping on stopFile`, then start it without `STOP_FILE`.

The runner stops placing new orders and follows payments already sent. An order already handed to a payment service may still be paid.

## Prepare a testnet lab

In this lab, three demo shops run on one machine. No run with testnet coins has happened yet. Each shop has a till, a small wallet that receives its payments. The shop gets the till's address and viewing key. That key also shows the till's returns. The shops, agents and tills share one OS user. None is isolated from the others. Do not use this lab to demonstrate key isolation.

Use an empty directory outside this checkout. The helper writes files and prints commands. Follow the printed steps between commands. Only run the printed `node run.mjs` command when you are ready to spend testnet coins.

This lab runs on Linux only and needs port 443 free on 127.0.0.11, 127.0.0.12 and 127.0.0.13. In the zenvoy402 repository, run `cargo build --release -p zenvoyd -p zenvoy-demo-merchant` and put both binaries on `PATH`. Run the lab commands from this repository's root.

1. Run `node lab.mjs create /home/alex/lab`. Follow the wallet, address and certificate steps. Add the three lines to `/etc/hosts`.
2. Run `node lab.mjs finish /home/alex/lab`. It replaces the policy from `init` with the lab limits. Review each policy and use the digest from its own check. Send at least the printed minimum to each agent on testnet, in one payment. Two smaller payments do not give 4 notes. Start the shops and agents in separate terminals. Run the printed `status` commands and wait for each agent to show 4 spendable notes before step 3.
3. Run `node lab.mjs settings /home/alex/lab 1 500000 300000 600000`. Replace the example run number and balances. Enter the spendable balances shown by `status` in zats, in the order news, data, support.

Before repeating `cert`, delete `ca.pem`, `cert.pem` and `key.pem` in that shop's directory. Otherwise the command replaces the first two files and then fails on the existing key, leaving mismatched files.

Port 443 needs permission. Use `sudo setcap 'cap_net_bind_service=+ep' <path to zenvoy-demo-merchant>` before starting the shops. The helper checks that each address came from its wallet. `zenvoy-demo-merchant` does not check this yet. Do not change `address.txt` or `merchant.ufvk` after `finish`: the shop would not see its payments.

To return coins, stop the till's daemon if it is running, sync with `zenvoyd --dir <till> run --once --target-notes 1`, then run `zenvoyd --dir <till> send --url https://<agent>.test/ --to <that agent's fund address> --zats <n> --memo "return"`. The till's policy allows only that agent and at most 1,000,000 zats per send. Received coins need 10 confirmations. Leave some zats in the till for the network fee.

## Status and security

Testnet only. Not audited by a third party. Zenvoy402 and ZenvoyPay have not run together end to end yet. To report a vulnerability: [SECURITY.md](SECURITY.md).

## Licence

The code and texts are dual-licensed under [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE), at your option. This does not cover the Zenvoy and DeegaLabs names, the logo or the artwork, including drawings written as SVG in code and the screens in `design/`.
