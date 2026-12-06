-- Permit the authenticated user API to change role/status only through its
-- admin-guarded user-management routes. The API DB role still cannot change
-- profile identity, ownership, or creation timestamps.
GRANT UPDATE (role, status)
ON TABLE app_private.user_profiles
TO predyktor_user_api;
