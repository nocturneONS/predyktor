export type ProtoValue = number | bigint | Uint8Array;
export type ProtoFields = Map<number, ProtoValue[]>;

export function encodeVarint(input: number | bigint): Uint8Array {
  let value = typeof input === "bigint" ? input : BigInt(input);
  if (value < 0n) throw new Error("protobuf varint cannot be negative");
  const bytes: number[] = [];
  while (value > 0x7fn) {
    bytes.push(Number(value & 0x7fn) | 0x80);
    value >>= 7n;
  }
  bytes.push(Number(value));
  return Uint8Array.from(bytes);
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const size = parts.reduce((sum, part) => sum + part.length, 0);
  const output = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

export function encodeFieldVarint(field: number, value: number | bigint): Uint8Array {
  return concatBytes(encodeVarint(BigInt(field << 3)), encodeVarint(value));
}

export function encodeFieldString(field: number, value: string): Uint8Array {
  const bytes = new TextEncoder().encode(value);
  return concatBytes(encodeVarint(BigInt((field << 3) | 2)), encodeVarint(bytes.length), bytes);
}

export function grpcFrame(payload: Uint8Array): Uint8Array {
  const header = new Uint8Array(5);
  header[0] = 0;
  new DataView(header.buffer).setUint32(1, payload.length, false);
  return concatBytes(header, payload);
}

function decodeVarint(data: Uint8Array, start: number): { value: bigint; next: number } {
  let value = 0n;
  let shift = 0n;
  let offset = start;
  while (offset < data.length && shift <= 63n) {
    const byte = data[offset++];
    value |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value, next: offset };
    shift += 7n;
  }
  throw new Error("Malformed or truncated protobuf varint");
}

function readGroup(data: Uint8Array, start: number, expectedField: number): { bytes: Uint8Array; next: number } {
  let offset = start;
  while (offset < data.length) {
    const tagStart = offset;
    const tagOffset = offset;
    const tag = decodeVarint(data, offset);
    offset = tag.next;
    const fieldNumber = Number(tag.value >> 3n);
    const wireType = Number(tag.value & 7n);
    if (!fieldNumber) throw new Error("Invalid protobuf group field number 0");

    if (wireType === 4) {
      if (fieldNumber !== expectedField) {
        throw new Error("Mismatched protobuf end group: expected field " + expectedField + ", got " + fieldNumber);
      }
      return { bytes: data.slice(start, tagStart), next: offset };
    }

    if (wireType === 3) {
      const nested = readGroup(data, offset, fieldNumber);
      offset = nested.next;
    } else if (wireType === 0) {
      offset = decodeVarint(data, offset).next;
    } else if (wireType === 1) {
      offset += 8;
    } else if (wireType === 2) {
      const length = decodeVarint(data, offset);
      offset = length.next;
      if (length.value > BigInt(data.length - offset)) throw new Error("Truncated protobuf group field");
      offset += Number(length.value);
    } else if (wireType === 5) {
      offset += 4;
    } else {
      throw new Error("Unsupported protobuf wire type " + wireType + " inside group");
    }
    if (offset > data.length) throw new Error("Truncated protobuf group field");
  }
  throw new Error("Unterminated protobuf group for field " + expectedField);
}

export function decodeProtobuf(data: Uint8Array): ProtoFields {
  const fields: ProtoFields = new Map();
  let offset = 0;
  while (offset < data.length) {
    const tag = decodeVarint(data, offset);
    offset = tag.next;
    const fieldNumber = Number(tag.value >> 3n);
    const wireType = Number(tag.value & 7n);
    if (!fieldNumber) throw new Error("Invalid protobuf field number 0");
    let value: ProtoValue;
    if (wireType === 0) {
      const decoded = decodeVarint(data, offset);
      offset = decoded.next;
      value = decoded.value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(decoded.value) : decoded.value;
    } else if (wireType === 1) {
      if (offset + 8 > data.length) throw new Error("Truncated protobuf fixed64");
      value = data.slice(offset, offset + 8);
      offset += 8;
    } else if (wireType === 2) {
      const length = decodeVarint(data, offset);
      offset = length.next;
      if (length.value > BigInt(data.length - offset)) throw new Error("Truncated protobuf length-delimited field");
      const size = Number(length.value);
      value = data.slice(offset, offset + size);
      offset += size;
    } else if (wireType === 3) {
      const group = readGroup(data, offset, fieldNumber);
      value = group.bytes;
      offset = group.next;
    } else if (wireType === 4) {
      throw new Error("Unexpected protobuf end group for field " + fieldNumber);
    } else if (wireType === 5) {
      if (offset + 4 > data.length) throw new Error("Truncated protobuf fixed32");
      value = data.slice(offset, offset + 4);
      offset += 4;
    } else {
      throw new Error("Unsupported protobuf wire type " + wireType + " at offset " + tagOffset + " (field " + fieldNumber + ", tag 0x" + tag.value.toString(16) + ")");
    }
    const values = fields.get(fieldNumber) ?? [];
    values.push(value);
    fields.set(fieldNumber, values);
  }
  return fields;
}

export function tryDecodeString(value: ProtoValue | undefined): string | null {
  if (!(value instanceof Uint8Array)) return null;
  try {
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(value);
    if (!decoded || ![...decoded].every(char => char >= " " || char === "\n" || char === "\r" || char === "\t")) return null;
    return decoded;
  } catch {
    return null;
  }
}

export function decodeFixed64Double(value: ProtoValue | undefined): number | null {
  if (!(value instanceof Uint8Array) || value.length !== 8) return null;
  const number = new DataView(value.buffer, value.byteOffset, value.byteLength).getFloat64(0, true);
  return Number.isFinite(number) ? number : null;
}

export interface GrpcFrame {
  flags: number;
  data: Uint8Array;
}

export function parseGrpcFrames(raw: Uint8Array): GrpcFrame[] {
  const frames: GrpcFrame[] = [];
  let offset = 0;
  while (offset < raw.length) {
    if (offset + 5 > raw.length) throw new Error("Truncated gRPC-Web frame header");
    const flags = raw[offset];
    const length = new DataView(raw.buffer, raw.byteOffset + offset + 1, 4).getUint32(0, false);
    offset += 5;
    if (length > raw.length - offset) throw new Error("Truncated gRPC-Web frame payload");
    frames.push({ flags, data: raw.slice(offset, offset + length) });
    offset += length;
  }
  return frames;
}

export function assertGrpcStatus(frames: GrpcFrame[]): void {
  const trailer = [...frames].reverse().find(frame => (frame.flags & 0x80) !== 0);
  if (!trailer) return;
  const text = new TextDecoder().decode(trailer.data);
  const status = text.match(/(?:^|\r?\n)grpc-status:\s*(\d+)/i)?.[1];
  const message = text.match(/(?:^|\r?\n)grpc-message:\s*([^\r\n]+)/i)?.[1];
  if (status && status !== "0") throw new Error("Betclic gRPC status " + status + (message ? ": " + decodeURIComponent(message) : ""));
}
