import { hexToBytes } from '../src/address.js';
import { ACCOUNT, BATCH_FULL, BLOCKS, LIST_PAGE_1, LIST_PAGE_2 } from './rpc-recordings.js';

/** A fake Thru RPC node that answers with the recorded responses, and records which methods were called. */
export function fakeRpc(overrides: Record<string, string | undefined> = {}) {
  const calls: { method: string; body: Uint8Array; headers: Headers }[] = [];
  const recorded: Record<string, string | undefined> = {
    GetAccount: ACCOUNT, BatchGetTransactions: BATCH_FULL, ListBlocks: BLOCKS, ...overrides,
  };
  const impl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const method = String(input).split('/').pop()!;
    const body = init?.body instanceof Uint8Array ? init.body : new Uint8Array();
    calls.push({ method, body, headers: new Headers(init?.headers) });
    let hex = recorded[method];
    if (method === 'ListTransactionsForAccount') {
      hex = new TextDecoder().decode(body).includes('2722018:1472') ? LIST_PAGE_2 : LIST_PAGE_1;
    }
    if (hex === undefined) {
      return new Response(new Uint8Array(), { headers: { 'grpc-status': '5', 'grpc-message': 'account not found' } });
    }
    return new Response(hexToBytes(hex), { headers: { 'content-type': 'application/grpc-web+proto' } });
  };
  return { impl: impl as unknown as typeof fetch, calls };
}
