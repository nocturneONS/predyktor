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
  it("reads beyond the former ten-page limit and stops on a partial final page", async () => {
    const result = await collectPagedMatches(async (offset) => {
      const page = offset / 20;
      const count = page < 11 ? 20 : 10;
      return {
        matches: Array.from({ length: count }, (_, index) => ({ id: String(offset + index) })),
        total: 230,
      };
    });
    expect(result.pages).toBe(12);
    expect(result.rawMatchCount).toBe(230);
    expect(result.matches).toHaveLength(230);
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

  it("continues a large source catalogue in independent page windows", async () => {
    const fetchPage = async (offset: number) => ({
      matches: offset < 3 ? [{ id: String(offset) }] : [],
      total: 3,
    });
    const first = await collectPagedMatches(fetchPage, 1, 2, 0, true);
    expect(first).toMatchObject({ rawMatchCount: 2, hasMore: true, nextOffset: 2 });
    const second = await collectPagedMatches(fetchPage, 1, 1, first.nextOffset, true);
    expect(second).toMatchObject({ rawMatchCount: 1, hasMore: false, nextOffset: 3 });
    expect([...first.matches, ...second.matches].map((item) => item.id)).toEqual(["0", "1", "2"]);
  });

  it("fails closed when the safe page cap would return a partial source catalogue", async () => {
    await expect(collectPagedMatches(async (offset) => ({
      matches: [{ id: String(offset) }],
      total: 10,
    }), 1, 3)).rejects.toThrow(/refusing a partial catalogue/);
  });

  it("fails closed when the final capped page is full and source total is unavailable", async () => {
    await expect(collectPagedMatches(async (offset) => ({
      matches: Array.from({ length: 20 }, (_, index) => ({ id: String(offset + index) })),
      total: null,
    }), 20, 2)).rejects.toThrow(/refusing a partial catalogue/);
  });
});
