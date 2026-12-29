import { CHAINS, Rpc, findIncoming, type TransferLog } from "./rpc";

// Cała logika monitora bez Cloudflare: pamięć (SQLite), sieci i baza są podawane z zewnątrz, więc da się ją testować.
// Monitor nie ma żadnych kluczy do pieniędzy i nie nadaje Premium. Zapisuje transfery, a rozlicza osobny Worker.

export interface Store { exec(sql: string, ...params: Array<string | number | null>): { toArray(): any[] } }
export interface Token { chain_id: number; contract: string }
export interface WatchOrder { id: string; address: string; chain_id: number; created_at: number; expires_at: number }
export interface Transfer { chain: number; tx: string; log_index: number; contract: string; from_address: string; to_address: string; amount: string; block: number; block_time: number; state: "detected" | "confirmed" | "reorged" }
export interface Ports {
  rpc: (chainId: number) => Rpc;
  record: (t: Transfer) => Promise<void>;
  settle: (orderId: string) => Promise<void>;
  log: (event: string, data: Record<string, unknown>) => void;
}

export const TICK = 30, CONFIRM_AFTER = 120, FINAL_AFTER = 35 * 60, KEEP_ACTIVE = 30 * 60, COLD_EVERY = 6 * 3600, OLD_AFTER = 30 * 86400, OLD_EVERY = 7 * 86400;
const MISSES = 3;

export class Scanner {
  private verified = new Set<number>();
  constructor(private db: Store, private ports: Ports) {
    db.exec(`CREATE TABLE IF NOT EXISTS orders(address TEXT PRIMARY KEY, id TEXT NOT NULL, chain INTEGER NOT NULL, created INTEGER NOT NULL, active_until INTEGER NOT NULL, next_cold INTEGER NOT NULL, needs_settle INTEGER NOT NULL DEFAULT 0)`);
    db.exec(`CREATE TABLE IF NOT EXISTS tokens(chain INTEGER NOT NULL, contract TEXT NOT NULL, PRIMARY KEY(chain, contract))`);
    db.exec(`CREATE TABLE IF NOT EXISTS cursors(chain INTEGER NOT NULL, address TEXT NOT NULL, contract TEXT NOT NULL, block INTEGER NOT NULL, balance TEXT NOT NULL, PRIMARY KEY(chain, address, contract))`);
    db.exec(`CREATE TABLE IF NOT EXISTS txs(chain INTEGER NOT NULL, tx TEXT NOT NULL, log_index INTEGER NOT NULL, contract TEXT NOT NULL, from_address TEXT NOT NULL, to_address TEXT NOT NULL,
      amount TEXT NOT NULL, block INTEGER NOT NULL, block_time INTEGER NOT NULL, state TEXT NOT NULL, final INTEGER NOT NULL DEFAULT 0, reported TEXT, misses INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(chain, tx, log_index))`);
    db.exec(`CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value INTEGER NOT NULL)`);
  }
  private rows<T = any>(sql: string, ...p: Array<string | number | null>) { return this.db.exec(sql, ...p).toArray() as T[]; }

  setTokens(tokens: Token[]) {
    this.db.exec("DELETE FROM tokens");
    for (const t of tokens) if (CHAINS[t.chain_id]) this.db.exec("INSERT INTO tokens VALUES (?,?)", t.chain_id, t.contract.toLowerCase());
  }
  hasTokens() { return this.rows("SELECT 1 FROM tokens LIMIT 1").length > 0; }

  /** active = klient właśnie płaci albo ogląda zamówienie. Bez tego adres trafia do rzadkich kontroli. */
  watch(o: WatchOrder, now: number, active: boolean) {
    // Otwarta w nieskończoność karta nie może bez końca zużywać limitu zapytań.
    const until = active ? Math.min(Math.max(o.expires_at, now) + KEEP_ACTIVE, o.created_at + 86400) : 0;
    this.db.exec(`INSERT INTO orders(address,id,chain,created,active_until,next_cold) VALUES (?,?,?,?,?,?)
      ON CONFLICT(address) DO UPDATE SET active_until = max(active_until, excluded.active_until)`, o.address.toLowerCase(), o.id, o.chain_id, o.created_at, until, now);
  }

  nextRun(now: number): number | null {
    const busy = this.rows("SELECT 1 FROM orders WHERE active_until > ? OR needs_settle = 1 LIMIT 1", now).length
      || this.rows("SELECT 1 FROM txs WHERE state = 'detected' OR reported IS NOT state LIMIT 1").length;
    if (busy) return now + TICK;
    const [cold] = this.rows("SELECT min(next_cold) AS t FROM orders"), [final] = this.rows("SELECT min(block_time) AS t FROM txs WHERE state = 'confirmed' AND final = 0");
    const times = [cold?.t, final?.t == null ? null : final.t + FINAL_AFTER].filter((t): t is number => t != null);
    return times.length ? Math.max(Math.min(...times), now + TICK) : null;
  }

  async tick(now: number) {
    this.db.exec("INSERT INTO meta VALUES ('tick',1) ON CONFLICT(key) DO UPDATE SET value = value + 1");
    const everyChain = this.rows("SELECT value FROM meta WHERE key='tick'")[0].value % 10 === 0;
    const chains = [...new Set(this.rows("SELECT chain FROM tokens").map((r) => r.chain as number))];
    const cold = this.rows("SELECT address, created FROM orders WHERE next_cold <= ? AND active_until <= ? ORDER BY next_cold LIMIT 40", now, now);
    let coldOk = true;
    for (const chain of chains) {
      const orders = this.rows("SELECT address, chain, created FROM orders WHERE active_until > ?", now).filter((o) => everyChain || o.chain === chain);
      const coldRows = cold.map((c) => ({ ...c, chain }));
      const checks = this.rows("SELECT * FROM txs WHERE chain = ? AND ((state = 'detected' AND block_time <= ?) OR (state = 'confirmed' AND final = 0 AND block_time <= ?))", chain, now - CONFIRM_AFTER, now - FINAL_AFTER);
      if (!orders.length && !coldRows.length && !checks.length) continue;
      try {
        const rpc = await this.connect(chain);
        // Awaria jednej sieci nie zatrzymuje pozostałych.
        for (const t of checks) await this.verify(rpc, t, now);
        if ((orders.length || coldRows.length) && !await this.scan(rpc, chain, [...orders, ...coldRows], now)) coldOk = false;
      } catch (error) {
        coldOk = false;
        this.ports.log("billing_chain_failed", { chain, message: error instanceof Error ? error.message : String(error) });
      }
    }
    if (coldOk && chains.length) for (const c of cold) this.db.exec("UPDATE orders SET next_cold = ? WHERE address = ?", now + (now - c.created > OLD_AFTER ? OLD_EVERY : COLD_EVERY), c.address);
    else for (const c of cold) this.db.exec("UPDATE orders SET next_cold = ? WHERE address = ?", now + 600, c.address);
    await this.report();
  }

  private async connect(chain: number) {
    const rpc = this.ports.rpc(chain);
    if (!this.verified.has(chain)) {
      if (await rpc.chainId() !== chain) throw new Error("rpc_wrong_chain"); // pomylony adres dostawcy nie może udawać innej sieci
      this.verified.add(chain);
    }
    return rpc;
  }

  private async scan(rpc: Rpc, chain: number, orders: Array<{ address: string; created: number }>, now: number) {
    const contracts = this.rows("SELECT contract FROM tokens WHERE chain = ?", chain).map((r) => r.contract as string);
    const head = await rpc.block("latest");
    if (now - head.time > 600) throw new Error("rpc_stale"); // dostawca stoi w miejscu: brak wpłat nic wtedy nie znaczy
    // Bezpieczny blok: starszy niż CONFIRM_AFTER. Dalej kursor się nie przesuwa, więc krótka reorganizacja zostanie zbadana ponownie.
    let safe = head;
    for (let back = Math.ceil(CONFIRM_AFTER / 2); safe.time > now - CONFIRM_AFTER && safe.number > 0; back *= 2) safe = await rpc.block(Math.max(0, head.number - back));

    const pairs = orders.flatMap((o) => contracts.map((contract) => ({ contract, address: o.address, created: o.created })));
    const cursor = (p: { contract: string; address: string }) => this.rows("SELECT block, balance FROM cursors WHERE chain=? AND address=? AND contract=?", chain, p.address, p.contract)[0];
    const fresh = pairs.filter((p) => !cursor(p));
    for (const created of new Set(fresh.map((p) => p.created))) {
      const group = fresh.filter((p) => p.created === created);
      const start = Math.max(0, Math.min(safe.number, head.number - Math.ceil((Math.max(0, now - created) + 600) / CHAINS[chain].minBlockSeconds)));
      const balances = await rpc.balances(group, start);
      group.forEach((p, i) => this.db.exec("INSERT INTO cursors VALUES (?,?,?,?,?)", chain, p.address, p.contract, start, String(balances[i])));
    }
    const current = await rpc.balances(pairs, head.number);
    let failed = false;
    for (const [i, p] of pairs.entries()) {
      const c = cursor(p), lo = { block: c.block as number, balance: BigInt(c.balance) };
      if (lo.balance === current[i]) {
        if (safe.number > lo.block) this.db.exec("UPDATE cursors SET block=? WHERE chain=? AND address=? AND contract=?", safe.number, chain, p.address, p.contract);
        continue;
      }
      try {
        for (const log of await findIncoming(rpc, p.contract, p.address, lo, { block: head.number, balance: current[i] })) await this.remember(rpc, chain, log);
        if (safe.number > lo.block) {
          const [balance] = await rpc.balances([p], safe.number);
          this.db.exec("UPDATE cursors SET block=?, balance=? WHERE chain=? AND address=? AND contract=?", safe.number, String(balance), chain, p.address, p.contract);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // Saldo wzrosło, a transferu w tym zakresie nie ma: wcześniejszy odczyt był zły. Adres przeszukujemy od założenia zamówienia.
        // Kłopot jednego adresu nie może zatrzymać pozostałych.
        if (message === "transfer_not_found_for_balance") this.db.exec("DELETE FROM cursors WHERE chain=? AND address=? AND contract=?", chain, p.address, p.contract);
        this.ports.log("billing_address_failed", { chain, address: p.address, message });
        failed = true;
      }
    }
    return !failed;
  }

  private async remember(rpc: Rpc, chain: number, l: TransferLog) {
    if (l.amount === 0n) return;
    const [old] = this.rows("SELECT state, block FROM txs WHERE chain=? AND tx=? AND log_index=?", chain, l.tx, l.logIndex);
    if (old && old.state !== "reorged" && old.block === l.block) return;
    const { time } = await rpc.block(l.block);
    this.db.exec(`INSERT INTO txs(chain,tx,log_index,contract,from_address,to_address,amount,block,block_time,state) VALUES (?,?,?,?,?,?,?,?,?,'detected')
      ON CONFLICT(chain,tx,log_index) DO UPDATE SET block=excluded.block, block_time=excluded.block_time, misses=0, final=0, state=CASE state WHEN 'reorged' THEN 'detected' ELSE state END`,
      chain, l.tx, l.logIndex, l.contract, l.from, l.to, String(l.amount), l.block, time);
  }

  /** Wpłata jest pewna, gdy po CONFIRM_AFTER nadal jest w łańcuchu, w udanej transakcji i z tymi samymi danymi. Po FINAL_AFTER sprawdzamy drugi raz. */
  private async verify(rpc: Rpc, t: any, now: number) {
    const found = await rpc.confirmed(t.tx, t.log_index);
    const key = [t.chain, t.tx, t.log_index] as const, where = "WHERE chain=? AND tx=? AND log_index=?";
    if (found && found.contract === t.contract && found.to === t.to_address && String(found.amount) === t.amount) {
      const time = found.block === t.block ? t.block_time : (await rpc.block(found.block)).time;
      const done = time <= now - CONFIRM_AFTER; // przeniesiona do nowszego bloku czeka od nowa
      this.db.exec(`UPDATE txs SET block=?, block_time=?, misses=0, state=?, final=? ${where}`, found.block, time, done ? "confirmed" : t.state, time <= now - FINAL_AFTER ? 1 : 0, ...key);
      return;
    }
    // Jedna pusta odpowiedź może być opóźnieniem dostawcy. Dopiero kilka z rzędu oznacza zniknięcie.
    if (t.misses + 1 < MISSES) { this.db.exec(`UPDATE txs SET misses = misses + 1 ${where}`, ...key); return; }
    this.db.exec(`UPDATE txs SET state='reorged', final=0, misses=0 ${where}`, ...key);
    this.db.exec("DELETE FROM cursors WHERE chain=? AND address=? AND contract=?", t.chain, t.to_address, t.contract); // przeszukaj adres od nowa
    this.ports.log("billing_transfer_reorged", { chain: t.chain, tx: t.tx });
  }

  /** Baza jest budzona tylko tutaj, gdy jest co zapisać. Nieudany zapis wraca w następnym przebiegu. */
  private async report() {
    for (const t of this.rows<Transfer & { final: number }>("SELECT * FROM txs WHERE reported IS NOT state ORDER BY block_time")) {
      try {
        await this.ports.record(t);
        this.db.exec("UPDATE txs SET reported=? WHERE chain=? AND tx=? AND log_index=?", t.state, t.chain, t.tx, t.log_index);
        this.db.exec("UPDATE orders SET needs_settle=1 WHERE address=?", t.to_address);
      } catch (error) { this.ports.log("billing_record_failed", { chain: t.chain, tx: t.tx, message: error instanceof Error ? error.message : String(error) }); }
    }
    for (const o of this.rows("SELECT id FROM orders WHERE needs_settle=1")) {
      try { await this.ports.settle(o.id); this.db.exec("UPDATE orders SET needs_settle=0 WHERE id=?", o.id); }
      catch (error) { this.ports.log("billing_settle_failed", { order: o.id, message: error instanceof Error ? error.message : String(error) }); }
    }
  }
}
