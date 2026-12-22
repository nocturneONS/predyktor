BEGIN;
DROP FUNCTION IF EXISTS app_private.admin_revoke_referral(uuid, text, uuid);
DROP FUNCTION IF EXISTS app_private.referral_reward(uuid, text, int);
DROP TABLE IF EXISTS app_private.referrals;
ALTER TABLE app_private.entitlement_grants DROP CONSTRAINT IF EXISTS entitlement_grants_source_check;
ALTER TABLE app_private.entitlement_grants ADD CONSTRAINT entitlement_grants_source_check CHECK (source = ANY (ARRAY['admin', 'order', 'subscription', 'migration']));
COMMIT;
