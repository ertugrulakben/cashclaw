import { readFileSync, statSync, writeFileSync } from 'node:fs';

const usdc = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const markets = new Map([
  ['base ETH USDC', 'https://www.bitpont.com/swap/base/eth/usdc/'],
  ['base USDC ETH', 'https://www.bitpont.com/swap/base/usdc/eth/'],
  ['solana SOL USDC', 'https://www.bitpont.com/swap/sol/usdc/'],
  ['solana USDC SOL', 'https://www.bitpont.com/swap/usdc/sol/'],
]);

function units(value) {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,17})(?:\.\d{1,6})?$/.test(value)) {
    throw new Error('Use decimal strings with up to six fractional digits.');
  }
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole + fraction.padEnd(6, '0'));
}

function decimal(value) {
  const digits = value.toString().padStart(7, '0');
  return (digits.slice(0, -6) + '.' + digits.slice(-6)).replace(/\.?0+$/, '');
}

function batch(input, output) {
  if (!input.endsWith('.json') || !output.endsWith('.csv')) {
    throw new Error('Choose a local .json file and a new .csv file.');
  }
  const info = statSync(input);
  if (!info.isFile() || info.size > 65536) throw new Error('Expected a file of at most 64 KiB.');
  let data;
  try {
    data = JSON.parse(readFileSync(input, 'utf8'));
  } catch {
    throw new Error('Could not read payment JSON.');
  }
  if (data?.chainId !== 8453 || typeof data.token !== 'string' || data.token.toLowerCase() !== usdc) {
    throw new Error('Expected native USDC on Base (8453).');
  }
  const { payments, safeBalance } = data;
  if (!Array.isArray(payments) || payments.length < 1 || payments.length > 50) {
    throw new Error('Use one Safe batch of 1 to 50 payments.');
  }
  const seen = new Set();
  const lines = ['address,amount'];
  let total = 0n;
  for (const row of payments) {
    const address = row?.address;
    if (typeof address !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(address) ||
        /^0x0{40}$/.test(address) || address.toLowerCase() === usdc || seen.has(address.toLowerCase())) {
      throw new Error(`Check the unique recipient address on row ${lines.length}.`);
    }
    seen.add(address.toLowerCase());
    const amount = units(row.amount);
    if (!amount) throw new Error(`Expected a positive amount on row ${lines.length}.`);
    total += amount;
    lines.push(`${address},${decimal(amount)}`);
  }
  const result = {
    network: 'base', token: usdc, recipients: payments.length, totalUSDC: decimal(total),
    review: 'https://www.bitpont.com/treasury/base/bulk-payments/',
    notice: 'Review only. Verify the Safe, recipients, fees and pending payments before signing.',
  };
  if (safeBalance !== undefined) {
    const gap = total - units(safeBalance);
    result.shortfallBeforeFeesUSDC = decimal(gap > 0n ? gap : 0n);
    if (gap > 0n) result.swapReview = markets.get('base ETH USDC');
  }
  writeFileSync(output, lines.join('\r\n') + '\r\n', { flag: 'wx', mode: 0o600 });
  return result;
}

function run([command, ...args]) {
  if (process.env.CASHCLAW_BITPONT !== '1') throw new Error('Bitpont review is disabled.');
  if (command === 'swap' && args.length === 3 && args.every(x => /^[a-zA-Z]+$/.test(x))) {
    const review = markets.get(args.join(' '));
    if (review) return { review, notice: 'Review the fresh quote and fees in your wallet. No swap submitted.' };
  }
  if (command === 'batch' && args.length === 2) return batch(...args);
  throw new Error('Expected swap <network> <from> <to> or batch <input.json> <new.csv>.');
}

try {
  console.log(JSON.stringify(run(process.argv.slice(2))));
} catch (error) {
  // Keep file paths and payment details out of agent logs.
  console.error(error.code ? 'Check the input file and choose an unused output path.' : error.message);
  process.exitCode = 1;
}
