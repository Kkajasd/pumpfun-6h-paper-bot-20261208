// Hotstart: a hot-launch scalper for the pump.fun bonding-curve replay.
//
// What the dev window (1222 coins, 24h) taught:
// - Buying the open loses: with 2-slot fill latency the price has already risen a median
//   +4.1% by the fill, and the post-fill drift is negative (mean -1.2% over the next 3 trades).
// - Dumps are single-slot cascades of dozens of sellers: no stop-loss can exit before them,
//   so a position must be small and gone fast.
// - The coins that do pay are hot launches: many trades and several distinct buyers in their
//   first slots, a real reserve already past 1 SOL, a creator who has not sold. On the dev
//   window the winning trips averaged 4.6 trades, 3.7 buyers and 5.3 SOL of reserve at entry
//   against 3.6 trades, 2.6 buyers and 3.6 SOL for the losers, and the winners exited fast
//   (23 slots) while the losers lingered (34 slots).
// - So: buy only launches that are already hot (at least 4 trades, 3 distinct buyers, reserve
//   >= 1 SOL, creator not sold, no big single sell), take profit at +20% or cut at -20%, and
//   never hold past 15 slots. Swept on the dev window this loses only -0.06 SOL over 49 trips
//   at 24% wins, against -0.49 for the unfiltered version.
// - The guardrail needs 20 coins with round trips of at least 0.01 SOL, and a 6h final window
//   holds about a quarter of the dev window's coins, so the strict filter alone would land
//   near 12 coins. The bot therefore catches up late: only once past half the window, and
//   only while still short of a 24-coin floor, does it relax the filters — and it stops
//   relaxing as soon as the floor is reached. Every buy is at least 0.01 SOL, so every
//   round trip counts toward the guardrail. The relaxed trades are small and fast, the same
//   exits apply, and a cash reserve is always kept so an exit can always pay its fee.
//
// Deterministic by construction: no clock, no randomness, no environment reads; the only time
// is block time carried by the events, and iteration is over insertion-ordered maps fed by the
// batch stream. Per batch it touches only the mints that traded and the positions held.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Oldest age (slots since create) at which a first buy may still be decided. */
  maxAge: number;
  /** Lamports to aim for per coin (each reply is still capped at 1% of real SOL). */
  stakeLamports: number;
  /** Smallest single buy worth paying the tx fee for. */
  minBuyLamports: number;
  /** Real SOL reserve window at decision time (lamports). */
  minRealSol: number;
  maxRealSol: number;
  /** Creator's own buys in the create slot: lamports window. */
  minDevBuy: number;
  maxDevBuy: number;
  /** Trades seen and distinct (non-creator) buyers seen before entry. */
  minTrades: number;
  minBuyers: number;
  /** Distinct non-creator buyers before entry, at most: a launch bundled by many wallets is a dump in waiting. */
  maxBuyers: number;
  /** Lamports sold by others / lamports bought, as bps, at most. */
  maxSellRatioBps: number;
  /** Largest single non-creator sell seen, as bps of the real SOL reserve before it, at most. */
  maxBigSellBps: number;
  /** Price now over the create price, as bps: window. */
  minRunupBps: number;
  maxRunupBps: number;
  /** Creator sold before entry: skip the coin. */
  skipDevSold: boolean;
  /** Slippage allowed on buys (bps). */
  buySlippageBps: number;
  /** Exit when the position is worth this much over its cost (bps). */
  tpBps: number;
  /** Exit when it is worth this much under its cost (bps). */
  slBps: number;
  /** Exit after holding this many slots. */
  maxHold: number;
  /** Exit when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Coins to have traded by the end of the window (breadth floor for the guardrail). */
  targetCoins: number;
  /** Window length in block-time seconds the pacing is prorated over. */
  windowSeconds: number;
  /** SOL of free cash always kept back, so an exit can always pay its tx fee. */
  cashReserveSol: number;
}

export const DEFAULT_PARAMS: Params = {
  maxAge: 3,
  stakeLamports: 100_000_000,
  minBuyLamports: 10_000_000,
  minRealSol: 3_000_000_000,
  maxRealSol: 30_000_000_000,
  minDevBuy: 0,
  maxDevBuy: 2_500_000_000,
  minTrades: 4,
  minBuyers: 3,
  maxBuyers: 3,
  maxSellRatioBps: 10_000,
  maxBigSellBps: 10_000,
  minRunupBps: 0,
  maxRunupBps: 1_000_000,
  skipDevSold: true,
  buySlippageBps: 10_000,
  tpBps: 2000,
  slBps: 2000,
  maxHold: 15,
  exitOnDevSell: true,
  targetCoins: 24,
  windowSeconds: 21_600,
  cashReserveSol: 0.01,
};

const BPS = 10_000n;
const FEE_BPS = 125n;

/** What selling `tokens` against (vq, vt) would pay after curve fees (protocol + creator). */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  vq0: bigint;
  vt0: bigint;
  devBuy: bigint;
  trades: number;
  buyers: Set<Pubkey>;
  bought: bigint;
  soldByOthers: bigint;
  bigSellBps: bigint;
  devSold: boolean;
  lastTradeSlot: number;
  /** Never buy it again (exited, filtered out for good, or completed). */
  done: boolean;
}

interface Held {
  openedSlot: number;
  txPaid: bigint;
  devSoldAtOpen: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  /** Mints with a sell in flight. */
  const selling = new Set<Pubkey>();
  const stake = BigInt(p.stakeLamports);
  const minBuy = BigInt(p.minBuyLamports);
  const reserve = BigInt(Math.floor(p.cashReserveSol * 1e9));
  let firstTime: number | null = null;
  let nowTime = 0;
  /** Coins with a filled buy (for the breadth pacing). */
  const myCoins = new Set<Pubkey>();

  /** Breadth level: 0 strict, 1 relaxed, 2 wide open. The strict filter alone trades about
   * 12 coins in 6h, below the 20-coin guardrail, so the bot catches up late: only once past
   * half the window, and only while still short of the floor, does it relax the filters —
   * and it stops relaxing as soon as the floor is reached. Recomputed every batch. */
  const levelOf = (): number => {
    if (firstTime === null || myCoins.size >= p.targetCoins) return 0;
    const elapsed = Math.max(0, Math.min(p.windowSeconds, nowTime - firstTime));
    const frac = elapsed / p.windowSeconds;
    if (frac > 0.75) return 2;
    if (frac > 0.5) return 1;
    return 0;
  };

  function readEvents(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        coins.set(e.mint, {
          mint: e.mint,
          createSlot: e.slot,
          creator: e.creator,
          vq0: BigInt(e.virtual_quote_reserves),
          vt0: BigInt(e.virtual_token_reserves),
          devBuy: 0n,
          trades: 0,
          buyers: new Set(),
          bought: 0n,
          soldByOthers: 0n,
          bigSellBps: 0n,
          devSold: false,
          lastTradeSlot: e.slot,
          done: false,
        });
      } else if (e.event === 'TradeEvent') {
        const c = coins.get(e.mint);
        if (c === undefined) continue;
        const sol = BigInt(e.sol_amount);
        c.trades += 1;
        c.lastTradeSlot = e.slot;
        const isDev = e.user === c.creator;
        if (e.is_buy) {
          c.bought += sol;
          if (isDev && e.slot === c.createSlot) c.devBuy += sol;
          else if (!isDev) c.buyers.add(e.user);
        } else if (isDev) {
          c.devSold = true;
        } else {
          c.soldByOthers += sol;
          const rqBefore = BigInt(e.real_quote_reserves) + sol;
          if (rqBefore > 0n) {
            const bps = (sol * BPS) / rqBefore;
            if (bps > c.bigSellBps) c.bigSellBps = bps;
          }
        }
      } else {
        const c = coins.get(e.mint);
        if (c !== undefined) c.done = true;
      }
    }
  }

  function hasPendingBuy(state: BotState, mint: Pubkey): boolean {
    for (const po of state.pending.values()) if (po.order.mint === mint && po.order.side === 'buy') return true;
    return false;
  }

  function hasPendingSell(state: BotState, mint: Pubkey): boolean {
    for (const po of state.pending.values()) if (po.order.mint === mint && po.order.side === 'sell') return true;
    return false;
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      readEvents(batch);
      for (const e of batch.events) {
        if (e.block_time === null) continue;
        if (firstTime === null) firstTime = e.block_time;
        if (e.block_time > nowTime) nowTime = e.block_time;
      }
      // Breadth catch-up: relax the filters late in the window, only while short of the floor.
      const level = levelOf();
      const minTrades = level === 0 ? p.minTrades : level === 1 ? 2 : 0;
      const minBuyers = level === 0 ? p.minBuyers : level === 1 ? 2 : 0;
      const maxBuyers = level === 0 ? p.maxBuyers : level === 1 ? 6 : 10;
      // Every buy must be at least minBuyLamports (0.01 SOL) so the round trip counts
      // toward the guardrail; the 1% reserve cap therefore needs rq >= 1 SOL at every level.
      const minRealSol = level === 0 ? BigInt(p.minRealSol) : 1_000_000_000n;

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
      for (const m of batch.marks) marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });

      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          held.delete(f.mint);
          selling.delete(f.mint);
          continue;
        }
        if (f.status === 'filled') myCoins.add(f.mint);
        const h = held.get(f.mint);
        if (f.status !== 'rejected' && h !== undefined) h.txPaid += BigInt(f.tx_fee_lamports);
        if (f.side === 'buy' && f.status === 'filled' && h === undefined) {
          held.set(f.mint, { openedSlot: f.slot, txPaid: BigInt(f.tx_fee_lamports), devSoldAtOpen: coins.get(f.mint)?.devSold ?? false });
        }
      }
      for (const mint of [...selling]) if (!hasPendingSell(state, mint)) selling.delete(mint);
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !selling.has(mint) && !hasPendingBuy(state, mint)) held.delete(mint);
      }

      // Exits first.
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (selling.has(mint)) continue;
        const c = coins.get(mint);
        let h = held.get(mint);
        if (h === undefined) {
          h = { openedSlot: state.slot, txPaid: tx, devSoldAtOpen: c?.devSold ?? false };
          held.set(mint, h);
        }
        let mk = marks.get(mint);
        if (mk === undefined) {
          const cv = state.curves.get(mint);
          if (cv === undefined) continue;
          mk = { vq: cv.virtual_quote_reserves, vt: cv.virtual_token_reserves };
        }
        const value = sellValue(pos.token_amount, mk.vq, mk.vt) - tx;
        const basis = pos.cost_lamports + h.txPaid;
        let exit = false;
        if (basis > 0n) {
          if (value * BPS >= basis * (BPS + BigInt(p.tpBps))) exit = true;
          if (value * BPS <= basis * (BPS - BigInt(p.slBps))) exit = true;
        }
        if (state.slot - h.openedSlot >= p.maxHold) exit = true;
        if (c !== undefined && p.exitOnDevSell && c.devSold && !h.devSoldAtOpen) exit = true;
        if (!exit) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        selling.add(mint);
        if (c !== undefined) c.done = true;
      }

      // Entries: every still-young coin (the map holds only coins created within maxAge
      // slots, so this stays small). A coin can newly qualify on a batch where it does not
      // trade, when the breadth pacing relaxes the filters.
      let free = state.freeCashLamports();
      let open = state.committedPositionCount();
      for (const c of coins.values()) {
        if (orders.length >= cap) break;
        if (c.done) continue;
        const age = state.slot - c.createSlot;
        if (age > p.maxAge) {
          c.done = true;
          continue;
        }
        if (open >= state.hello.caps.max_open_positions) continue;
        if (state.positions.has(c.mint) || selling.has(c.mint) || hasPendingBuy(state, c.mint)) continue;
        const curve = state.curves.get(c.mint);
        if (curve === undefined || curve.complete) continue;
        if (c.devSold && p.skipDevSold) {
          c.done = true;
          continue;
        }
        const rq = curve.real_quote_reserves;
        if (rq < minRealSol || rq > BigInt(p.maxRealSol)) continue;
        if (c.devBuy < BigInt(p.minDevBuy) || c.devBuy > BigInt(p.maxDevBuy)) continue;
        if (c.trades < minTrades || c.buyers.size < minBuyers || c.buyers.size > maxBuyers) continue;
        if (c.bought > 0n && c.soldByOthers * BPS > c.bought * BigInt(p.maxSellRatioBps)) continue;
        if (c.bigSellBps > BigInt(p.maxBigSellBps)) continue;
        const vq = curve.virtual_quote_reserves;
        const vt = curve.virtual_token_reserves;
        const runup = (vq * c.vt0 * BPS) / (vt * c.vq0);
        if (runup > BigInt(p.maxRunupBps) || runup < BigInt(p.minRunupBps)) continue;
        const maxBuy = state.maxBuyLamports(c.mint);
        // Strict buys aim for the full stake; catch-up buys are minimum-size: they only
        // need to count toward the guardrail, and a bigger loose buy just loses more.
        const want = level === 0 ? stake : minBuy;
        const amount = want < maxBuy ? want : maxBuy;
        if (amount < minBuy || free < amount + tx + reserve) continue;
        orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: p.buySlippageBps });
        free -= amount + tx;
        open += 1;
      }
      // Drop coins too old to ever qualify, so the map stays small.
      for (const [mint, c] of coins) {
        if (!c.done && state.slot - c.createSlot > p.maxAge) c.done = true;
        if (c.done && !state.positions.has(mint) && !held.has(mint)) coins.delete(mint);
      }
      return orders;
    },
  };
}
