import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { installSkills, listAvailableSkills } from '../src/integrations/openclaw-bridge.js';

const skill = 'cashclaw-usdc-payouts';
const address = '0x' + 'ab'.repeat(20);
const payment = { address, amount: '10.000001' };
const batch = {
  chainId: 8453, token: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
  payments: [payment, { address: '0x' + 'cd'.repeat(20), amount: '0.999999' }],
};

async function setup(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'payouts-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  assert.ok((await listAvailableSkills()).some(s => s.name === skill && s.has_skill_md));
  assert.equal((await installSkills([skill], cwd)).success, true);
  const run = (args, enabled = '1') => spawnSync(process.execPath, [
    join(cwd, skill, 'scripts', 'review.mjs'), ...args,
  ], { cwd, encoding: 'utf8', env: { ...process.env, CASHCLAW_BITPONT: enabled } });
  const exportBatch = (data, name = 'review.csv', enabled) => {
    writeFileSync(join(cwd, 'approved.json'), JSON.stringify(data));
    return run(['batch', 'approved.json', name], enabled);
  };
  return { cwd, run, exportBatch };
}

test('requires explicit enablement and limits swaps to the four supported markets', async t => {
  const { cwd, run, exportBatch } = await setup(t);
  assert.equal(exportBatch(batch, 'review.csv', '').status, 1);
  assert.equal(existsSync(join(cwd, 'review.csv')), false);
  for (const [network, symbol, prefix] of [['base', 'ETH', 'base/'], ['solana', 'SOL', '']]) {
    for (const [from, to] of [[symbol, 'USDC'], ['USDC', symbol]]) {
      const args = ['swap', network, from, to];
      assert.equal(run(args, '0').status, 1);
      assert.equal(JSON.parse(run(args).stdout).review,
        `https://www.bitpont.com/swap/${prefix}${from.toLowerCase()}/${to.toLowerCase()}/`);
    }
  }
  for (const network of ['solana', 'polygon', 'base?amount=10', '__proto__']) {
    assert.equal(run(['swap', network, 'ETH', 'USDC']).status, 1);
  }
});

test('exports exact units, keeps addresses local and offers funding only for a known gap', async t => {
  const { cwd, exportBatch } = await setup(t);
  const result = exportBatch({ ...batch, safeBalance: '10.999999' });
  assert.equal(result.status, 0, result.stderr);
  const summary = JSON.parse(result.stdout);
  assert.equal(summary.recipients, 2);
  assert.equal(summary.totalUSDC, '11');
  assert.equal(summary.shortfallBeforeFeesUSDC, '0.000001');
  assert.equal(summary.swapReview, 'https://www.bitpont.com/swap/base/eth/usdc/');
  assert.equal(summary.review, 'https://www.bitpont.com/treasury/base/bulk-payments/');
  assert.ok(!result.stdout.includes(address));
  assert.equal(exportBatch({ ...batch, payments: [payment] }).status, 1);
  assert.equal(readFileSync(join(cwd, 'review.csv'), 'utf8'),
    'address,amount\r\n' + batch.payments.map(p => p.address + ',' + p.amount + '\r\n').join(''));
  assert.equal(JSON.parse(exportBatch(batch, 'unknown.csv').stdout).swapReview, undefined);
  const covered = JSON.parse(exportBatch({ ...batch, safeBalance: '11' }, 'covered.csv').stdout);
  assert.equal(covered.shortfallBeforeFeesUSDC, '0');
  assert.equal(covered.swapReview, undefined);
});

test('rejects invalid batches before writing any file', async t => {
  const { cwd, exportBatch } = await setup(t);
  const rows = Array.from({ length: 50 }, (_, i) => ({
    address: '0x' + (i + 1).toString(16).padStart(40, '0'), amount: '0.000001',
  }));
  assert.equal(JSON.parse(exportBatch({ ...batch, payments: rows }, 'fifty.csv').stdout).totalUSDC, '0.00005');
  for (const change of [
    { chainId: 1 }, { token: 'USDC' }, { safeBalance: '-1' }, { payments: [] },
    { payments: [...rows, payment] },
    { payments: [payment, { ...payment, address: '0x' + 'AB'.repeat(20) }] },
    ...['0x' + '0'.repeat(40), '=A1', batch.token].map(address => ({ payments: [{ ...payment, address }] })),
    ...['0', '-1', '1e3', '0.0000001', '1,2', 1].map(amount => ({ payments: [{ address, amount }] })),
  ]) {
    const result = exportBatch({ ...batch, ...change });
    assert.equal(result.status, 1);
    assert.ok(!result.stderr.includes(address));
    assert.equal(existsSync(join(cwd, 'review.csv')), false);
  }
});
