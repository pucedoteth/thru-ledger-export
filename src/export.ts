import { ThruExplorerClient, type ClientOptions } from './client.js';
import { ThruRpcClient } from './rpc-client.js';
import { toLedgerRow, totalFeesPaidRaw, formatThru, isSuccess } from './normalize.js';
import { parseAbi, type ProgramAbi } from './abi.js';
import {
  buildTokenContext, decodeEvents, describeNativeTransfer, formatUnits, nativeDelta, primaryMovement,
} from './events.js';
import { decodeNativeTransfer, isAccountCreation, NATIVE_DECIMALS, NATIVE_SYMBOL, type NativeTransfer } from './native.js';
import type { DecodedEvent, LedgerRow, TransactionDetail } from './types.js';
import { applyKnownMints, KNOWN_MINTS } from './mints.js';
import { fetchMints, RPC_URLS, TOKEN_PROGRAMS } from './rpc.js';
import { encodeAddress } from './address.js';
import { decodeWalletThruTransfer, parseTokenAccount, walletTokenIntent } from './wallet.js';
import type { Movement, TokenContext } from './events.js';
import { collectMarkets, summarizeTrades, tradeRowsFor, type TradeRow, type TradeTotal } from './perp.js';

/** Where the history comes from: Thru's RPC (default), or the retired explorer API. */
export type LedgerSource = Pick<ThruRpcClient, 'network' | 'getAccount' | 'getAbi' | 'listAllTransactions' | 'getTransactions'>
  & Partial<Pick<ThruRpcClient, 'getRawAccount'>>;

export interface ExportOptions extends ClientOptions {
  /**
   * A Thru API key (thru_…) from https://dev.thru.org/keys. Optional: without
   * one, Thru allows 10 weighted requests a second per IP, so large histories
   * take longer; with one, 100.
   */
  apiKey?: string;
  /**
   * 'rpc' (default) reads Thru's RPC node. 'explorer' uses the explorer JSON
   * API at baseUrl, which Thru retired in October 2026; kept for self-hosted
   * copies and the test suite.
   */
  source?: 'rpc' | 'explorer';
  /** Supply a ready-made source instead (advanced; overrides source). */
  client?: LedgerSource;
  /** Stop after this many transactions (newest first). */
  limit?: number;
  /** Keep only transactions on or after this UTC date (YYYY-MM-DD). */
  from?: string;
  /** Keep only transactions on or before this UTC date (YYYY-MM-DD). */
  to?: string;
  /** Drop transactions that failed consensus or execution. */
  successOnly?: boolean;
  /** Decode events and native THRU instructions. Default true. */
  decode?: boolean;
  /**
   * Token accounts that belong to the exported address. Accounts created in
   * the exported history are found automatically; list older ones here.
   */
  tokenAccounts?: string[];
  /**
   * Also fetch the history of every token account the exported address owns,
   * so tokens received into those accounts (which never touch the wallet
   * address itself) appear in the same export. Default true; needs decoding.
   */
  followTokenAccounts?: boolean;
  /**
   * Read the ticker and decimals of every mint in the history from a Thru
   * RPC node, for mints whose creation isn't in the history. Default true;
   * needs decoding. Falls back to a small built-in table when the node
   * can't be reached.
   */
  mintLookup?: boolean;
  /**
   * Fill counterpartyOwner: for token transfers, look up which wallet owns the
   * other token account, when the history doesn't already say. Default true;
   * needs decoding and the RPC source. At most MAX_OWNER_LOOKUPS per export.
   */
  ownerLookup?: boolean;
  /** RPC node for mint lookups. Default: Thru's public node for the network. */
  rpcUrl?: string;
}

/** Where a token's ticker and decimals came from. */
export interface MintDetail {
  tokenMint: string;
  tokenSymbol: string;
  decimals?: number;
  /** history: its initialize_mint event. chain: its mint account, via RPC. table: built-in list. unknown: none. */
  source: 'history' | 'chain' | 'table' | 'unknown';
}

/**
 * Per-token figures for the exported account over the exported period:
 * opening balance + in - out (- fees, for THRU) should equal the closing balance.
 */
export interface TokenTotal {
  tokenMint: string;
  tokenSymbol: string;
  decimals?: number;
  /** on-chain: balances reported by the token events. derived: THRU, worked back from the current balance. */
  balanceSource: 'on-chain' | 'derived';
  /** Balance just before the period. Empty when it can't be known (history cut short by --limit). */
  openingBalanceRaw: string;
  openingBalance: string;
  inRaw: string;
  outRaw: string;
  netRaw: string;
  in: string;
  out: string;
  net: string;
  /** THRU only: fees paid by the exported account in the period. */
  feesRaw?: string;
  fees?: string;
  /** Balance at the end of the period. */
  closingBalanceRaw: string;
  closingBalance: string;
  /** opening + in - out (- fees) = closing. null when a balance is unknown. */
  reconciles: boolean | null;
}

/**
 * A consistency check on the derived THRU balances. Every account starts at
 * zero, so when the whole history was exported, working back from today's
 * balance through every decoded transfer and fee must land on exactly zero.
 * If it doesn't, THRU moved in some way this tool doesn't decode.
 */
export interface ThruCheck {
  historyComplete: boolean;
  derivedStartingBalanceRaw: string;
  /** true or false when the whole history was exported, otherwise null. */
  ok: boolean | null;
}

export interface ExportResult {
  account: string;
  /** The explorer network the history came from. */
  network: string;
  balance?: string;
  balanceRaw?: string;
  period: { from?: string; to?: string };
  /** false when --limit cut the history short, so opening balances may be unknown. */
  historyComplete: boolean;
  /** Token accounts of this address whose history was merged into the rows. */
  tokenAccountsFollowed: string[];
  /** Every token in the history, with its ticker and decimals and where they came from. */
  mintDetails: MintDetail[];
  rows: LedgerRow[];
  totalFeesRaw: string;
  totalFeesThru: string;
  tokenTotals: TokenTotal[];
  thruCheck?: ThruCheck;
  /** Perp fills, collateral deposits and withdrawals, and liquidations involving the address, oldest first. */
  trades: TradeRow[];
  /** Per-market totals over `trades`. */
  tradeTotals: TradeTotal[];
  generatedAt: string;
}

/** Keep rows inside an inclusive UTC date range; rows without a date are kept. */
export function filterByDate(rows: LedgerRow[], from?: string, to?: string): LedgerRow[] {
  if (!from && !to) return rows;
  return rows.filter((row) => inPeriod(row, from, to));
}

function inPeriod(row: LedgerRow, from?: string, to?: string): boolean {
  if (!row.date) return true;
  if (from && row.date < from) return false;
  if (to && row.date > to) return false;
  return true;
}

/**
 * Fetch each distinct event program's ABI once. Programs without one map to
 * undefined. Programs already in `known` are not fetched again.
 */
export async function loadAbis(
  client: LedgerSource, details: TransactionDetail[], known: Map<string, ProgramAbi | undefined> = new Map(),
): Promise<Map<string, ProgramAbi | undefined>> {
  const programs = new Set<string>();
  for (const detail of details) {
    for (const event of detail.events?.events ?? []) {
      if (event.programAddress && !known.has(event.programAddress)) programs.add(event.programAddress);
    }
  }
  const abis = new Map<string, ProgramAbi | undefined>();
  for (const program of programs) {
    const response = await client.getAbi(program);
    let abi: ProgramAbi | undefined;
    if (response?.data?.abi) {
      try {
        abi = parseAbi(response.data.abi, response.data.programName);
      } catch {
        abi = undefined; // An ABI we cannot read leaves that program's events undecoded.
      }
    }
    abis.set(program, abi);
  }
  return abis;
}

const byTime = (a: LedgerRow, b: LedgerRow): number =>
  a.timestampUtc < b.timestampUtc ? -1 : a.timestampUtc > b.timestampUtc ? 1 : Number(a.slot || 0) - Number(b.slot || 0);

function fmt(value: bigint, decimals: number | undefined): string {
  return value < 0n ? `-${formatUnits((-value).toString(), decimals)}` : formatUnits(value.toString(), decimals);
}

function feePaid(row: LedgerRow, address: string): bigint {
  return row.feePayer === address && /^\d+$/.test(row.feeRaw) ? BigInt(row.feeRaw) : 0n;
}

/**
 * Fill thruBalanceAfter on every row (oldest first) by walking back from the
 * current balance, and return the balance before the first row.
 */
export function deriveThruBalances(
  rows: LedgerRow[], transfers: (NativeTransfer | undefined)[], address: string, currentRaw: string,
): bigint {
  let balance = BigInt(currentRaw);
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!;
    row.thruBalanceAfterRaw = balance.toString();
    row.thruBalanceAfter = fmt(balance, NATIVE_DECIMALS);
    balance -= nativeDelta(transfers[i], address) - feePaid(row, address);
  }
  return balance;
}

export interface PeriodContext {
  address: string;
  /** Rows before the period, oldest first. */
  priorRows: LedgerRow[];
  historyComplete: boolean;
  decimals?: Map<string, number | undefined>;
  /** THRU balance before the first exported row, when known. */
  thruStartRaw?: string;
}

/** Opening, in, out, closing and a reconciliation flag per token, over the period's rows (oldest first). */
export function summarizeTokens(allRows: LedgerRow[], period: Partial<PeriodContext> = {}): TokenTotal[] {
  const { address = '', historyComplete = false, decimals = new Map(), thruStartRaw } = period;
  // A failed transaction moved nothing, even when its row shows what it attempted.
  const rows = allRows.filter((row) => row.succeeded !== false);
  const priorRows = (period.priorRows ?? []).filter((row) => row.succeeded !== false);
  const mints: string[] = [];
  const symbols = new Map<string, string>();
  const note = (row: LedgerRow) => {
    if (!row.tokenMint || row.tokenMint === NATIVE_SYMBOL) return;
    if (row.direction !== 'in' && row.direction !== 'out' && !row.tokenBalanceAfterRaw) return;
    if (!mints.includes(row.tokenMint)) mints.push(row.tokenMint);
    if (row.tokenSymbol) symbols.set(row.tokenMint, row.tokenSymbol);
  };
  rows.forEach(note);

  const totals: TokenTotal[] = [];
  for (const mint of mints) {
    const places = decimals.get(mint);
    const lastBalance = (list: LedgerRow[]) =>
      [...list].reverse().find((row) => row.tokenMint === mint && row.tokenBalanceAfterRaw)?.tokenBalanceAfterRaw;
    const opening = lastBalance(priorRows) ?? (historyComplete ? '0' : '');
    let inRaw = 0n;
    let outRaw = 0n;
    for (const row of rows) {
      if (row.tokenMint !== mint || !/^\d+$/.test(row.amountRaw)) continue;
      if (row.direction === 'in') inRaw += BigInt(row.amountRaw);
      if (row.direction === 'out') outRaw += BigInt(row.amountRaw);
    }
    const closing = lastBalance(rows) ?? opening;
    totals.push(total(mint, symbols.get(mint) ?? '', places, 'on-chain', opening, inRaw, outRaw, undefined, closing));
  }

  // THRU uses every row: a failed transaction moves no THRU but still pays its fee.
  const thruRows = allRows.filter((row) => row.thruBalanceAfterRaw);
  const nativeRows = rows.filter((row) => row.tokenMint === NATIVE_SYMBOL && (row.direction === 'in' || row.direction === 'out'));
  if (thruRows.length > 0 || nativeRows.length > 0) {
    let inRaw = 0n;
    let outRaw = 0n;
    for (const row of nativeRows) {
      if (row.direction === 'in') inRaw += BigInt(row.amountRaw);
      if (row.direction === 'out') outRaw += BigInt(row.amountRaw);
    }
    const fees = allRows.reduce((sum, row) => sum + feePaid(row, address), 0n);
    const lastPrior = [...(period.priorRows ?? [])].reverse().find((row) => row.thruBalanceAfterRaw)?.thruBalanceAfterRaw;
    const opening = lastPrior ?? thruStartRaw ?? '';
    const closing = thruRows.at(-1)?.thruBalanceAfterRaw ?? opening;
    totals.push(total(NATIVE_SYMBOL, NATIVE_SYMBOL, NATIVE_DECIMALS, 'derived', opening, inRaw, outRaw, fees, closing));
  }
  return totals;
}

function total(
  mint: string, symbol: string, places: number | undefined, source: TokenTotal['balanceSource'],
  opening: string, inRaw: bigint, outRaw: bigint, fees: bigint | undefined, closing: string,
): TokenTotal {
  const net = inRaw - outRaw;
  const known = /^-?\d+$/.test(opening) && /^-?\d+$/.test(closing);
  const shown = (raw: string) => (/^-?\d+$/.test(raw) ? fmt(BigInt(raw), places) : '');
  return {
    tokenMint: mint,
    tokenSymbol: symbol,
    decimals: places,
    balanceSource: source,
    openingBalanceRaw: opening,
    openingBalance: shown(opening),
    inRaw: inRaw.toString(),
    outRaw: outRaw.toString(),
    netRaw: net.toString(),
    in: places === undefined ? '' : fmt(inRaw, places),
    out: places === undefined ? '' : fmt(outRaw, places),
    net: places === undefined ? '' : fmt(net, places),
    ...(fees === undefined ? {} : { feesRaw: fees.toString(), fees: fmt(fees, places) }),
    closingBalanceRaw: closing,
    closingBalance: shown(closing),
    reconciles: known ? BigInt(opening) + net - (fees ?? 0n) === BigInt(closing) : null,
  };
}

/** Most mints a single export will look up over RPC, to stay gentle on the public node. */
export const MAX_MINT_LOOKUPS = 50;

/** Every mint the decoded history mentions: token accounts' mints and events' mint fields. */
export function referencedMints(context: TokenContext, events: DecodedEvent[]): string[] {
  const mints = new Set<string>([...context.accountMint.values(), ...context.mints.keys()]);
  for (const event of events) {
    const mint = event.fields?.mint;
    if (event.decoded && typeof mint === 'string' && mint.startsWith('ta')) mints.add(mint);
  }
  mints.delete(NATIVE_SYMBOL);
  return [...mints];
}

/**
 * Fill in each mint's ticker and decimals, best source first: its creation
 * event in the history, then its mint account on chain, then the built-in
 * table. Updates `context.mints` and reports where each came from.
 */
export async function describeMints(
  context: TokenContext, events: DecodedEvent[], network: string,
  options: Pick<ExportOptions, 'mintLookup' | 'rpcUrl' | 'fetchImpl' | 'timeoutMs' | 'apiKey'> & { getRawAccount?: LedgerSource['getRawAccount'] } = {},
): Promise<MintDetail[]> {
  const mints = referencedMints(context, events);
  const source = new Map<string, MintDetail['source']>();
  const complete = (mint: string) => {
    const info = context.mints.get(mint);
    return info?.decimals !== undefined && info.ticker !== undefined;
  };
  for (const mint of mints) if (complete(mint)) source.set(mint, 'history');

  const rpcUrl = options.rpcUrl ?? RPC_URLS[network];
  const missing = mints.filter((mint) => !complete(mint)).slice(0, MAX_MINT_LOOKUPS);
  if (options.mintLookup !== false && rpcUrl && missing.length > 0) {
    const onChain = await fetchMints(missing, { rpcUrl, fetchImpl: options.fetchImpl, timeoutMs: options.timeoutMs, apiKey: options.apiKey, getRawAccount: options.getRawAccount });
    for (const [mint, info] of onChain) {
      const learned = context.mints.get(mint);
      context.mints.set(mint, { decimals: learned?.decimals ?? info.decimals, ticker: learned?.ticker ?? (info.ticker || undefined) });
      source.set(mint, 'chain');
    }
  }

  for (const mint of mints) {
    if (complete(mint) || !KNOWN_MINTS[network]?.[mint]) continue;
    applyKnownMints(context, network, [mint]);
    source.set(mint, 'table');
  }

  return mints.map((mint) => {
    const info = context.mints.get(mint);
    return { tokenMint: mint, tokenSymbol: info?.ticker ?? '', decimals: info?.decimals, source: source.get(mint) ?? 'unknown' };
  });
}

/** Most counterparty token accounts a single export will look up over RPC. */
export const MAX_OWNER_LOOKUPS = 50;

/** THRU sent from a Thru Wallet, as a native transfer. */
function walletThruTransfer(detail: TransactionDetail): NativeTransfer | undefined {
  const sent = decodeWalletThruTransfer(detail);
  return sent ? { kind: 'thru_transfer', ...sent } : undefined;
}

/**
 * A wallet send that failed has no events, so nothing moved; its instruction
 * still says what was attempted. Describe that attempt from the exported
 * account's side, without a balance, so the row shows what failed.
 */
function attemptedMovement(detail: TransactionDetail, context: TokenContext): Movement | undefined {
  const intent = walletTokenIntent(detail, TOKEN_PROGRAMS);
  for (const { source, dest, amountRaw } of intent.transfers) {
    const out = context.owned.has(source);
    const into = context.owned.has(dest);
    if (!out && !into) continue;
    const mint = context.accountMint.get(source) ?? context.accountMint.get(dest) ?? '';
    const info = context.mints.get(mint);
    return {
      action: 'transfer',
      tokenMint: mint,
      tokenSymbol: info?.ticker ?? '',
      amountRaw,
      amount: formatUnits(amountRaw, info?.decimals),
      direction: out && into ? 'self' : out ? 'out' : 'in',
      counterparty: out && !into ? dest : into && !out ? source : '',
      tokenBalanceAfterRaw: '',
      tokenBalanceAfter: '',
    };
  }
  return undefined;
}

/** Learn token accounts' mints and owners from what wallet transactions set out to create. */
function learnFromWalletIntents(details: TransactionDetail[], context: TokenContext): void {
  const owners = context.accountOwner ?? (context.accountOwner = new Map());
  for (const detail of details) {
    for (const created of walletTokenIntent(detail, TOKEN_PROGRAMS).created) {
      if (!context.accountMint.has(created.account)) context.accountMint.set(created.account, created.mint);
      if (!owners.has(created.account)) owners.set(created.account, created.owner);
    }
  }
}

/**
 * Fill counterpartyOwner on token rows: from the history where it shows who
 * owns the other token account, otherwise by reading that account over RPC.
 */
async function fillCounterpartyOwners(
  rows: LedgerRow[], context: TokenContext, getRawAccount: LedgerSource['getRawAccount'], lookup: boolean,
): Promise<void> {
  const owners = context.accountOwner ?? new Map<string, string>();
  const tokenRows = rows.filter((row) => row.counterparty && row.tokenMint !== NATIVE_SYMBOL);
  const missing = [...new Set(tokenRows.map((row) => row.counterparty))].filter((account) => !owners.has(account));
  if (lookup && getRawAccount) {
    for (const account of missing.slice(0, MAX_OWNER_LOOKUPS)) {
      const raw = await getRawAccount(account).catch(() => undefined);
      const parsed = raw && TOKEN_PROGRAMS.has(raw.owner) ? parseTokenAccount(raw.data) : undefined;
      if (parsed) owners.set(account, encodeAddress(parsed.owner));
    }
  }
  for (const row of tokenRows) row.counterpartyOwner = owners.get(row.counterparty) ?? '';
}

/** Fetch an account's history and return rows ready for CSV or JSON. */
export async function exportAccount(address: string, options: ExportOptions = {}): Promise<ExportResult> {
  const client: LedgerSource = options.client
    ?? (options.source === 'explorer' ? new ThruExplorerClient(options) : new ThruRpcClient(options));
  const account = await client.getAccount(address).catch(() => undefined);
  const decode = options.decode !== false;
  const details: TransactionDetail[] = [];
  const seen = new Set<string>();
  const abis = new Map<string, ProgramAbi | undefined>();
  const decodedByTx = new Map<string, DecodedEvent[]>();
  let historyComplete = true;

  /** Add one account's history, skipping transactions already fetched through another account. */
  const addHistory = async (target: string): Promise<void> => {
    const summaries = await client.listAllTransactions(target, options.limit);
    if (options.limit !== undefined && summaries.length >= options.limit) historyComplete = false;
    const fresh = summaries.map((tx) => tx.signature).filter((signature) => !seen.has(signature));
    fresh.forEach((signature) => seen.add(signature));
    const fetched = await client.getTransactions(fresh);
    details.push(...fetched);
    if (!decode) return;
    for (const [program, abi] of await loadAbis(client, fetched, abis)) abis.set(program, abi);
    for (const detail of fetched) decodedByTx.set(detail.signature, decodeEvents(detail, (program) => abis.get(program)));
  };

  // Ownership and token metadata come from the whole fetched history, before date filters.
  const learnContext = () => buildTokenContext(address, [...decodedByTx.values()].flat(), options.tokenAccounts);

  await addHistory(address);
  let context = learnContext();

  // Tokens received into a token account never touch the wallet address, so
  // they only show up in that token account's own history. Pull it in.
  const followed: string[] = [];
  if (decode && options.followTokenAccounts !== false) {
    for (const tokenAccount of context.owned) {
      if (tokenAccount === address) continue;
      await addHistory(tokenAccount);
      followed.push(tokenAccount);
    }
    if (followed.length > 0) context = learnContext();
  }

  const mintDetails = decode
    ? await describeMints(context, [...decodedByTx.values()].flat(), client.network, {
        ...options, getRawAccount: client.getRawAccount ? (address: string) => client.getRawAccount!(address) : undefined,
      })
    : [];

  if (decode) learnFromWalletIntents(details, context);
  const markets = collectMarkets([...decodedByTx.values()].flat());
  const entries = details.map((detail) => {
    if (!decode) return { row: toLedgerRow(detail, address, undefined, client.network), transfer: undefined, trades: [] as TradeRow[] };
    const events = decodedByTx.get(detail.signature) ?? [];
    // A failed transaction moves nothing, so only successful ones count as native movements.
    const transfer = isSuccess(detail) ? decodeNativeTransfer(detail) ?? walletThruTransfer(detail) : undefined;
    let tokenMovement = primaryMovement(events, context);
    if (!isSuccess(detail) && tokenMovement.direction === '') tokenMovement = attemptedMovement(detail, context) ?? tokenMovement;
    const native = transfer ? describeNativeTransfer(transfer, address) : undefined;
    let movement = native && (native.direction !== '' || tokenMovement.action === '') ? native : tokenMovement;
    const row = toLedgerRow(detail, address, { events, movement }, client.network);
    const trades = tradeRowsFor(events, address, {
      timestampUtc: row.timestampUtc, date: row.date, signature: row.signature, explorerUrl: row.explorerUrl,
    }, markets);
    // A Perp trade with no token or THRU movement of its own is labelled by what the address did.
    if (trades.length > 0 && movement.direction === '') {
      movement = { ...movement, action: `perp_${trades[0]!.kind}` };
      row.action = movement.action;
    }
    // Creating an account moves nothing, but it is the first line of the account's history.
    if (movement.direction === '' && row.action === '' && isSuccess(detail) && isAccountCreation(detail, address)) {
      row.action = 'account_create';
    }
    return { row, transfer, trades };
  });
  entries.sort((a, b) => byTime(a.row, b.row));
  if (decode) {
    const getRawAccount = client.getRawAccount ? (account: string) => client.getRawAccount!(account) : undefined;
    await fillCounterpartyOwners(entries.map((entry) => entry.row), context, getRawAccount, options.ownerLookup !== false);
  }

  const allRows = entries.map((entry) => entry.row);
  let thruStartRaw: string | undefined;
  let thruCheck: ThruCheck | undefined;
  if (decode && account?.data?.balanceRaw && /^\d+$/.test(account.data.balanceRaw)) {
    const start = deriveThruBalances(allRows, entries.map((entry) => entry.transfer), address, account.data.balanceRaw);
    thruStartRaw = start.toString();
    thruCheck = { historyComplete, derivedStartingBalanceRaw: thruStartRaw, ok: historyComplete ? start === 0n : null };
  }

  let rows = allRows.filter((row) => inPeriod(row, options.from, options.to));
  if (options.successOnly) rows = rows.filter((row) => row.succeeded);
  const priorRows = options.from ? allRows.filter((row) => row.date !== '' && row.date < options.from!) : [];

  const kept = new Set(rows.map((row) => row.signature));
  const trades = entries.filter((entry) => kept.has(entry.row.signature)).flatMap((entry) => entry.trades);

  const decimals = new Map([...context.mints].map(([mint, info]) => [mint, info.decimals]));
  const totalFeesRaw = totalFeesPaidRaw(rows, address);
  return {
    account: address,
    network: client.network,
    balance: account?.data?.balance,
    balanceRaw: account?.data?.balanceRaw,
    period: { from: options.from, to: options.to },
    historyComplete,
    tokenAccountsFollowed: followed,
    mintDetails,
    rows,
    totalFeesRaw,
    totalFeesThru: formatThru(totalFeesRaw),
    tokenTotals: summarizeTokens(rows, { address, priorRows, historyComplete, decimals, thruStartRaw }),
    trades,
    tradeTotals: summarizeTrades(trades),
    ...(thruCheck ? { thruCheck } : {}),
    generatedAt: new Date().toISOString(),
  };
}
