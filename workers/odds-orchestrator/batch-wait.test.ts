import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("czekanie na bukmachera ponawia się po chwilowym błędzie Cloudflare", () => {
  const s = readFileSync("workers/odds-orchestrator/batch-workflow.ts", "utf8");
  expect(s.match(/step\.do\((`|")wait-for-/g)).toHaveLength(2);
  expect(s.match(/step\.do\((?:`wait-for-\$\{provider\}`|"wait-for-betclic"), WAIT, async/g)).toHaveLength(2);
  expect(s).toMatch(/WAIT = \{ timeout: "6 hours", retries: \{ limit: 10/);
});
