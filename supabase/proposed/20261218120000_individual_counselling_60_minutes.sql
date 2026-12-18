-- Kappiness CRM: Individual counselling is 60 minutes with no gap after it (Task 2, clinic request 18 Dec 2026).
-- PROPOSED, NOT APPLIED: kept in supabase/proposed/ (see its README) so the Supabase CLI never treats it as pending.
-- Owner: Aswathy. Run supabase/deploy/20261218120000_01_preflight_report.sql on production first.
--
-- DATA ONLY. Changes one row: public.services 'Individual counselling' from 50 + 10 to 60 + 0 minutes.
--   * New bookings of Individual counselling, including follow-ups booked for it (propose_follow_up_slot,
--     confirm_follow_up_slot -> book_appointment), end 60 minutes after they start and hold nothing after that,
--     so the next booking can start straight away.
--   * Existing appointments, sessions and follow-up holds are NOT changed: each keeps its own ends_at,
--     buffer_minutes and blocked_until. A 50 + 10 booking already holds the same hour as 60 + 0.
--   * Every other service keeps its own length and gap (Career guidance and Child & adolescent stay 60 + 10).
--   * No table, column, constraint, function, trigger, view or policy changes.
--
-- Refuses to run unless exactly one service is named Individual counselling (case and spaces ignored, as the
-- unique index services_name_key does) and it is 50 + 10 (the seed) or already 60 + 0. Any other value means
-- someone changed it in Services settings: review it with the clinic first. Safe to run again: a row that is
-- already 60 + 0 is left as it is (updated_at too). After the update it checks that the row is 60 + 0 and that no
-- other service row and no appointment changed.

DO $$
DECLARE
  v_count integer;
  v_svc public.services%ROWTYPE;
  v_others_before text;
  v_others_after text;
  v_appts_before text;
  v_appts_after text;
BEGIN
  SELECT count(*) INTO v_count FROM public.services WHERE lower(btrim(name)) = 'individual counselling';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Expected exactly one Individual counselling service, found %. Nothing changed.', v_count;
  END IF;

  SELECT * INTO v_svc FROM public.services WHERE lower(btrim(name)) = 'individual counselling' FOR UPDATE;
  IF (v_svc.duration_minutes, v_svc.buffer_minutes) NOT IN ((50, 10), (60, 0)) THEN
    RAISE EXCEPTION 'Individual counselling is % + % minutes, expected 50 + 10 (or 60 + 0 if already applied). Nothing changed.',
      v_svc.duration_minutes, v_svc.buffer_minutes;
  END IF;

  SELECT md5(coalesce(string_agg(s::text, '|' ORDER BY s.id), '')) INTO v_others_before
  FROM public.services AS s WHERE s.id <> v_svc.id;
  SELECT md5(coalesce(string_agg(concat_ws(',', a.id, a.service_id, a.starts_at, a.ends_at, a.buffer_minutes, a.blocked_until,
                                           a.status, a.updated_at), '|' ORDER BY a.id), ''))
    INTO v_appts_before FROM public.appointments AS a;

  UPDATE public.services
    SET duration_minutes = 60, buffer_minutes = 0, updated_at = now()
    WHERE id = v_svc.id AND (duration_minutes, buffer_minutes) IS DISTINCT FROM (60, 0);

  SELECT md5(coalesce(string_agg(s::text, '|' ORDER BY s.id), '')) INTO v_others_after
  FROM public.services AS s WHERE s.id <> v_svc.id;
  SELECT md5(coalesce(string_agg(concat_ws(',', a.id, a.service_id, a.starts_at, a.ends_at, a.buffer_minutes, a.blocked_until,
                                           a.status, a.updated_at), '|' ORDER BY a.id), ''))
    INTO v_appts_after FROM public.appointments AS a;

  IF NOT EXISTS (SELECT 1 FROM public.services WHERE id = v_svc.id AND duration_minutes = 60 AND buffer_minutes = 0) THEN
    RAISE EXCEPTION 'Post-check failed: Individual counselling is not 60 + 0 after the update.';
  END IF;
  IF v_others_after IS DISTINCT FROM v_others_before THEN
    RAISE EXCEPTION 'Post-check failed: another service row changed.';
  END IF;
  IF v_appts_after IS DISTINCT FROM v_appts_before THEN
    RAISE EXCEPTION 'Post-check failed: an appointment changed.';
  END IF;

  IF (v_svc.duration_minutes, v_svc.buffer_minutes) = (60, 0) THEN
    RAISE NOTICE 'Individual counselling (%) is already 60 + 0 minutes. Nothing changed.', v_svc.id;
  ELSE
    RAISE NOTICE 'Individual counselling (%): % + % -> 60 + 0 minutes.', v_svc.id, v_svc.duration_minutes, v_svc.buffer_minutes;
  END IF;
END
$$;
