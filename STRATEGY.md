# Strategy — BTC Ledger Bot v2

## Idea

Hold BTC until ETH proves a real uptrend, then go all in on ETH and ride
it. One position, 100% of equity, no rotation, no second guesses.

## Entry (ETH only)

On ETH's own line, once at least 48 closes exist:

- ETH's 6-candle return is above +0.5%, **and**
- ETH's close is above its 48-candle simple moving average.

When both hold, buy 100% of total holdings. The order fills at the open
of ETH's next candle, less the 0.3% fee.

## Exit

A 3% trailing stop off the best close seen since the fill. When ETH's
close falls under 97% of that peak close, sell 100%. No trend-break exit
and no rotation — both were tested and hurt.

## Why ETH only

The earlier multi-asset version let SOL and RAY entry signals fire first
(bars 47–51, before ETH's bar-52 signal), so the bot was already holding
— or had just stopped out of — SOL/RAY when ETH qualified, and the
trailing stop then cycled it through repeated SOL/RAY entries and
stop-outs: 15 trades, final 0.9498 BTC, score 0.8450, worst drawdown
11.03%. ETH alone has the best risk-adjusted profile on the practice
window (buy-and-hold ETH: final 1.0886, score 1.0689, worst drawdown
1.81%; RAY's drawdown is 4.73%). Restricting entries to ETH removes the
churn and leaves the single clean trend trade.

## Ledger

All arithmetic is exact BigInt. BTC is counted in pBTC (10^-12), prices
are integer pBTC strings, quantities are in 10^-12 units:

- value(q, p) = floor(q * p / 10^12)
- buy: spend = floor(E * pct / 100); qty = floor(floor(spend * 9970 / 10000) * 10^12 / open)
- sell: qty = floor(floor(E * pct / 100) * 10^12 / latest close), capped at the position; proceeds = floor(value(qty, open) * 9970 / 10000)

Fills happen on the asset's next line at that line's open. An order whose
asset has no candle at the next step is rejected and treated as never sent.

## Protocol

One JSON candle per line on stdin, one JSON decision per line on stdout,
in lockstep:

- `{"action":"hold"}`
- `{"action":"buy","pct":N}`
- `{"action":"sell","pct":N}`

N is a whole number from 20 to 100. No other keys are ever sent — any
other answer counts as a hold. Nothing but answers goes to stdout.
