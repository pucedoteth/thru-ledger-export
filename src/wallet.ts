/**
 * Thru Wallet, the passkey wallet at wallet.tid.sh. Its accounts belong to the
 * Wallet program, which signs for them: a "validate" instruction checks the
 * passkey and then calls another program for the wallet, often Multicall, which
 * in turn calls the Token program. Layouts follow the Wallet and Multicall ABIs
 * published on chain through Thru's ABI manager.
 *
 * Successful token transfers already show up through the Token program's
 * events. These instructions matter for the rest: a failed send has no events,
 * so the instruction is the only record of what was attempted, and THRU sent
 * from a wallet moves no tokens at all.
 */
import { hexToBytes } from './address.js';
import { transactionAccounts } from './native.js';
import type { TransactionDetail } from './types.js';

export const WALLET_PROGRAM = 'taPASSIvjIgz2kZ1CIIhvbT00XV9Ve5kZ2I9uDLanzIgbA';
export const MULTICALL_PROGRAM = 'taMULTIsEUjoNbAJ13_s5LGWnqJg3-HjHZqeM_vukdrOm9';

/** PasskeyInstruction tags. */
const VALIDATE = 1;
const WALLET_TRANSFER = 2;
/** TokenInstruction tags. */
const TOKEN_INITIALIZE_ACCOUNT = 1;
const TOKEN_TRANSFER = 2;

/** One program call made for a wallet: the program and its instruction bytes. */
export interface WalletCall {
  program: string;
  data: Uint8Array;
}

/** What a wallet transaction asked the Token program to do. */
export interface WalletTokenIntent {
  transfers: { source: string; dest: string; amountRaw: string }[];
  /** Token accounts the transaction creates, with their mint and owner. */
  created: { account: string; mint: string; owner: string }[];
}

/** Native THRU sent by a wallet's own transfer instruction. */
export interface WalletThruTransfer {
  from: string;
  to: string;
  amountRaw: string;
}

class Cursor {
  private readonly view: DataView;
  constructor(readonly bytes: Uint8Array, public offset = 0) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  private need(size: number): void {
    if (this.offset + size > this.bytes.length) throw new RangeError('instruction ends early');
  }
  u8(): number { this.need(1); return this.view.getUint8(this.offset++); }
  u16(): number { this.need(2); const v = this.view.getUint16(this.offset, true); this.offset += 2; return v; }
  u64(): bigint { this.need(8); const v = this.view.getBigUint64(this.offset, true); this.offset += 8; return v; }
  skip(size: number): void { this.need(size); this.offset += size; }
  take(size: number): Uint8Array { this.need(size); const v = this.bytes.subarray(this.offset, this.offset + size); this.offset += size; return v; }
}

const instructionBytes = (detail: TransactionDetail): Uint8Array | undefined => {
  const hex = detail.instructions?.instruction;
  if (!hex) return undefined;
  try {
    return hexToBytes(hex);
  } catch {
    return undefined;
  }
};

const programOf = (detail: TransactionDetail) => detail.instructions?.programAddress ?? detail.program ?? '';

/** InstructionData: u16 program index, u64 data length, then the data. */
function readCall(cursor: Cursor, accounts: string[]): WalletCall | undefined {
  const program = accounts[cursor.u16()];
  const length = cursor.u64();
  if (length > BigInt(cursor.bytes.length)) throw new RangeError('instruction ends early');
  const data = cursor.take(Number(length));
  return program ? { program, data } : undefined;
}

/**
 * The calls a wallet transaction makes on the wallet's behalf: the target of a
 * validate instruction, or each call inside it when the target is Multicall.
 * Empty for anything that isn't a Wallet program transaction.
 */
export function walletCalls(detail: TransactionDetail): WalletCall[] {
  const bytes = instructionBytes(detail);
  if (!bytes || programOf(detail) !== WALLET_PROGRAM) return [];
  const accounts = transactionAccounts(detail);
  try {
    const cursor = new Cursor(bytes);
    if (cursor.u8() !== VALIDATE) return [];
    // ValidateArgs: wallet index, authority index, P-256 signature r and s,
    // WebAuthn authenticator data and client data, then the call itself.
    cursor.skip(2 + 1 + 32 + 32);
    const authenticatorLength = cursor.u16();
    const clientDataLength = cursor.u16();
    cursor.skip(authenticatorLength + clientDataLength);
    const target = readCall(cursor, accounts);
    if (!target) return [];
    if (target.program !== MULTICALL_PROGRAM) return [target];
    // MulticallArgs: u16 count, then that many calls.
    const inner = new Cursor(target.data);
    const count = inner.u16();
    const calls: WalletCall[] = [];
    for (let i = 0; i < count; i++) {
      const call = readCall(inner, accounts);
      if (call) calls.push(call);
    }
    return calls;
  } catch {
    return [];
  }
}

/** Token transfers and new token accounts a wallet transaction asked for, whether or not it succeeded. */
export function walletTokenIntent(detail: TransactionDetail, tokenPrograms: Set<string>): WalletTokenIntent {
  const intent: WalletTokenIntent = { transfers: [], created: [] };
  const accounts = transactionAccounts(detail);
  for (const call of walletCalls(detail)) {
    if (!tokenPrograms.has(call.program)) continue;
    try {
      const cursor = new Cursor(call.data);
      const tag = cursor.u8();
      if (tag === TOKEN_TRANSFER) {
        const source = accounts[cursor.u16()];
        const dest = accounts[cursor.u16()];
        const amount = cursor.u64();
        if (source && dest) intent.transfers.push({ source, dest, amountRaw: amount.toString() });
      } else if (tag === TOKEN_INITIALIZE_ACCOUNT) {
        const account = accounts[cursor.u16()];
        const mint = accounts[cursor.u16()];
        const owner = accounts[cursor.u16()];
        if (account && mint && owner) intent.created.push({ account, mint, owner });
      }
    } catch {
      // A call too short to read is ignored, like any other unknown call.
    }
  }
  return intent;
}

/**
 * THRU sent by a wallet: the Wallet program's own transfer instruction, sent
 * directly or as the target of a validate instruction.
 */
export function decodeWalletThruTransfer(detail: TransactionDetail): WalletThruTransfer | undefined {
  if (programOf(detail) !== WALLET_PROGRAM) return undefined;
  const bytes = instructionBytes(detail);
  if (!bytes) return undefined;
  const accounts = transactionAccounts(detail);
  const read = (data: Uint8Array): WalletThruTransfer | undefined => {
    try {
      // TransferArgs: u8 tag, u16 wallet index, u16 destination index, u64 amount.
      const cursor = new Cursor(data);
      if (cursor.u8() !== WALLET_TRANSFER) return undefined;
      const from = accounts[cursor.u16()];
      const to = accounts[cursor.u16()];
      const amount = cursor.u64();
      return from && to ? { from, to, amountRaw: amount.toString() } : undefined;
    } catch {
      return undefined;
    }
  };
  return read(bytes) ?? walletCalls(detail).filter((call) => call.program === WALLET_PROGRAM).map((call) => read(call.data)).find(Boolean);
}

/** TokenAccount: u8 type, 32-byte mint, 32-byte owner, u64 amount, u8 state. */
export const TOKEN_ACCOUNT_SIZE = 74;

/** The mint and owner of a token account, from its raw data. Undefined for anything else. */
export function parseTokenAccount(data: Uint8Array): { mint: Uint8Array; owner: Uint8Array; amountRaw: string } | undefined {
  if (data.length !== TOKEN_ACCOUNT_SIZE || data[0] !== 2) return undefined;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return { mint: data.slice(1, 33), owner: data.slice(33, 65), amountRaw: view.getBigUint64(65, true).toString() };
}
