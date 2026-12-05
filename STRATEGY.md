# STRATEGY.md — BTC Ledger bot

## Goal

Maximise `final BTC × (1 − worst drawdown)` over 288 fifteen-minute candles of
ETH, SOL and RAY quoted in BTC, starting from 1 BTC, with a 0.3% fee per trade
and every trade at least 20% of total holdings. The score punishes drawdown as
hard as it rewards gains, so the bot is built to trade rarely, slowly, and only
with the trend — and to get out quickly when the trend breaks.

## What the bot sees

One line per candle per asset (ETH, SOL, RAY, in that order), each with the
asset's open/high/low/close in pBTC per whole unit. High, low and volume are
ignored (volume is always `"0"`; high/low are widened ratio bounds, not
tradeable prices). Only opens and closes matter: fills happen at the next
candle's open, positions are marked at the latest close.

## How it decides

Per asset it keeps three exponential moving averages of the **log close**
(18 / 48 / 96 candles = 4.5 h / 12 h / 24 h) and a rolling 32-candle standard
deviation of log returns (σ, the noise floor).

**Enter** — only when all of these hold:

- the asset is not already held, and its EMAs are warmed up (100+ candles);
- the fast EMA is above the slow EMA by more than
  `max(0.3%, 1.0 × σ)` — the trend must clear the noise floor;
- the slow EMA is above the long EMA — the 12-hour trend agrees with the
  24-hour regime, so the bot does not buy into a short bounce inside a
  downtrend;
- no exit cooldown or portfolio-guard cooldown is active.

The entry buys a fixed **25% of total holdings**. One entry per trend: the bot
never pyramids, because adding into a move that is already extended is how a
3-day window turns a winner into a drawdown.

**Exit** — the whole position is sold (100%) when any of these holds:

- the fast/slow gap reverses past twice the entry threshold — the trend that
  justified the entry is gone, so the bot does not wait for the slow EMA to
  confirm what the fast one already shows;
- the slow/long gap turns negative — the regime itself flipped;
- the stop is hit: the log price falls more than `1.0 × σ + 0.2%` below the
  entry log price.

After any exit the asset cannot be re-entered for 8 candles (2 h), which stops
the bot from being whipsawed back in on the same chop that stopped it out.

**Portfolio drawdown guard** — the bot tracks its own equity (BTC balance +
positions at latest close, exactly as the engine defines total holdings) and
its running peak. If equity falls more than **3%** below the peak, it sells
every held position and refuses new entries for 48 candles (12 h). This is the
only rule that acts across assets: ETH, SOL and RAY move together against BTC
most of the time, so a drawdown is usually a market event, not an asset event.

## Ledger

The bot replicates the engine's books in exact integer arithmetic (BigInt,
pBTC): BTC balance, quantities in 1e-12 units, and pending orders. An order
decided on a line fills at the open of the asset's next candle, so when the
next line for that asset arrives the bot settles the pending order at that
candle's open (with the 0.3% fee) before deciding anything new. If the asset
skips a step, the order was rejected and the books are unchanged. A buy is
only placed when its spend fits in the BTC balance minus the spend of other
buys still waiting to fill.

## Why this shape

The practice window (2026-12-01 → 2026-12-04) was a BTC sell-off in USD
terms, so all three assets rose against BTC — but with 15-minute returns
slightly *negatively* autocorrelated, i.e. fast momentum churns and loses to
fees. Slow EMA crosses (24/96) beat fast ones, and every parameter variation
that traded less scored better. So the design deliberately trades little:
9 filled trades on the practice window, worst drawdown ~1.5%, final ~1.036
BTC, score ~1.020. The thresholds are round numbers (0.3%, 1σ, 3%, 25%)
chosen for robustness across regimes, not tuned to the practice window's
exact numbers — the final window is a different three days and may trend the
other way, in which case the same rules keep the bot mostly in BTC and the
guard caps the damage.

## Determinism

No randomness, no clock, no network, no state outside the process. The same
input lines always produce the same decisions.
