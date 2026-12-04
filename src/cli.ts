#!/usr/bin/env node
import { writeFile } from 'node:fs/promises';
import { toCsv, tradesToCsv } from './csv.js';
import { exportAccount } from './export.js';
import { parseArgs, type ParsedArgs } from './args.js';

const USAGE = `thru-ledger-export — export a Thru account's transaction history

Usage:
  thru-ledger-export <address> [options]

Options:
  -o, --out <file>       Write to a file (default: stdout)
  -f, --format <fmt>     csv | json            (default: csv)
      --from <date>      Only on/after this UTC date (YYYY-MM-DD)
      --to <date>        Only on/before this UTC date (YYYY-MM-DD)
      --limit <n>        Stop after n transactions (newest first)
      --success-only     Skip failed transactions
      --no-decode        Don't decode events (no amount columns, fewer requests)
      --trades <file>    Also write Perp trades (fills, deposits, withdrawals,
                         liquidations) to this CSV file
      --token-account <address>
                         A token account owned by this address that was created
                         before the exported history (repeatable)
      --no-token-accounts
                         Don't merge in the history of this address's token
                         accounts (by default, tokens received into them are
                         included so the export is complete)
      --no-mint-lookup   Don't read token tickers and decimals from the chain
                         (uses only the history and a built-in table)
      --no-owner-lookup  Don't look up which wallet owns the other side of a
                         token transfer (the counterpartyOwner column)
  -n, --network <name>   betanet | alphanet       (default: betanet; Thru
                         retired Alphanet in November 2026)
      --api-key <key>    A free Thru API key from https://dev.thru.org/keys
                         (or set THRU_API_KEY). Without one, Thru allows 10
                         weighted requests a second, so big histories are slow
      --rpc-url <url>    RPC node (default: Thru's public node for the network)
      --base-url <url>   Read the old explorer JSON API at this URL instead of
                         the RPC (Thru retired scan.thru.org/api in Oct 2026)
  -q, --quiet            No progress output
  -h, --help             Show this help

Examples:
  thru-ledger-export <address> -o ledger.csv
  thru-ledger-export <address> --network betanet -o ledger.csv
  thru-ledger-export <address> --from 2026-01-01 --to 2026-03-31 -o q1.csv
  thru-ledger-export <address> -f json | jq '.rows[0]'
`;

async function main(): Promise<void> {
  let args: ParsedArgs;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n\n${USAGE}`);
    process.exit(2);
  }

  if (args.help || !args.address) {
    process.stdout.write(USAGE);
    process.exit(args.help ? 0 : 2);
  }

  const log = (message: string) => { if (!args.quiet) process.stderr.write(message + '\n'); };

  const result = await exportAccount(args.address, {
    limit: args.limit,
    from: args.from,
    to: args.to,
    successOnly: args.successOnly,
    baseUrl: args.baseUrl,
    source: args.baseUrl ? 'explorer' : 'rpc',
    apiKey: args.apiKey ?? process.env.THRU_API_KEY,
    network: args.network,
    concurrency: args.concurrency,
    decode: args.decode,
    tokenAccounts: args.tokenAccounts,
    followTokenAccounts: args.followTokenAccounts,
    mintLookup: args.mintLookup,
    ownerLookup: args.ownerLookup,
    rpcUrl: args.rpcUrl,
    onProgress: ({ fetched, total, phase }) => {
      if (args.quiet) return;
      const suffix = total ? `/${total}` : '';
      process.stderr.write(`\r${phase === 'list' ? 'listing' : 'fetching details'} ${fetched}${suffix}   `);
    },
  });
  if (!args.quiet) process.stderr.write('\r');

  const output = args.format === 'json'
    ? JSON.stringify(result, null, 2) + '\n'
    : toCsv(result.rows);

  if (args.trades) {
    await writeFile(args.trades, tradesToCsv(result.trades), 'utf8');
    log(`Wrote ${result.trades.length} Perp trades to ${args.trades}`);
  }

  if (args.out) {
    await writeFile(args.out, output, 'utf8');
    log(`Wrote ${result.rows.length} transactions from ${result.network} to ${args.out}`);
    if (result.tokenAccountsFollowed.length > 0) {
      log(`Included history of ${result.tokenAccountsFollowed.length} token account(s): ${result.tokenAccountsFollowed.join(', ')}`);
    }
    const fromChain = result.mintDetails.filter((mint) => mint.source === 'chain');
    if (fromChain.length > 0) {
      log(`Read ticker and decimals from the chain for: ${fromChain.map((mint) => mint.tokenSymbol || mint.tokenMint).join(', ')}`);
    }
    const unknown = result.mintDetails.filter((mint) => mint.source === 'unknown');
    if (unknown.length > 0) {
      log(`No ticker or decimals found for ${unknown.length} token(s); their amounts are raw only: ${unknown.map((mint) => mint.tokenMint).join(', ')}`);
    }
    log(`Fees paid by this account: ${result.totalFeesThru} THRU`);
    for (const total of result.tokenTotals) {
      const name = total.tokenSymbol || total.tokenMint;
      const show = (formatted: string, raw: string) => formatted || (raw ? `${raw} raw` : 'unknown');
      const check = total.reconciles === true ? 'reconciles' : total.reconciles === false ? 'DOES NOT RECONCILE' : 'opening unknown';
      log(`${name}: opening ${show(total.openingBalance, total.openingBalanceRaw)}` +
        ` + in ${show(total.in, total.inRaw)} - out ${show(total.out, total.outRaw)}` +
        (total.feesRaw !== undefined ? ` - fees ${show(total.fees ?? '', total.feesRaw)}` : '') +
        ` = closing ${show(total.closingBalance, total.closingBalanceRaw)} (${check})`);
    }
    for (const total of result.tradeTotals) {
      log(`Perp ${total.market.slice(0, 8)}…: ${total.fills} fills, bought ${total.boughtQty}, sold ${total.soldQty}` +
        (total.closingLongLots ? `, position ${total.closingLongLots} long / ${total.closingShortLots} short lots` : ''));
    }
    if (result.thruCheck?.ok === false) {
      log(`Warning: working back from today's THRU balance ends at ${result.thruCheck.derivedStartingBalanceRaw} raw, not 0.` +
        ' Some THRU moved in a way this tool does not decode, so the THRU balance column may be off.');
    }
  } else {
    process.stdout.write(output);
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
