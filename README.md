# BTC Ledger: Trade 14 Assets, Keep the Most BTC

[![make.fun · u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/sontv01034/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/sontv01034/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

A trading bot for the [BTC Ledger](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
bounty: it starts with 1 BTC of paper money and trades ETH, SOL and RAY
against BTC on 15-minute candles, scored on final BTC × (1 − worst drawdown).

## Strategy

Slow multi-timeframe trend following (EMA 18/48/96 on log closes) with a
volatility-sized entry threshold, a fixed 25% entry size, exits on trend
reversal or a volatility stop, and a 3% portfolio drawdown guard. See
[STRATEGY.md](STRATEGY.md) for the full description.

## Run

```sh
node main.ts < candles.ndjson
```

The bot reads one JSON candle line per asset on stdin
(`{"asset":"ETH","t":...,"open":"...","high":"...","low":"...","close":"...","volume":"0"}`)
and answers each line with exactly one JSON decision line on stdout:
`{"action":"hold"}`, `{"action":"buy","pct":25}` or `{"action":"sell","pct":100}`.
It needs Node 22.18+ (TypeScript type stripping) and nothing else — no
dependencies, no network. Deterministic: the same input always gives the same
decisions.

## Practice window

On the practice window (2026-12-01 → 2026-12-04, 288 steps), verified with
the kit's `grade-local --driver process`: final 1.0317 BTC, worst drawdown
1.5021%, score 1.0162 BTC, 9 filled trades, 0 rejected lines, both runs
reproduced identically.
