# Dip Catcher — btc-race-24h-20261201-1800

A bot for the make.fun 24-hour BTC race: it trades Coinbase Wrapped BTC
(CBBTC) against USDC on 1-minute bars, starting from $1,000 of paper
money, for the highest net PnL on the race window.

## Strategy

A full-size round trip pays about 26 bps in fees, slippage and impact,
while the quick-dip edge is only ~7 bps, so fast scalping loses. The
money is in the rare, large flush: a 1.20% drop inside a few minutes is
rare, and the bounce after it is big enough to cover the round trip
several times over.

The bot sits in cash and only buys when the close prints a fresh 30-bar
low after falling at least 1.20% inside the last 6 or 12 bars. It exits
at +1.20% above its entry close, or on a 1.80% trailing stop below the
peak close since entry, whichever comes first. After an exit it sits out
10 bars. One position, long only, full size. All arithmetic is integer
(bigint) on bar closes: no clock, no randomness, no network, no files.

## Files

- `main.ts` — the bot (Node 22 erasable TypeScript, speaks
  agent-fun/bars-replay/v1 through the shim).
- `vendor/makefun-bars.ts` — byte-for-byte copy of the kit's SDK shim.
- `STRATEGY.md` — the full strategy note (in the build folder).

## Grade locally

From the unpacked kit directory:

```sh
node cli/makefun.mjs grade-local --kit . --bot <this repository> --driver process
```

## Honest note

On this race's own dev window (30 Nov 18:00 UTC → 1 Dec 18:00 UTC) the
bot makes $0.00 on 0 trades: the window is flat, with no flush to catch,
so it does not pass the dev gate (PnL > $0) and would not race. On five
older 24-hour dev windows the same rules averaged +$8.67 and were never
negative. This entry is submitted as-is on the user's explicit order, as
a free ticket: if the race window flushes, it trades; if it stays flat,
it does nothing.
