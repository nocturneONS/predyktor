-- Persist provider-specific aliases learned during manual official-result review.
CREATE TABLE IF NOT EXISTS public.provider_result_aliases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider TEXT NOT NULL CHECK (provider IN ('TDI','ATP','WTA')),
  alias_type TEXT NOT NULL CHECK (alias_type IN ('player','tournament','city')),
  alias_value TEXT NOT NULL,
  alias_normalized TEXT NOT NULL,
  canonical_value TEXT NOT NULL,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT provider_result_aliases_unique UNIQUE(provider,alias_type,alias_normalized)
);

CREATE INDEX IF NOT EXISTS provider_result_aliases_lookup_idx
  ON public.provider_result_aliases(provider,alias_type,alias_normalized);
