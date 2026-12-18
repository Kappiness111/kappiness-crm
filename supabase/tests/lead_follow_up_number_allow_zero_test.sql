-- Kappiness CRM: tests for 20261218140000_lead_follow_up_number_allow_zero.sql (Previous Client follow-up number 0-999).
-- Owner: Aswathy (backend / database).
--
-- RUN ONLY ON A DISPOSABLE DATABASE. NEVER ON THE LIVE PROJECT.
-- Refuses to start unless  SET kappiness.test_env = 'disposable';  was run AND crm_staff_members is empty.
--
-- PRECONDITIONS
--   The production path (supabase/test-bootstrap/README.md, then every file in supabase/migrations in production
--   order: 202612040001 after 20261205120000), which runs 20261216110000 (Task 1), 20261216120000 (Aavani) and then
--   20261218140000.
--
-- One transaction, ending in ROLLBACK. Any failed assertion raises an exception ("FAIL ...").
--
-- WHAT IS COVERED
--   T0  schema: Aavani's leads_follow_up_number_check (1-999) is gone; Task 1's leads_follow_up_number_range (0-999)
--       and leads_previous_client_follow_up_number remain; no other constraint mentions follow_up_number; the lead
--       triggers (including Task 1's leads_follow_up_fields) are all there and enabled; the eight statuses are in place
--   T1  values on a Previous Client lead: 0, 1 and 999 are saved; -1, 1000 and NULL are refused (23514)
--   T2  the number belongs to Previous Client: refused on a lead created in another status; through
--       update_lead_with_history a lead moves New Lead -> Previous Client with 0 and on to Will Inform keeping 0;
--       changing the number after that is refused
-- The migration's guard (refusals on an unexpected schema) and its second run are checked on a disposable database
-- by running the migration file itself (see supabase/migrations/README.md).

BEGIN;

DO $$
BEGIN
  IF coalesce(current_setting('kappiness.test_env', true), '') <> 'disposable' THEN
    RAISE EXCEPTION 'Refusing to run: SET kappiness.test_env = ''disposable'' first, on a disposable database only.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.crm_staff_members) THEN
    RAISE EXCEPTION 'Refusing to run: crm_staff_members already has rows, so this is not a disposable database.';
  END IF;
END
$$;

-- Direct SQL without a signed-in user, like the SQL editor (the New Lead follow-up date rule does not apply).
SELECT set_config('request.jwt.claims', '', true);

CREATE FUNCTION pg_temp.add_lead(p_label text, p_status text, p_number integer)
RETURNS text
LANGUAGE plpgsql
AS $$
DECLARE
  got text;
BEGIN
  INSERT INTO public.leads (full_name, phone, source, status, follow_up_number)
  VALUES ('T0999 ' || p_label, '+91 98800 ' || lpad((abs(hashtext(p_label)) % 100000)::text, 5, '0'), 'Other', p_status, p_number);
  RETURN 'saved';
EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS got = RETURNED_SQLSTATE;
  RETURN got;
END;
$$;

/* ---------------------------------------------------------------------------------------------
   T0. Schema after the migration
   --------------------------------------------------------------------------------------------- */
DO $$
DECLARE
  v text;
  failures text := '';
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.leads'::regclass AND conname = 'leads_follow_up_number_check') THEN
    failures := failures || E'\n  leads_follow_up_number_check (1-999) still exists';
  END IF;
  SELECT pg_get_constraintdef(oid) INTO v FROM pg_constraint
  WHERE conrelid = 'public.leads'::regclass AND conname = 'leads_follow_up_number_range';
  IF v IS DISTINCT FROM 'CHECK (((follow_up_number >= 0) AND (follow_up_number <= 999)))' THEN
    failures := failures || format(E'\n  leads_follow_up_number_range is %s', coalesce(v, '(missing)'));
  END IF;
  SELECT pg_get_constraintdef(oid) INTO v FROM pg_constraint
  WHERE conrelid = 'public.leads'::regclass AND conname = 'leads_previous_client_follow_up_number';
  IF v IS DISTINCT FROM 'CHECK (((status <> ''Previous Client''::text) OR (follow_up_number IS NOT NULL)))' THEN
    failures := failures || format(E'\n  leads_previous_client_follow_up_number is %s', coalesce(v, '(missing)'));
  END IF;
  SELECT string_agg(conname, ', ' ORDER BY conname) INTO v FROM pg_constraint
  WHERE conrelid = 'public.leads'::regclass AND pg_get_constraintdef(oid) LIKE '%follow_up_number%';
  IF v IS DISTINCT FROM 'leads_follow_up_number_range, leads_previous_client_follow_up_number' THEN
    failures := failures || format(E'\n  constraints mentioning follow_up_number: %s', v);
  END IF;
  SELECT string_agg(tgname || ':' || tgenabled::text, ',' ORDER BY tgname) INTO v
  FROM pg_trigger WHERE tgrelid = 'public.leads'::regclass AND NOT tgisinternal;
  IF v IS DISTINCT FROM 'leads_assigned_psychologist_active:O,leads_enforce_workflow:O,leads_follow_up_fields:O,leads_sync_client:O,set_lead_code:O' THEN
    failures := failures || format(E'\n  triggers on leads are %s', v);
  END IF;
  SELECT pg_get_constraintdef(oid) INTO v FROM pg_constraint
  WHERE conrelid = 'public.leads'::regclass AND conname = 'leads_status_check';
  IF v IS DISTINCT FROM 'CHECK ((status = ANY (ARRAY[''New Lead''::text, ''Will Inform''::text, ''Interested''::text, ''Yet to Confirm''::text, ''Previous Client''::text, ''Confirmed''::text, ''Not Interested''::text, ''Lost Lead''::text])))' THEN
    failures := failures || format(E'\n  leads_status_check is %s', v);
  END IF;
  IF failures <> '' THEN RAISE EXCEPTION 'FAIL T0:%', failures; END IF;
  RAISE NOTICE 'PASS T0: only the 1-999 check is gone; 0-999, the Previous Client rule, the triggers and the statuses remain';
END
$$;

/* ---------------------------------------------------------------------------------------------
   T1. Values on a Previous Client lead
   --------------------------------------------------------------------------------------------- */
DO $$
DECLARE
  c record;
  got text;
  failures text := '';
BEGIN
  FOR c IN SELECT * FROM (VALUES ('zero', 0, 'saved'), ('one', 1, 'saved'), ('max', 999, 'saved'),
                                 ('minus one', -1, '23514'), ('thousand', 1000, '23514'), ('null', NULL, '23514'))
           AS t(label, num, expected) LOOP
    got := pg_temp.add_lead('PC ' || c.label, 'Previous Client', c.num);
    IF got IS DISTINCT FROM c.expected THEN
      failures := failures || format(E'\n  follow-up number %s: expected %s, got %s', coalesce(c.num::text, 'NULL'), c.expected, got);
    END IF;
  END LOOP;
  IF failures <> '' THEN RAISE EXCEPTION 'FAIL T1:%', failures; END IF;
  IF (SELECT array_agg(follow_up_number ORDER BY follow_up_number) FROM public.leads
      WHERE full_name LIKE 'T0999 PC %') IS DISTINCT FROM ARRAY[0, 1, 999] THEN
    RAISE EXCEPTION 'FAIL T1: the saved numbers are not exactly 0, 1 and 999';
  END IF;
  RAISE NOTICE 'PASS T1: 0, 1 and 999 saved; -1, 1000 and NULL refused';
END
$$;

/* ---------------------------------------------------------------------------------------------
   T2. The number belongs to Previous Client, and 0 is kept when the lead moves on
   --------------------------------------------------------------------------------------------- */
DO $$
DECLARE
  v_id uuid;
  v_lead public.leads;
  got text;
BEGIN
  got := pg_temp.add_lead('New Lead with a number', 'New Lead', 0);
  IF got IS DISTINCT FROM 'P0001' THEN
    RAISE EXCEPTION 'FAIL T2: a New Lead with a follow-up number gave %, expected P0001', got;
  END IF;

  INSERT INTO public.leads (full_name, phone, source, status)
  VALUES ('T0999 moves on', '+91 98800 09990', 'Other', 'New Lead') RETURNING id INTO v_id;
  PERFORM public.update_lead_with_history(v_id, 'New Lead', '{"status":"Previous Client","follow_up_number":0}'::jsonb,
                                          '[{"type":"status","text":"New Lead -> Previous Client"}]'::jsonb);
  PERFORM public.update_lead_with_history(v_id, 'Previous Client', '{"status":"Will Inform"}'::jsonb,
                                          '[{"type":"status","text":"Previous Client -> Will Inform"}]'::jsonb);
  SELECT * INTO v_lead FROM public.leads WHERE id = v_id;
  IF v_lead.status IS DISTINCT FROM 'Will Inform' OR v_lead.follow_up_number IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'FAIL T2: after the moves the lead is % with number %', v_lead.status, v_lead.follow_up_number;
  END IF;

  BEGIN
    PERFORM public.update_lead_with_history(v_id, 'Will Inform', '{"follow_up_number":4}'::jsonb, '[]'::jsonb);
    RAISE EXCEPTION 'FAIL T2: the number was changed outside Previous Client';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM LIKE 'FAIL T2:%' THEN RAISE; END IF;
  END;
  IF (SELECT follow_up_number FROM public.leads WHERE id = v_id) IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'FAIL T2: the kept number changed';
  END IF;
  RAISE NOTICE 'PASS T2: number refused outside Previous Client; 0 saved through the RPC and kept after Will Inform';
END
$$;

ROLLBACK;
