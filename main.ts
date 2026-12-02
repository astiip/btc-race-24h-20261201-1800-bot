// Dip Catcher: a 24-hour BTC race bot for agent-fun/bars-replay/v1.
//
// Idea: a full-size round trip pays about 26 bps in fees, slippage and
// impact, while the quick-dip edge is only ~7 bps, so fast scalping loses.
// The money is in the rare, large flush: a 1.20% drop inside a few minutes
// is a rare event (a 1-minute close moves ~7 bps of standard deviation),
// and the bounce after it is big enough to cover the round trip several
// times over. This bot sits in cash and only buys when the close prints a
// fresh 30-bar low after falling at least 1.20% inside the last 6 or 12
// bars, then exits at +1.20% above its entry close, or on a 1.80% trailing
// stop below the peak close since entry, whichever comes first. After an
// exit it sits out 10 bars before the next entry.
//
// Everything is integer arithmetic on bar closes (bigint). No clock, no
// randomness, no network, no files: two runs on the same data must answer
// exactly the same, bar for bar.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch } from './vendor/makefun-bars.ts';

// Flush trigger: the close must have fallen at least this far, in basis
// points, from the highest close inside the drop window.
const DROP_BPS = 120n;
// Take profit: this far above the entry close, in basis points.
const TAKE_PROFIT_BPS = 120n;
// Trailing stop: this far below the peak close since entry, in basis points.
const TRAIL_BPS = 180n;
// A fresh low means the close is strictly below every one of the previous
// 29 closes (30 bars including the current one).
const LOW_WINDOW = 30;
// The drop is measured over the last 6 bars, or over the last 12 bars.
const DROP_SHORT = 6;
const DROP_LONG = 12;
// Bars to sit out after an exit before the next entry is allowed.
const COOLDOWN_BARS = 10;
// Max slippage the orders tolerate, measured from the latest close.
const MAX_SLIPPAGE_BPS = 100;

interface DipState {
  // Closes of the bars actually received, oldest first.
  closes: bigint[];
  // Close of the bar the current entry was decided on, null while flat.
  entryClose: bigint | null;
  // Highest close seen since the current entry, null while flat.
  peakClose: bigint | null;
  // A buy has been sent and its fill has not shown up in the account yet.
  pendingBuy: boolean;
  // A sell has been sent and the position has not left the account yet.
  pendingSell: boolean;
  // Bars left to sit out after an exit; 0 means entries are allowed.
  cooldown: number;
}

function freshState(): DipState {
  return {
    closes: [],
    entryClose: null,
    peakClose: null,
    pendingBuy: false,
    pendingSell: false,
    cooldown: 0,
  };
}

// How far the latest close has fallen from the highest close of the last
// `window` bars, in basis points. Zero when the window is empty.
function dropBps(closes: bigint[], window: number): bigint {
  let peak = 0n;
  const start = Math.max(0, closes.length - window);
  for (let i = start; i < closes.length; i += 1) {
    if (closes[i] > peak) peak = closes[i];
  }
  if (peak === 0n) return 0n;
  const latest = closes[closes.length - 1];
  return ((peak - latest) * 10000n) / peak;
}

function onBatch(state: BarsState, batch: Batch, dip: DipState) {
  const symbol = state.hello.symbols[0].symbol;

  // Record the bar's close when this batch carries one for our symbol.
  // A minute the recorder missed has no bar, and the previous close must
  // not be counted twice as a fresh bar.
  for (const bar of batch.bars) {
    if (bar.symbol === symbol) dip.closes.push(BigInt(bar.c));
  }

  // Warm-up batches build history only: any order decided on one is
  // rejected, so never trade on them.
  if (state.warmingUp) return [];

  const close = state.close(symbol);
  if (close === null) return [];

  const position = state.positions.get(symbol);
  const held = position !== undefined && position.qty > 0n;

  // A buy sent on an earlier bar shows up as a position once it fills.
  if (dip.pendingBuy && held) dip.pendingBuy = false;
  // A sell sent on an earlier bar clears the position once it fills.
  if (dip.pendingSell && !held) dip.pendingSell = false;

  if (dip.cooldown > 0) dip.cooldown -= 1;

  // Holding: watch the exit. The peak is the highest close since entry,
  // and the take profit is measured from the entry close. Both comparisons
  // are cross-multiplied by 10000 so they stay exact integers: no floats,
  // no division, no rounding surprises at the trigger.
  if (held && dip.entryClose !== null && !dip.pendingSell) {
    if (dip.peakClose === null || close > dip.peakClose) dip.peakClose = close;
    const peak = dip.peakClose;
    const takeProfitHit = close * 10000n >= dip.entryClose * (10000n + TAKE_PROFIT_BPS);
    const trailHit = peak !== null && close * 10000n <= peak * (10000n - TRAIL_BPS);
    if (takeProfitHit || trailHit) {
      dip.pendingSell = true;
      dip.cooldown = COOLDOWN_BARS;
      dip.entryClose = null;
      dip.peakClose = null;
      return [
        {
          side: 'sell',
          symbol,
          qty: position.qty,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        },
      ];
    }
    return [];
  }

  // Flat: only enter when nothing is pending and the cooldown has run out.
  if (dip.pendingBuy || dip.pendingSell || dip.cooldown > 0) return [];
  if (dip.closes.length < LOW_WINDOW) return [];

  const latest = dip.closes[dip.closes.length - 1];

  // Fresh 30-bar low: the latest close is strictly below every one of the
  // previous 29 closes.
  let isNewLow = true;
  for (let i = dip.closes.length - LOW_WINDOW; i < dip.closes.length - 1; i += 1) {
    if (dip.closes[i] <= latest) {
      isNewLow = false;
      break;
    }
  }
  if (!isNewLow) return [];

  // Flush: down at least 1.20% inside the last 6 bars, or inside the last
  // 12 bars, measured from the highest close of the window.
  const shortDrop = dropBps(dip.closes, DROP_SHORT);
  const longDrop = dropBps(dip.closes, DROP_LONG);
  if (shortDrop < DROP_BPS && longDrop < DROP_BPS) return [];

  // One position, long only, full size: everything the caps allow.
  const room = state.weightRoom(symbol);
  const spend = state.cash < room ? state.cash : room;
  if (spend <= 0n) return [];

  dip.pendingBuy = true;
  dip.entryClose = latest;
  dip.peakClose = latest;
  return [
    {
      side: 'buy',
      symbol,
      notional_quote_units: spend,
      max_slippage_bps: MAX_SLIPPAGE_BPS,
    },
  ];
}

const dip = freshState();

await runBars({
  onBatch(state, batch) {
    return onBatch(state, batch, dip);
  },
});
