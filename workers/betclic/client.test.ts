import { describe, expect, it } from "vitest";
import { decompressGrpcFrames, readGrpcResponse } from "./client";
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
