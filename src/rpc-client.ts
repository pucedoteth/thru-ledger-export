/**
 * Reads an account's history straight from a Thru RPC node.
 *
 * Thru retired the explorer's JSON API (scan.thru.org/api) in October 2026;
 * the explorer itself now reads the RPC. This client does the same and hands
 * back the shapes the rest of the tool already understands (types.ts), so the
 * ledger, THRU check, token and Perp logic don't change.
 *
 * Calls used (thru.services.v1.QueryService, gRPC-Web, binary protobuf):
 *   GetAccount                  balance                          weight 2
 *   ListTransactionsForAccount  history, newest first, no events  weight 10
 *   BatchGetTransactions        full transactions with events    weight 10
 *   ListBlocks                  block times, many slots per call weight 10
 *   GetRawAccount               a program's ABI (ABI manager)    weight 2
 *
 * Weights and limits are from https://thru.org/docs/api-ref/rate-limits/:
 * 10 weighted requests per second per IP without an API key, 100 per
 * organization with one. A free key from dev.thru.org is sent as a bearer token.
 */
import { bytesToHex, decodeAddress, decodeSignature, encodeAddress, encodeSignature } from './address.js';
import { formatThru } from './normalize.js';
import { ThruExplorerError } from './client.js';
import {
  bytesField, concat, decodeMessage, int32Field, lengthDelimited, messageField, repeatedMessages,
  stringField, stringFieldBytes, uintField, varintField, type ProtoMessage,
} from './proto.js';
import { decodeRawAccount, grpcWebFrame, RPC_URLS, type RawAccount } from './rpc.js';
import type {
  AbiResponse, AccountResponse, TransactionDetail, TransactionEvent, TransactionSummary,
} from './types.js';

/** Thru retired Alphanet in November 2026; Betanet is the public network. */
export const DEFAULT_RPC_NETWORK = 'betanet';

/** The ABI manager program, which stores every program's ABI on chain (Thru v0.5). */
export const ABI_MANAGER_PROGRAMS = [
  'taABIIUrvJgJ-TotN7GtwSJVlAQH6YlM3Gs0zwULqn8Hrf',
  'taABII8WXcPaPIt47cXjOBbyoBUGBDXznAMHorVMeok3mw',
];

const SERVICE = '/thru.services.v1.QueryService/';
const LIST_PAGE_SIZE = 100;
const BATCH_SIZE = 50;
/** Slots per ListBlocks call: each adds ~33 characters to a CEL filter capped at 4096. */
const BLOCKS_PER_CALL = 100;
const TRANSACTION_VIEW_FULL = 4;
const BLOCK_VIEW_HEADER_ONLY = 1;
const ACCOUNT_VIEW_META_ONLY = 2;

const WEIGHTS: Record<string, number> = {
  GetAccount: 2, GetRawAccount: 2, ListTransactionsForAccount: 10, BatchGetTransactions: 10, ListBlocks: 10,
};

/** gRPC status codes, mapped to the HTTP-like status the rest of the tool checks. */
const GRPC_TO_HTTP: Record<string, number> = { '3': 400, '5': 404, '7': 403, '8': 429, '14': 503, '16': 401 };

/** Names for the VM results in thru.core.v1.TransactionVmError. */
const VM_ERRORS: Record<number, string> = {
  0: 'Success', [-255]: 'Invalid Format', [-254]: 'Invalid Version', [-253]: 'Invalid Flags',
  [-252]: 'Invalid Signature', [-251]: 'Duplicate Account', [-250]: 'Unsorted Accounts',
  [-247]: 'Account Count Limit Exceeded', [-511]: 'Nonce Too Low', [-510]: 'Nonce Too High',
  [-509]: 'Insufficient Fee Payer Balance', [-508]: 'Fee Payer Account Does Not Exist',
  [-507]: 'Not Live Yet', [-506]: 'Expired', [-767]: 'Vm Failed', [-766]: 'Invalid Program Account',
  [-765]: 'Vm Revert', [-764]: 'Compute Units Exhausted', [-763]: 'State Units Exhausted',
};

/** Bytes before the instruction data in a wire transaction (tn_txn.h). */
const WIRE_HEADER_SIZE = 112;

export interface RpcClientOptions {
  /** Network name: betanet (default) or alphanet. Picks the public RPC node. */
  network?: string;
  /** RPC node URL; overrides the one picked by network. */
  rpcUrl?: string;
  /** A Thru API key (thru_…) from dev.thru.org, for 10x the request rate. */
  apiKey?: string;
  /** Attempts per request, including the first. Default 5. */
  retries?: number;
  /** Per-request timeout in milliseconds. Default 30000. */
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  onProgress?: (info: { fetched: number; total?: number; phase: 'list' | 'detail' }) => void;
  /** Override the pacing, in weighted requests per second (tests use a large number). */
  weightPerSecond?: number;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Spends a weighted per-second budget, waiting when it runs out. The bucket
 * holds at least one second's worth, so a single call as heavy as the whole
 * per-second limit (a list costs 10 of the 10 allowed without a key) can run.
 */
class Pacer {
  private tokens: number;
  private last = Date.now();
  constructor(private readonly perSecond: number, private readonly capacity: number) { this.tokens = capacity; }
  async take(weight: number): Promise<void> {
    const need = Math.min(weight, this.capacity);
    for (;;) {
      const now = Date.now();
      this.tokens = Math.min(this.capacity, this.tokens + ((now - this.last) / 1000) * this.perSecond);
      this.last = now;
      if (this.tokens >= need) { this.tokens -= need; return; }
      await sleep(Math.ceil(((need - this.tokens) / this.perSecond) * 1000));
    }
  }
}

/** Reads every data frame of a gRPC-Web response and checks its status. */
function readFrames(body: Uint8Array, headers: Headers, method: string, url: string): Uint8Array {
  const status = headers.get('grpc-status');
  if (status && status !== '0') {
    throw rpcError(status, headers.get('grpc-message') ?? '', method, url);
  }
  let pos = 0;
  let data: Uint8Array | undefined;
  while (pos + 5 <= body.length) {
    const flag = body[pos]!;
    const length = new DataView(body.buffer, body.byteOffset + pos + 1, 4).getUint32(0);
    const payload = body.subarray(pos + 5, pos + 5 + length);
    if (payload.length !== length) throw new ThruExplorerError(`Truncated gRPC-Web frame from ${method}`, 502, url);
    if (flag & 0x80) {
      const trailer = new TextDecoder().decode(payload);
      const code = /grpc-status:\s*(\d+)/i.exec(trailer)?.[1];
      if (code !== undefined && code !== '0') {
        throw rpcError(code, /grpc-message:\s*([^\r\n]*)/i.exec(trailer)?.[1] ?? '', method, url);
      }
    } else if (data === undefined) {
      data = payload;
    }
    pos += 5 + length;
  }
  return data ?? new Uint8Array();
}

function rpcError(code: string, message: string, method: string, url: string): ThruExplorerError {
  let text = message;
  try { text = decodeURIComponent(message); } catch { /* keep as sent */ }
  return new ThruExplorerError(`${method}: ${text || `gRPC status ${code}`}`, GRPC_TO_HTTP[code] ?? 502, url);
}

const pubkey = (address: string) => lengthDelimited(1, decodeAddress(address));
const pubkeyOf = (message: ProtoMessage | undefined, field: number): string => {
  const bytes = message ? bytesField(messageField(message, field) ?? new Map(), 1) : undefined;
  return bytes && bytes.length === 32 ? encodeAddress(bytes) : '';
};
const signatureOf = (message: ProtoMessage, field: number): string => {
  const bytes = bytesField(messageField(message, field) ?? new Map(), 1);
  return bytes && bytes.length === 64 ? encodeSignature(bytes) : '';
};

/** The instruction data inside a transaction's body (the wire transaction, or the part after its header). */
function instructionOf(body: Uint8Array | undefined, header: ProtoMessage): Uint8Array | undefined {
  if (!body) return undefined;
  const rw = Number(uintField(header, 4));
  const ro = Number(uintField(header, 5));
  const size = Number(uintField(header, 6));
  const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
  const isWire = body.length >= WIRE_HEADER_SIZE
    && view.getUint16(2, true) === rw && view.getUint16(4, true) === ro && view.getUint16(6, true) === size;
  const start = (isWire ? WIRE_HEADER_SIZE : 0) + 32 * (rw + ro);
  return start + size <= body.length ? body.subarray(start, start + size) : undefined;
}

/** A protobuf thru.core.v1.Transaction in the shape the explorer used to serve. */
export function transactionDetailFromProto(tx: ProtoMessage, blockTimestampNs?: string): TransactionDetail {
  const header = messageField(tx, 2) ?? new Map();
  const result = messageField(tx, 4);
  const body = bytesField(tx, 3);
  const vmError = result ? int32Field(result, 5) : 0;
  const instruction = instructionOf(body, header);
  const program = pubkeyOf(header, 15);
  const events: TransactionEvent[] = result
    ? repeatedMessages(result, 12).map((event) => ({ programAddress: pubkeyOf(event, 4), payloadHex: bytesToHex(bytesField(event, 5) ?? new Uint8Array()) }))
    : [];
  const signature = signatureOf(tx, 1) || signatureOf(header, 1);
  return {
    slot: Number(uintField(tx, 5)),
    signature,
    // Listed transactions are in blocks; the explorer called this "Included".
    consensusStatus: { label: 'Included', kind: 'success' },
    executionError: result
      ? {
          vmErrorStatus: { label: VM_ERRORS[vmError] ?? `VM error ${vmError}`, kind: vmError === 0 ? 'success' : 'failed' },
          vmError,
          userErrorCode: uintField(result, 4).toString(),
        }
      : undefined,
    executionResultValue: result ? uintField(result, 6).toString() : undefined,
    fee: uintField(header, 11).toString(),
    computeUnits: { requested: uintField(header, 7).toString(), consumed: result ? uintField(result, 1).toString() : undefined },
    stateUnits: { requested: uintField(header, 8).toString(), consumed: result ? uintField(result, 3).toString() : undefined },
    memoryUnits: { requested: uintField(header, 9).toString(), consumed: result ? uintField(result, 2).toString() : undefined },
    blockTimestampNs,
    nonce: uintField(header, 12).toString(),
    flags: Number(uintField(header, 3)),
    feePayer: pubkeyOf(header, 14),
    program,
    transactionSize: body?.length,
    accounts: {
      readWriteAccounts: result ? repeatedMessages(result, 10).map((m) => encodeAddress(bytesField(m, 1)!)) : [],
      readOnlyAccounts: result ? repeatedMessages(result, 11).map((m) => encodeAddress(bytesField(m, 1)!)) : [],
    },
    events: { events, eventsCount: result ? Number(uintField(result, 8)) : 0, eventsSize: result ? Number(uintField(result, 9)) : 0 },
    instructions: instruction
      ? { instruction: bytesToHex(instruction), instructionDataSize: instruction.length, programAddress: program }
      : undefined,
  };
}

/** google.protobuf.Timestamp to nanoseconds since the epoch, as a decimal string. */
function timestampNs(timestamp: ProtoMessage | undefined): string | undefined {
  if (!timestamp) return undefined;
  return (uintField(timestamp, 1) * 1_000_000_000n + uintField(timestamp, 2)).toString();
}

async function sha256(...parts: Uint8Array[]): Promise<Uint8Array> {
  return new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', new Uint8Array(concat(...parts))));
}

/**
 * Where the ABI manager keeps a program's official ABI: the manager's derived
 * address for SHA256(kind 0 || program || 64 zero bytes || "_abi_account")
 * (abi-manager/derivation.ts in Thru's SDK).
 */
export async function abiAccountAddress(program: string, manager = ABI_MANAGER_PROGRAMS[0]!): Promise<string> {
  const body = new Uint8Array(96);
  body.set(decodeAddress(program));
  const seed = await sha256(Uint8Array.of(0), body, new TextEncoder().encode('_abi_account'));
  return encodeAddress((await sha256(decodeAddress(manager), Uint8Array.of(0), seed)).subarray(0, 32));
}

/** ABI content account: type 2, meta pubkey, u64 revision, u8 state, u32 content size, then the YAML. */
export function parseAbiAccount(data: Uint8Array): string | undefined {
  if (data.length < 46 || data[0] !== 2) return undefined;
  const size = new DataView(data.buffer, data.byteOffset, data.length).getUint32(42, true);
  if (46 + size > data.length) return undefined;
  return new TextDecoder().decode(data.subarray(46, 46 + size));
}

export class ThruRpcClient {
  readonly network: string;
  private readonly rpcUrl: string;
  private readonly apiKey?: string;
  private readonly retries: number;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly onProgress: RpcClientOptions['onProgress'];
  private readonly pacer: Pacer;
  /** Transactions seen while listing, by signature; filled in by getTransactions. */
  private readonly listed = new Map<string, ProtoMessage>();

  constructor(options: RpcClientOptions = {}) {
    this.network = options.network ?? DEFAULT_RPC_NETWORK;
    const url = options.rpcUrl ?? RPC_URLS[this.network];
    if (!url) throw new ThruExplorerError(`No RPC node known for network "${this.network}"; pass rpcUrl.`);
    this.rpcUrl = url.replace(/\/+$/, '');
    this.apiKey = options.apiKey || undefined;
    this.retries = Math.max(1, options.retries ?? 5);
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch?.bind(globalThis);
    this.onProgress = options.onProgress;
    // Thru allows 10 weighted requests a second per IP without a key, 100 per organization with one.
    // Refill a little under that; a rate-limit answer is retried after Thru's retry-after anyway.
    const limit = this.apiKey ? 100 : 10;
    const rate = options.weightPerSecond ?? limit * 0.7;
    this.pacer = new Pacer(rate, Math.max(limit, rate));
    if (typeof this.fetchImpl !== 'function') {
      throw new ThruExplorerError('No fetch implementation available (Node 20+ required).');
    }
  }

  private async call(method: string, message: Uint8Array): Promise<Uint8Array> {
    const url = this.rpcUrl + SERVICE + method;
    const headers: Record<string, string> = { 'content-type': 'application/grpc-web+proto', 'x-grpc-web': '1' };
    if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`;
    let lastError: unknown;
    for (let attempt = 1; attempt <= this.retries; attempt++) {
      await this.pacer.take(WEIGHTS[method] ?? 1);
      let retryAfterMs = 500 * 2 ** (attempt - 1);
      try {
        const response = await this.fetchImpl(url, {
          method: 'POST', headers, body: grpcWebFrame(message), signal: AbortSignal.timeout(this.timeoutMs),
        });
        const retryAfter = Number(response.headers.get('retry-after'));
        if (retryAfter > 0) retryAfterMs = Math.max(retryAfterMs, retryAfter * 1000);
        if (!response.ok) throw new ThruExplorerError(`${method}: HTTP ${response.status}`, response.status, url);
        return readFrames(new Uint8Array(await response.arrayBuffer()), response.headers, method, url);
      } catch (error) {
        lastError = error;
        const status = error instanceof ThruExplorerError ? error.status : undefined;
        const retryable = status === undefined || status === 429 || status >= 500;
        if (!retryable || attempt === this.retries) break;
        await sleep(retryAfterMs);
      }
    }
    if (lastError instanceof ThruExplorerError && lastError.status === 429 && !this.apiKey) {
      lastError.message += ' A free API key from https://dev.thru.org/keys raises the limit tenfold (--api-key).';
    }
    throw lastError;
  }

  /** Balance and owner, in the explorer's old shape. Throws with status 404 if the account doesn't exist. */
  async getAccount(address: string): Promise<AccountResponse> {
    const account = decodeMessage(await this.call('GetAccount', concat(lengthDelimited(1, pubkey(address)), varintField(2, ACCOUNT_VIEW_META_ONLY))));
    const meta = messageField(account, 2) ?? new Map();
    const balanceRaw = uintField(meta, 6).toString();
    return {
      data: {
        address,
        owner: pubkeyOf(meta, 5),
        balanceRaw,
        balance: `${formatThru(balanceRaw)} THRU`,
        slot: meta.has(8) ? uintField(meta, 8).toString() : undefined,
      },
    };
  }

  /** An account's owner and data, paced and retried like every other call. */
  async getRawAccount(address: string): Promise<RawAccount> {
    return decodeRawAccount(await this.call('GetRawAccount', lengthDelimited(1, pubkey(address))));
  }

  /** The program's ABI as YAML from the ABI manager, or undefined if it has none. */
  async getAbi(program: string): Promise<AbiResponse | undefined> {
    for (const manager of ABI_MANAGER_PROGRAMS) {
      try {
        const address = await abiAccountAddress(program, manager);
        const raw = await this.getRawAccount(address);
        if (raw.owner !== manager) continue;
        const abi = parseAbiAccount(raw.data);
        if (abi) return { data: { programAddress: program, abi } };
      } catch (error) {
        if (error instanceof ThruExplorerError && error.status === 404) continue;
        throw error;
      }
    }
    return undefined;
  }

  /** Walk every page of an account's transactions, newest first. */
  async listAllTransactions(address: string, limit?: number): Promise<TransactionSummary[]> {
    const collected: TransactionSummary[] = [];
    let pageToken = '';
    do {
      const page = concat(varintField(1, LIST_PAGE_SIZE), pageToken ? stringFieldBytes(2, pageToken) : new Uint8Array());
      let response: ProtoMessage;
      try {
        response = decodeMessage(await this.call('ListTransactionsForAccount', concat(lengthDelimited(1, pubkey(address)), lengthDelimited(2, page))));
      } catch (error) {
        if (error instanceof ThruExplorerError && error.status === 404) break; // No such account: no history.
        throw error;
      }
      const batch = repeatedMessages(response, 2);
      for (const tx of batch) {
        const signature = signatureOf(tx, 1) || signatureOf(messageField(tx, 2) ?? new Map(), 1);
        if (!signature) continue;
        this.listed.set(signature, tx);
        collected.push({ signature, slot: Number(uintField(tx, 5)) });
      }
      this.onProgress?.({ fetched: collected.length, phase: 'list' });
      pageToken = stringField(messageField(response, 1) ?? new Map(), 1);
      if (batch.length === 0) break;
      if (limit !== undefined && collected.length >= limit) break;
    } while (pageToken);
    return limit === undefined ? collected : collected.slice(0, limit);
  }

  /** Full details for these signatures, in the same order, with events and block times. */
  async getTransactions(signatures: string[]): Promise<TransactionDetail[]> {
    const full = new Map<string, ProtoMessage>();
    // A listed transaction lacks only its events; fetch the full view for those that have any.
    const needFull = signatures.filter((sig) => {
      const listed = this.listed.get(sig);
      if (!listed) return true;
      const count = uintField(messageField(listed, 4) ?? new Map(), 8);
      if (count === 0n) full.set(sig, listed);
      return count > 0n;
    });
    for (let i = 0; i < needFull.length; i += BATCH_SIZE) {
      const chunk = needFull.slice(i, i + BATCH_SIZE);
      const request = concat(
        ...chunk.map((sig) => lengthDelimited(1, lengthDelimited(1, decodeSignature(sig)))),
        varintField(4, TRANSACTION_VIEW_FULL),
      );
      const response = decodeMessage(await this.call('BatchGetTransactions', request));
      for (const entry of repeatedMessages(response, 1)) {
        const value = messageField(entry, 2);
        if (value) full.set(stringField(entry, 1), value);
      }
      this.onProgress?.({ fetched: full.size, total: signatures.length, phase: 'detail' });
    }

    const slots = [...new Set([...full.values()].map((tx) => uintField(tx, 5)))].filter((slot) => slot > 0n);
    const times = await this.blockTimes(slots);

    const details: TransactionDetail[] = [];
    for (const sig of signatures) {
      const tx = full.get(sig);
      if (!tx) continue;
      details.push(transactionDetailFromProto(tx, times.get(uintField(tx, 5))));
    }
    this.onProgress?.({ fetched: details.length, total: signatures.length, phase: 'detail' });
    return details;
  }

  /** Block times for these slots, many per ListBlocks call. */
  private async blockTimes(slots: bigint[]): Promise<Map<bigint, string>> {
    const times = new Map<bigint, string>();
    for (let i = 0; i < slots.length; i += BLOCKS_PER_CALL) {
      const chunk = slots.slice(i, i + BLOCKS_PER_CALL);
      const filter = chunk.map((slot) => `block.header.slot == ${slot}u`).join(' || ');
      const request = concat(
        lengthDelimited(1, stringFieldBytes(1, filter)),
        lengthDelimited(2, varintField(1, chunk.length)),
        varintField(3, BLOCK_VIEW_HEADER_ONLY),
      );
      const response = decodeMessage(await this.call('ListBlocks', request));
      for (const block of repeatedMessages(response, 1)) {
        const header = messageField(block, 1);
        if (!header) continue;
        const time = timestampNs(messageField(header, 13));
        if (time) times.set(uintField(header, 1), time);
      }
    }
    return times;
  }
}
