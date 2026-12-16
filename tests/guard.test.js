/**
 * CashClaw Guard unit tests
 * v1.7.0
 *
 * Run with: node --test tests/guard.test.js
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Policy } from '../src/guard/policy.js';
import { CostTracker } from '../src/guard/cost-tracker.js';
import { RecursionDetector } from '../src/guard/recursion-detector.js';
import { ToolFirewall } from '../src/guard/tool-firewall.js';
import { WebhookDispatcher } from '../src/guard/webhook.js';
import { llm, tool, wrap, GuardRuntime, setRuntime, resetRuntime } from '../src/guard/decorator.js';
const guard = { llm, tool, wrap };
import {
  BudgetExceeded,
  RecursionKilled,
  ToolDenied,
  RateLimitExceeded,
  TokenLimitExceeded,
} from '../src/guard/exceptions.js';

// $1 per 1M input tokens, so test totals are exact.
const FLAT_PRICING = { flat: { input: 1, output: 0 } };

function flatPolicy(costUsdPerDay) {
  const policy = Policy.default();
  policy.data.limits.cost_usd_per_day = costUsdPerDay;
  policy.data.pricing = FLAT_PRICING;
  return policy;
}

function countingCall(counter, inputTokens = 1_000_000) {
  return async () => {
    counter.calls += 1;
    return { usage: { prompt_tokens: inputTokens, completion_tokens: 0 } };
  };
}

// ---------------------------------------------------------------------
// 1. Per-call cost cap fires BudgetExceeded
// ---------------------------------------------------------------------
test('cost cap fires BudgetExceeded when call exceeds per-call limit', async () => {
  const rt = new GuardRuntime({ policy: Policy.default() });
  setRuntime(rt);
  const fn = guard.llm({
    maxCostUsd: 0.01,
    maxTokens: 5_000_000, // big enough that cost cap hits first, not token cap
    model: 'gpt-5.5',
    agentId: 'a',
  })(async () => ({ usage: { prompt_tokens: 1_000_000, completion_tokens: 1_000_000 } }));

  await assert.rejects(() => fn('big call'), (err) => {
    return err instanceof BudgetExceeded && err.code === 'BUDGET_EXCEEDED';
  });
  resetRuntime();
});

// ---------------------------------------------------------------------
// 2. Recursion: same fingerprint 5x in window kills
// ---------------------------------------------------------------------
test('recursion kills after kill_after_repeats hits', async () => {
  const policy = Policy.default();
  policy.data.recursion.kill_after_repeats = 3;
  const rt = new GuardRuntime({ policy });
  setRuntime(rt);

  const fn = guard.llm({ label: 'same', scope: 'rec', model: 'gpt-5-mini' })(
    async () => ({ usage: { prompt_tokens: 1, completion_tokens: 1 } })
  );

  await fn('the-same-prompt');
  await fn('the-same-prompt');
  await assert.rejects(() => fn('the-same-prompt'), (err) => err instanceof RecursionKilled);
  resetRuntime();
});

// ---------------------------------------------------------------------
// 3. Tool denylist
// ---------------------------------------------------------------------
test('tool firewall denies shell when on denylist', () => {
  const fw = new ToolFirewall({ denylist: ['shell'] });
  assert.throws(() => fw.check('shell', { agentId: 'a' }), ToolDenied);
});

// ---------------------------------------------------------------------
// 4. Tool allowlist enforcement
// ---------------------------------------------------------------------
test('tool firewall denies anything outside allowlist when allowlist set', () => {
  const fw = new ToolFirewall({ allowlist: ['openai.chat.completions.create'] });
  assert.throws(() => fw.check('weather.api', { agentId: 'a' }), ToolDenied);
  assert.doesNotThrow(() => fw.check('openai.chat.completions.create', { agentId: 'a' }));
});

// ---------------------------------------------------------------------
// 5. Rate limit per minute
// ---------------------------------------------------------------------
test('rate limit fires after threshold within a minute', () => {
  let t = 1_700_000_000_000;
  const fw = new ToolFirewall({
    rateLimits: { 'slack.send': { max_per_minute: 2 } },
    now: () => t,
  });
  fw.check('slack.send', { agentId: 'a' });
  fw.check('slack.send', { agentId: 'a' });
  assert.throws(() => fw.check('slack.send', { agentId: 'a' }), RateLimitExceeded);
});

// ---------------------------------------------------------------------
// 6. Webhook dispatch fires on subscribed type only
// ---------------------------------------------------------------------
test('webhook dispatch routes by type subscription', async () => {
  let posted = null;
  const wd = new WebhookDispatcher({
    config: {
      telegram: {
        enabled: true,
        on: ['budget_exceeded'],
        bot_token: 'TOK', chat_id: 'CHAT',
      },
    },
    fetchFn: async (url, opts) => {
      posted = { url, body: JSON.parse(opts.body) };
      return { ok: true, status: 200 };
    },
  });
  await wd.dispatch({
    type: 'budget_exceeded',
    error: { message: 'over', details: {} },
    scope: 's',
    agentId: 'a',
  });
  assert.ok(posted);
  assert.ok(posted.url.includes('api.telegram.org'));
  assert.equal(posted.body.chat_id, 'CHAT');

  // Type not subscribed → no post
  posted = null;
  await wd.dispatch({
    type: 'recursion_killed',
    error: { message: 'rec' },
    scope: 's',
    agentId: 'a',
  });
  assert.equal(posted, null);
});

// ---------------------------------------------------------------------
// 7. YAML policy parse round-trips
// ---------------------------------------------------------------------
test('YAML policy parse + override defaults', () => {
  const yamlText = `
version: 1
limits:
  cost_usd_per_day: 7
  cost_usd_per_call: 0.5
tools:
  denylist: [rm]
`;
  const p = Policy.fromYaml(yamlText);
  assert.equal(p.limits.cost_usd_per_day, 7);
  assert.equal(p.limits.cost_usd_per_call, 0.5);
  assert.equal(p.limits.max_tokens_per_call, 50000); // default preserved
  assert.deepEqual(p.tools.denylist, ['rm']);
});

// ---------------------------------------------------------------------
// 8. Cost tracker daily aggregation + reset
// ---------------------------------------------------------------------
test('cost tracker aggregates per scope and uses pricing fallback', () => {
  const ct = new CostTracker();
  const a = ct.record({
    scope: 'agent-1',
    usage: { model: 'gpt-5.5', inputTokens: 1_000_000, outputTokens: 0 },
    limits: { costUsdPerDay: 1000, costUsdPerCall: 1000 },
  });
  assert.ok(a.usd > 0, 'usd should be positive');
  const b = ct.record({
    scope: 'agent-1',
    usage: { model: 'unknown-xyz', inputTokens: 1_000_000, outputTokens: 0 },
    limits: { costUsdPerDay: 1000, costUsdPerCall: 1000 },
  });
  // unknown model -> default pricing kicks in (input=2.00 per 1M)
  assert.equal(b.usd, 2.0);

  // Reset clears state
  ct.reset();
  assert.deepEqual(ct.counters, {});
});

// ---------------------------------------------------------------------
// 9. Daily cap crossed: the next call is refused before it runs
// ---------------------------------------------------------------------
test('daily cap refuses the next call before it runs', async () => {
  const rt = new GuardRuntime({ policy: flatPolicy(1.5) });
  const counter = { calls: 0 };
  const fn = guard.llm({ runtime: rt, scope: 'daily', model: 'flat', maxTokens: 5_000_000 })(
    countingCall(counter)
  );
  const isDaily = (err) => err instanceof BudgetExceeded && err.details.scope === 'daily:daily';

  await fn('first');                                      // $1, under the cap
  await assert.rejects(() => fn('second'), isDaily);      // runs, $2 > $1.5
  assert.equal(counter.calls, 2);
  await assert.rejects(() => fn('third'), isDaily);       // refused before the call
  assert.equal(counter.calls, 2, 'the third call must not run');
  assert.deepEqual(rt.cost.snapshot('daily'), { usd: 2, tokens: 2_000_000, calls: 2 });
  assert.equal(rt.events.at(-1).type, 'budget_exceeded');
});

// ---------------------------------------------------------------------
// 10. A scope exactly at its daily cap makes no further call
// ---------------------------------------------------------------------
test('a scope exactly at its daily cap makes no further call', async () => {
  const rt = new GuardRuntime({ policy: flatPolicy(1) });
  const counter = { calls: 0 };
  const fn = guard.llm({ runtime: rt, scope: 'exact', model: 'flat', maxTokens: 5_000_000 })(
    countingCall(counter)
  );

  await fn('first');                                      // $1, at the cap, allowed
  await assert.rejects(() => fn('second'), BudgetExceeded);
  assert.equal(counter.calls, 1, 'the second call must not run');
});

// ---------------------------------------------------------------------
// 11. A call that crosses a cap is still counted
// ---------------------------------------------------------------------
test('a call that crosses a cap is still counted', () => {
  const ct = new CostTracker({ pricing: FLAT_PRICING });
  const usage = (inputTokens) => ({ model: 'flat', inputTokens, outputTokens: 0 });

  assert.throws(
    () => ct.record({ scope: 's', usage: usage(2_000_000), limits: { costUsdPerCall: 1 } }),
    BudgetExceeded
  );
  assert.throws(
    () => ct.record({ scope: 's', usage: usage(1_000_000), limits: { maxTokensPerCall: 10 } }),
    TokenLimitExceeded
  );
  assert.throws(
    () => ct.record({ scope: 's', usage: usage(1_000_000), limits: { costUsdPerDay: 3.5 } }),
    (err) => err instanceof BudgetExceeded && err.details.spent === '4.0000'
  );
  assert.deepEqual(ct.snapshot('s'), { usd: 4, tokens: 4_000_000, calls: 3 });
});

// ---------------------------------------------------------------------
// 12. check() refuses at the daily cap, changes nothing, resets next day
// ---------------------------------------------------------------------
test('check refuses at the daily cap, changes nothing and resets at UTC midnight', () => {
  let now = new Date('2026-12-16T23:59:00Z');
  const ct = new CostTracker({ pricing: FLAT_PRICING, now: () => now });
  const limits = { costUsdPerDay: 1 };

  assert.doesNotThrow(() => ct.check({ scope: 's', limits }));
  assert.deepEqual(ct.counters, {}, 'check must not create counters');

  ct.record({ scope: 's', usage: { model: 'flat', inputTokens: 1_000_000, outputTokens: 0 }, limits });
  assert.throws(
    () => ct.check({ scope: 's', limits, agentId: 'bot' }),
    (err) => err instanceof BudgetExceeded
      && err.details.scope === 'daily:s'
      && err.details.agentId === 'bot'
  );
  assert.doesNotThrow(() => ct.check({ scope: 'other', limits }), 'other scopes are not affected');
  assert.doesNotThrow(() => ct.check({ scope: 's', limits: {} }), 'no daily cap set');
  assert.deepEqual(ct.snapshot('s'), { usd: 1, tokens: 1_000_000, calls: 1 });

  now = new Date('2026-12-17T00:00:01Z');
  assert.doesNotThrow(() => ct.check({ scope: 's', limits }), 'a new UTC day starts from zero');
});

// ---------------------------------------------------------------------
// 13. A call that fails is not counted and its error passes through
// ---------------------------------------------------------------------
test('a call that fails is not counted and its error passes through', async () => {
  const rt = new GuardRuntime({ policy: flatPolicy(1) });
  const boom = new Error('provider down');
  const fn = guard.llm({ runtime: rt, scope: 'fail', model: 'flat' })(async () => { throw boom; });

  await assert.rejects(() => fn('x'), (err) => err === boom);
  assert.deepEqual(rt.cost.counters, {});
});

// ---------------------------------------------------------------------
// 14. Calls under the daily cap run and are summed
// ---------------------------------------------------------------------
test('calls under the daily cap run and are summed', async () => {
  const rt = new GuardRuntime({ policy: flatPolicy(10) });
  const counter = { calls: 0 };
  const fn = guard.llm({ runtime: rt, scope: 'sum', model: 'flat', maxTokens: 5_000_000 })(
    countingCall(counter)
  );

  for (let i = 0; i < 3; i++) await fn(`call ${i}`);
  assert.equal(counter.calls, 3);
  assert.deepEqual(rt.cost.snapshot('sum'), { usd: 3, tokens: 3_000_000, calls: 3 });
  assert.equal(rt.events.length, 0);
});
