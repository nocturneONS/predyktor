-- Seed a second batch of verified ITF identities for otherwise-unmapped ATP event participants.
-- ITF IDs remain isolated from archive/Sackmann namespaces and are research-only cold starts.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM public.tennis_player_provider_ids pi
     WHERE lower(pi.provider) = 'itf'
       AND (
         (pi.provider_player_id = '800656372' AND pi.player_id <> '37e1cbb4-9c44-48aa-b2a5-af757b7be0ed'::uuid)
         OR (pi.provider_player_id = '800545908' AND pi.player_id <> '819ec1f2-6dc2-4adb-8abf-8d3323584da2'::uuid)
         OR (pi.provider_player_id = '800674983' AND pi.player_id <> '96611fd1-aad2-4138-bafc-d51190e9c339'::uuid)
         OR (pi.provider_player_id = '800528437' AND pi.player_id <> 'c35ce719-b957-4cce-8311-9990091ead6f'::uuid)
         OR (pi.provider_player_id = '800547027' AND pi.player_id <> '828def7e-5b4c-47bd-80a2-caf28cc0e9d5'::uuid)
       )
  ) THEN
    RAISE EXCEPTION 'An ITF profile ID is already linked to a different canonical player';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM (VALUES
        ('37e1cbb4-9c44-48aa-b2a5-af757b7be0ed'::uuid),
        ('819ec1f2-6dc2-4adb-8abf-8d3323584da2'::uuid),
        ('96611fd1-aad2-4138-bafc-d51190e9c339'::uuid),
        ('c35ce719-b957-4cce-8311-9990091ead6f'::uuid),
        ('828def7e-5b4c-47bd-80a2-caf28cc0e9d5'::uuid)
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
  ('37e1cbb4-9c44-48aa-b2a5-af757b7be0ed', 'itf', '800656372', 'Bruno Vieira Alves Malacarne Bruno',
   'https://www.itftennis.com/en/players/bruno-vieira-alves-malacarne-bruno/800656372/bra/jt/s/overview/',
   '{"tour":"ATP","identity_verified":true,"cold_start":true,"identity_source":"official_itf_profile","observed_event_name":"Alves Malacarne Bruno"}'::jsonb),
  ('819ec1f2-6dc2-4adb-8abf-8d3323584da2', 'itf', '800545908', 'Enzo Lima',
   'https://www.itftennis.com/en/players/enzo-lima/800545908/bra/mt/s/overview/',
   '{"tour":"ATP","identity_verified":true,"cold_start":true,"identity_source":"official_itf_profile","observed_event_name":"Lima Enzo"}'::jsonb),
  ('96611fd1-aad2-4138-bafc-d51190e9c339', 'itf', '800674983', 'Lorenzo Sverzut Corsini',
   'https://www.itftennis.com/en/players/lorenzo-sverzut-corsini/800674983/bra/mt/s/',
   '{"tour":"ATP","identity_verified":true,"cold_start":true,"identity_source":"official_itf_profile"}'::jsonb),
  ('c35ce719-b957-4cce-8311-9990091ead6f', 'itf', '800528437', 'Felipe De Dios',
   'https://www.itftennis.com/en/players/felipe-de-dios/800528437/arg/jt/S/overview/',
   '{"tour":"ATP","identity_verified":true,"cold_start":true,"identity_source":"official_itf_profile"}'::jsonb),
  ('828def7e-5b4c-47bd-80a2-caf28cc0e9d5', 'itf', '800547027', 'Gabriel Schenekenberg',
   'https://www.itftennis.com/en/players/gabriel-schenekenberg/800547027/bra/mt/d/',
   '{"tour":"ATP","identity_verified":true,"cold_start":true,"identity_source":"official_itf_profile"}'::jsonb)
ON CONFLICT (provider, provider_player_id) DO NOTHING;
