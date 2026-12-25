// Sieci i zwykłe zapytania JSON-RPC. Bez funkcji własnych dostawcy, żeby dało się go zmienić bez przepisywania monitora.

export interface Chain { id: number; name: string; slug: string; minBlockSeconds: number; }
// minBlockSeconds jest celowo zaniżone: służy do cofnięcia się w przeszłość, a za daleko nie szkodzi.
export const CHAINS: Record<number, Chain> = Object.fromEntries(([
  [137, "polygon", "polygon-mainnet", 1], [42161, "arbitrum", "arb-mainnet", 0.1], [8453, "base", "base-mainnet", 1],
  [80002, "polygon-amoy", "polygon-amoy", 1], [421614, "arbitrum-sepolia", "arb-sepolia", 0.1], [84532, "base-sepolia", "base-sepolia", 1],
] as const).map(([id, name, slug, minBlockSeconds]) => [id, { id, name, slug, minBlockSeconds }]));

export const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
export const LOG_RANGE = 10; // limit darmowego planu Alchemy dla eth_getLogs
const BATCH = 15;

export interface Block { number: number; time: number }
export interface TransferLog { tx: string; logIndex: number; contract: string; from: string; to: string; amount: bigint; block: number }
export type Send = (calls: Array<{ method: string; params: unknown[] }>) => Promise<unknown[]>;

const toHex = (n: number) => "0x" + n.toString(16);
const pad = (address: string) => address.toLowerCase().replace(/^0x/, "").padStart(64, "0");

/** Wysyłka paczkami. Adres zawiera klucz dostawcy, więc nigdy nie trafia do komunikatu błędu. */
export function httpSend(url: string, fetcher: typeof fetch = fetch, wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))): Send {
  return async (calls) => {
    const out: unknown[] = [];
    for (let at = 0; at < calls.length; at += BATCH) {
      const part = calls.slice(at, at + BATCH);
      for (let attempt = 0; ; attempt++) {
        let status = 0, body: any = null;
        try {
          const response = await fetcher(url, { method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(10_000),
            body: JSON.stringify(part.map((c, id) => ({ jsonrpc: "2.0", id, method: c.method, params: c.params }))) });
          status = response.status;
          body = await response.json();
        } catch { /* sieć albo nie-JSON: ponowienie niżej */ }
        const rows = Array.isArray(body) ? body : [];
        const limited = status === 429 || rows.some((r) => r?.error?.code === 429);
        if (status === 200 && !limited && rows.length === part.length) {
          const byId = new Map(rows.map((r) => [r.id, r]));
          for (let id = 0; id < part.length; id++) {
            const row = byId.get(id);
            if (!row || row.error || !("result" in row)) throw new Error(`rpc_error:${part[id].method}:${row?.error?.code ?? "missing"}`);
            out.push(row.result);
          }
          break;
        }
        if (attempt >= 2 || (status >= 400 && status < 500 && status !== 429)) throw new Error(`rpc_unavailable:${part[0].method}:${status}`);
        await wait(500 * 2 ** attempt);
      }
      if (at + BATCH < calls.length) await wait(1000);
    }
    return out;
  };
}

export class Rpc {
  constructor(private send: Send) {}
  async chainId() { return Number((await this.send([{ method: "eth_chainId", params: [] }]))[0]); }
  async block(at: number | "latest"): Promise<Block> {
    const [b] = await this.send([{ method: "eth_getBlockByNumber", params: [at === "latest" ? at : toHex(at), false] }]) as any[];
    if (!b?.number || !b?.timestamp) throw new Error("rpc_block_missing");
    return { number: Number(b.number), time: Number(b.timestamp) };
  }
  async balances(pairs: Array<{ contract: string; address: string }>, block: number): Promise<bigint[]> {
    if (!pairs.length) return [];
    const results = await this.send(pairs.map((p) => ({ method: "eth_call", params: [{ to: p.contract, data: "0x70a08231" + pad(p.address) }, toHex(block)] }))) as string[];
    return results.map((r) => {
      if (r === "0x") return 0n; // w tym bloku kontraktu jeszcze nie było
      if (!/^0x[0-9a-f]{64}$/i.test(r)) throw new Error("rpc_balance_invalid");
      return BigInt(r);
    });
  }
  async incoming(contract: string, address: string, from: number, to: number): Promise<TransferLog[]> {
    const [logs] = await this.send([{ method: "eth_getLogs", params: [{ address: contract, topics: [TRANSFER_TOPIC, null, "0x" + pad(address)], fromBlock: toHex(from), toBlock: toHex(to) }] }]) as any[];
    if (!Array.isArray(logs)) throw new Error("rpc_logs_invalid");
    return logs.map(parseTransfer).filter((l): l is TransferLog => l !== null && l.contract === contract.toLowerCase() && l.to === address.toLowerCase());
  }
  /** Transfer wprost z potwierdzenia transakcji. null = nie ma go w łańcuchu albo transakcja się nie udała. */
  async confirmed(tx: string, logIndex: number): Promise<TransferLog | null> {
    const [receipt] = await this.send([{ method: "eth_getTransactionReceipt", params: [tx] }]) as any[];
    if (!receipt || receipt.status !== "0x1") return null;
    const log = (receipt.logs as any[]).find((l) => Number(l.logIndex) === logIndex);
    return log ? parseTransfer(log) : null;
  }
}

export function parseTransfer(log: any): TransferLog | null {
  if (log?.removed || log?.topics?.length !== 3 || String(log.topics[0]).toLowerCase() !== TRANSFER_TOPIC || !/^0x[0-9a-f]{64}$/i.test(log.data)) return null;
  return { tx: String(log.transactionHash).toLowerCase(), logIndex: Number(log.logIndex), contract: String(log.address).toLowerCase(),
    from: "0x" + String(log.topics[1]).slice(-40).toLowerCase(), to: "0x" + String(log.topics[2]).slice(-40).toLowerCase(), amount: BigInt(log.data), block: Number(log.blockNumber) };
}

/**
 * Znajduje wpłaty między dwoma blokami, porównując saldo i dzieląc zakres na pół.
 * Kilkanaście tanich zapytań zamiast tysięcy, a każda zmiana salda musi mieć pokrycie w transferach.
 */
export async function findIncoming(rpc: Rpc, contract: string, address: string, lo: { block: number; balance: bigint }, hi: { block: number; balance: bigint }): Promise<TransferLog[]> {
  if (hi.block <= lo.block || hi.balance === lo.balance) return [];
  if (hi.block - lo.block <= LOG_RANGE) {
    const logs = await rpc.incoming(contract, address, lo.block + 1, hi.block);
    if (logs.reduce((sum, l) => sum + l.amount, 0n) < hi.balance - lo.balance) throw new Error("transfer_not_found_for_balance");
    return logs;
  }
  const block = Math.floor((lo.block + hi.block) / 2);
  const mid = { block, balance: (await rpc.balances([{ contract, address }], block))[0] };
  return [...await findIncoming(rpc, contract, address, lo, mid), ...await findIncoming(rpc, contract, address, mid, hi)];
}
