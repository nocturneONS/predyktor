// Awatary (25.12.2026): jeden na konto, najwyżej 150×150 px. Kadruje przeglądarka, tu sprawdzamy, czy plik naprawdę jest małym obrazem.
export const AVATAR_MAX_SIDE = 150, AVATAR_MAX_BYTES = 60_000;
export const AVATAR_PATH = /^\/avatar\/([0-9a-f]{32}\.(?:webp|jpg))$/;
type Sql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<any[]>;
interface Bucket { put(key: string, value: Uint8Array, options?: Record<string, unknown>): Promise<unknown>; delete(key: string): Promise<void> }
interface ChatAvatars { setAvatar?(uid: string, avatar: string | null): Promise<unknown> }

/** Format i wymiary z nagłówka pliku (WebP bez animacji albo JPEG); null = to nie jest taki obraz. */
export function imageInfo(b: Uint8Array): { ext: "webp" | "jpg"; width: number; height: number } | null {
  const s = (at: number, n: number) => String.fromCharCode(...b.slice(at, at + n)), at = (i: number) => b[i] ?? 0;
  if (b.length > 30 && s(0, 4) === "RIFF" && s(8, 4) === "WEBP") {
    const kind = s(12, 4), size = (width: number, height: number) => ({ ext: "webp" as const, width, height });
    if (kind === "VP8 ") return at(23) === 0x9d && at(24) === 0x01 && at(25) === 0x2a ? size((at(26) | at(27) << 8) & 0x3fff, (at(28) | at(29) << 8) & 0x3fff) : null;
    if (kind === "VP8L") return at(20) === 0x2f ? size(1 + ((at(22) & 0x3f) << 8 | at(21)), 1 + ((at(24) & 0x0f) << 10 | at(23) << 2 | at(22) >> 6)) : null;
    if (kind === "VP8X") return at(20) & 0x02 ? null : size(1 + (at(24) | at(25) << 8 | at(26) << 16), 1 + (at(27) | at(28) << 8 | at(29) << 16));
    return null;
  }
  if (at(0) !== 0xff || at(1) !== 0xd8) return null;
  for (let i = 2; i + 8 < b.length && at(i) === 0xff;) {
    const marker = at(i + 1);
    if (marker >= 0xc0 && marker <= 0xc2) return { ext: "jpg", width: at(i + 7) << 8 | at(i + 8), height: at(i + 5) << 8 | at(i + 6) };
    const length = at(i + 2) << 8 | at(i + 3); if (length < 2) return null;
    i += 2 + length;
  }
  return null;
}

export async function avatarOf(sql: Sql, userId: string): Promise<string | null> {
  return (await sql`SELECT file FROM app_private.user_avatars WHERE auth_user_id = ${userId}::uuid`)[0]?.file ?? null;
}
const drop = async (bucket: Bucket, file: string | null | undefined) => { if (file) try { await bucket.delete("avatars/" + file); } catch (e) { console.warn("avatar_file_delete_failed", String(e)); } };
const tellChat = async (chat: ChatAvatars | undefined, userId: string, file: string | null) => { try { await chat?.setAvatar?.(userId, file); } catch (e) { console.warn("avatar_chat_failed", String(e)); } };

/** Nowy awatar zastępuje poprzedni: stary plik znika z R2. */
export async function saveAvatar(sql: Sql, bucket: Bucket, chat: ChatAvatars | undefined, userId: string, bytes: Uint8Array): Promise<{ avatar?: string; error?: "invalid_image" | "too_fast" }> {
  const info = bytes.length <= AVATAR_MAX_BYTES ? imageInfo(bytes) : null;
  if (!info || info.width !== info.height || info.width < 1 || info.width > AVATAR_MAX_SIDE) return { error: "invalid_image" };
  const file = crypto.randomUUID().replaceAll("-", "") + "." + info.ext;
  await bucket.put("avatars/" + file, bytes, { httpMetadata: { contentType: info.ext === "webp" ? "image/webp" : "image/jpeg" } });
  let rows: any[];
  try {
    // Podzapytanie w RETURNING widzi stan sprzed zapisu, czyli poprzedni plik. Zmiana najczęściej co 3 s.
    rows = await sql`INSERT INTO app_private.user_avatars AS a (auth_user_id, file) VALUES (${userId}::uuid, ${file})
      ON CONFLICT (auth_user_id) DO UPDATE SET file = EXCLUDED.file, updated_at = now() WHERE a.updated_at < now() - interval '3 seconds'
      RETURNING (SELECT o.file FROM app_private.user_avatars o WHERE o.auth_user_id = ${userId}::uuid) AS old`;
  } catch (e) { await drop(bucket, file); throw e; }
  if (!rows.length) { await drop(bucket, file); return { error: "too_fast" }; }
  await drop(bucket, rows[0].old); await tellChat(chat, userId, file);
  return { avatar: file };
}
export async function removeAvatar(sql: Sql, bucket: Bucket, chat: ChatAvatars | undefined, userId: string): Promise<void> {
  const rows = await sql`DELETE FROM app_private.user_avatars WHERE auth_user_id = ${userId}::uuid RETURNING file`;
  await drop(bucket, rows[0]?.file); await tellChat(chat, userId, null);
}
