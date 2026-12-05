import { beforeEach, describe, expect, it } from "vitest";
import {
  nextProxyEntry,
  parseProxyPool,
  reportProxyStatus,
  resetProxyStateForTests,
} from "./proxy-config";

const sample = JSON.stringify({
  version: 1,
  proxies: [
    { id: "p1", url: "https://151.115.54.133:443", tier: "primary", enabled: true },
    { id: "p2", url: "https://151.115.78.51:443", tier: "primary", enabled: true },
    { id: "b1", url: "https://193.25.2.239:443", tier: "backup", enabled: true },
  ],
});

describe("iForBet proxy pool", () => {
  beforeEach(() => resetProxyStateForTests());

  it("parses enabled primary and backup proxy entries", () => {
    expect(parseProxyPool(sample)).toEqual([
      { id: "p1", url: "https://151.115.54.133/", tier: "primary", enabled: true },
      { id: "p2", url: "https://151.115.78.51/", tier: "primary", enabled: true },
      { id: "b1", url: "https://193.25.2.239/", tier: "backup", enabled: true },
    ]);
  });

  it("rejects proxy URLs containing credentials", () => {
    const raw = sample.replace("https://151.115.54.133:443", "https://user:pass@151.115.54.133:443");
    expect(() => parseProxyPool(raw)).toThrow("invalid_proxy_url:p1");
  });

  it("rejects private and loopback proxy destinations", () => {
    const raw = sample.replace("151.115.54.133", "127.0.0.1");
    expect(() => parseProxyPool(raw)).toThrow("proxy_host_not_allowed:p1");
  });

  it("rotates through primary proxies before using backup proxies", () => {
    const entries = parseProxyPool(sample);
    expect(nextProxyEntry(entries).id).toBe("p1");
    expect(nextProxyEntry(entries).id).toBe("p2");
    expect(nextProxyEntry(entries).id).toBe("p1");
  });

  it("cools down a blocked primary and selects the next primary", () => {
    const entries = parseProxyPool(sample);
    reportProxyStatus("p1", 403, 1_000);
    expect(nextProxyEntry(entries, 1_001).id).toBe("p2");
  });

  it("uses backup proxies after every primary is cooling down", () => {
    const entries = parseProxyPool(sample);
    reportProxyStatus("p1", 403, 1_000);
    reportProxyStatus("p2", 403, 1_000);
    expect(nextProxyEntry(entries, 1_001).id).toBe("b1");
  });
});
