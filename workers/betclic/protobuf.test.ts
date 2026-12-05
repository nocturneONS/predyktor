import { describe, expect, it } from "vitest";
import {
  assertGrpcStatus, decodeProtobuf, encodeFieldString, encodeFieldVarint, encodeVarint,
  grpcFrame, parseGrpcFrames, tryDecodeString,
} from "./protobuf";

describe("Betclic protobuf primitives", () => {
  it("encodes and decodes string and varint fields", () => {
    const payload = new Uint8Array([
      ...encodeFieldString(1, "tennis"),
      ...encodeFieldVarint(4, 40),
    ]);
    const fields = decodeProtobuf(payload);
    expect(tryDecodeString(fields.get(1)?.[0])).toBe("tennis");
    expect(fields.get(4)?.[0]).toBe(40);
  });

  it("frames and parses gRPC-Web messages", () => {
    const payload = encodeFieldString(1, "ok");
    const frames = parseGrpcFrames(grpcFrame(payload));
    expect(frames).toHaveLength(1);
    expect(frames[0].flags).toBe(0);
    expect(tryDecodeString(decodeProtobuf(frames[0].data).get(1)?.[0])).toBe("ok");
  });

  it("decodes legacy protobuf groups as nested messages", () => {
    const inner = encodeFieldString(2, "group payload");
    const payload = new Uint8Array([
      ...encodeVarint((7 << 3) | 3),
      ...inner,
      ...encodeVarint((7 << 3) | 4),
    ]);
    const group = decodeProtobuf(payload).get(7)?.[0];
    expect(group).toBeInstanceOf(Uint8Array);
    const nested = decodeProtobuf(group as Uint8Array);
    expect(tryDecodeString(nested.get(2)?.[0])).toBe("group payload");
  });

  it("decodes nested protobuf groups", () => {
    const innerGroup = new Uint8Array([
      ...encodeVarint((4 << 3) | 3),
      ...encodeFieldString(2, "nested group"),
      ...encodeVarint((4 << 3) | 4),
    ]);
    const payload = new Uint8Array([
      ...encodeVarint((7 << 3) | 3),
      ...innerGroup,
      ...encodeVarint((7 << 3) | 4),
    ]);
    const outer = decodeProtobuf(payload).get(7)?.[0] as Uint8Array;
    const inner = decodeProtobuf(outer).get(4)?.[0] as Uint8Array;
    expect(tryDecodeString(decodeProtobuf(inner).get(2)?.[0])).toBe("nested group");
  });

  it("rejects truncated gRPC-Web frames", () => {
    expect(() => parseGrpcFrames(Uint8Array.from([0, 0, 0, 0, 4, 1]))).toThrow(/Truncated/);
  });

  it("rejects malformed protobuf varints", () => {
    expect(() => decodeProtobuf(Uint8Array.from([0x0a, 0x80]))).toThrow(/varint/);
  });

  it("checks a non-zero gRPC status trailer", () => {
    const trailer = new TextEncoder().encode("grpc-status: 7\r\ngrpc-message: unavailable");
    const frame = new Uint8Array([0x80, 0, 0, 0, trailer.length, ...trailer]);
    expect(() => assertGrpcStatus(parseGrpcFrames(frame))).toThrow(/status 7/);
  });
});
