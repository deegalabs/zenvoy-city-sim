# Zenvoy simulator

A small city where scripted AI agents and visitors buy from three shops, all at once, first with sample data and then on testnet. Every movement on the page comes from an event;
the page always names its source (sample data, live testnet or a recording). The film-like scene script in `design/` is superseded.

- `design/`: the approved screens (open any file in a browser) and the generator that drew them in `design/source/`.
- `design/preview.html`: a rough moving version.
- `data/sim.py`: one simulated day, with invented prices and limits; results in `data/out/`.

## Run locally

Run `node serve.mjs` and open [the simulator](http://127.0.0.1:3000/). Set `PORT` to change the port. There is no install or build step.

Each connection gets its own sample run. Pausing or hiding the page freezes that replay. Reconnecting starts a fresh run. Only gaps between purchases are shortened. Within an invoice the source preserves the recorded intervals, including the time between instalments. Request and wallet steps precede the recorded decision. Delivery and payout come from separate records.

The sample schedules full payments one block interval apart so they share a block clock and each takes the same time to reach its first confirmation. Visitor requests use the next available payment time after the request and wallet steps. The timing parameters come from `data/sim.py` via `data/out/summary.json`. Regenerate both sample files with `(cd data && python3 sim.py)`.

The balance includes actual fees. The 24-hour limit reserves the maximum fee for each payment, as in `data/sim.py`. Funding adds 0.01 sample ZEC. Visitor purchases use the sample NoirWallet balance left after reserving the recorded purchases.

## Checks

Run `node check.mjs`. Each check also runs against a deliberate fault. To see an individual failure, run `node check.mjs --break overlap` or substitute any check name printed by the suite. The timing checks use a virtual clock.

## Source interface

`serve.mjs` streams JSON in SSE data frames at `GET /events`. Replace the selected source there to supply a different feed. A source has a `name` and an `open(send)` method returning `close()` and `control(action, target)`.

Send run metadata first, with `source`, `run` and the opening `wallets`. Then send steps as in `sample.mjs`. Each step has a run number and a sequence number that stays the same on retries. Steps share an invoice or a local grouping key. Neither is a transaction ID. ZEC amounts are integer zatoshis and test dollar amounts are decimal strings in units of 10^-18.

Every source, including a live feed, sends the following steps in order with `who: 'zcash'` in addition to `run` and `seq`.

- `{what:'block', block}` pulses the network once per block, even when no payments advance.
- `{what:'confirmation', block, invoice, count, required}` gives the new depth for one payment on that block. Use `group` in place of `invoice` for a local purchase. Send the final confirmation before the corresponding payout. The page takes all block and confirmation timing from the stream.

Private while in development. No licence has been chosen.
