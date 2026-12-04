import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { encodeAddress, hexToBytes } from '../src/address.js';
import { exportAccount, summarizeTokens, type LedgerSource } from '../src/export.js';
import { toCsv } from '../src/csv.js';
import { TOKEN_PROGRAMS } from '../src/rpc.js';
import type { TransactionDetail } from '../src/types.js';
import {
  decodeWalletThruTransfer, MULTICALL_PROGRAM, parseTokenAccount, WALLET_PROGRAM, walletCalls, walletTokenIntent,
} from '../src/wallet.js';
import {
  FAILED_SEND, FAUCET_VAULT, INIT_WALLET_1_USD, UUSD_MINT, VAULT_USD, WALLET_1, WALLET_1_USD, WALLET_1_USD_DATA,
  WALLET_2, WALLET_2_USD, WALLET_2_USD_DATA, WALLET_SEND,
} from './wallet-fixtures.js';

const TOKEN_PROGRAM = 'taTOKEN7TE2HRGzqz7EjLibc6ieCwuXys5Bhb2-Sq8ZZ_1';
const TOKEN_ABI = readFileSync(new URL('./fixtures/token-program.abi.yaml', import.meta.url), 'utf8');

/** A wallet transaction with a hand-built instruction and the given accounts after fee payer and program. */
function walletTx(instruction: Uint8Array, readWrite: string[], readOnly: string[] = []): TransactionDetail {
  return {
    signature: 'ts' + 'A'.repeat(88),
    feePayer: 'taJJI3sQ2ShA9yq31dTSoaZri-_aWgTXuonCKyqLokVhFD',
    program: WALLET_PROGRAM,
    accounts: { readWriteAccounts: readWrite, readOnlyAccounts: readOnly },
    instructions: { instruction: Buffer.from(instruction).toString('hex'), programAddress: WALLET_PROGRAM },
  } as TransactionDetail;
}

const u16 = (value: number) => [value & 0xff, value >> 8];
const u64 = (value: bigint) => [...Array(8)].map((_, i) => Number((value >> BigInt(8 * i)) & 0xffn));

describe('Thru Wallet instructions', () => {
  it('reads the calls inside a validate instruction through Multicall', () => {
    const calls = walletCalls(FAILED_SEND);
    expect(calls.map((call) => call.program)).toEqual([TOKEN_PROGRAM, TOKEN_PROGRAM]);
    expect(calls.map((call) => call.data[0])).toEqual([1, 2]); // initialize_account, then transfer
  });

  it('skips the passkey signature and WebAuthn data to reach a direct call', () => {
    const calls = walletCalls(WALLET_SEND);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.program).toBe(TOKEN_PROGRAM);
    expect(calls[0]!.data).toHaveLength(13);
  });

  it('says what a failed send attempted: a new account for the vault, then 1,000 UUSD', () => {
    expect(walletTokenIntent(FAILED_SEND, TOKEN_PROGRAMS)).toEqual({
      created: [{ account: VAULT_USD, mint: UUSD_MINT, owner: FAUCET_VAULT }],
      transfers: [{ source: WALLET_1_USD, dest: VAULT_USD, amountRaw: '1000000000' }],
    });
  });

  it('reads a direct token transfer between the two wallets', () => {
    expect(walletTokenIntent(WALLET_SEND, TOKEN_PROGRAMS)).toEqual({
      created: [],
      transfers: [{ source: WALLET_2_USD, dest: WALLET_1_USD, amountRaw: '1000000' }],
    });
  });

  it('ignores anything that is not a Wallet program transaction, or is cut short', () => {
    expect(walletCalls(INIT_WALLET_1_USD)).toEqual([]);
    const hex = FAILED_SEND.instructions!.instruction!;
    const cut = { ...FAILED_SEND, instructions: { ...FAILED_SEND.instructions, instruction: hex.slice(0, 200) } };
    expect(walletCalls(cut)).toEqual([]);
  });

  it('decodes THRU sent by the wallet’s own transfer instruction', () => {
    // TransferArgs: tag 2, wallet index 2, destination index 3, 1.5 THRU.
    const direct = walletTx(new Uint8Array([2, ...u16(2), ...u16(3), ...u64(1_500_000_000n)]), [WALLET_1, WALLET_2]);
    expect(decodeWalletThruTransfer(direct)).toEqual({ from: WALLET_1, to: WALLET_2, amountRaw: '1500000000' });

    // The same, as the target of a validate instruction with no WebAuthn data.
    const inner = [2, ...u16(2), ...u16(3), ...u64(7n)];
    const validate = [1, ...u16(2), 0, ...Array(64).fill(0), ...u16(0), ...u16(0), ...u16(1), ...u64(BigInt(inner.length)), ...inner];
    expect(decodeWalletThruTransfer(walletTx(new Uint8Array(validate), [WALLET_1, WALLET_2]))).toEqual({
      from: WALLET_1, to: WALLET_2, amountRaw: '7',
    });
    expect(decodeWalletThruTransfer(WALLET_SEND)).toBeUndefined();
  });

  it('reads a token account’s mint and owner', () => {
    const parsed = parseTokenAccount(hexToBytes(WALLET_2_USD_DATA))!;
    expect(encodeAddress(parsed.mint)).toBe(UUSD_MINT);
    expect(encodeAddress(parsed.owner)).toBe(WALLET_2);
    expect(parsed.amountRaw).toBe('4999999000000');
    expect(parseTokenAccount(new Uint8Array(73))).toBeUndefined();
  });
});

/** A ledger source that serves the recorded transactions and token accounts. */
function recordedSource(history: Record<string, TransactionDetail[]>, lookups: string[] = []): LedgerSource {
  const all = new Map(Object.values(history).flat().map((tx) => [tx.signature, tx]));
  const raw: Record<string, string> = { [WALLET_1_USD]: WALLET_1_USD_DATA, [WALLET_2_USD]: WALLET_2_USD_DATA };
  return {
    network: 'betanet',
    getAccount: async () => ({ data: { balanceRaw: '0', balance: '0' } }) as never,
    getAbi: async (program: string) => (program === TOKEN_PROGRAM ? { data: { abi: TOKEN_ABI } } : undefined) as never,
    listAllTransactions: async (address: string) => (history[address] ?? []).map((tx) => ({ signature: tx.signature })) as never,
    getTransactions: async (signatures: string[]) => signatures.map((sig) => all.get(sig)!),
    getRawAccount: async (address: string) => {
      lookups.push(address);
      if (!raw[address]) throw new Error('not found');
      return { address, owner: TOKEN_PROGRAM, data: hexToBytes(raw[address]!) };
    },
  };
}

describe('exporting a Thru Wallet', () => {
  const history = {
    [WALLET_1]: [INIT_WALLET_1_USD, FAILED_SEND, WALLET_SEND],
    [WALLET_1_USD]: [INIT_WALLET_1_USD, FAILED_SEND, WALLET_SEND],
  };

  it('shows a failed send as the transfer it attempted, marked failed, with no balance', async () => {
    const result = await exportAccount(WALLET_1, { client: recordedSource(history), mintLookup: false });
    const failed = result.rows.find((row) => row.signature === FAILED_SEND.signature)!;
    expect(failed).toMatchObject({
      succeeded: false,
      execution: 'State Units Exhausted',
      action: 'transfer',
      tokenMint: UUSD_MINT,
      amountRaw: '1000000000',
      direction: 'out',
      counterparty: VAULT_USD,
      counterpartyOwner: FAUCET_VAULT,
      tokenBalanceAfterRaw: '',
    });
  });

  it('names the wallet on the other side of a token transfer', async () => {
    const lookups: string[] = [];
    const result = await exportAccount(WALLET_1, { client: recordedSource(history, lookups), mintLookup: false });
    const received = result.rows.find((row) => row.signature === WALLET_SEND.signature)!;
    expect(received).toMatchObject({
      succeeded: true,
      action: 'transfer',
      amountRaw: '1000000',
      direction: 'in',
      counterparty: WALLET_2_USD,
      counterpartyOwner: WALLET_2,
      tokenBalanceAfterRaw: '5010001000000',
    });
    // The vault's would-be account is known from the failed send; only wallet 2's is looked up.
    expect(lookups).toEqual([WALLET_2_USD]);
    expect(toCsv(result.rows)).toContain('counterparty,counterpartyOwner,tokenBalanceAfterRaw');
  });

  it('works from the sending side too', async () => {
    const sender = { [WALLET_2]: [WALLET_SEND], [WALLET_2_USD]: [WALLET_SEND] };
    const result = await exportAccount(WALLET_2, {
      client: recordedSource(sender), mintLookup: false, tokenAccounts: [WALLET_2_USD],
    });
    expect(result.rows[0]).toMatchObject({ direction: 'out', counterparty: WALLET_1_USD, counterpartyOwner: WALLET_1 });
  });

  it('leaves counterpartyOwner empty when lookups are off', async () => {
    const lookups: string[] = [];
    const result = await exportAccount(WALLET_1, { client: recordedSource(history, lookups), mintLookup: false, ownerLookup: false });
    expect(lookups).toEqual([]);
    expect(result.rows.find((row) => row.signature === WALLET_SEND.signature)!.counterpartyOwner).toBe('');
  });

  it('keeps failed sends out of the token totals', async () => {
    const result = await exportAccount(WALLET_1, { client: recordedSource(history), mintLookup: false });
    const usd = result.tokenTotals.find((total) => total.tokenMint === UUSD_MINT)!;
    expect(usd).toMatchObject({ inRaw: '1000000', outRaw: '0' });
    expect(summarizeTokens(result.rows).find((total) => total.tokenMint === UUSD_MINT)!.outRaw).toBe('0');
  });

  it('does not treat Multicall itself as a token call', () => {
    expect(walletCalls(FAILED_SEND).some((call) => call.program === MULTICALL_PROGRAM)).toBe(false);
  });
});
