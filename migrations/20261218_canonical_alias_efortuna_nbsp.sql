-- eFortuna sends its winner market name with a non-breaking space (U+00A0)
-- before "(krecz=zwrot)". The alias in 20261218_canonical_market_aliases_and_resolution.sql
-- used a normal space, so the exact match (correctly) tagged nothing.
-- Deprecate that alias and add the exact source name.

BEGIN;

UPDATE public.provider_market_aliases
   SET mapping_status = 'deprecated',
       review_reason = 'Name used a normal space; provider sends U+00A0. Replaced by the exact-name alias.',
       updated_at = now()
 WHERE provider = 'efortuna'
   AND source_market_type_id = 'ufo:mtyp:0x-01'
   AND source_market_name = 'Zwycięzca meczu (krecz=zwrot)'
   AND mapping_status = 'approved';

INSERT INTO public.provider_market_aliases
  (provider, source_market_type_id, source_market_name, source_market_name_normalized, source_market_kind,
   source_specifier_signature, canonical_market_id, mapping_status, mapping_method, source_evidence,
   mapping_version, review_reason, reviewed_at)
SELECT 'efortuna', 'ufo:mtyp:0x-01', E'Zwycięzca meczu\u00a0(krecz=zwrot)', lower(E'Zwycięzca meczu\u00a0(krecz=zwrot)'),
       'PREMATCH', '{}'::jsonb, 'TENNIS_MATCH_WINNER', 'approved', 'explicit_alias',
       '{"review":"stage2-2026-12-18","source":"production inventory of approved markets","note":"exact bytes, U+00A0"}'::jsonb,
       COALESCE((SELECT max(x.mapping_version) FROM public.provider_market_aliases x
                 WHERE x.provider = 'efortuna' AND x.source_market_type_id = 'ufo:mtyp:0x-01'
                   AND x.source_market_name = E'Zwycięzca meczu\u00a0(krecz=zwrot)'
                   AND x.source_market_kind = 'PREMATCH' AND x.source_specifier_signature = '{}'::jsonb), 0) + 1,
       'Stage 2 review 2026-12-18: full-match contract; eFortuna voids on retirement (krecz=zwrot)', now()
WHERE NOT EXISTS (
  SELECT 1 FROM public.provider_market_aliases x
  WHERE x.provider = 'efortuna' AND x.source_market_type_id = 'ufo:mtyp:0x-01'
    AND x.source_market_name = E'Zwycięzca meczu\u00a0(krecz=zwrot)'
    AND x.mapping_status = 'approved' AND x.canonical_market_id = 'TENNIS_MATCH_WINNER'
);

UPDATE public.tennis_event_markets m
   SET approved_market_kind = m.approved_market_kind
  FROM public.tennis_event_provider_ids ep
 WHERE ep.id = m.event_provider_id
   AND ep.provider = 'efortuna'
   AND m.approved_market_kind IS NOT NULL;

COMMIT;
