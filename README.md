# thru-ledger-export

Export a [Thru](https://thru.org) account's transaction history to CSV or JSON, for bookkeeping, audit trails and analysis.

Thru's explorer shows transactions one page at a time in a browser. If you need the whole history of an account in a spreadsheet — to reconcile activity, review fees, or hand an auditor a file they can read — this CLI reads it all from Thru's RPC node and writes one row per transaction.

No API key. No account. No runtime dependencies.

## In your browser

No install at all: open **https://pucedoteth.github.io/thru-ledger-export/**, paste a wallet address, and click **Download CSV**. The page runs the same code as the command-line tool, entirely in your browser: it reads the public history and token details from Thru's RPC node, and builds the file on your device. It also shows each token's reconciliation and a preview, and offers the JSON and Perp trades files.

A link can carry the address and network, for example `…/thru-ledger-export/?address=ta…&network=betanet`, which is handy for sending to an accountant.

## Install

Run it without installing anything first:

```bash
npx thru-ledger-export <address> -o ledger.csv
```

Or install it once and use the short name afterwards:

```bash
npm install -g thru-ledger-export
thru-ledger-export <address> -o ledger.csv
```

Requires Node.js 20 or newer. To run the latest code from GitHub instead, use
`npx github:pucedoteth/thru-ledger-export`; add a release tag such as `#v0.5.2`
to pin a version (the first run builds the tool, so it takes a minute).

## Usage

```bash
# Whole history to a CSV file (Betanet)
thru-ledger-export <address> -o ledger.csv

# Faster for big histories, with a free API key from dev.thru.org/keys
THRU_API_KEY=thru_… thru-ledger-export <address> -o ledger.csv

# One quarter only
thru-ledger-export <address> --from 2026-01-01 --to 2026-03-31 -o q1.csv

# The 50 most recent transactions, successful ones only
thru-ledger-export <address> --limit 50 --success-only -o recent.csv

# JSON instead, including the account balance, total fees and per-token totals
thru-ledger-export <address> -f json -o ledger.json

# Perp trades as a second CSV, next to the ledger
thru-ledger-export <address> -o ledger.csv --trades trades.csv

# A token account this address owned before the exported period
thru-ledger-export <address> --from 2026-07-01 --token-account <token-account> -o h2.csv
```

| Option | Meaning |
| --- | --- |
| `-o, --out <file>` | Write to a file instead of standard output |
| `-f, --format <fmt>` | `csv` (default) or `json` |
| `--from <YYYY-MM-DD>` | Keep transactions on or after this UTC date |
| `--to <YYYY-MM-DD>` | Keep transactions on or before this UTC date |
| `--limit <n>` | Stop after n transactions, newest first |
| `--success-only` | Drop transactions that failed consensus or execution |
| `--no-decode` | Don't decode events: no amount columns, and no ABI requests |
| `--token-account <address>` | A token account owned by the exported address (repeatable; see below) |
| `--trades <file>` | Also write the address's Perp trades to this CSV; see [Perp trades](#perp-trades) |
| `--no-token-accounts` | Export only the address itself, without merging in its token accounts' history |
| `--no-mint-lookup` | Don't read token tickers and decimals from the chain; see [Token amounts](#token-amounts) |
| `-n, --network <name>` | `betanet` (default) or `alphanet` (retired); see [Networks](#networks) |
| `--api-key <key>` | A free Thru API key from [dev.thru.org/keys](https://dev.thru.org/keys), or set `THRU_API_KEY`; see [Speed and API keys](#speed-and-api-keys) |
| `--rpc-url <url>` | RPC node (default: Thru's public node for the network) |
| `--base-url <url>` | Read the old explorer JSON API at this URL instead of the RPC (Thru retired `scan.thru.org/api` in October 2026) |
| `-q, --quiet` | No progress output |

## Networks

The tool reads Thru's public RPC node for the network: `rpc.betanet.thru.org`
by default. Thru retired Alphanet in November 2026 (its node no longer answers
and the explorer sends it to Betanet); `--network alphanet` is still accepted
for a self-hosted node with `--rpc-url`. The `explorerUrl` column links to the
transaction on scan.thru.org for the same network.

Thru keeps moving its built-in programs to new addresses and resetting the test
networks onto them: at v0.4.0 (September 2026, the EOA program to `taEOAD2u…`,
the Token Program to `taTOKENK…`) and again at v0.5 (November 2026, the EOA
program to `taEOApimk…`, the Token Program to `taTOKEN7…`), when Betanet was
reset. Histories from before a reset are gone from the network. The tool
recognises all three sets of addresses, so data captured earlier still decodes.

### Speed and API keys

Without an API key Thru allows 10 "weighted" requests a second per IP address,
and listing transactions, fetching a batch of them or looking up block times
costs 10 each ([Thru's rate limits](https://thru.org/docs/api-ref/rate-limits/)).
The tool paces itself under that and waits when Thru asks it to, so an export
never fails for speed, but a wallet with thousands of transactions takes a few
minutes. A free key from [dev.thru.org/keys](https://dev.thru.org/keys) raises
the limit tenfold; pass it with `--api-key` or the `THRU_API_KEY` environment
variable. It is only sent to Thru's RPC node.

How a history is read: one list call per 100 transactions (which carries
everything but events), one batch call per 50 transactions that emitted events,
and one call per 100 distinct blocks for their times.

## Thru Wallet (passkey wallet)

Accounts made with [Thru Wallet](https://wallet.tid.sh) belong to the Wallet
program. Each send is a `validate` instruction: the wallet checks the passkey
and then calls the Token program for you, directly or through Multicall (for
example "create the recipient's token account, then transfer"). The tool reads
these instructions with the Wallet and Multicall layouts published on chain:

- **Token sends and receipts** come out like any other transfer, with the
  amount, the direction and the balance after. `counterpartyOwner` names the
  other wallet, so a payment to someone shows *their* wallet, not just their
  token account.
- **Failed sends** keep what was attempted: `action` `transfer`, the amount,
  the direction and the counterparty, with `succeeded` `false` and no balance.
  They are left out of the token totals, because nothing moved. (At the time of
  writing, sending to an address with no token account yet fails with
  "State Units Exhausted": the wallet requests no state units for the new
  account.)
- **THRU sent with the wallet's own transfer instruction** counts as a native
  `thru_transfer`, so the THRU balance check still holds.

Owners are read from the history where it shows them (an account's creation),
otherwise looked up on the RPC node, at most 50 per export.
`--no-owner-lookup` turns the lookups off.

## Output columns

One row per transaction, oldest first.

| Column | Meaning |
| --- | --- |
| `timestampUtc`, `date` | Block time in UTC, from `blockTimestampNs` |
| `slot` | Block slot number |
| `signature` | Transaction signature |
| `program` | Program the transaction invoked |
| `feePayer` | Account that paid the fee |
| `role` | `fee-payer` if the exported account paid, otherwise `account-referenced` |
| `consensus`, `execution`, `succeeded` | Consensus label, VM result label, and a single true/false |
| `feeRaw`, `feeThru` | Fee in raw units and in THRU (1 THRU = 1,000,000,000 raw) |
| `computeUnitsConsumed`, `stateUnitsConsumed`, `memoryUnitsConsumed` | Resources consumed |
| `transactionSizeBytes` | Size of the transaction |
| `readWriteAccounts`, `readOnlyAccounts` | Accounts touched, space separated |
| `eventsCount` | Number of events emitted |
| `action` | What the transaction did, from its decoded events: `transfer`, `mint_to`, `burn`, `initialize_mint`, `initialize_account`… |
| `tokenMint`, `tokenSymbol` | The token involved, and its ticker when known |
| `amountRaw`, `amount` | Amount moved, in the token's smallest unit and in whole tokens |
| `direction` | `in` or `out` for the exported account, `self` between its own accounts |
| `counterparty` | The other account in a transfer (for tokens, the other token account) |
| `counterpartyOwner` | For a token transfer, the wallet that owns the other token account: who you paid or who paid you |
| `tokenBalanceAfterRaw`, `tokenBalanceAfter` | The exported account's token balance right after the transaction, as reported on chain |
| `eventsDecoded` | How many of the transaction's events could be decoded |
| `thruBalanceAfterRaw`, `thruBalanceAfter` | The exported account's THRU balance right after the transaction (see below) |
| `explorerUrl` | Link back to the transaction in the explorer |

Amounts are written as exact decimal strings using big integers, so no value is rounded. Fields beginning with `=`, `+`, `-` or `@` are prefixed with an apostrophe so Excel and Sheets treat them as text rather than formulas, and the file carries a UTF-8 byte-order mark so Excel opens it with the right encoding.

## Token amounts

Thru's RPC returns each event as raw bytes. For every program that emits
events, the tool reads that program's ABI once, from the ABI Manager program on
chain (the account derived from the program's address, as Thru's SDK does), and
decodes the events with it. For the Token Program that
gives transfers, mints and burns with their amounts, and the balance after each
one, straight from the chain, so the balance column needs no arithmetic and can
be checked against the explorer.

A few things to know:

- **Ownership.** A token balance lives in a *token account* owned by your
  address, not in the address itself. The tool learns which token accounts are
  yours from the account-creation events in the fetched history. If a token
  account was created before the history you export (for example with
  `--limit`), pass it with `--token-account` so its movements get a direction
  and a balance. Date filters (`--from`, `--to`) don't hide ownership: they are
  applied after the whole history is read.
- **One file per wallet.** Tokens sent to you land in your token account, and
  that transaction never mentions your wallet address. So when you export a
  wallet, the tool also reads the history of each token account it owns and
  merges it in, once per transaction. The summary line lists the token accounts
  it included. Use `--no-token-accounts` to export the address alone.
- **Decimals and tickers** come from the best source available, for every
  token in the history:
  1. the mint's creation event, when it's in the history;
  2. otherwise the mint account itself, read from Thru's public RPC node for
     the network (`rpc.betanet.thru.org`; one small
     read-only request per token, at most 50). Only accounts owned by the Token
     Program are trusted;
  3. otherwise a small built-in table (THRUSD on Alphanet, tSOL on Betanet),
     so common tokens still read correctly offline or with `--no-mint-lookup`.

  The summary line says which tokens were read from the chain, and the JSON
  has `mintDetails` with each token's ticker, decimals and source (`history`,
  `chain`, `table` or `unknown`). For an `unknown` token, `amount` and
  `tokenBalanceAfter` stay empty and the `…Raw` columns still carry the exact
  values.
- **One row per transaction.** When a transaction moves several tokens, the row
  shows the first movement that involves your account. The JSON output has
  every decoded event under `rows[].events`, plus `tokenTotals` with each
  token's total in, total out, net and closing balance.
- **No guessing.** A payload that doesn't match the ABI byte for byte is left
  undecoded (`decoded: false` with the reason in the JSON), never partly read.

## Native THRU

Plain THRU never appears as an event: it moves through the EOA program and the
faucet, so the tool reads those programs' instruction bytes instead (layouts
from Thru's own transaction builders). Those rows get `action` `thru_transfer`,
`faucet_withdraw` or `faucet_deposit`, with `tokenMint` and `tokenSymbol` set to
`THRU` and amounts to 9 decimals. Failed transactions move nothing and are not
counted, though their fee still is.

The transaction that created the account (what `thru account create` sends: a
call to the NOOP program carrying a proof that its fee payer is new) moves no
THRU, but is labelled `account_create`, so the history starts where the account
does.

The RPC only gives today's THRU balance, so `thruBalanceAfter` is worked
back from it through every decoded transfer and every fee the account paid.
Every account starts at zero, which gives a check: when the whole history is
exported, working back must end at exactly 0. The JSON output reports this as
`thruCheck`, and the command warns if it doesn't hold. That means THRU moved in
a way the tool doesn't decode yet (another program, for example), so treat the
THRU balance column with care for that account.

## Opening, movements and closing

For each token, and for THRU, the summary (printed after a file export, and as
`tokenTotals` in JSON) gives the period's figures:

```
MFT: opening 1000000.006567 + in 1.000000 - out 2.500000 = closing 999998.506567 (reconciles)
THRU: opening 0.000010000 + in 0.000000000 - out 0.000000000 - fees 0.000000000 = closing 0.000010000 (reconciles)
```

The period is whatever `--from` and `--to` select. Openings come from the
history before the period, which is always fetched in full; with `--limit` the
start of the history may be cut off, so an opening balance can show as unknown
rather than a guessed zero. Token balances come straight from on-chain events;
THRU balances are derived as described above.

## Perp trades

Thru's Perp Program (live on Betanet) emits an event for every fill, collateral
deposit and withdrawal, and liquidation. When the exported address takes part,
`--trades <file>` writes one row per event to a separate CSV, and JSON output
gains `trades` and per-market `tradeTotals`. In the ledger itself these
transactions get the action `perp_fill`, `perp_deposit`, `perp_withdraw` or
`perp_liquidation`.

| Column | Meaning |
| --- | --- |
| `kind` | `fill`, `deposit`, `withdraw` or `liquidation` |
| `role` | `taker` or `maker` for fills; `liquidator` or `liquidated` |
| `side` | `buy` or `sell`, from the address's side of the fill (the maker's side is the opposite of the taker's) |
| `price` | Quote atoms per base atom (the mark price, for liquidations) |
| `qty` | Base atoms (lots, for liquidations) |
| `notionalQuoteRaw` | `price × qty`, in quote atoms |
| `amountQuoteRaw` | Collateral moved, for deposits and withdrawals |
| `feeQuoteRaw` | Liquidation fee |
| `longLotsAfter`, `shortLotsAfter`, `netLotsAfter` | The address's position in that market right after |
| `collateralQuoteAfterRaw` | The seat's quote balance right after, when the event reports it |
| `counterparty` | The other seat of a fill or liquidation, or the vault for deposits and withdrawals |

Amounts stay raw: the market accounts aren't read, so the quote token
(`quoteMint`) is known only when the market's creation is in the fetched
history, and decimals aren't applied. The units follow Thru's own Perp client.
On both live Betanet markets the lot size is 1, and across consecutive fills the
position changed by exactly `qty` lots; on a market with another lot size, check
`qty` against the lot columns before relying on the notional. Profit and loss
settles into the seat's quote balance on every fill, so the trades CSV records
trades and positions, not realised gains.

## Use as a library

```ts
import { exportAccount, toCsv } from 'thru-ledger-export';

const result = await exportAccount('<address>', { network: 'betanet', limit: 100 });
console.log(result.totalFeesThru, 'THRU in fees');
console.log(toCsv(result.rows));
console.log(result.tokenTotals); // per token: in, out, net, closing balance
console.log(result.tradeTotals); // per Perp market: fills, bought, sold, closing position
```

`ThruRpcClient` is exported too, for the history in the shapes above (`getAccount`, `getAbi`, `listAllTransactions`, `getTransactions`), and `transactionDetailFromProto` turns any `thru.core.v1.Transaction` from Thru's RPC into the same shape. Pass `apiKey` for the higher rate limit.

The decoder works on its own as well:

```ts
import { parseAbi, AbiDecoder, hexToBytes } from 'thru-ledger-export';

const abi = parseAbi(abiYamlText);
const event = new AbiDecoder(abi).decode(abi.eventsRoot!, hexToBytes(payloadHex));
```

## What this does not do

Being clear about the limits matters more than a longer feature list:

- **THRU moved by other programs isn't decoded.** Native THRU is read from EOA and faucet instructions only. If another program moves THRU for an account, `thruCheck` will flag it.
- **Multicall is only unpacked for Thru Wallet.** Other calls bundled through the Multicall program show their events, but not their inner instructions.
- **Only programs with a published ABI are decoded.** Events from other programs are counted in `eventsCount` but not in `eventsDecoded`.
- **Timestamps come from the block**, which is when the network recorded the transaction.
- **Data comes from Thru's public RPC node** for the network you choose. This is a read-only tool: it never asks for a wallet key, a seed phrase or a signature. An API key, if you give one, only raises the rate limit.

## Development

A weekly **live check** (`.github/workflows/live-check.yml`, run by `scripts/live-check.mjs`) tests the tool against the real Thru network. It exports the latest transactions of Betanet's faucet vault and fails unless they come back with block times and decode as THRU withdrawals, so a change on Thru's side (a program move, an RPC change) shows up within a week; it is what caught the explorer API's retirement. With a `THRU_DEVELOPERS_API_KEY` secret and the `LIVE_CHECK_WALLET` and `LIVE_CHECK_TOKEN_ACCOUNT` variables it also funds that wallet with test THRUSD and checks the deposit. Run it any time from the Actions tab.

```bash
npm install
npm test          # vitest, runs against recorded API fixtures
npm run typecheck
npm run build
```

Tests of the RPC client replay real gRPC-Web responses recorded from `rpc.betanet.thru.org` on 2026-12-03 (`test/rpc-recordings.ts`). The decoding tests use responses captured from `scan.thru.org` on 2026-09-20, 2026-09-23 and (after the reset, from Alphanet on the new addresses) 2026-09-28, so they run offline and don't depend on chain state. The Token Program ABI in `test/fixtures/` is the explorer's copy, byte for byte the same as the one in [Unto-Labs/thru](https://github.com/Unto-Labs/thru) (Apache-2.0). The two transfer events in the token tests are built by hand from that ABI, because none turned up in the history sampled; they are marked as such.

## License

MIT — see [LICENSE](LICENSE).

Not affiliated with Unto Labs. Thru and the Thru Explorer are their work; this is an independent tool built on their public API.
