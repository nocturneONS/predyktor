import { expect, it } from "vitest";
import { collectFootball } from "./football";
const step = { do: async (_n: string, _o: unknown, f: () => unknown) => f() } as any;
const events = Array.from({ length: 12 }, (_, i) => ({ id: String(i) }));
it("czyta wszystkie paczki, a po odmowie serwisu przestaje pytać", async () => {
  let calls = 0; const http = (errors: string[]) => ({ read: async () => ({ events }), write: async (_u: string, _t: string, b: any) => { calls++; return { read: b.matches.length, prices: 7, changed: 0, incomplete: 0, errors }; } });
  expect(await collectFootball(step, "sts", "https://x.example", "t", http([]))).toMatchObject({ discovered: 12, read: 12, errors: [] }); expect(calls).toBe(3);
  calls = 0; const r = await collectFootball(step, "betfan", "https://x.example", "t", http(["7: BETFAN HTTP 429 stage"])); expect(calls).toBe(1); expect(r.errors[1]).toBe("przerwano po 5 z 12 meczów");
});
