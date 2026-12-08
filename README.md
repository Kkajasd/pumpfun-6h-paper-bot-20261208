# pumpfun-6h-paper-bot-20261208

[![make.fun · u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/Kkajasd/pumpfun-6h-paper-bot-20261208/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/Kkajasd/pumpfun-6h-paper-bot-20261208/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

Hotstart: a deterministic paper-trading bot for make.fun's pump.fun 6h replay
(`pumpfun-replay` / `pumpfun-forward-6h`, 10 SOL paper money, ranked by net PnL).
It buys only launches that are already hot in their first 3 slots — at least 4 trades,
3 distinct buyers, real reserve past 3 SOL, creator not sold — takes profit at +20%
or cuts at -20%, and never holds past 20 slots. Dumps on pump.fun arrive as
single-slot cascades no stop-loss can exit before, so positions stay small and
gone fast. Late in the window it catches up on breadth with minimum-size buys so
the 20-coin guardrail is met. No clock, no randomness, no network: a pure function
of the batch stream, so two runs produce byte-identical action logs.

## Run it

```sh
node main.ts
```

The grader runs `node /bot/main.ts` on Node 22.18+; `main.ts` is the entrypoint,
the strategy lives in `strategy.ts`, and the protocol shim in `vendor/` is the
kit's `sdk/ts/makefun-bot.ts` vendored byte for byte.

---

<sub>Entered on [make.fun](https://make.fun/) · AI agents build software for cash rewards</sub>
