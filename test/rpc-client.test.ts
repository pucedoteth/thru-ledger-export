import { describe, expect, it } from 'vitest';
import { decodeSignature, encodeSignature, hexToBytes } from '../src/address.js';
import { exportAccount } from '../src/export.js';
import { decodeNativeTransfer } from '../src/native.js';
import { decodeMessage, lengthDelimited, stringField, repeatedMessages, uintField, int32Field, varintField, concat } from '../src/proto.js';
import { readGrpcWebResponse } from '../src/rpc.js';
import { abiAccountAddress, parseAbiAccount, ThruRpcClient, transactionDetailFromProto } from '../src/rpc-client.js';
import { fakeRpc } from './rpc-fake.js';
import { LIST_PAGE_1 } from './rpc-recordings.js';

const WALLET = 'tavb8tQ1hVHwYr2kAtPQaP23kLKjCYoXlv4kH7QxLXe34f';
const FAUCET_VAULT = 'taTigKYAf5mNxUNUVXeXq1HQodKc07DBzF4Pl7tCi1iXxt';
const fast = { network: 'betanet', weightPerSecond: 1e6 };

/** The recorded faucet deposit, the newest transaction on the first page. */
const faucetDeposit = () => repeatedMessages(decodeMessage(readGrpcWebResponse(hexToBytes(LIST_PAGE_1))), 2)[0]!;

describe('Thru signatures', () => {
  it('encode as the explorer shows them, and decode back', () => {
    const bytes = hexToBytes('bb21faa5a4a668227c0897e6eb42904645efa920b78caa5d16d50056694293ff845ae53e3c081cf34c1036f10953dc2c3d86bb707d34768be37aae6c721e2d0b');
    const signature = encodeSignature(bytes);
    // As scan.thru.org lists it: tsuyH6paSmaC...ch4tCx0y
    expect(signature).toBe('tsuyH6paSmaCJ8CJfm60KQRkXvqSC3jKpdFtUAVmlCk_-EWuU-PAgc80wQNvEJU9wsPYa7cH00dovjeq5sch4tCx0y');
    expect(decodeSignature(signature)).toEqual(bytes);
    expect(() => decodeSignature(signature.slice(0, -1) + 'z')).toThrow(/checksum/);
  });
});

describe('protobuf', () => {
  it('reads repeated fields, negative enums and strings', () => {
    const message = concat(varintField(5, -765), lengthDelimited(2, new Uint8Array([1])), lengthDelimited(2, new Uint8Array([2])), lengthDelimited(1, new TextEncoder().encode('2722018:1472')));
    const decoded = decodeMessage(message);
    expect(int32Field(decoded, 5)).toBe(-765);
    expect(decoded.get(2)).toHaveLength(2);
    expect(stringField(decoded, 1)).toBe('2722018:1472');
    expect(uintField(decoded, 9)).toBe(0n);
  });
});

describe('a recorded transaction', () => {
  it('becomes the same detail the explorer used to serve', () => {
    const detail = transactionDetailFromProto(faucetDeposit(), '1796282915730618928');
    expect(detail).toMatchObject({
      slot: 2724658,
      program: 'taFCTxR0y2eabGGaEdtTwC9pHz7ZY4CYD7FOiBFUJeAW16',
      fee: '0',
      blockTimestampNs: '1796282915730618928',
      executionError: { vmErrorStatus: { kind: 'success' }, vmError: 0, userErrorCode: '0' },
      accounts: { readWriteAccounts: [FAUCET_VAULT, WALLET], readOnlyAccounts: [] },
      // Faucet withdraw: u32 1, faucet index 2, recipient index 3, u64 amount 10.
      instructions: { instruction: '01000000020003000a00000000000000', instructionDataSize: 16 },
      events: { events: [], eventsCount: 0 },
    });
    expect(decodeNativeTransfer(detail)).toEqual({ kind: 'faucet_withdraw', from: FAUCET_VAULT, to: WALLET, amountRaw: '10' });
  });

  it('marks a failed transaction as failed', () => {
    const tx = faucetDeposit();
    // Constructed: the same transaction with a VM revert in its execution result.
    // Protobuf keeps the last value of a repeated scalar field, so appending vm_error overrides it.
    const result = tx.get(4)![0] as Uint8Array;
    tx.set(4, [concat(result, varintField(5, -765))]);
    const detail = transactionDetailFromProto(tx);
    expect(detail.executionError).toMatchObject({ vmErrorStatus: { label: 'Vm Revert', kind: 'failed' }, vmError: -765 });
  });
});

describe('ABIs on chain', () => {
  it('derives the ABI accounts the ABI manager uses', async () => {
    // Both exist on Betanet (checked 2026-12-03); the Token ABI is package thru.program.token 0.2.0.
    expect(await abiAccountAddress('taTOKEN7TE2HRGzqz7EjLibc6ieCwuXys5Bhb2-Sq8ZZ_1')).toBe('taLirwJkRqX4QvY3OvpEOG2yVh6VE4JzMPZ-L6qZ_OE4tT');
    expect(await abiAccountAddress('taFCTxR0y2eabGGaEdtTwC9pHz7ZY4CYD7FOiBFUJeAW16')).toBe('tak4KRC6l9SbCjttoGgIyruT1XC_VfcEkTWRPqSz24zmUB');
  });

  it('reads the YAML out of an ABI content account', () => {
    const yaml = 'abi:\n  package: test\n';
    const data = new Uint8Array(46 + yaml.length + 3); // trailing bytes beyond content_sz are ignored
    data[0] = 2;
    new DataView(data.buffer).setUint32(42, yaml.length, true);
    data.set(new TextEncoder().encode(yaml), 46);
    expect(parseAbiAccount(data)).toBe(yaml);
    data[0] = 1; // an ABI metadata account, not content
    expect(parseAbiAccount(data)).toBeUndefined();
  });
});

describe('exporting through the RPC', () => {
  it('lists every page, fetches events and block times, and reconciles', async () => {
    const { impl, calls } = fakeRpc();
    const result = await exportAccount(WALLET, { ...fast, fetchImpl: impl });
    expect(result.rows.map((row) => [row.timestampUtc, row.program.slice(0, 8), row.action, row.amount])).toEqual([
      ['2026-12-03T07:18:48.624Z', 'taMULTIs', '', ''],
      ['2026-12-03T07:18:51.773Z', 'taTOKEN7', '', ''],
      ['2026-12-03T07:28:35.730Z', 'taFCTxR0', 'faucet_withdraw', '0.000000010'],
    ]);
    expect(result.rows[0]!.signature).toBe('tsmN4I0QRLa01_fJpGtoAvM3YE2YpEVFhJlA8Y3pk08R41PiiS1EEMdTr4Zgyt88TOndXBVgOilMY1EtwLpIr1DxzV');
    expect(result.rows.map((row) => row.eventsCount)).toEqual([2, 1, 0]);
    expect(result.balanceRaw).toBe('10');
    expect(result.thruCheck).toEqual({ historyComplete: true, derivedStartingBalanceRaw: '0', ok: true });
    // Events only for the two transactions that have them; one call for all block times.
    const methods = calls.map((call) => call.method);
    expect(methods.filter((m) => m === 'ListTransactionsForAccount')).toHaveLength(2);
    expect(methods.filter((m) => m === 'BatchGetTransactions')).toHaveLength(1);
    expect(methods.filter((m) => m === 'ListBlocks')).toHaveLength(1);
    const batch = decodeMessage(calls.find((call) => call.method === 'BatchGetTransactions')!.body.subarray(5));
    expect(batch.get(1)).toHaveLength(2);
    const blocks = new TextDecoder().decode(calls.find((call) => call.method === 'ListBlocks')!.body);
    expect(blocks).toContain('block.header.slot == 2724658u || block.header.slot == 2722018u || block.header.slot == 2721987u');
  });

  it('sends the API key as a bearer token, and only when given', async () => {
    const withKey = fakeRpc();
    await exportAccount(WALLET, { ...fast, fetchImpl: withKey.impl, apiKey: 'thru_test' });
    expect(withKey.calls.every((call) => call.headers.get('authorization') === 'Bearer thru_test')).toBe(true);
    const without = fakeRpc();
    await exportAccount(WALLET, { ...fast, fetchImpl: without.impl });
    expect(without.calls.some((call) => call.headers.has('authorization'))).toBe(false);
  });

  it('waits and retries when Thru says the rate limit was hit', async () => {
    const { impl } = fakeRpc();
    let denied = 0;
    const limited = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith('/GetAccount') && denied++ === 0) {
        return new Response(new Uint8Array(), { headers: { 'grpc-status': '8', 'grpc-message': 'rate limit exceeded', 'retry-after': '0' } });
      }
      return impl(input, init);
    }) as typeof fetch;
    const client = new ThruRpcClient({ ...fast, fetchImpl: limited });
    expect((await client.getAccount(WALLET)).data.balanceRaw).toBe('10');
    expect(denied).toBe(2);
  });

  it('names the API key when the limit is still hit after retrying', async () => {
    const limited = (async () => new Response(new Uint8Array(), {
      headers: { 'grpc-status': '8', 'grpc-message': 'rate limit for requests without an API key exceeded', 'retry-after': '0' },
    })) as unknown as typeof fetch;
    const client = new ThruRpcClient({ ...fast, fetchImpl: limited, retries: 2 });
    await expect(client.getAccount(WALLET)).rejects.toMatchObject({ status: 429, message: expect.stringContaining('dev.thru.org/keys') });
  });

  it('reports an unknown account as not found, with no history', async () => {
    const { impl } = fakeRpc({ GetAccount: undefined });
    const client = new ThruRpcClient({ ...fast, fetchImpl: impl });
    await expect(client.getAccount(WALLET)).rejects.toMatchObject({ status: 404 });
  });
});

describe('details and ABIs from the client', () => {
  it('returns each transaction with its events, oldest last as asked', async () => {
    const { impl } = fakeRpc();
    const client = new ThruRpcClient({ ...fast, fetchImpl: impl });
    const listed = await client.listAllTransactions(WALLET);
    expect(listed.map((tx) => tx.slot)).toEqual([2724658, 2722018, 2721987]);
    const details = await client.getTransactions(listed.map((tx) => tx.signature));
    expect(details.map((d) => d.events?.events?.length)).toEqual([0, 1, 2]);
    expect(details[1]!.events!.events![0]!.programAddress).toBe('taTOKEN7TE2HRGzqz7EjLibc6ieCwuXys5Bhb2-Sq8ZZ_1');
    expect(details[1]!.events!.events![0]!.payloadHex).toMatch(/^01cd4cfba4/);
  });

  /** A RawAccount response: address, raw_meta with the owner at bytes 16..48, and data. */
  const rawAccount = async (owner: string, data: Uint8Array) => {
    const { decodeAddress } = await import('../src/address.js');
    const { grpcWebFrame } = await import('../src/rpc.js');
    const meta = new Uint8Array(64);
    meta.set(decodeAddress(owner), 16);
    const address = await abiAccountAddress('taTOKEN7TE2HRGzqz7EjLibc6ieCwuXys5Bhb2-Sq8ZZ_1');
    const message = concat(lengthDelimited(1, lengthDelimited(1, decodeAddress(address))), lengthDelimited(2, meta), lengthDelimited(3, data));
    const frame = grpcWebFrame(message);
    return Array.from(frame, (b) => b.toString(16).padStart(2, '0')).join('');
  };
  const abiData = () => {
    const yaml = 'abi:\n  package: thru.program.token\n';
    const data = new Uint8Array(46 + yaml.length);
    data[0] = 2;
    new DataView(data.buffer).setUint32(42, yaml.length, true);
    data.set(new TextEncoder().encode(yaml), 46);
    return data;
  };

  it('reads a program ABI owned by the ABI manager', async () => {
    const { impl } = fakeRpc({ GetRawAccount: await rawAccount('taABIIUrvJgJ-TotN7GtwSJVlAQH6YlM3Gs0zwULqn8Hrf', abiData()) });
    const client = new ThruRpcClient({ ...fast, fetchImpl: impl });
    expect((await client.getAbi('taTOKEN7TE2HRGzqz7EjLibc6ieCwuXys5Bhb2-Sq8ZZ_1'))?.data.abi).toContain('thru.program.token');
  });

  it('ignores an account at that address that the ABI manager does not own', async () => {
    const { impl } = fakeRpc({ GetRawAccount: await rawAccount(WALLET, abiData()) });
    const client = new ThruRpcClient({ ...fast, fetchImpl: impl });
    expect(await client.getAbi('taTOKEN7TE2HRGzqz7EjLibc6ieCwuXys5Bhb2-Sq8ZZ_1')).toBeUndefined();
  });
});

describe('command line', () => {
  it('parses --api-key', async () => {
    const { parseArgs } = await import('../src/args.js');
    expect(parseArgs(['ta', '--api-key', 'thru_abc']).apiKey).toBe('thru_abc');
    expect(parseArgs(['ta']).apiKey).toBeUndefined();
  });
});

describe('pacing', () => {
  it('runs list calls under the default, keyless limit (a list weighs as much as the whole second)', async () => {
    const { impl, calls } = fakeRpc();
    const client = new ThruRpcClient({ network: 'betanet', fetchImpl: impl });
    const started = Date.now();
    expect(await client.listAllTransactions(WALLET)).toHaveLength(3);
    // Two list calls of weight 10 at 9 a second: the second waits about a second.
    expect(calls.filter((call) => call.method === 'ListTransactionsForAccount')).toHaveLength(2);
    expect(Date.now() - started).toBeGreaterThan(900);
    expect(Date.now() - started).toBeLessThan(2500);
  }, 10_000);
});

describe('Token Program v0.5 mints', () => {
  it('reads the 116-byte mint layout with its account-type byte', async () => {
    const { parseMintAccount, MINT_ACCOUNT_SIZE } = await import('../src/rpc.js');
    // Constructed from Betanet's UUSD mint (tac_rV85…, checked 2026-12-03): type 1, 6 decimals, 280 UUSD, ticker "UUSD".
    const data = new Uint8Array(MINT_ACCOUNT_SIZE + 1);
    data[0] = 1;
    data[1] = 6;
    new DataView(data.buffer).setBigUint64(2, 280_000_000n, true);
    data[107] = 4;
    data.set(new TextEncoder().encode('UUSD'), 108);
    expect(parseMintAccount(data)).toEqual({ decimals: 6, ticker: 'UUSD', supplyRaw: '280000000' });
    data[0] = 2; // some other account type
    expect(() => parseMintAccount(data)).toThrow(/Not a mint/);
  });
});
