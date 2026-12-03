#!/usr/bin/env node
/**
 * Live check against the real Thru network, run weekly by .github/workflows/live-check.yml.
 *
 * Canary (always): export the latest transactions of Betanet's faucet vault,
 * which moves THRU many times a day, and check that they come back readable:
 * recent, with block times, and with faucet withdrawals decoded as THRU
 * movements. When Thru moves its built-in programs or changes its RPC (as it
 * did in September, October and November 2026), this fails within a week.
 *
 * Deposit check (when configured): ask the dev.thru.org faucet for a small
 * amount of test THRUSD for a wallet's token account, export the wallet, and
 * check that the deposit shows up as THRUSD in and every token reconciles.
 *
 * Any failure exits non-zero, so GitHub emails the repository owner.
 *
 * Settings, all optional:
 *   THRU_DEVELOPERS_API_KEY  API key from dev.thru.org (a repository secret): raises the
 *                            RPC rate limit, and is needed for the deposit check
 *   LIVE_CHECK_NETWORK       betanet (default)
 *   LIVE_CHECK_WALLET        wallet for the deposit check
 *   LIVE_CHECK_TOKEN_ACCOUNT its THRUSD token account, funded by the faucet
 *   LIVE_CHECK_AMOUNT        THRUSD per run, default 1
 */
import { exportAccount } from '../dist/index.js';

const NETWORK = process.env.LIVE_CHECK_NETWORK || 'betanet';
const WALLET = process.env.LIVE_CHECK_WALLET || '';
const TOKEN_ACCOUNT = process.env.LIVE_CHECK_TOKEN_ACCOUNT || '';
const AMOUNT = process.env.LIVE_CHECK_AMOUNT || '1';
const KEY = process.env.THRU_DEVELOPERS_API_KEY || '';
const FAUCET = 'https://dev.thru.org/api/faucet/fund';
/** The faucet's THRU vault (the Faucet program's "vault" account, bootstrap-addresses in Unto-Labs/thru). */
const FAUCET_VAULT = 'taTigKYAf5mNxUNUVXeXq1HQodKc07DBzF4Pl7tCi1iXxt';
const options = { network: NETWORK, apiKey: KEY || undefined };

const failures = [];
const check = (ok, message) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${message}`);
  if (!ok) failures.push(message);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---- canary -------------------------------------------------------------------

{
  const result = await exportAccount(FAUCET_VAULT, { ...options, limit: 20, followTokenAccounts: false });
  console.log(`      faucet vault on ${NETWORK}: ${result.rows.length} recent transactions, balance ${result.balance ?? 'unknown'}`);
  check(result.rows.length > 0, 'The faucet vault has recent transactions');
  const newest = result.rows.map((row) => row.timestampUtc).filter(Boolean).sort().at(-1);
  const ageDays = newest ? (Date.now() - Date.parse(newest)) / 86_400_000 : Infinity;
  check(ageDays < 7, `Transactions carry block times, the newest from the last week (${newest ?? 'none'})`);
  const withdrawals = result.rows.filter((row) => row.succeeded && row.action === 'faucet_withdraw');
  check(withdrawals.length > 0, `Faucet withdrawals decode as THRU movements (${withdrawals.length} of ${result.rows.length})`);
  check(withdrawals.every((row) => row.direction === 'out' && /^\d+\.\d{9}$/.test(row.amount)),
    'Each withdrawal reads as THRU out of the vault, with an amount');
}

// ---- deposit check --------------------------------------------------------------

/** Request THRUSD from the faucet. Returns { signature? } when funded, or undefined. */
async function fund() {
  const response = await fetch(FAUCET, {
    method: 'POST',
    headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ network: NETWORK, tokenAddress: TOKEN_ACCOUNT, amount: AMOUNT }),
    redirect: 'manual',
    signal: AbortSignal.timeout(60_000),
  });
  const text = await response.text();
  if (response.status === 429) {
    console.log(`skip  Faucet rate limit reached (Retry-After: ${response.headers.get('retry-after') ?? '?'}); checking the existing history only.`);
    return undefined;
  }
  if (response.status === 401 || response.status === 403) {
    check(false, `Faucet refused the API key (HTTP ${response.status}). Create a new key on dev.thru.org and update the repository secret.`);
    return undefined;
  }
  check(response.ok, `Faucet funded ${AMOUNT} THRUSD on ${NETWORK} (HTTP ${response.status})`);
  if (!response.ok) {
    // Thru's error codes are short and contain no secrets; the key is never echoed.
    console.log(`      ${text.slice(0, 300)}`);
    return undefined;
  }
  // The reply format isn't documented; use the signature if it carries one.
  return { signature: /ts[A-Za-z0-9_-]{88}/.exec(text)?.[0] };
}

const thrusdClosingRaw = (exported) =>
  BigInt(exported.tokenTotals.find((total) => total.tokenSymbol === 'THRUSD')?.closingBalanceRaw || '0');

if (!WALLET || !TOKEN_ACCOUNT || !KEY) {
  console.log('skip  Deposit check: set THRU_DEVELOPERS_API_KEY, LIVE_CHECK_WALLET and LIVE_CHECK_TOKEN_ACCOUNT to run it.');
} else {
  const before = await exportAccount(WALLET, options);
  const funded = await fund();
  const signature = funded?.signature;
  const expectedRaw = thrusdClosingRaw(before) + BigInt(Math.round(Number(AMOUNT) * 1e6));

  // New transactions are listed within seconds; give it up to two minutes.
  let result = before;
  if (funded) {
    for (let attempt = 1; attempt <= 8; attempt++) {
      await sleep(15_000);
      result = await exportAccount(WALLET, options);
      if (thrusdClosingRaw(result) >= expectedRaw) break;
    }
    check(thrusdClosingRaw(result) === expectedRaw,
      `THRUSD balance went up by ${AMOUNT} (${thrusdClosingRaw(before)} → ${thrusdClosingRaw(result)} raw)`);
  }

  console.log(`      ${result.rows.length} transactions, ${result.tokenAccountsFollowed.length} token account(s) followed`);
  check(result.rows.length > 0, 'Export returned transactions');
  check(result.tokenAccountsFollowed.includes(TOKEN_ACCOUNT), 'The wallet’s THRUSD token account was followed');

  if (signature) {
    const row = result.rows.find((r) => r.signature === signature);
    check(Boolean(row), 'The new faucet deposit appears in the wallet export');
    if (row) {
      check(row.direction === 'in' && row.tokenSymbol === 'THRUSD', `Deposit reads as THRUSD in (${row.action}, ${row.direction}, ${row.tokenSymbol || 'no symbol'})`);
      const expected = Number(AMOUNT).toFixed(6);
      check(row.amount === expected, `Deposit amount is ${expected} (got ${row.amount || row.amountRaw + ' raw'})`);
    }
  }

  const thrusd = result.mintDetails.find((mint) => mint.tokenSymbol === 'THRUSD');
  check(thrusd?.decimals === 6, 'THRUSD has 6 decimals');
  check(thrusd?.source === 'chain', `THRUSD details were read from the chain (source: ${thrusd?.source ?? 'missing'})`);

  for (const total of result.tokenTotals) {
    check(total.reconciles === true,
      `${total.tokenSymbol || total.tokenMint} reconciles: ${total.openingBalance} + ${total.in} - ${total.out}` +
      `${total.fees !== undefined ? ` - ${total.fees}` : ''} = ${total.closingBalance}`);
  }
  if (result.thruCheck) check(result.thruCheck.ok !== false, 'THRU balance works back to zero');
}

if (failures.length > 0) {
  console.log(`\n${failures.length} check(s) failed. Thru may have changed something the tool depends on.`);
  process.exit(1);
}
console.log('\nAll live checks passed.');
