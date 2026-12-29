-- 25.12.2026: awatary użytkowników (decyzja właściciela 24.12, 23:52). Jeden na konto; plik leży w R2 (avatars/<file>), tu tylko jego losowa nazwa.
-- Usunięcie konta (delete_own_account) kasuje wiersz kaskadowo, a plik usuwa User API.
CREATE TABLE IF NOT EXISTS app_private.user_avatars (
  auth_user_id uuid PRIMARY KEY REFERENCES app_private.user_profiles(auth_user_id) ON DELETE CASCADE,
  file text NOT NULL CHECK (file ~ '^[0-9a-f]{32}\.(webp|jpg)$'),
  updated_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON app_private.user_avatars FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON app_private.user_avatars TO predyktor_user_api;
