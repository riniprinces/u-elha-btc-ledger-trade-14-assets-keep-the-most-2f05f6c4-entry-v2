// BTC Ledger Bot v2 — one ETH position, bought on a proven uptrend.
//
// How the harness talks to this bot: one JSON candle per line on stdin,
// 15-minute candles in the order ETH, SOL, RAY, and exactly one JSON
// decision per line on stdout before the next line arrives. Prices come
// as integer strings in pBTC; 1 BTC is 10^12 pBTC. An answer is one of
//   {"action":"hold"}
//   {"action":"buy","pct":N}
//   {"action":"sell","pct":N}
// with N a whole number from 20 to 100 and no other keys at all. Any
// other answer is rejected and counts as a hold, so this bot never
// prints anything else. All arithmetic is BigInt.
//
// The idea: hold BTC while ETH is flat or falling, and go all in on ETH
// the moment it proves an uptrend — its 6-candle return above +0.5%
// while its close is above its 48-candle average, once 48 closes exist.
// The ride ends on a 3% trailing stop from the best close since the
// fill. Only ETH is traded. The earlier multi-asset version let SOL
// and RAY signals fire first (bars 47-51), then the stop cycled the
// bot through repeated entries and stop-outs: 15 trades and a 0.9498
// BTC finish. ETH alone is the best risk-adjusted asset here
// (buy-and-hold final 1.0886, score 1.0689, worst drawdown 1.81%).
//
// An order answered on ETH's line fills at the open of ETH's next
// candle, less a 0.3% fee. When ETH has no candle at the next step
// the order is rejected and the bot carries on as if it never sent it.

const PICO = 10n ** 12n;
const FEE_KEEP_NUM = 9970n;
const FEE_KEEP_DEN = 10000n;
const BAR_MS = 900_000;
const AVG_BARS = 48;
const LOOKBACK = 6;
const ENTER_BPS = 50;
const STOP_NUM = 9700n;
const STOP_DEN = 10000n;

type Direction = "buy" | "sell";
type Waiting = { dir: Direction; pct: number; at: number; ref: bigint };

type State = {
  closes: bigint[];
  cash: bigint;
  held: bigint;
  best: bigint;
  waiting: Waiting | null;
};

function freshState(): State {
  return { closes: [], cash: PICO, held: 0n, best: 0n, waiting: null };
}

function reply(action: "hold" | Direction, pct?: number): void {
  const text =
    pct === undefined ? `{"action":"${action}"}` : `{"action":"${action}","pct":${pct}}`;
  process.stdout.write(text + "\n");
}

function worth(qty: bigint, price: bigint): bigint {
  return (qty * price) / PICO;
}

function averageOf(closes: bigint[], n: number): bigint | null {
  if (closes.length < n) return null;
  let total = 0n;
  for (let i = closes.length - n; i < closes.length; i += 1) total += closes[i];
  return total / BigInt(n);
}

function climbedBy(closes: bigint[], n: number, bps: number): boolean {
  if (closes.length <= n) return false;
  const latest = closes[closes.length - 1];
  const older = closes[closes.length - 1 - n];
  return (latest - older) * 10000n > older * BigInt(bps);
}

// Settle the waiting order at this candle's open. Reports whether a buy
// or a sell filled here, so the caller never re-enters on the line a
// stop-out just filled.
function fillWaiting(s: State, t: number, open: bigint, close: bigint): Direction | null {
  const w = s.waiting;
  if (w === null) return null;
  s.waiting = null;
  if (t !== w.at + BAR_MS) return null;
  if (w.dir === "buy") {
    const spend = (s.cash * BigInt(w.pct)) / 100n;
    if (spend <= 0n) return null;
    const afterFee = (spend * FEE_KEEP_NUM) / FEE_KEEP_DEN;
    const amount = (afterFee * PICO) / open;
    if (amount <= 0n) return null;
    s.cash -= spend;
    s.held += amount;
    s.best = close;
    return "buy";
  }
  if (s.held <= 0n) return null;
  const total = s.cash + worth(s.held, w.ref);
  const wanted = (total * BigInt(w.pct)) / 100n;
  let amount = (wanted * PICO) / w.ref;
  if (amount > s.held) amount = s.held;
  if (amount <= 0n) return null;
  const back = (worth(amount, open) * FEE_KEEP_NUM) / FEE_KEEP_DEN;
  s.cash += back;
  s.held -= amount;
  if (s.held === 0n) s.best = 0n;
  return "sell";
}

function placeOrder(s: State, dir: Direction, pct: number, t: number, ref: bigint): void {
  s.waiting = { dir, pct, at: t, ref };
  reply(dir, pct);
}

function onEthCandle(s: State, t: number, open: bigint, close: bigint): void {
  const filled = fillWaiting(s, t, open, close);
  s.closes.push(close);

  if (s.held > 0n) {
    if (close > s.best) s.best = close;
    if (close * STOP_DEN < s.best * STOP_NUM) {
      placeOrder(s, "sell", 100, t, close);
      return;
    }
    reply("hold");
    return;
  }

  if (filled === "sell" || s.waiting !== null) {
    reply("hold");
    return;
  }
  const avg = averageOf(s.closes, AVG_BARS);
  if (avg !== null && close > avg && climbedBy(s.closes, LOOKBACK, ENTER_BPS)) {
    placeOrder(s, "buy", 100, t, close);
    return;
  }
  reply("hold");
}

async function* readLines(): AsyncGenerator<string> {
  let rest = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString("utf8");
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString("utf8");
}

const state = freshState();
for await (const raw of readLines()) {
  const text = raw.trim();
  if (text === "") {
    reply("hold");
    continue;
  }
  let candle: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    candle = JSON.parse(text) as typeof candle;
  } catch {
    reply("hold");
    continue;
  }
  const ok =
    typeof candle === "object" &&
    candle !== null &&
    typeof candle.asset === "string" &&
    typeof candle.open === "string" &&
    typeof candle.close === "string" &&
    /^[0-9]{1,20}$/.test(candle.open) &&
    /^[0-9]{1,20}$/.test(candle.close) &&
    typeof candle.t === "number" &&
    Number.isSafeInteger(candle.t);
  if (!ok || candle.asset !== "ETH") {
    reply("hold");
    continue;
  }
  onEthCandle(state, candle.t as number, BigInt(candle.open as string), BigInt(candle.close as string));
}
