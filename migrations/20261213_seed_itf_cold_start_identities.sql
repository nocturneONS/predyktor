-- Seed verified ITF profile identifiers for five ATP cold-start participants.
-- ITF IDs are kept in the separate "itf" provider namespace. They are not
-- Predyktor/Sackmann archive IDs and must never be treated as historical match IDs.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM public.tennis_player_provider_ids pi
     WHERE lower(pi.provider) = 'itf'
       AND (
         (pi.provider_player_id = '800513443' AND pi.player_id <> 'ec2c866a-ae35-4ce3-be86-21d0fbd23013'::uuid)
         OR (pi.provider_player_id = '800580909' AND pi.player_id <> '397ccba8-0fe5-4ffa-9c58-8f0e36af3cf6'::uuid)
         OR (pi.provider_player_id = '800671618' AND pi.player_id <> '4191faf4-35df-4da9-b8f0-179005f3abe3'::uuid)
         OR (pi.provider_player_id = '800370431' AND pi.player_id <> 'cd3cd39e-cb84-4ff2-a440-ea6bc4f50f25'::uuid)
         OR (pi.provider_player_id = '800696001' AND pi.player_id <> '181cb0a8-90f7-4494-9c3f-34ca18e7b783'::uuid)
       )
  ) THEN
    RAISE EXCEPTION 'An ITF profile ID is already linked to a different canonical player';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM (VALUES
        ('ec2c866a-ae35-4ce3-be86-21d0fbd23013'::uuid),
        ('397ccba8-0fe5-4ffa-9c58-8f0e36af3cf6'::uuid),
        ('4191faf4-35df-4da9-b8f0-179005f3abe3'::uuid),
        ('cd3cd39e-cb84-4ff2-a440-ea6bc4f50f25'::uuid),
        ('181cb0a8-90f7-4494-9c3f-34ca18e7b783'::uuid)
      ) AS expected(player_id)
      LEFT JOIN public.tennis_players p ON p.id = expected.player_id
     WHERE p.id IS NULL OR p.merged_into_player_id IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'A target canonical player is missing or merged';
  END IF;
END $$;

INSERT INTO public.tennis_player_provider_ids
  (player_id, provider, provider_player_id, provider_name, source_url, metadata)
VALUES
  ('ec2c866a-ae35-4ce3-be86-21d0fbd23013', 'itf', '800513443', 'Tai Leonard Sach',
   'https://www.itftennis.com/en/players/tai-leonard-sach/800513443/aus/mt/S/overview/',
   '{"tour":"ATP","identity_verified":true,"cold_start":true,"identity_source":"official_itf_profile","observed_event_name":"Sach Tai Leonard"}'::jsonb),
  ('397ccba8-0fe5-4ffa-9c58-8f0e36af3cf6', 'itf', '800580909', 'Kunanan Pantaratorn',
   'https://www.itftennis.com/en/players/kunanan-pantaratorn/800580909/tha/mt/S/overview/',
   '{"tour":"ATP","identity_verified":true,"cold_start":true,"identity_source":"official_itf_profile"}'::jsonb),
  ('4191faf4-35df-4da9-b8f0-179005f3abe3', 'itf', '800671618', 'Markus Malaszszak',
   'https://www.itftennis.com/en/players/markus-malaszszak/800671618/tha/mt/S/overview/',
   '{"tour":"ATP","identity_verified":true,"cold_start":true,"identity_source":"official_itf_profile"}'::jsonb),
  ('cd3cd39e-cb84-4ff2-a440-ea6bc4f50f25', 'itf', '800370431', 'Enrique Bogo',
   'https://www.itftennis.com/en/players/enrique-bogo/800370431/ita/mt/S/overview/',
   '{"tour":"ATP","identity_verified":true,"cold_start":true,"identity_source":"official_itf_profile"}'::jsonb),
  ('181cb0a8-90f7-4494-9c3f-34ca18e7b783', 'itf', '800696001', 'Carlos Eduardo Lino',
   'https://www.itftennis.com/en/players/carlos-eduardo-lino/800696001/bra/jt/s/overview/',
   '{"tour":"ATP","identity_verified":true,"cold_start":true,"identity_source":"official_itf_profile","observed_event_name":"Lino Carlos Eduardo"}'::jsonb)
ON CONFLICT (provider, provider_player_id) DO NOTHING;
