import { HDKey } from "@scure/bip32";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { secp256k1 } from "@noble/curves/secp256k1.js";

// Adres wpłaty dla zamówienia: BIP-44, konto m/44'/60'/0' na portfelu „kasa”, dalej 0/<numer>.
// Serwer zna tylko klucz publiczny konta (xpub), więc adres utworzy, ale pieniędzy z niego nie ruszy.

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

/** Zapis EIP-55: wielkość liter jest sumą kontrolną, portfele wykrywają nią literówki. */
export function checksumAddress(address: string): string {
  const plain = address.toLowerCase().replace(/^0x/, "");
  if (!/^[0-9a-f]{40}$/.test(plain)) throw new Error("address_invalid");
  const hash = hex(keccak_256(new TextEncoder().encode(plain)));
  return "0x" + [...plain].map((c, i) => (parseInt(hash[i], 16) >= 8 ? c.toUpperCase() : c)).join("");
}

export function depositAddress(xpub: string, index: number): string {
  // Klucz prywatny nigdy nie może tu trafić. Odmowa jest głośna, a treść klucza nie wchodzi do komunikatu.
  if (!/^xpub[1-9A-HJ-NP-Za-km-z]{107}$/.test(xpub)) throw new Error("deposit_xpub_invalid");
  if (!Number.isSafeInteger(index) || index < 0 || index > 0x7fffffff) throw new Error("deposit_index_invalid");
  let account: HDKey;
  try { account = HDKey.fromExtendedKey(xpub); } catch { throw new Error("deposit_xpub_invalid"); }
  if (account.depth !== 3) throw new Error("deposit_xpub_not_account_level");
  const key = account.deriveChild(0).deriveChild(index);
  const point = secp256k1.Point.fromBytes(key.publicKey!).toBytes(false);
  return checksumAddress(hex(keccak_256(point.slice(1)).slice(-20)));
}
