import { describe, expect, it } from "vitest";
import { collectPagedMatches, decompressGrpcFrames, discoverMatches, readGrpcResponse } from "./client";
import { decodeProtobuf, encodeFieldString, grpcFrame, tryDecodeString } from "./protobuf";

describe("Betclic streaming gRPC-Web reader", () => {
  it("decompresses gzip-compressed gRPC-Web data frames", async () => {
    const payload = encodeFieldString(1, "compressed snapshot");
    const input = new ArrayBuffer(payload.length);
    new Uint8Array(input).set(payload);
    const compressedStream = new Blob([input]).stream().pipeThrough(new CompressionStream("gzip"));
    const compressed = new Uint8Array(await new Response(compressedStream).arrayBuffer());

    const frames = await decompressGrpcFrames([{ flags: 0x01, data: compressed }], "gzip");
    expect(frames[0].flags).toBe(0);
    expect(tryDecodeString(decodeProtobuf(frames[0].data).get(1)?.[0])).toBe("compressed snapshot");
  });

  it("returns the initial data frame and cancels a long-lived notification stream", async () => {
    let cancelled = false;
    const frame = grpcFrame(encodeFieldString(1, "initial snapshot"));
    const response = new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(frame.slice(0, 3));
        controller.enqueue(frame.slice(3));
      },
      cancel() {
        cancelled = true;
      },
    }));

    const frames = await readGrpcResponse(response);
    expect(frames).toHaveLength(1);
    expect(tryDecodeString(decodeProtobuf(frames[0].data).get(1)?.[0])).toBe("initial snapshot");
    expect(cancelled).toBe(true);
  });
});

describe("Betclic discovery horizon", () => {
  it("rejects horizons above the seven-day maximum before making provider requests", async () => {
    const env = { EGRESS: { fetch: async () => { throw new Error("must not fetch"); } } };
    await expect(discoverMatches(env, 169)).rejects.toThrow("horizon_hours must be an integer from 1 to 168");
  });
});

describe("Betclic catalogue pagination", () => {
  it("uses overlapping 10-offset windows and stops when the final raw page is partial", async () => {
    const offsets: number[] = [];
    const result = await collectPagedMatches(async (offset) => {
      offsets.push(offset);
      const count = Math.max(0, Math.min(20, 230 - offset));
      return {
        matches: Array.from({ length: count }, (_, index) => ({ id: String(offset + index) })),
        rawCount: count,
        total: 230,
      };
    });
    expect(offsets).toEqual(Array.from({ length: 22 }, (_, index) => index * 10));
    expect(result.pages).toBe(22);
    expect(result.rawMatchCount).toBe(230);
    expect(result.lastPageRawCount).toBe(20);
    expect(result.matches).toHaveLength(230);
  });

  it("continues when a full raw page contains an unparseable match", async () => {
    const offsets: number[] = [];
    const result = await collectPagedMatches(async (offset) => {
      offsets.push(offset);
      if (offset === 0) return { matches: Array.from({ length: 19 }, (_, i) => ({ id: String(i) })), rawCount: 20, total: null };
      return { matches: [], rawCount: 0, total: null };
    });
    expect(offsets).toEqual([0, 10]);
    expect(result.pages).toBe(2);
    expect(result.lastPageRawCount).toBe(0);
    expect(result.matches).toHaveLength(19);
  });

  it("stops cleanly on an empty page without inventing matches", async () => {
    const result = await collectPagedMatches(async (offset) => ({
      matches: offset === 0 ? Array.from({ length: 20 }, (_, index) => ({ id: index === 0 ? "one" : String(index) })) : [],
      total: null,
    }));
    expect(result.pages).toBe(2);
    expect(result.matches).toHaveLength(20);
    expect(result.matches[0].id).toBe("one");
  });

  it("continues a capped catalogue from the next overlapping window", async () => {
    const fetchPage = async (offset: number) => ({
      matches: offset < 3 ? [{ id: String(offset) }] : [],
      rawCount: offset < 3 ? 1 : 0,
      total: 3,
    });
    const first = await collectPagedMatches(fetchPage, 1, 2, 0, true, 1);
    expect(first).toMatchObject({ rawMatchCount: 2, hasMore: true, nextOffset: 2 });
    const second = await collectPagedMatches(fetchPage, 1, 1, first.nextOffset, true, 1);
    expect(second).toMatchObject({ rawMatchCount: 1, hasMore: false, nextOffset: 3 });
    expect([...first.matches, ...second.matches].map((item) => item.id)).toEqual(["0", "1", "2"]);
  });

  it("fails closed when the safe page cap would return a partial source catalogue", async () => {
    await expect(collectPagedMatches(async (offset) => ({
      matches: [{ id: String(offset) }],
      rawCount: 1,
      total: 10,
    }), 1, 3)).rejects.toThrow(/refusing a partial catalogue/);
  });

  it("fails closed when the final capped page is full and source total is unavailable", async () => {
    await expect(collectPagedMatches(async (offset) => ({
      matches: Array.from({ length: 20 }, (_, index) => ({ id: String(offset + index) })),
      rawCount: 20,
      total: null,
    }), 20, 2)).rejects.toThrow(/refusing a partial catalogue/);
  });
});
