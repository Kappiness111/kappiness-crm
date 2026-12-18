-- Kappiness CRM: Task 5, the manual WhatsApp and call reminder workflow, against the CURRENT reminder rules
-- (202611130002, 20261204150000, 20261211150000, 20261212120000). No migration: this checks the database behaviour
-- the app relies on now that opening WhatsApp records nothing and staff tap "Mark as sent" themselves.
-- Owner: Aswathy (backend / database).
--
-- RUN ONLY ON A DISPOSABLE DATABASE. NEVER ON THE LIVE PROJECT. Dummy data only; nothing is sent anywhere.
-- Refuses to start unless  SET kappiness.test_env = 'disposable';  was run AND crm_staff_members is empty.
--
-- PRECONDITIONS: the production path (supabase/test-bootstrap/README.md, then every file in supabase/migrations in
-- production order: 202612040001 after 20261205120000).
--
-- One transaction, ending in ROLLBACK. Any failed assertion raises an exception ("FAIL ...").
--
-- WHAT IS COVERED
--   T0  timing settings: WhatsApp 48 h before, call 24 h before, call 1 h before
--   T1  a booking gets the three reminders, Pending, at those times, each with a 'Created' event; one booked less
--       than 48 h ahead has its WhatsApp due straight away
--   T2  WhatsApp: stays Pending until record_reminder_delivery('Sent'); then Sent with time, name and a history
--       event; a second "Mark as sent" (double tap, or two people) is refused and records nothing
--   T3  a response can only follow a Sent reminder; Confirmed is recorded with its history event
--   T4  call: "No answer" twice keeps it open and counts the tries; then the call is answered (Sent + Confirmed, as
--       the app does it); Wants to Reschedule and No Response on other reminders; a repeated answer is refused
--   T5  reschedule: the old appointment's Pending reminders are cancelled, Sent and answered ones and every event
--       are kept, and the new appointment gets its own three reminders
--   T6  cancellation: Pending reminders are cancelled, the Sent one stays Sent
--   T7  only CRM staff can record: a psychologist and a non-member are refused
-- Not here: two sessions at the same moment (needs two connections; see the Task 5 report), and the browser flow
-- itself (tests/reminder-send-flow.test.mjs).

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

/* T0. Timing settings */
DO $$
BEGIN
  IF (SELECT string_agg(reminder_number || '=' || offset_before_start::text, ',' ORDER BY reminder_number)
      FROM public.appointment_reminder_settings) IS DISTINCT FROM '1=48:00:00,2=24:00:00,3=01:00:00' THEN
    RAISE EXCEPTION 'FAIL T0: reminder timing %', (SELECT string_agg(reminder_number || '=' || offset_before_start::text, ',' ORDER BY reminder_number)
      FROM public.appointment_reminder_settings);
  END IF;
  RAISE NOTICE 'PASS T0: WhatsApp 48 h, call 24 h, call 1 h before';
END
$$;

/* ---------------------------------------------------------------------------------------------
   Fixtures (dummy people only)
   --------------------------------------------------------------------------------------------- */
SELECT set_config('request.jwt.claims', '', true);
INSERT INTO auth.users (id, email, aud, role) VALUES
  ('00000000-0000-4000-a500-000000000001', 'rm-staff@test.invalid',     'authenticated', 'authenticated'),
  ('00000000-0000-4000-a500-000000000002', 'rm-psych@test.invalid',     'authenticated', 'authenticated'),
  ('00000000-0000-4000-a500-000000000003', 'rm-nonmember@test.invalid', 'authenticated', 'authenticated');
INSERT INTO public.crm_staff_members (user_id, access_level, is_active) VALUES
  ('00000000-0000-4000-a500-000000000001', 'staff', true);
INSERT INTO public.psychologists (id, full_name, phone, is_active, auth_user_id) VALUES
  ('00000000-0000-4000-b500-00000000000a', 'RM Psychologist', '+910000500001', true, '00000000-0000-4000-a500-000000000002');
INSERT INTO public.psychologist_availability (psychologist_id, day_of_week, start_time, end_time, is_active)
SELECT '00000000-0000-4000-b500-00000000000a', d, '06:00', '22:00', true FROM generate_series(1, 7) AS d;
INSERT INTO public.services (name, duration_minutes, buffer_minutes, is_active) VALUES ('RM test session', 50, 10, true);
INSERT INTO public.leads (full_name, phone, source, status, assigned_psychologist_id)
SELECT 'RM Test Client ' || n, '+9166' || lpad(n::text, 8, '0'), 'Other', 'Confirmed', '00000000-0000-4000-b500-00000000000a'
FROM generate_series(1, 5) AS n;

CREATE FUNCTION pg_temp.at(p_day integer, p_time text) RETURNS timestamptz LANGUAGE sql STABLE AS $$
  SELECT ((date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') + make_interval(days => p_day) + p_time::time)
          AT TIME ZONE 'Asia/Kolkata');
$$;
CREATE TEMP TABLE _rm (key text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT, INSERT, UPDATE ON _rm TO authenticated;
-- The reminder of one fixture appointment.
CREATE FUNCTION pg_temp.rem(p_key text, p_number integer) RETURNS public.appointment_reminders LANGUAGE sql STABLE AS $$
  SELECT r.* FROM public.appointment_reminders AS r WHERE r.appointment_id = (SELECT id FROM _rm WHERE key = p_key)
  AND r.reminder_number = p_number;
$$;
CREATE FUNCTION pg_temp.events(p_reminder uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT coalesce(string_agg(event_type || ':' || coalesce(from_value, '') || '>' || coalesce(to_value, ''), ', ' ORDER BY event_seq), '')
  FROM public.appointment_reminder_events WHERE reminder_id = p_reminder;
$$;
-- The SQLSTATE and message of a statement that must fail ('' when it succeeded).
CREATE FUNCTION pg_temp.error_of(p_sql text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN '';
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE || ' ' || SQLERRM;
END
$$;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a500-000000000001","role":"authenticated"}', true);
DO $$
DECLARE
  svc uuid := (SELECT id FROM public.services WHERE name = 'RM test session');
  b record;
BEGIN
  FOR b IN SELECT * FROM (VALUES ('main', 4, '10:00', 1), ('soon', 1, '20:00', 2), ('resched', 5, '10:00', 3), ('cancel', 6, '10:00', 4))
           AS t(key, day, at, n) LOOP
    INSERT INTO _rm VALUES (b.key, (public.book_appointment(
      (SELECT id FROM public.clients WHERE full_name = 'RM Test Client ' || b.n), '00000000-0000-4000-b500-00000000000a',
      svc, pg_temp.at(b.day, b.at), NULL, NULL, NULL)).id);
  END LOOP;
END
$$;

/* T1. Three reminders at the configured times */
DO $$
DECLARE
  start timestamptz := (SELECT starts_at FROM public.appointments WHERE id = (SELECT id FROM _rm WHERE key = 'main'));
  soon timestamptz := (SELECT starts_at FROM public.appointments WHERE id = (SELECT id FROM _rm WHERE key = 'soon'));
BEGIN
  IF (SELECT string_agg(reminder_number || ':' || delivery_status || ':' || (start - due_at)::text, ',' ORDER BY reminder_number)
      FROM public.appointment_reminders WHERE appointment_id = (SELECT id FROM _rm WHERE key = 'main'))
     IS DISTINCT FROM '1:Pending:2 days,2:Pending:1 day,3:Pending:01:00:00' THEN
    RAISE EXCEPTION 'FAIL T1: reminders %', (SELECT string_agg(reminder_number || ':' || delivery_status || ':' || (start - due_at)::text, ',' ORDER BY reminder_number)
      FROM public.appointment_reminders WHERE appointment_id = (SELECT id FROM _rm WHERE key = 'main'));
  END IF;
  IF (SELECT string_agg(event_type, ',') FROM public.appointment_reminder_events WHERE reminder_id = (pg_temp.rem('main', 1)).id) <> 'Created' THEN
    RAISE EXCEPTION 'FAIL T1: events %', pg_temp.events((pg_temp.rem('main', 1)).id);
  END IF;
  -- Booked about a day ahead: the WhatsApp is due now, and the calls keep their order before the session.
  IF (pg_temp.rem('soon', 1)).due_at <> now() OR (pg_temp.rem('soon', 2)).due_at < now()
     OR (pg_temp.rem('soon', 3)).due_at <> soon - interval '1 hour' THEN
    RAISE EXCEPTION 'FAIL T1: late booking due times % / % / %', (pg_temp.rem('soon', 1)).due_at, (pg_temp.rem('soon', 2)).due_at, (pg_temp.rem('soon', 3)).due_at;
  END IF;
  RAISE NOTICE 'PASS T1: WhatsApp 2 days, call 1 day and call 1 hour before, all Pending; a late booking''s WhatsApp is due now';
END
$$;

/* T2. WhatsApp: Pending until "Mark as sent"; never twice */
DO $$
DECLARE
  r public.appointment_reminders;
  before_events text;
  err text;
BEGIN
  r := pg_temp.rem('main', 1);
  IF r.delivery_status <> 'Pending' OR r.sent_at IS NOT NULL OR r.delivery_updated_by_name IS NOT NULL THEN
    RAISE EXCEPTION 'FAIL T2: not Pending before it is marked: %', to_jsonb(r);
  END IF;
  r := public.record_reminder_delivery(r.id, 'Sent');
  IF r.delivery_status <> 'Sent' OR r.sent_at <> now() OR coalesce(r.delivery_updated_by_name, '') = '' THEN
    RAISE EXCEPTION 'FAIL T2: after Mark as sent: %', to_jsonb(r);
  END IF;
  before_events := pg_temp.events(r.id);
  IF before_events NOT LIKE 'Created:%, Delivery status:Pending>Sent' THEN RAISE EXCEPTION 'FAIL T2: events %', before_events; END IF;
  err := pg_temp.error_of(format('SELECT public.record_reminder_delivery(%L, ''Sent'')', r.id));
  IF err <> 'P0001 This reminder is already Sent.' THEN RAISE EXCEPTION 'FAIL T2: second Mark as sent: %', err; END IF;
  IF pg_temp.events(r.id) <> before_events OR (pg_temp.rem('main', 1)).sent_at <> r.sent_at THEN
    RAISE EXCEPTION 'FAIL T2: the second tap changed something';
  END IF;
  RAISE NOTICE 'PASS T2: Pending until marked; Sent with time, name and history; a second Mark as sent is refused';
END
$$;

/* T3. A response only after the reminder was sent */
DO $$
DECLARE
  r public.appointment_reminders;
  err text;
BEGIN
  err := pg_temp.error_of(format('SELECT public.record_reminder_response(%L, ''Confirmed'')', (pg_temp.rem('main', 2)).id));
  IF err NOT LIKE 'P0001 Record that this reminder was sent before recording the client''s response (it is Pending).' THEN
    RAISE EXCEPTION 'FAIL T3: response on a Pending reminder: %', err;
  END IF;
  r := public.record_reminder_response((pg_temp.rem('main', 1)).id, 'Confirmed');
  IF r.client_response <> 'Confirmed' OR r.responded_at IS NULL OR pg_temp.events(r.id) NOT LIKE '%, Client response:>Confirmed' THEN
    RAISE EXCEPTION 'FAIL T3: Confirmed: % %', to_jsonb(r), pg_temp.events(r.id);
  END IF;
  RAISE NOTICE 'PASS T3: no response before Sent; Confirmed recorded with its history';
END
$$;

/* T4. Calls: no answer and retries, then the answer */
DO $$
DECLARE
  r public.appointment_reminders;
  err text;
BEGIN
  r := public.record_reminder_no_answer((pg_temp.rem('main', 2)).id);
  r := public.record_reminder_no_answer(r.id);
  IF r.delivery_status <> 'Failed' OR r.failure_reason <> 'No answer (2)' THEN RAISE EXCEPTION 'FAIL T4: no answer x2: %', to_jsonb(r); END IF;
  -- Answered on the third try (what the app's Confirmed button does: Sent, then the response).
  r := public.record_reminder_delivery(r.id, 'Sent');
  r := public.record_reminder_response(r.id, 'Confirmed');
  IF r.delivery_status <> 'Sent' OR r.client_response <> 'Confirmed' OR r.failure_reason <> 'No answer (2)' THEN
    RAISE EXCEPTION 'FAIL T4: answered: %', to_jsonb(r);
  END IF;
  IF pg_temp.events(r.id) NOT LIKE 'Created:%, Delivery status:Pending>Failed, Delivery status:Failed>Failed, Delivery status:Failed>Sent, Client response:>Confirmed'
     AND pg_temp.events(r.id) NOT LIKE 'Created:%, Delivery status:Pending>Failed, Delivery status:Failed>Sent, Client response:>Confirmed' THEN
    RAISE EXCEPTION 'FAIL T4: call history %', pg_temp.events(r.id);
  END IF;
  err := pg_temp.error_of(format('SELECT public.record_reminder_no_answer(%L)', r.id));
  IF err <> 'P0001 This reminder is already Sent.' THEN RAISE EXCEPTION 'FAIL T4: no answer after the answer: %', err; END IF;
  err := pg_temp.error_of(format('SELECT public.record_reminder_response(%L, ''Confirmed'')', r.id));
  IF err <> 'P0001 This response is already recorded.' THEN RAISE EXCEPTION 'FAIL T4: repeated answer: %', err; END IF;

  r := public.record_reminder_delivery((pg_temp.rem('main', 3)).id, 'Sent');
  r := public.record_reminder_response(r.id, 'Wants to Reschedule');
  IF r.client_response <> 'Wants to Reschedule' THEN RAISE EXCEPTION 'FAIL T4: Wants to Reschedule: %', to_jsonb(r); END IF;
  r := public.record_reminder_delivery((pg_temp.rem('soon', 1)).id, 'Sent');
  r := public.record_reminder_response(r.id, 'No Response');
  IF r.client_response <> 'No Response' THEN RAISE EXCEPTION 'FAIL T4: No Response: %', to_jsonb(r); END IF;
  RAISE NOTICE 'PASS T4: no answer x2 counted, answered and Confirmed; Wants to Reschedule and No Response recorded; repeats refused';
END
$$;

/* T5. Reschedule: pending reminders cancelled, history kept, new reminders for the new time */
DO $$
DECLARE
  old_id uuid := (SELECT id FROM _rm WHERE key = 'resched');
  sent_id uuid;
  new_id uuid;
  events_before integer;
BEGIN
  sent_id := (public.record_reminder_delivery((pg_temp.rem('resched', 1)).id, 'Sent')).id;
  PERFORM public.record_reminder_response(sent_id, 'Wants to Reschedule');
  events_before := (SELECT count(*) FROM public.appointment_reminder_events WHERE appointment_id = old_id);
  new_id := (public.reschedule_appointment(old_id, pg_temp.at(5, '15:00'), NULL, 'RM test: client asked')).id;
  IF (SELECT string_agg(reminder_number || ':' || delivery_status || ':' || coalesce(client_response, ''), ',' ORDER BY reminder_number)
      FROM public.appointment_reminders WHERE appointment_id = old_id) IS DISTINCT FROM '1:Sent:Wants to Reschedule,2:Cancelled:,3:Cancelled:' THEN
    RAISE EXCEPTION 'FAIL T5: old reminders %', (SELECT string_agg(reminder_number || ':' || delivery_status, ',' ORDER BY reminder_number)
      FROM public.appointment_reminders WHERE appointment_id = old_id);
  END IF;
  IF (SELECT count(*) FROM public.appointment_reminder_events WHERE appointment_id = old_id) < events_before + 2 THEN
    RAISE EXCEPTION 'FAIL T5: the old history was not kept';
  END IF;
  IF (SELECT string_agg(reminder_number || ':' || delivery_status, ',' ORDER BY reminder_number)
      FROM public.appointment_reminders WHERE appointment_id = new_id) IS DISTINCT FROM '1:Pending,2:Pending,3:Pending' THEN
    RAISE EXCEPTION 'FAIL T5: new appointment reminders';
  END IF;
  RAISE NOTICE 'PASS T5: reschedule cancels the old Pending reminders, keeps Sent ones and the history, and adds three new';
END
$$;

/* T6. Cancellation */
DO $$
DECLARE
  appt uuid := (SELECT id FROM _rm WHERE key = 'cancel');
BEGIN
  PERFORM public.record_reminder_delivery((pg_temp.rem('cancel', 1)).id, 'Sent');
  PERFORM public.cancel_appointment(appt, 'RM test: client cancelled');
  IF (SELECT string_agg(reminder_number || ':' || delivery_status, ',' ORDER BY reminder_number)
      FROM public.appointment_reminders WHERE appointment_id = appt) IS DISTINCT FROM '1:Sent,2:Cancelled,3:Cancelled' THEN
    RAISE EXCEPTION 'FAIL T6: %', (SELECT string_agg(reminder_number || ':' || delivery_status, ',' ORDER BY reminder_number)
      FROM public.appointment_reminders WHERE appointment_id = appt);
  END IF;
  RAISE NOTICE 'PASS T6: cancellation cancels Pending reminders and keeps the Sent one';
END
$$;

/* T7. Only CRM staff record reminders */
DO $$
DECLARE
  who text;
  err text;
  failures text := '';
BEGIN
  FOREACH who IN ARRAY ARRAY['00000000-0000-4000-a500-000000000002', '00000000-0000-4000-a500-000000000003'] LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', who, 'role', 'authenticated')::text, true);
    err := pg_temp.error_of(format('SELECT public.record_reminder_delivery(%L, ''Sent'')', (pg_temp.rem('soon', 2)).id));
    IF err NOT LIKE '42501 %' THEN failures := failures || format(E'\n  %s: %s', who, coalesce(nullif(err, ''), 'recorded')); END IF;
  END LOOP;
  PERFORM set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a500-000000000001","role":"authenticated"}', true);
  IF (pg_temp.rem('soon', 2)).delivery_status <> 'Pending' THEN failures := failures || E'\n  the reminder changed'; END IF;
  IF failures <> '' THEN RAISE EXCEPTION 'FAIL T7:%', failures; END IF;
  RAISE NOTICE 'PASS T7: a psychologist and a non-member cannot record a reminder';
END
$$;

ROLLBACK;
