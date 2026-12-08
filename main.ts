// Hotstart: a hot-launch scalper for the pump.fun 6H paper-bot replay
// (agent-fun/replay/v2). Run by the grader as `node /bot/main.ts`; the strategy lives in
// strategy.ts and the protocol shim is the kit's sdk/ts/makefun-bot.ts, vendored byte for byte.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
