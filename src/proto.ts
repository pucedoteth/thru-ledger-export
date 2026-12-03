/**
 * Just enough protobuf to read and write the handful of Thru RPC messages this
 * tool needs, without a dependency. Field numbers come from Thru's .proto
 * files (proto/thru in Unto-Labs/thru).
 */

/** One decoded field: varints as bigint, length-delimited fields as bytes. */
export type ProtoValue = bigint | Uint8Array;

/** A message's fields by number; repeated fields keep every value, in order. */
export type ProtoMessage = Map<number, ProtoValue[]>;

export function decodeMessage(bytes: Uint8Array): ProtoMessage {
  const fields: ProtoMessage = new Map();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 0;
  const readVarint = (): bigint => {
    let result = 0n;
    let shift = 0n;
    for (;;) {
      if (pos >= bytes.length) throw new Error('Truncated protobuf varint');
      const byte = bytes[pos++]!;
      result |= BigInt(byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) return result;
      shift += 7n;
      if (shift > 63n) throw new Error('Protobuf varint too long');
    }
  };
  const push = (field: number, value: ProtoValue) => {
    const list = fields.get(field);
    if (list) list.push(value);
    else fields.set(field, [value]);
  };
  while (pos < bytes.length) {
    const key = Number(readVarint());
    const field = key >>> 3;
    switch (key & 7) {
      case 0:
        push(field, readVarint());
        break;
      case 1:
        if (pos + 8 > bytes.length) throw new Error('Truncated protobuf fixed64');
        push(field, view.getBigUint64(pos, true));
        pos += 8;
        break;
      case 5:
        if (pos + 4 > bytes.length) throw new Error('Truncated protobuf fixed32');
        push(field, BigInt(view.getUint32(pos, true)));
        pos += 4;
        break;
      case 2: {
        const length = Number(readVarint());
        if (pos + length > bytes.length) throw new Error('Truncated protobuf field');
        push(field, bytes.subarray(pos, pos + length));
        pos += length;
        break;
      }
      default:
        throw new Error(`Unsupported protobuf wire type ${key & 7}`);
    }
  }
  return fields;
}

const EMPTY = new Uint8Array();

/** A length-delimited field (bytes, string or sub-message), or undefined. */
export function bytesField(message: ProtoMessage, field: number): Uint8Array | undefined {
  const value = message.get(field)?.at(-1);
  return value instanceof Uint8Array ? value : undefined;
}

export function messageField(message: ProtoMessage, field: number): ProtoMessage | undefined {
  const bytes = bytesField(message, field);
  return bytes === undefined ? undefined : decodeMessage(bytes);
}

export function repeatedMessages(message: ProtoMessage, field: number): ProtoMessage[] {
  return (message.get(field) ?? []).filter((v): v is Uint8Array => v instanceof Uint8Array).map(decodeMessage);
}

/** An unsigned integer field; proto3 leaves zero values out, so a missing field is 0. */
export function uintField(message: ProtoMessage, field: number): bigint {
  const value = message.get(field)?.at(-1);
  return typeof value === 'bigint' ? value : 0n;
}

/** An int32/enum field: negative values arrive as 64-bit two's complement varints. */
export function int32Field(message: ProtoMessage, field: number): number {
  return Number(BigInt.asIntN(32, uintField(message, field)));
}

export function stringField(message: ProtoMessage, field: number): string {
  return new TextDecoder().decode(bytesField(message, field) ?? EMPTY);
}

// ---- writing ------------------------------------------------------------------

function varint(value: bigint): number[] {
  const out: number[] = [];
  let v = BigInt.asUintN(64, value);
  while (v > 0x7fn) {
    out.push(Number(v & 0x7fn) | 0x80);
    v >>= 7n;
  }
  out.push(Number(v));
  return out;
}

export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** A length-delimited field: bytes, a string or a nested message. */
export function lengthDelimited(field: number, bytes: Uint8Array): Uint8Array {
  return concat(Uint8Array.from([...varint(BigInt((field << 3) | 2)), ...varint(BigInt(bytes.length))]), bytes);
}

export function varintField(field: number, value: bigint | number): Uint8Array {
  return Uint8Array.from([...varint(BigInt(field << 3)), ...varint(BigInt(value))]);
}

export function stringFieldBytes(field: number, value: string): Uint8Array {
  return lengthDelimited(field, new TextEncoder().encode(value));
}
