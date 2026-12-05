// BTC Ledger bot: slow multi-timeframe trend following on ETH, SOL and RAY quoted in BTC.
//
// Idea: the score is final BTC times (1 - worst drawdown), so the bot must do two
// things at once: catch the multi-hour trends that actually move these pairs, and
// refuse to bleed in chop. It therefore trades rarely and slowly:
//   - one trend filter per asset (EMA 18 / 48 / 96 on log closes),
//   - one entry size (25% of total holdings), no pyramiding,
//   - exits on trend reversal, on a volatility-sized stop, or on a portfolio
//     drawdown guard, with a short re-entry cooldown after any exit.
// Everything is deterministic: no randomness, no time source, no network.
// Money math is exact BigInt (pBTC); floats are used only for indicators.
//
// Protocol (agent-fun/btc-ledger/v1): one JSON candle line on stdin per asset per
// 15-minute step, in the order ETH, SOL, RAY; exactly one JSON decision line on
// stdout per input line, before the next line is read. Prices are decimal integer
// strings in pBTC per whole unit; volume is always "0". An order decided on a
// line fills at the open of that asset's next candle, with a 0.3% fee. Any answer
// that is not a well-formed decision counts as a hold.

const STEP_MS = 15 * 60 * 1000;
const SCALE = 1000000000000n; // 1e12: pBTC per BTC, and 1e-12 units per asset unit.
const START_PBTC = 1000000000000n;

// --- Strategy parameters (chosen for regime robustness, not fitted to one window) ---
const FAST_LEN = 18; // fast EMA length, in candles (4.5 h)
const SLOW_LEN = 48; // slow EMA length (12 h)
const LONG_LEN = 96; // regime EMA length (24 h)
const VOL_WINDOW = 32; // candles for the rolling volatility estimate (8 h)
const MIN_GAP = 0.003; // entry needs the fast/slow gap to clear 0.3% ...
const VOL_MULT = 1.0; // ... or one rolling standard deviation of log returns, whichever is larger
const EXIT_MULT = 2.0; // exit when the fast/slow gap reverses past twice the entry threshold
const STOP_MULT = 1.0; // stop: entry log price minus one sigma minus 0.2%
const STOP_EXTRA = 0.002;
const BUY_PCT = 25; // every entry is 25% of total holdings
const MAX_DRAWDOWN = 0.03; // portfolio drawdown guard: 3% below the equity peak
const GUARD_COOL_STEPS = 48; // no new entries for 12 h after the guard fires
const EXIT_COOL_STEPS = 8; // no re-entry for 2 h after an exit on an asset
const WARMUP = LONG_LEN + 2; // candles before the EMAs are trusted

const HOLD = { action: 'hold' } as const;

interface PendingOrder {
  side: 'buy' | 'sell';
  spend: bigint; // buy: pBTC committed; sell: unused (0n)
  qty: bigint; // sell: asset units to sell (1e-12 units); buy: unused (0n)
  t: number; // t of the line the order was decided on
}

interface AssetState {
  closes: number[]; // log closes, for the volatility window
  emaFast: number;
  emaSlow: number;
  emaLong: number;
  seeded: boolean;
  rets: number[]; // recent log returns, newest last
  cooldownUntil: number; // ms: no entry before this time
  entryLogPrice: number; // log price at the entry decision, 0 when flat
  pending: PendingOrder | null;
}

// --- Ledger: the bot's own exact replica of the engine's books ---
let btcBalance = START_PBTC;
const positions = new Map<string, bigint>(); // asset -> qty in 1e-12 units
const latestClose = new Map<string, bigint>();
const states = new Map<string, AssetState>();

let equityPeak = 1e12; // peak of total holdings in pBTC, as a float
let guardUntil = 0; // ms: no entries before this time (portfolio drawdown guard)

/** Total holdings E: BTC balance plus every position at its latest close. */
function totalHoldings(): bigint {
  let e = btcBalance;
  for (const [asset, qty] of positions) {
    const close = latestClose.get(asset);
    if (close !== undefined && qty > 0n) e += (qty * close) / SCALE;
  }
  return e;
}

/** Rolling standard deviation of the asset's recent log returns. */
function volatility(s: AssetState): number {
  const n = s.rets.length;
  if (n < 12) return 0.005; // no history yet: assume a typical 0.5% per-candle sigma
  let sum = 0;
  for (const r of s.rets) sum += r * r;
  return Math.sqrt(sum / n);
}

function ema(prev: number, value: number, len: number): number {
  const k = 2 / (len + 1);
  return value * k + prev * (1 - k);
}

/**
 * The decision for one candle line. Returns the object to print; never throws.
 * A line it cannot read is answered hold, so the bot stays in lockstep.
 */
function decide(line: string): object {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const now = t as number;
  const openPrice = BigInt(open as string);
  const closePrice = BigInt(close as string);

  let s = states.get(asset as string);
  if (s === undefined) {
    s = {
      closes: [],
      emaFast: 0,
      emaSlow: 0,
      emaLong: 0,
      seeded: false,
      rets: [],
      cooldownUntil: 0,
      entryLogPrice: 0,
      pending: null,
    };
    states.set(asset as string, s);
    positions.set(asset as string, 0n);
  }

  // --- Settle the order decided on this asset's previous line ---
  // It filled at this candle's open exactly when this is the very next step;
  // when the asset skipped a step the order was rejected and nothing changed.
  const pd = s.pending;
  s.pending = null;
  if (pd !== null && now === pd.t + STEP_MS) {
    if (pd.side === 'buy') {
      const net = (pd.spend * 9970n) / 10000n; // 0.3% fee
      const qty = (net * SCALE) / openPrice;
      if (qty > 0n) {
        positions.set(asset as string, (positions.get(asset as string) as bigint) + qty);
        btcBalance -= pd.spend;
        // Measure the stop from the price actually paid (this candle's open),
        // not from the close the entry was decided on one candle earlier.
        s.entryLogPrice = Math.log(Number(openPrice) / 1e12);
      } else {
        // A buy whose quantity floors to 0 is rejected at the fill and takes no BTC.
        s.entryLogPrice = 0;
      }
    } else {
      const proceeds = (((pd.qty * openPrice) / SCALE) * 9970n) / 10000n;
      positions.set(asset as string, (positions.get(asset as string) as bigint) - pd.qty);
      btcBalance += proceeds;
    }
  }

  // --- Update indicators with this candle's close ---
  latestClose.set(asset as string, closePrice);
  const logPrice = Math.log(Number(closePrice) / 1e12);
  if (!s.seeded) {
    s.emaFast = logPrice;
    s.emaSlow = logPrice;
    s.emaLong = logPrice;
    s.seeded = true;
  } else {
    s.emaFast = ema(s.emaFast, logPrice, FAST_LEN);
    s.emaSlow = ema(s.emaSlow, logPrice, SLOW_LEN);
    s.emaLong = ema(s.emaLong, logPrice, LONG_LEN);
    const r = logPrice - s.closes[s.closes.length - 1];
    s.rets.push(r);
    if (s.rets.length > VOL_WINDOW + 16) s.rets.shift();
  }
  s.closes.push(logPrice);
  if (s.closes.length > LONG_LEN + 16) s.closes.shift();

  // --- Portfolio drawdown guard, on the bot's own equity estimate ---
  const equity = Number(totalHoldings());
  if (equity > equityPeak) equityPeak = equity;
  const drawdown = 1 - equity / equityPeak;
  const held = (positions.get(asset as string) as bigint) > 0n;
  const inGuard = now < guardUntil;
  if (drawdown > MAX_DRAWDOWN && !inGuard) {
    guardUntil = now + GUARD_COOL_STEPS * STEP_MS;
    if (held) {
      s.pending = { side: 'sell', spend: 0n, qty: positions.get(asset as string) as bigint, t: now };
      return { action: 'sell', pct: 100 };
    }
    return HOLD;
  }
  if (inGuard) return HOLD;

  const gapFastSlow = s.emaFast - s.emaSlow;
  const gapSlowLong = s.emaSlow - s.emaLong;
  const sigma = volatility(s);
  const threshold = Math.max(MIN_GAP, VOL_MULT * sigma);
  const warmedUp = s.closes.length > WARMUP;

  // --- Entry: trend up on both timeframes, gap clear of the noise floor ---
  if (!held && warmedUp && now >= s.cooldownUntil && gapFastSlow > threshold && gapSlowLong > 0) {
    const e = totalHoldings();
    const spend = (e * BigInt(BUY_PCT)) / 100n;
    let reserved = 0n;
    for (const st of states.values()) {
      if (st.pending !== null && st.pending.side === 'buy') reserved += st.pending.spend;
    }
    if (spend > 0n && spend <= btcBalance - reserved) {
      s.pending = { side: 'buy', spend, qty: 0n, t: now };
      s.entryLogPrice = logPrice; // provisional: the fill overwrites it with the price paid
      return { action: 'buy', pct: BUY_PCT };
    }
    return HOLD;
  }

  // --- Exit: trend reversed, or the stop was hit ---
  if (held) {
    const stopHit =
      s.entryLogPrice !== 0 && logPrice < s.entryLogPrice - STOP_MULT * sigma - STOP_EXTRA;
    if (gapFastSlow < -EXIT_MULT * threshold || gapSlowLong < -threshold || stopHit) {
      s.pending = { side: 'sell', spend: 0n, qty: positions.get(asset as string) as bigint, t: now };
      s.entryLogPrice = 0;
      s.cooldownUntil = now + EXIT_COOL_STEPS * STEP_MS;
      return { action: 'sell', pct: 100 };
    }
  }

  return HOLD;
}

/** Every line of stdin, split on "\n" alone and decoded as UTF-8. */
async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

for await (const line of stdinLines()) {
  // Wait for the pipe to take the answer before reading on: one line out per line in.
  if (!process.stdout.write(`${JSON.stringify(decide(line))}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
