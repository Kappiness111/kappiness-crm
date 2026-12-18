-- Kappiness CRM: Previous Client follow-up number is a whole number 0-999 again (allow 0).
-- Owner: Aswathy. Runs once through the normal migration pipeline (Supabase GitHub integration on merge to main).
--
-- WHY
--   Task 1 (20261216110000) added leads_follow_up_number_range: follow_up_number BETWEEN 0 AND 999 (0 = no follow-ups
--   taken yet). Aavani's 20261216120000, applied after it, added a second check, leads_follow_up_number_check:
--   follow_up_number IS NULL OR BETWEEN 1 AND 999, so 0 is refused. The clinic wants 0-999 (decided 18 Dec 2026).
--
-- WHAT IT CHANGES
--   Drops ONE constraint: public.leads.leads_follow_up_number_check (Aavani's 1-999). Nothing else.
--   Kept: leads_follow_up_number_range (0-999), leads_previous_client_follow_up_number (required while Previous
--   Client), leads_status_check, every other constraint, every trigger (leads_follow_up_fields etc.), every function.
--   No data changes. Dropping a CHECK cannot fail on existing rows.
--
-- GUARD (one atomic statement; refuses and changes nothing if the schema is not as expected)
--   * leads_follow_up_number_range exists and is exactly CHECK 0..999;
--   * leads_previous_client_follow_up_number exists and is exactly as Task 1 created it;
--   * leads_follow_up_number_check is exactly Aavani's NULL-or-1..999 check, or is already gone;
--   * no other constraint on public.leads mentions follow_up_number.
--   Afterwards it checks that only that one constraint is gone and that the triggers on leads are unchanged.
--   If the check is already gone (for example removed by hand) it changes nothing and says so.
--
-- ROLLBACK (only while no lead has follow_up_number = 0):
--   ALTER TABLE public.leads ADD CONSTRAINT leads_follow_up_number_check
--     CHECK (follow_up_number IS NULL OR follow_up_number BETWEEN 1 AND 999);
--
-- TESTS (disposable database only): supabase/tests/lead_follow_up_number_allow_zero_test.sql.

DO $$
DECLARE
  c_range constant text := 'CHECK (((follow_up_number >= 0) AND (follow_up_number <= 999)))';
  c_required constant text := 'CHECK (((status <> ''Previous Client''::text) OR (follow_up_number IS NOT NULL)))';
  c_aavani constant text := 'CHECK (((follow_up_number IS NULL) OR ((follow_up_number >= 1) AND (follow_up_number <= 999))))';
  v_def text;
  v_other text;
  v_cons_before text;
  v_cons_after text;
  v_trig_before text;
  v_trig_after text;
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);

  SELECT pg_get_constraintdef(oid) INTO v_def FROM pg_constraint
  WHERE conrelid = 'public.leads'::regclass AND conname = 'leads_follow_up_number_range';
  IF v_def IS DISTINCT FROM c_range THEN
    RAISE EXCEPTION 'STOP: leads_follow_up_number_range is %, expected the 0-999 check. Nothing was changed.', coalesce(v_def, '(missing)');
  END IF;

  SELECT pg_get_constraintdef(oid) INTO v_def FROM pg_constraint
  WHERE conrelid = 'public.leads'::regclass AND conname = 'leads_previous_client_follow_up_number';
  IF v_def IS DISTINCT FROM c_required THEN
    RAISE EXCEPTION 'STOP: leads_previous_client_follow_up_number is %, expected Task 1''s rule. Nothing was changed.', coalesce(v_def, '(missing)');
  END IF;

  SELECT string_agg(conname || ' = ' || pg_get_constraintdef(oid), '; ' ORDER BY conname) INTO v_other
  FROM pg_constraint
  WHERE conrelid = 'public.leads'::regclass
    AND pg_get_constraintdef(oid) LIKE '%follow_up_number%'
    AND conname NOT IN ('leads_follow_up_number_range', 'leads_previous_client_follow_up_number', 'leads_follow_up_number_check');
  IF v_other IS NOT NULL THEN
    RAISE EXCEPTION 'STOP: unexpected constraint(s) on follow_up_number: %. Nothing was changed.', v_other;
  END IF;

  SELECT pg_get_constraintdef(oid) INTO v_def FROM pg_constraint
  WHERE conrelid = 'public.leads'::regclass AND conname = 'leads_follow_up_number_check';
  IF v_def IS NULL THEN
    RAISE NOTICE 'leads_follow_up_number_check is already gone; follow_up_number is 0-999. Nothing was changed.';
    RETURN;
  END IF;
  IF v_def <> c_aavani THEN
    RAISE EXCEPTION 'STOP: leads_follow_up_number_check is %, expected NULL-or-1..999. Nothing was changed.', v_def;
  END IF;

  SELECT string_agg(conname || '=' || md5(pg_get_constraintdef(oid)), ',' ORDER BY conname) INTO v_cons_before
  FROM pg_constraint WHERE conrelid = 'public.leads'::regclass AND conname <> 'leads_follow_up_number_check';
  SELECT string_agg(tgname || ':' || tgenabled::text || ':' || tgfoid::regproc::text, ',' ORDER BY tgname) INTO v_trig_before
  FROM pg_trigger WHERE tgrelid = 'public.leads'::regclass AND NOT tgisinternal;

  ALTER TABLE public.leads DROP CONSTRAINT leads_follow_up_number_check;

  SELECT string_agg(conname || '=' || md5(pg_get_constraintdef(oid)), ',' ORDER BY conname) INTO v_cons_after
  FROM pg_constraint WHERE conrelid = 'public.leads'::regclass;
  SELECT string_agg(tgname || ':' || tgenabled::text || ':' || tgfoid::regproc::text, ',' ORDER BY tgname) INTO v_trig_after
  FROM pg_trigger WHERE tgrelid = 'public.leads'::regclass AND NOT tgisinternal;
  IF v_cons_after IS DISTINCT FROM v_cons_before THEN
    RAISE EXCEPTION 'POSTCHECK: another constraint on leads changed. Rolled back.';
  END IF;
  IF v_trig_after IS DISTINCT FROM v_trig_before THEN
    RAISE EXCEPTION 'POSTCHECK: the triggers on leads changed. Rolled back.';
  END IF;

  RAISE NOTICE 'Dropped leads_follow_up_number_check (1-999). follow_up_number is 0-999 (leads_follow_up_number_range).';
END
$$;
