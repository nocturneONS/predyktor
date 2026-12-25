import { beforeEach, describe, expect, it, vi } from "vitest";
import { Rpc, TRANSFER_TOPIC, findIncoming, httpSend, parseTransfer, type Send } from "./rpc";
import { BillingWatcher } from "./monitor";
import { CONFIRM_AFTER, COLD_EVERY, FINAL_AFTER, Scanner, TICK, type Store, type Transfer } from "./scanner";

const mocks = vi.hoisted(() => ({ rows: [] as any[] }));
vi.mock("@neondatabase/serverless", () => ({ neon: () => async (s: TemplateStringsArray) => s.join("").includes("billing.assets") && !s.join("").includes("billing.orders") ? [{ chain_id: 84532, contract: "0x" + "c".repeat(40) }] : mocks.rows }));

const { DatabaseSync } = (process as any).getBuiltinModule("node:sqlite");
const store = (): Store => {
  const db = new DatabaseSync(":memory:");
  return { exec: (sql, ...p) => { const s = db.prepare(sql); if (/^\s*SELECT/i.test(sql)) { const rows = s.all(...p); return { toArray: () => rows }; } s.run(...p); return { toArray: () => [] }; } };
};
const BASE = 84532, AMOY = 80002, T0 = 1_800_000_000;
const USDC = "0x" + "c".repeat(40), OTHER = "0x" + "d".repeat(40), A = "0x" + "a".repeat(40), B = "0x" + "b".repeat(40), PAYER = "0x" + "9".repeat(40);
const word = (v: string | bigint) => "0x" + (typeof v === "bigint" ? v.toString(16) : v.slice(2)).padStart(64, "0");

/** Sieć na niby: blok co 2 s, salda w każdym bloku, limit 10 bloków dla logów jak w darmowym Alchemy. */
class FakeChain {
  now = T0; down = false; stale = false; calls: string[] = []; txs: Array<{ tx: string; log: number; contract: string; from: string; to: string; amount: bigint; block: number }> = []; n = 0;
  constructor(public id: number) {}
  head() { return Math.floor(((this.stale ? T0 : this.now) - T0) / 2) + 1_000_000; }
  time(block: number) { return T0 + (block - 1_000_000) * 2; }
  pay(to: string, amount: number | bigint, o: Partial<{ contract: string; block: number; tx: string; log: number }> = {}) {
    const t = { tx: o.tx ?? "0x" + (++this.n).toString(16).padStart(64, String(this.id % 10)), log: o.log ?? 0, contract: o.contract ?? USDC, from: PAYER, to, amount: BigInt(amount), block: o.block ?? this.head() };
    this.txs.push(t); return t;
  }
  raw = (t: any) => ({ transactionHash: t.tx, logIndex: "0x" + t.log.toString(16), address: t.contract, topics: [TRANSFER_TOPIC, word(t.from), word(t.to)], data: word(t.amount), blockNumber: "0x" + t.block.toString(16) });
  send: Send = async (calls) => calls.map(({ method, params }: any) => {
    this.calls.push(method);
    if (this.down) throw new Error("rpc_unavailable");
    if (method === "eth_chainId") return "0x" + this.id.toString(16);
    if (method === "eth_getBlockByNumber") { const n = params[0] === "latest" ? this.head() : Number(params[0]); return { number: "0x" + n.toString(16), timestamp: "0x" + this.time(n).toString(16) }; }
    if (method === "eth_call") {
      const block = Number(params[1]), to = "0x" + params[0].data.slice(-40);
      return word(this.txs.filter((t) => t.contract === params[0].to && t.block <= block).reduce((s, t) => s + (t.to === to ? t.amount : 0n) - (t.from === to ? t.amount : 0n), 0n));
    }
    if (method === "eth_getLogs") {
      const [f] = params, from = Number(f.fromBlock), to = Number(f.toBlock);
      if (to - from + 1 > 10) throw new Error("range");
      return this.txs.filter((t) => t.contract === f.address && word(t.to) === f.topics[2] && t.block >= from && t.block <= to).map(this.raw);
    }
    if (method === "eth_getTransactionReceipt") { const l = this.txs.filter((t) => t.tx === params[0]); return l.length ? { status: "0x1", logs: l.map(this.raw) } : null; }
    throw new Error(method);
  });
}

let base: FakeChain, amoy: FakeChain, now: number, recorded: Transfer[], settled: string[], logs: string[], dbDown: boolean, scanner: Scanner;
const order = (address = A, over = {}) => ({ id: "order-" + address[2], address, chain_id: BASE, created_at: now, expires_at: now + 3600, ...over });
const make = (db = store()) => new Scanner(db, {
  rpc: (id) => new Rpc((id === BASE ? base : amoy).send),
  record: async (t) => { if (dbDown) throw new Error("db"); recorded.push({ ...t }); },
  settle: async (id) => { if (dbDown) throw new Error("db"); settled.push(id); }, log: (e) => { logs.push(e); },
});
const at = (t: number) => { now = t; base.now = t; amoy.now = t; };
const run = async (secs: number, step = TICK) => { for (const end = now + secs; now < end;) { at(now + step); await scanner.tick(now); } };
const states = () => recorded.map((t) => t.state);
beforeEach(() => {
  base = new FakeChain(BASE); amoy = new FakeChain(AMOY); recorded = []; settled = []; logs = []; dbDown = false; at(T0 + 100_000);
  scanner = make(); scanner.setTokens([{ chain_id: BASE, contract: USDC }, { chain_id: BASE, contract: OTHER }, { chain_id: AMOY, contract: USDC }]);
});

describe("monitor wpłat", () => {
  it("wykryta od razu, potwierdzona dopiero po czasie, każdy stan zapisany raz", async () => {
    scanner.watch(order(), now, true); await run(60);
    base.pay(A, 19_990_000); await run(30);
    expect(states()).toEqual(["detected"]);
    await run(CONFIRM_AFTER - 60); expect(states()).toEqual(["detected"]);
    await run(120); expect(states()).toEqual(["detected", "confirmed"]);
    await run(3600); expect(states()).toEqual(["detected", "confirmed"]);
    expect(recorded[1]).toMatchObject({ chain: BASE, to_address: A, from_address: PAYER, contract: USDC, amount: "19990000", log_index: 0 });
    expect(settled).toEqual(["order-a", "order-a"]); expect(logs).toEqual([]);
  });
  it("kilku klientów naraz i kilka transferów w jednym bloku i jednej transakcji", async () => {
    scanner.watch(order(A), now, true); scanner.watch(order(B), now, true); await run(30);
    const t = base.pay(A, 10); base.pay(B, 20, { tx: t.tx, log: 1 }); base.pay(A, 30, { tx: t.tx, log: 2 }); at(now + 14); base.pay(A, 40);
    await run(240);
    const ok = recorded.filter((r) => r.state === "confirmed").map((r) => [r.to_address, r.amount]);
    expect(ok.sort()).toEqual([[A, "10"], [A, "30"], [A, "40"], [B, "20"]].sort());
  });
  it("wpłata sprzed pierwszego sprawdzenia nie ginie", async () => {
    const o = order(); at(now + 1200); base.pay(A, 5, { block: base.head() - 500 }); scanner.watch(o, now, true);
    await run(30); expect(states()).toEqual(["detected"]);
  });
  it("wykrywa zły token i złą sieć", async () => {
    scanner.watch(order(), now, true); await run(30); base.pay(A, 7, { contract: OTHER }); amoy.pay(A, 8); await run(600);
    expect(recorded.filter((r) => r.state === "confirmed").map((r) => [r.chain, r.contract, r.amount]).sort()).toEqual([[AMOY, USDC, "8"], [BASE, OTHER, "7"]].sort());
  });
  it("reorganizacja: zniknięcie, powrót w innym bloku, zniknięcie po potwierdzeniu", async () => {
    scanner.watch(order(), now, true); await run(60); const t = base.pay(A, 9); await run(30);
    base.txs = []; await run(300); expect(states()).toEqual(["detected", "reorged"]);
    base.pay(A, 9, { tx: t.tx }); await run(300); expect(states()).toEqual(["detected", "reorged", "detected", "confirmed"]);
    base.txs = []; await run(FINAL_AFTER + 300); expect(states().at(-1)).toBe("reorged");
  });
  it("transfer przeniesiony do nowszego bloku czeka od nowa, a jedna pusta odpowiedź niczego nie cofa", async () => {
    scanner.watch(order(), now, true); await run(60); const t = base.pay(A, 9); await run(90);
    base.txs = []; base.pay(A, 9, { tx: t.tx }); await run(60); expect(states()).toEqual(["detected"]);
    const keep = base.txs; await run(30); base.txs = []; await run(30); base.txs = keep; await run(120);
    expect(states()).toEqual(["detected", "confirmed"]);
  });
  it("awaria sieci, stojący dostawca i awaria bazy: nic nie ginie, druga sieć działa", async () => {
    scanner.watch(order(), now, true); scanner.watch(order(B, { chain_id: AMOY }), now, true); await run(30);
    base.down = true; base.pay(A, 1); amoy.pay(B, 2); await run(300);
    expect(new Set(recorded.map((r) => r.to_address))).toEqual(new Set([B])); expect(logs).toContain("billing_chain_failed");
    base.down = false; dbDown = true; await run(240); expect(recorded.some((r) => r.to_address === A)).toBe(false); expect(scanner.nextRun(now)).toBe(now + TICK);
    dbDown = false; await run(30); expect(recorded.filter((r) => r.to_address === A).map((r) => r.state)).toEqual(["confirmed"]); expect(settled).toContain("order-a");
    logs = []; base.stale = true; await run(900); expect(logs).toContain("billing_chain_failed");
  });
  it("pomylony dostawca (inna sieć) jest odrzucany", async () => {
    base.id = 1; scanner.watch(order(), now, true); base.pay(A, 1); await run(60); expect(recorded).toEqual([]); expect(logs).toContain("billing_chain_failed");
  });
  it("spóźniona wpłata i wpłata po opróżnieniu adresu są zauważane w rzadkich kontrolach", async () => {
    const o = order(); scanner.watch(o, now, true); await run(3 * 3600, 600); base.pay(A, 100);
    const next = scanner.nextRun(now)!; expect(next - now).toBeLessThanOrEqual(COLD_EVERY); at(next); await scanner.tick(now); expect(recorded).toHaveLength(1);
    await run(2 * COLD_EVERY, 600); base.txs.push({ tx: "0x" + "5".repeat(64), log: 0, contract: USDC, from: A, to: PAYER, amount: 100n, block: base.head() });
    await run(2 * COLD_EVERY, 600); base.pay(A, 100); await run(2 * COLD_EVERY, 600);
    expect(recorded.filter((r) => r.state === "confirmed")).toHaveLength(2);
  });
  it("bez zamówień śpi, a pusta sieć nie budzi bazy; restart nie dubluje zapisów", async () => {
    expect(scanner.nextRun(now)).toBeNull();
    const db = store(); scanner = make(db); scanner.setTokens([{ chain_id: BASE, contract: USDC }]); scanner.watch(order(), now, true); await run(3600);
    expect(recorded).toEqual([]); expect(settled).toEqual([]);
    base.pay(A, 3); await run(240); scanner = make(db); await run(600); expect(states()).toEqual(["detected", "confirmed"]);
  });
  it("otwarta karta nie podtrzymuje częstego sprawdzania dłużej niż dobę", () => {
    const o = order(); at(now + 90_000); scanner.watch(o, now, true); scanner.watch(o, now, true);
    expect((scanner as any).rows("SELECT active_until FROM orders")[0].active_until).toBe(o.created_at + 86400);
  });
});

describe("rpc", () => {
  it("szuka tanio w dużym zakresie i nie przyjmuje zmiany salda bez transferu", async () => {
    at(T0 + 40_000_000); base.pay(A, 1, { block: 1_400_123 }); base.pay(A, 2, { block: 15_000_001 }); base.calls = [];
    const got = await findIncoming(new Rpc(base.send), USDC, A, { block: 1_000_000, balance: 0n }, { block: base.head(), balance: 3n });
    expect(got.map((l) => l.block)).toEqual([1_400_123, 15_000_001]); expect(base.calls.length).toBeLessThan(60);
    await expect(findIncoming(new Rpc(base.send), USDC, A, { block: 100, balance: 0n }, { block: 105, balance: 9n })).rejects.toThrow("transfer_not_found");
  });
  it("odrzuca nietypowe logi i nieudane transakcje", async () => {
    const good = base.raw(base.pay(A, 1));
    expect(parseTransfer(good)?.amount).toBe(1n);
    for (const bad of [{ ...good, removed: true }, { ...good, topics: good.topics.slice(0, 2) }, { ...good, topics: [word("0x1"), ...good.topics.slice(1)] }, { ...good, data: "0x" }]) expect(parseTransfer(bad)).toBeNull();
    expect(await new Rpc(async () => [{ status: "0x0", logs: [good] }]).confirmed(good.transactionHash, 0)).toBeNull();
  });
  it("ponawia po 429, nie zdradza klucza w błędzie, wynik układa po id", async () => {
    const wait = vi.fn(async () => {}), ok = (b: any) => new Response(JSON.stringify(b.map((c: any) => ({ id: c.id, result: c.params[0] })).reverse()));
    const fetcher = vi.fn().mockResolvedValueOnce(new Response("{}", { status: 429 })).mockImplementation(async (_u, i) => ok(JSON.parse(i.body)));
    const calls = Array.from({ length: 20 }, (_, i) => ({ method: "x", params: [i] }));
    expect(await httpSend("https://h/v2/TAJNE", fetcher as any, wait)(calls)).toEqual(calls.map((c) => c.params[0]));
    for (const f of [async () => { throw new Error("https://h/v2/TAJNE"); }, async () => new Response("TAJNE", { status: 401 }), async () => new Response(JSON.stringify([{ id: 0, error: { code: -32000, message: "TAJNE" } }]))]) {
      const e = await httpSend("https://h/v2/TAJNE", f as any, wait)([{ method: "x", params: [] }]).catch((x) => x);
      expect(e).toBeInstanceOf(Error); expect(String(e)).not.toContain("TAJNE");
    }
  });
});

describe("uzgodnienie z bazą", () => {
  it("otwarte zamówienie budzi monitor od razu, opłacone i wygasłe nie", async () => {
    let alarm: number | null = Date.now() + 6 * 3600_000; const db = store(), t = Math.floor(Date.now() / 1000);
    const ctx = { storage: { sql: db, getAlarm: async () => alarm, setAlarm: async (v: number) => { alarm = v; }, deleteAlarm: async () => { alarm = null; } } };
    const w = new BillingWatcher(ctx as any, { BILLING_MONITOR_DATABASE_URL: "postgres://a:b@ep-x.y/z", STAGING_NEON_EXPECTED_ENDPOINT_ID: "ep-x", DEPLOYMENT_ENV: "staging", CHAIN_IDS: "84532" } as any);
    const o = (a: string, status: string, expires_at: number) => ({ id: a, address: a, chain_id: BASE, created_at: t - 600, expires_at, status });
    mocks.rows = [o(A, "pending", t + 3000), o(B, "paid", t + 3000), o(PAYER, "expired", t - 10)];
    await w.reconcile();
    expect(alarm! - Date.now()).toBeLessThanOrEqual(TICK * 1000);
    expect(db.exec("SELECT address FROM orders WHERE active_until > ?", t).toArray().map((r) => r.address)).toEqual([A]);
  });
});
