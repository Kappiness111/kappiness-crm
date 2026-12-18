-- Kappiness CRM: tests for lead management Task 1
-- (migration supabase/migrations/20261216110000_lead_previous_client_follow_up_number.sql), as it stands after
-- 20261216120000_lead_statuses_will_inform_previous_client.sql (Aavani's statuses, transition table and lead
-- functions) and 20261218140000_lead_follow_up_number_allow_zero.sql (follow-up number 0-999). This is the state of
-- production and of a fresh database.
-- Owner: Aswathy (backend / database).
--
-- RUN ONLY ON A DISPOSABLE DATABASE. NEVER ON THE LIVE PROJECT.
-- Refuses to start unless  SET kappiness.test_env = 'disposable';  was run AND crm_staff_members is empty.
--
-- PRECONDITIONS
--   The production path (supabase/test-bootstrap/README.md, then every file in supabase/migrations in production
--   order: 202612040001 after 20261205120000), which ends with 20261216110000, 20261216120000 and 20261218140000.
--
-- One transaction, ending in ROLLBACK. Any failed assertion raises an exception.
--
-- WHAT IS COVERED
--   T0  catalog: eight-status constraint, follow_up_number column + both Task 1 checks (and no 1-999 check), trigger,
--       function settings and grants
--   T1  the full eight-status matrix of 20261216120000 (28 allowed, 28 forbidden), written independently of the trigger:
--       allowed moves through update_lead_with_history AND as direct UPDATEs; forbidden ones refused by both,
--       with the row and its history unchanged
--   T2  New Lead needs a next follow-up date when created by a signed-in user; not for direct SQL; existing leads
--       can still clear it; other starting statuses do not need it
--   T3  follow-up number: required for Previous Client, 0..999, only set or changed in Previous Client, kept when the
--       lead moves on, editable through update_lead_with_history with history; a missing number is refused by
--       leads_previous_client_follow_up_number (23514); the app shows the friendly message before saving
--   T4  list_leads_by_date: Asia/Kolkata day boundaries for both fields, open bounds, NULL dates, bad input,
--       caller's RLS (non-member sees nothing), anon refused
--   T5  Day 24 with a Previous Client lead: phone match, link, convert to the existing client (no second client)
-- Rejections are asserted by SQLSTATE and by the unchanged row.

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

/* ---------------------------------------------------------------------------------------------
   T0. Catalog
   --------------------------------------------------------------------------------------------- */
DO $$
DECLARE
  v_text text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_text
  FROM pg_constraint WHERE conrelid = 'public.leads'::regclass AND conname = 'leads_status_check';
  IF v_text IS DISTINCT FROM
     'CHECK ((status = ANY (ARRAY[''New Lead''::text, ''Will Inform''::text, ''Interested''::text, ''Yet to Confirm''::text, ''Previous Client''::text, ''Confirmed''::text, ''Not Interested''::text, ''Lost Lead''::text])))' THEN
    RAISE EXCEPTION 'FAIL T0: leads_status_check is %', v_text;
  END IF;
  IF (SELECT column_default FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'leads' AND column_name = 'status') IS DISTINCT FROM '''New Lead''::text' THEN
    RAISE EXCEPTION 'FAIL T0: status default changed';
  END IF;

  IF (SELECT data_type || ':' || is_nullable || ':' || coalesce(column_default, '-') FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'leads' AND column_name = 'follow_up_number') IS DISTINCT FROM 'integer:YES:-' THEN
    RAISE EXCEPTION 'FAIL T0: follow_up_number must be a nullable integer without a default';
  END IF;
  SELECT pg_get_constraintdef(oid) INTO v_text
  FROM pg_constraint WHERE conrelid = 'public.leads'::regclass AND conname = 'leads_follow_up_number_range';
  IF v_text IS DISTINCT FROM 'CHECK (((follow_up_number >= 0) AND (follow_up_number <= 999)))' THEN
    RAISE EXCEPTION 'FAIL T0: leads_follow_up_number_range is %', v_text;
  END IF;
  SELECT pg_get_constraintdef(oid) INTO v_text
  FROM pg_constraint WHERE conrelid = 'public.leads'::regclass AND conname = 'leads_previous_client_follow_up_number';
  IF v_text IS DISTINCT FROM 'CHECK (((status <> ''Previous Client''::text) OR (follow_up_number IS NOT NULL)))' THEN
    RAISE EXCEPTION 'FAIL T0: leads_previous_client_follow_up_number is %', v_text;
  END IF;
  -- 20261216120000 added leads_follow_up_number_check (1-999); 20261218140000 removed it again.
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.leads'::regclass AND conname = 'leads_follow_up_number_check') THEN
    RAISE EXCEPTION 'FAIL T0: leads_follow_up_number_check (1-999) is still there';
  END IF;

  SELECT string_agg(t.tgname::text || ':' || t.tgenabled::text, ',' ORDER BY t.tgname) INTO v_text
  FROM pg_trigger AS t WHERE t.tgrelid = 'public.leads'::regclass AND NOT t.tgisinternal;
  IF v_text IS DISTINCT FROM
     'leads_assigned_psychologist_active:O,leads_enforce_workflow:O,leads_follow_up_fields:O,leads_sync_client:O,set_lead_code:O' THEN
    RAISE EXCEPTION 'FAIL T0: triggers on leads are %', v_text;
  END IF;
  IF (SELECT pg_get_triggerdef(oid) FROM pg_trigger WHERE tgrelid = 'public.leads'::regclass AND tgname = 'leads_follow_up_fields')
     IS DISTINCT FROM 'CREATE TRIGGER leads_follow_up_fields BEFORE INSERT OR UPDATE OF follow_up_number ON public.leads FOR EACH ROW EXECUTE FUNCTION enforce_lead_follow_up_fields()' THEN
    RAISE EXCEPTION 'FAIL T0: leads_follow_up_fields definition changed';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_proc
             WHERE oid IN ('public.enforce_lead_workflow()'::regprocedure,
                           'public.update_lead_with_history(uuid,text,jsonb,jsonb)'::regprocedure)
               AND (prosecdef OR coalesce(proconfig, ARRAY[]::text[]) IS DISTINCT FROM ARRAY['search_path=public'])) THEN
    RAISE EXCEPTION 'FAIL T0: lead functions must be SECURITY INVOKER with search_path=public';
  END IF;
  IF pg_get_function_result('public.update_lead_with_history(uuid,text,jsonb,jsonb)'::regprocedure) <> 'jsonb'
     OR has_function_privilege('anon', 'public.update_lead_with_history(uuid,text,jsonb,jsonb)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.update_lead_with_history(uuid,text,jsonb,jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'FAIL T0: update_lead_with_history result or grants changed';
  END IF;
  IF (SELECT prosecdef FROM pg_proc WHERE oid = 'public.list_leads_by_date(text,date,date)'::regprocedure)
     OR (SELECT provolatile FROM pg_proc WHERE oid = 'public.list_leads_by_date(text,date,date)'::regprocedure) <> 's'
     OR has_function_privilege('anon', 'public.list_leads_by_date(text,date,date)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.list_leads_by_date(text,date,date)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.enforce_lead_follow_up_fields()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.enforce_lead_follow_up_fields()', 'EXECUTE') THEN
    RAISE EXCEPTION 'FAIL T0: list_leads_by_date must be STABLE SECURITY INVOKER for authenticated only; the trigger function not callable';
  END IF;
  RAISE NOTICE 'PASS T0: constraints, column, triggers, function settings and grants';
END
$$;

/* ---------------------------------------------------------------------------------------------
   Fixtures (as the table owner, no JWT)
   --------------------------------------------------------------------------------------------- */
SELECT set_config('request.jwt.claims', '', true);

INSERT INTO auth.users (id, email, aud, role) VALUES
  ('00000000-0000-4000-a161-000000000001', 't1m-staff@test.invalid',     'authenticated', 'authenticated'),
  ('00000000-0000-4000-a161-000000000002', 't1m-nonmember@test.invalid', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-a161-000000000003', 't1m-psych@test.invalid',     'authenticated', 'authenticated');
INSERT INTO public.crm_staff_members (user_id, access_level, is_active) VALUES
  ('00000000-0000-4000-a161-000000000001', 'staff', true);
INSERT INTO public.psychologists (id, full_name, phone, is_active, auth_user_id) VALUES
  ('00000000-0000-4000-b161-000000000001', 'T1M Psychologist', '+910000016001', true, '00000000-0000-4000-a161-000000000003');

-- The specification, written independently of the trigger.
CREATE TEMP TABLE _t1m_status (status text PRIMARY KEY) ON COMMIT DROP;
INSERT INTO _t1m_status VALUES ('New Lead'), ('Will Inform'), ('Interested'), ('Yet to Confirm'), ('Previous Client'),
  ('Confirmed'), ('Not Interested'), ('Lost Lead');

CREATE TEMP TABLE _t1m_allowed (from_status text, to_status text, PRIMARY KEY (from_status, to_status)) ON COMMIT DROP;
INSERT INTO _t1m_allowed
SELECT 'New Lead', unnest(ARRAY['Will Inform', 'Interested', 'Yet to Confirm', 'Previous Client',
                                'Confirmed', 'Not Interested', 'Lost Lead'])
UNION ALL SELECT 'Will Inform', unnest(ARRAY['Interested', 'Yet to Confirm', 'Previous Client',
                                'Confirmed', 'Not Interested', 'Lost Lead'])
UNION ALL SELECT 'Interested', unnest(ARRAY['Will Inform', 'Yet to Confirm', 'Confirmed', 'Not Interested', 'Lost Lead'])
UNION ALL SELECT 'Yet to Confirm', unnest(ARRAY['Will Inform', 'Confirmed', 'Not Interested', 'Lost Lead'])
UNION ALL SELECT 'Previous Client', unnest(ARRAY['Will Inform', 'Interested', 'Yet to Confirm',
                                'Confirmed', 'Not Interested', 'Lost Lead']);

CREATE TEMP TABLE _t1m_pairs ON COMMIT DROP AS
SELECT f.status AS from_status, t.status AS to_status,
       EXISTS (SELECT 1 FROM _t1m_allowed AS a WHERE a.from_status = f.status AND a.to_status = t.status) AS allowed
FROM _t1m_status AS f CROSS JOIN _t1m_status AS t
WHERE f.status <> t.status;

DO $$
BEGIN
  IF (SELECT count(*) FROM _t1m_allowed) <> 28 OR (SELECT count(*) FROM _t1m_pairs WHERE NOT allowed) <> 28 THEN
    RAISE EXCEPTION 'FAIL fixtures: expected 28 allowed and 28 forbidden transitions';
  END IF;
END
$$;

-- One lead per pair and path (r = update_lead_with_history, d = direct UPDATE). Every lead already has an active
-- psychologist and a follow-up date; Previous Client leads have their number; closed leads have a reason.
INSERT INTO public.leads (id, full_name, phone, status, assigned_psychologist_id, next_follow_up_at, follow_up_number,
                          not_converted_reason)
SELECT md5(x.path || ':' || p.from_status || '>' || p.to_status)::uuid,
       'T1M ' || x.path || ' ' || p.from_status || ' > ' || p.to_status,
       '+9188' || substr(md5(x.path || p.from_status || p.to_status), 1, 8),
       p.from_status,
       '00000000-0000-4000-b161-000000000001',
       now() + interval '3 days',
       CASE WHEN p.from_status = 'Previous Client' THEN 4 END,
       CASE WHEN p.from_status IN ('Not Interested', 'Lost Lead') THEN 'Other: fixture' END
FROM _t1m_pairs AS p CROSS JOIN (VALUES ('r'), ('d')) AS x(path);

GRANT SELECT ON _t1m_status, _t1m_allowed, _t1m_pairs TO authenticated;

/* ---------------------------------------------------------------------------------------------
   T1. Transition matrix, as active staff
   --------------------------------------------------------------------------------------------- */
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a161-000000000001","role":"authenticated"}', true);

DO $$
DECLARE
  p record;
  v_id uuid;
  v_before jsonb;
  v_after jsonb;
  v_changes jsonb;
  v_history_before integer;
  v_history_after integer;
  v_ok boolean;
  v_state text;
  failures text := '';
  checked integer := 0;
BEGIN
  FOR p IN SELECT * FROM _t1m_pairs ORDER BY from_status, to_status LOOP
    -- What the drawer sends for this move: the number when entering Previous Client, a reason when closing.
    v_changes := jsonb_build_object('status', p.to_status)
      || CASE WHEN p.to_status = 'Previous Client' THEN '{"follow_up_number": 2}'::jsonb ELSE '{}'::jsonb END
      || CASE WHEN p.to_status IN ('Not Interested', 'Lost Lead') THEN '{"not_converted_reason": "Other: test"}'::jsonb
              ELSE '{}'::jsonb END;

    -- r: update_lead_with_history
    v_id := md5('r:' || p.from_status || '>' || p.to_status)::uuid;
    SELECT to_jsonb(l) INTO v_before FROM public.leads AS l WHERE l.id = v_id;
    SELECT count(*) INTO v_history_before FROM public.lead_activities WHERE lead_id = v_id;
    v_ok := true; v_state := NULL;
    BEGIN
      PERFORM public.update_lead_with_history(v_id, p.from_status, v_changes,
        jsonb_build_array(jsonb_build_object('type', 'status', 'text', format('Status changed from %s to %s', p.from_status, p.to_status))));
    EXCEPTION WHEN OTHERS THEN v_ok := false; v_state := SQLSTATE;
    END;
    SELECT to_jsonb(l) INTO v_after FROM public.leads AS l WHERE l.id = v_id;
    SELECT count(*) INTO v_history_after FROM public.lead_activities WHERE lead_id = v_id;
    IF p.allowed THEN
      IF NOT v_ok OR v_after->>'status' <> p.to_status OR v_history_after <> v_history_before + 1 THEN
        failures := failures || format(E'\n  r allowed %s -> %s: ok=%s state=%s status=%s history +%s',
          p.from_status, p.to_status, v_ok, v_state, v_after->>'status', v_history_after - v_history_before);
      END IF;
    ELSIF v_ok OR v_state <> 'P0001' OR v_after IS DISTINCT FROM v_before OR v_history_after <> v_history_before THEN
      failures := failures || format(E'\n  r forbidden %s -> %s: ok=%s state=%s', p.from_status, p.to_status, v_ok, v_state);
    END IF;

    -- d: direct UPDATE (the trigger is the single source of the matrix)
    v_id := md5('d:' || p.from_status || '>' || p.to_status)::uuid;
    SELECT to_jsonb(l) INTO v_before FROM public.leads AS l WHERE l.id = v_id;
    v_ok := true; v_state := NULL;
    BEGIN
      UPDATE public.leads AS l
        SET status = p.to_status,
            follow_up_number = CASE WHEN p.to_status = 'Previous Client' THEN 2 ELSE l.follow_up_number END,
            not_converted_reason = CASE WHEN p.to_status IN ('Not Interested', 'Lost Lead') THEN 'Other: test'
                                        ELSE l.not_converted_reason END
        WHERE l.id = v_id;
    EXCEPTION WHEN OTHERS THEN v_ok := false; v_state := SQLSTATE;
    END;
    SELECT to_jsonb(l) INTO v_after FROM public.leads AS l WHERE l.id = v_id;
    IF p.allowed AND (NOT v_ok OR v_after->>'status' <> p.to_status) THEN
      failures := failures || format(E'\n  d allowed %s -> %s: ok=%s state=%s', p.from_status, p.to_status, v_ok, v_state);
    ELSIF NOT p.allowed AND (v_ok OR v_state <> 'P0001' OR v_after IS DISTINCT FROM v_before) THEN
      failures := failures || format(E'\n  d forbidden %s -> %s: ok=%s state=%s', p.from_status, p.to_status, v_ok, v_state);
    END IF;
    checked := checked + 1;
  END LOOP;

  IF checked <> 56 THEN failures := failures || format(E'\n  checked %s pairs, expected 56', checked); END IF;
  -- A lead that leaves Previous Client keeps its number; one that enters it has the number it was given.
  IF (SELECT follow_up_number FROM public.leads WHERE id = md5('r:Previous Client>Will Inform')::uuid) IS DISTINCT FROM 4
     OR (SELECT follow_up_number FROM public.leads WHERE id = md5('d:Previous Client>Confirmed')::uuid) IS DISTINCT FROM 4
     OR (SELECT follow_up_number FROM public.leads WHERE id = md5('r:New Lead>Previous Client')::uuid) IS DISTINCT FROM 2
     OR (SELECT follow_up_number FROM public.leads WHERE id = md5('d:Will Inform>Previous Client')::uuid) IS DISTINCT FROM 2 THEN
    failures := failures || E'\n  follow-up number not kept / not saved across Previous Client moves';
  END IF;
  -- Previous Client -> Confirmed gives the lead its client, as for every other open status.
  IF (SELECT count(*) FROM public.clients
      WHERE lead_id IN (md5('r:Previous Client>Confirmed')::uuid, md5('d:Previous Client>Confirmed')::uuid)) <> 2 THEN
    failures := failures || E'\n  Previous Client -> Confirmed did not create exactly one client per lead';
  END IF;

  IF failures <> '' THEN RAISE EXCEPTION 'FAIL T1:%', failures; END IF;
  RAISE NOTICE 'PASS T1: 28 allowed moves saved and 28 forbidden moves refused, through the RPC and directly';
END
$$;

/* ---------------------------------------------------------------------------------------------
   T2. New Lead needs a next follow-up date when it is created
   --------------------------------------------------------------------------------------------- */
DO $$
DECLARE
  v_state text;
  v_id uuid;
  failures text := '';
BEGIN
  -- Signed in (the CRM): refused without a date, explicit or default status.
  BEGIN
    INSERT INTO public.leads (full_name, phone, status) VALUES ('T1M t2 no date', '+918800002001', 'New Lead');
    failures := failures || E'\n  New Lead without a date was saved';
  EXCEPTION WHEN OTHERS THEN v_state := SQLSTATE;
    IF v_state <> 'P0001' OR SQLERRM <> 'Add a next follow-up date for a new lead.' THEN
      failures := failures || format(E'\n  New Lead without a date: %s %s', v_state, SQLERRM);
    END IF;
  END;
  BEGIN
    INSERT INTO public.leads (full_name, phone) VALUES ('T1M t2 default', '+918800002002');
    failures := failures || E'\n  default-status lead without a date was saved';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  IF EXISTS (SELECT 1 FROM public.leads WHERE full_name IN ('T1M t2 no date', 'T1M t2 default')) THEN
    failures := failures || E'\n  a refused lead is in the table';
  END IF;

  -- With a date: saved. Other starting statuses do not need a date.
  INSERT INTO public.leads (full_name, phone, status, next_follow_up_at)
  VALUES ('T1M t2 dated', '+918800002003', 'New Lead', now() + interval '1 day') RETURNING id INTO v_id;
  INSERT INTO public.leads (full_name, phone, status) VALUES ('T1M t2 contacted', '+918800002004', 'Will Inform');
  INSERT INTO public.leads (full_name, phone, status, follow_up_number) VALUES ('T1M t2 previous', '+918800002005', 'Previous Client', 0);

  -- An existing New Lead may still clear its date (the rule is for creation only).
  PERFORM public.update_lead_with_history(v_id, 'New Lead', '{"next_follow_up_at": null}'::jsonb,
    '[{"type": "followup", "text": "Follow up cleared"}]'::jsonb);
  IF (SELECT next_follow_up_at FROM public.leads WHERE id = v_id) IS NOT NULL THEN
    failures := failures || E'\n  clearing the date of an existing New Lead did not save';
  END IF;

  IF failures <> '' THEN RAISE EXCEPTION 'FAIL T2 (signed in):%', failures; END IF;
END
$$;

RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);
DO $$
BEGIN
  -- Direct SQL without a signed-in user (SQL editor, seeds, fixtures) is not checked.
  INSERT INTO public.leads (full_name, phone) VALUES ('T1M t2 owner', '+918800002006');
  IF (SELECT status FROM public.leads WHERE full_name = 'T1M t2 owner') <> 'New Lead' THEN
    RAISE EXCEPTION 'FAIL T2: owner insert did not default to New Lead';
  END IF;
  RAISE NOTICE 'PASS T2: New Lead needs a date when a signed-in user creates it; editing and other statuses unaffected';
END
$$;

/* ---------------------------------------------------------------------------------------------
   T3. Follow-up number
   --------------------------------------------------------------------------------------------- */
-- Rules that hold for every writer, checked as the owner first.
DO $$
DECLARE
  v_case record;
  v_state text;
  failures text := '';
BEGIN
  FOR v_case IN SELECT * FROM (VALUES
      ('Previous Client', NULL::integer, '23514'),  -- required
      ('Previous Client', -1, '23514'),             -- range
      ('Previous Client', 1000, '23514'),
      ('Will Inform', 3, 'P0001'),                    -- only in Previous Client
      ('New Lead', 0, 'P0001')) AS c(status, num, expected) LOOP
    v_state := NULL;
    BEGIN
      INSERT INTO public.leads (full_name, phone, status, next_follow_up_at, follow_up_number)
      VALUES ('T1M t3 bad', '+918800003001', v_case.status, now() + interval '1 day', v_case.num);
    EXCEPTION WHEN OTHERS THEN v_state := SQLSTATE;
    END;
    IF v_state IS DISTINCT FROM v_case.expected THEN
      failures := failures || format(E'\n  insert %s with %s: %s (expected %s)', v_case.status, v_case.num, v_state, v_case.expected);
    END IF;
  END LOOP;
  INSERT INTO public.leads (full_name, phone, status, follow_up_number) VALUES
    ('T1M t3 zero', '+918800003002', 'Previous Client', 0),
    ('T1M t3 max',  '+918800003003', 'Previous Client', 999);
  IF EXISTS (SELECT 1 FROM public.leads WHERE full_name = 'T1M t3 bad') THEN failures := failures || E'\n  a refused row exists'; END IF;
  IF failures <> '' THEN RAISE EXCEPTION 'FAIL T3 (owner):%', failures; END IF;
END
$$;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a161-000000000001","role":"authenticated"}', true);
DO $$
DECLARE
  v_id uuid;
  v_new uuid;
  v_state text;
  v_message text;
  v_history integer;
  failures text := '';
BEGIN
  -- The CRM creates a Previous Client lead with its number (no follow-up date needed).
  INSERT INTO public.leads (full_name, phone, source, status, follow_up_number)
  VALUES ('T1M t3 returning', '+918800003010', 'Other', 'Previous Client', 6) RETURNING id INTO v_id;

  -- Staff update it through the drawer's RPC: allowlisted, history written.
  SELECT count(*) INTO v_history FROM public.lead_activities WHERE lead_id = v_id;
  PERFORM public.update_lead_with_history(v_id, 'Previous Client', '{"follow_up_number": 7}'::jsonb,
    '[{"type": "update", "text": "Follow-up number changed from 6 to 7"}]'::jsonb);
  IF (SELECT follow_up_number FROM public.leads WHERE id = v_id) <> 7
     OR (SELECT count(*) FROM public.lead_activities WHERE lead_id = v_id) <> v_history + 1 THEN
    failures := failures || E'\n  RPC number update not saved with its history';
  END IF;
  -- A text number from a form is cast; a non-number is refused and changes nothing.
  PERFORM public.update_lead_with_history(v_id, 'Previous Client', '{"follow_up_number": "8"}'::jsonb,
    '[{"type": "update", "text": "Follow-up number changed from 7 to 8"}]'::jsonb);
  BEGIN
    PERFORM public.update_lead_with_history(v_id, 'Previous Client', '{"follow_up_number": "eight"}'::jsonb,
      '[{"type": "update", "text": "x"}]'::jsonb);
    failures := failures || E'\n  a non-number was accepted';
  EXCEPTION WHEN invalid_text_representation THEN NULL;
  END;
  -- Clearing it while Previous Client: refused by the CHECK. (Task 1's update_lead_with_history gave its own message
  -- here; 20261216120000 replaced that function, so the app's form check is what shows the friendly message.)
  BEGIN
    PERFORM public.update_lead_with_history(v_id, 'Previous Client', '{"follow_up_number": null}'::jsonb,
      '[{"type": "update", "text": "x"}]'::jsonb);
    failures := failures || E'\n  the number was cleared on a Previous Client lead';
  EXCEPTION WHEN OTHERS THEN v_state := SQLSTATE; v_message := SQLERRM;
  END;
  IF v_state IS DISTINCT FROM '23514' OR v_message NOT LIKE '%leads_previous_client_follow_up_number%' THEN
    failures := failures || format(E'\n  clearing: %s %s', v_state, v_message);
  END IF;
  IF (SELECT follow_up_number FROM public.leads WHERE id = v_id) <> 8 THEN
    failures := failures || E'\n  the number changed after refused updates';
  END IF;

  -- Moving to Previous Client without a number: refused by the CHECK, nothing changed; with one: saved.
  INSERT INTO public.leads (full_name, phone, status) VALUES ('T1M t3 contacted', '+918800003011', 'Will Inform') RETURNING id INTO v_new;
  v_state := NULL;
  BEGIN
    PERFORM public.update_lead_with_history(v_new, 'Will Inform', '{"status": "Previous Client"}'::jsonb,
      '[{"type": "status", "text": "Status changed from Will Inform to Previous Client"}]'::jsonb);
  EXCEPTION WHEN OTHERS THEN v_state := SQLSTATE; v_message := SQLERRM;
  END;
  IF v_state IS DISTINCT FROM '23514' OR v_message NOT LIKE '%leads_previous_client_follow_up_number%'
     OR (SELECT status FROM public.leads WHERE id = v_new) <> 'Will Inform' THEN
    failures := failures || format(E'\n  move to Previous Client without number: %s %s', v_state, v_message);
  END IF;
  v_state := NULL;
  BEGIN
    UPDATE public.leads SET status = 'Previous Client' WHERE id = v_new;   -- the CHECK is the authority
  EXCEPTION WHEN check_violation THEN v_state := SQLSTATE;
  END;
  IF v_state IS DISTINCT FROM '23514' THEN failures := failures || E'\n  direct move to Previous Client without number not refused'; END IF;

  -- Moved on: the number is kept and can no longer be changed or cleared.
  PERFORM public.update_lead_with_history(v_id, 'Previous Client', '{"status": "Interested"}'::jsonb,
    '[{"type": "status", "text": "Status changed from Previous Client to Interested"}]'::jsonb);
  IF (SELECT follow_up_number FROM public.leads WHERE id = v_id) IS DISTINCT FROM 8 THEN
    failures := failures || E'\n  number not kept after moving on';
  END IF;
  v_state := NULL;
  BEGIN
    PERFORM public.update_lead_with_history(v_id, 'Interested', '{"follow_up_number": 9}'::jsonb, '[{"type": "update", "text": "x"}]'::jsonb);
  EXCEPTION WHEN OTHERS THEN v_state := SQLSTATE;
  END;
  IF v_state IS DISTINCT FROM 'P0001' THEN failures := failures || format(E'\n  change after moving on: %s', v_state); END IF;
  v_state := NULL;
  BEGIN
    UPDATE public.leads SET follow_up_number = NULL WHERE id = v_id;
  EXCEPTION WHEN OTHERS THEN v_state := SQLSTATE;
  END;
  IF v_state IS DISTINCT FROM 'P0001' OR (SELECT follow_up_number FROM public.leads WHERE id = v_id) IS DISTINCT FROM 8 THEN
    failures := failures || E'\n  clearing after moving on was not refused';
  END IF;
  -- Other fields of that lead stay editable.
  PERFORM public.update_lead_with_history(v_id, 'Interested', '{"notes": "still editable"}'::jsonb,
    '[{"type": "update", "text": "Lead details updated"}]'::jsonb);

  IF failures <> '' THEN RAISE EXCEPTION 'FAIL T3:%', failures; END IF;
  RAISE NOTICE 'PASS T3: follow-up number required for Previous Client, 0..999, only set there, kept afterwards';
END
$$;

/* ---------------------------------------------------------------------------------------------
   T4. list_leads_by_date in clinic days (Asia/Kolkata = UTC+05:30)
   --------------------------------------------------------------------------------------------- */
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);
INSERT INTO public.leads (full_name, phone, status, created_at, next_follow_up_at) VALUES
  -- 15 Dec 23:59:59 IST / 16 Dec 00:00 IST / 16 Dec 23:59:59 IST / 17 Dec 00:00 IST
  ('T1M date a', '+918800004001', 'Will Inform', '2026-12-15 18:29:59+00', '2026-12-15 18:29:59+00'),
  ('T1M date b', '+918800004002', 'Will Inform', '2026-12-15 18:30:00+00', '2026-12-15 18:30:00+00'),
  ('T1M date c', '+918800004003', 'Will Inform', '2026-12-16 18:29:59+00', NULL),
  ('T1M date d', '+918800004004', 'Will Inform', '2026-12-16 18:30:00+00', '2026-12-16 18:30:00+00');

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a161-000000000001","role":"authenticated"}', true);
DO $$
DECLARE
  failures text := '';
  v_case record;
  v_got text;
BEGIN
  FOR v_case IN SELECT * FROM (VALUES
      ('created_at',        '2026-12-16'::date, '2026-12-16'::date, 'b,c'),
      ('created_at',        '2026-12-15',       '2026-12-15',       'a'),
      ('created_at',        '2026-12-16',       NULL,               'b,c,d'),
      ('created_at',        NULL,               '2026-12-15',       'a'),
      ('created_at',        '2026-12-15',       '2026-12-17',       'a,b,c,d'),
      ('next_follow_up_at', '2026-12-16',       '2026-12-16',       'b'),
      ('next_follow_up_at', '2026-12-15',       NULL,               'a,b,d'),
      ('next_follow_up_at', NULL,               '2026-12-17',       'a,b,d')) AS c(field, d_from, d_to, expected) LOOP
    SELECT string_agg(right(l.full_name, 1), ',' ORDER BY l.full_name) INTO v_got
    FROM public.list_leads_by_date(v_case.field, v_case.d_from, v_case.d_to) AS l
    WHERE l.full_name LIKE 'T1M date %';
    IF v_got IS DISTINCT FROM v_case.expected THEN
      failures := failures || format(E'\n  %s %s..%s: got %s, expected %s', v_case.field, v_case.d_from, v_case.d_to, v_got, v_case.expected);
    END IF;
  END LOOP;

  -- Order: newest created first; next follow-up soonest first.
  SELECT string_agg(right(l.full_name, 1), ',') INTO v_got
  FROM public.list_leads_by_date('created_at', '2026-12-15', '2026-12-17') AS l WHERE l.full_name LIKE 'T1M date %';
  IF v_got IS DISTINCT FROM 'd,c,b,a' THEN failures := failures || format(E'\n  created order %s', v_got); END IF;
  SELECT string_agg(right(l.full_name, 1), ',') INTO v_got
  FROM public.list_leads_by_date('next_follow_up_at', '2026-12-15', '2026-12-17') AS l WHERE l.full_name LIKE 'T1M date %';
  IF v_got IS DISTINCT FROM 'a,b,d' THEN failures := failures || format(E'\n  follow-up order %s', v_got); END IF;

  -- Bad input: 22023.
  FOR v_case IN SELECT * FROM (VALUES ('updated_at', '2026-12-16'::date, NULL::date), (NULL, '2026-12-16', NULL),
                                      ('created_at', NULL, NULL), ('created_at', '2026-12-17', '2026-12-16')) AS c(field, d_from, d_to) LOOP
    BEGIN
      PERFORM public.list_leads_by_date(v_case.field, v_case.d_from, v_case.d_to);
      failures := failures || format(E'\n  accepted %s %s..%s', v_case.field, v_case.d_from, v_case.d_to);
    EXCEPTION WHEN invalid_parameter_value THEN NULL;
    END;
  END LOOP;

  IF failures <> '' THEN RAISE EXCEPTION 'FAIL T4 (staff):%', failures; END IF;
END
$$;

-- A signed-in user who is not active CRM staff sees no leads (the caller's RLS applies).
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a161-000000000002","role":"authenticated"}', true);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.list_leads_by_date('created_at', '2026-12-15', '2026-12-17')) THEN
    RAISE EXCEPTION 'FAIL T4: a non-member saw leads through list_leads_by_date';
  END IF;
END
$$;
RESET ROLE;
SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
DO $$
BEGIN
  BEGIN
    PERFORM public.list_leads_by_date('created_at', '2026-12-15', '2026-12-17');
    RAISE EXCEPTION 'FAIL T4: anon could call list_leads_by_date';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'PASS T4: clinic-day boundaries, open bounds, ordering, bad input, RLS, anon refused';
END
$$;
RESET ROLE;

/* ---------------------------------------------------------------------------------------------
   T5. Day 24 with a Previous Client lead: find, link, convert to the existing client
   --------------------------------------------------------------------------------------------- */
SELECT set_config('request.jwt.claims', '', true);
-- The earlier enquiry that became the client (as the owner: Confirmed creates its client).
INSERT INTO public.leads (id, full_name, phone, source, status, assigned_psychologist_id) VALUES
  ('00000000-0000-4000-c161-000000000001', 'T1M first visit', '+91 98800 16001', 'Other', 'Confirmed',
   '00000000-0000-4000-b161-000000000001');
-- Working hours every day, so the conversion can book two days ahead.
INSERT INTO public.psychologist_availability (psychologist_id, day_of_week, start_time, end_time, is_active)
SELECT '00000000-0000-4000-b161-000000000001', d, '08:00', '20:00', true FROM generate_series(1, 7) AS d;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a161-000000000001","role":"authenticated"}', true);
DO $$
DECLARE
  v_client uuid;
  v_lead uuid;
  v_result jsonb;
  v_service uuid;
  v_start timestamptz;
  failures text := '';
BEGIN
  SELECT id INTO v_client FROM public.clients WHERE lead_id = '00000000-0000-4000-c161-000000000001';
  IF v_client IS NULL THEN RAISE EXCEPTION 'FAIL T5 fixture: the first enquiry has no client'; END IF;

  -- The returning client's new enquiry, created in the CRM as Previous Client.
  INSERT INTO public.leads (full_name, phone, source, status, follow_up_number)
  VALUES ('T1M returning', '98800 16001', 'Other', 'Previous Client', 3) RETURNING id INTO v_lead;

  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(public.find_phone_matches('98800 16001', v_lead) -> 'clients') AS c
                 WHERE (c ->> 'id')::uuid = v_client) THEN
    failures := failures || E'\n  find_phone_matches did not find the existing client';
  END IF;

  v_result := public.link_lead_to_client(v_lead, v_client, 'Returning client');
  IF NOT EXISTS (SELECT 1 FROM public.lead_client_links WHERE lead_id = v_lead AND client_id = v_client) THEN
    failures := failures || format(E'\n  link_lead_to_client did not link: %s', v_result);
  END IF;

  SELECT id INTO v_service FROM public.services WHERE name = 'Individual counselling';
  v_start := (date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') + interval '2 days 10 hours') AT TIME ZONE 'Asia/Kolkata';
  v_result := public.convert_lead_to_existing_client(v_lead, 'Previous Client', v_client,
    '00000000-0000-4000-b161-000000000001', v_service, v_start);
  IF (SELECT status FROM public.leads WHERE id = v_lead) <> 'Confirmed'
     OR EXISTS (SELECT 1 FROM public.clients WHERE lead_id = v_lead)
     OR NOT EXISTS (SELECT 1 FROM public.appointments WHERE client_id = v_client AND starts_at = v_start)
     OR (SELECT follow_up_number FROM public.leads WHERE id = v_lead) IS DISTINCT FROM 3 THEN
    failures := failures || format(E'\n  conversion of a Previous Client lead: %s', v_result);
  END IF;

  IF failures <> '' THEN RAISE EXCEPTION 'FAIL T5:%', failures; END IF;
  RAISE NOTICE 'PASS T5: a Previous Client lead is matched, linked and converted to the existing client (no second client)';
END
$$;
RESET ROLE;

ROLLBACK;
