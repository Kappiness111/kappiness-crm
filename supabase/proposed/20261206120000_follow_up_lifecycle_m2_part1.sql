-- Kappiness CRM: follow-up lifecycle, Milestone 2 part 1 — a missed appointment reopens its recommendation.
-- Owner: Aswathy (client follow-up tracking). Builds on 20261205120000 (Milestone 1) WITHOUT changing any of
-- Sariga's functions, tables, constraints or views, and without changing record_attendance or any booking,
-- confirmation, cancellation or rescheduling function.
--
-- STATUS: NOT APPLIED ANYWHERE. Reviewable artifact. Tested only on a disposable in-memory PGlite database
-- (supabase/tests/follow_up_lifecycle_m2_test.sql, supabase/tests/follow_up_lifecycle_test.sql). Do NOT deploy with
-- `supabase db push`. Deployment needs its own preflight / post-deploy reports and approval, and 20261205120000
-- must be applied first.
--
-- WHY
--   record_attendance marks a missed appointment Missed but leaves its recommendation 'Scheduled' and pointing at the
--   missed appointment. book_appointment refuses a recommendation that is not Open, so after a miss the follow-up
--   was booked WITHOUT its recommendation: the new appointment had no recommendation_id and no reminders
--   (_create_appointment_reminders only creates them for appointments with a recommendation). cancel_appointment
--   already reopens the recommendation on a cancellation; a miss now does the same.
--
-- WHAT THIS CHANGES
--   public._sync_follow_ups_for_appointment(uuid) (Milestone 1, internal, trigger-only) gains one step: when the
--   appointment it is called for is Missed, every recommendation with status 'Scheduled' AND appointment_id = that
--   appointment becomes status 'Open' with appointment_id NULL, and an append-only activity_log row is written
--   (entity_type 'recommendation', details.previous_appointment_id). Apart from that step and its one
--   loop variable, the function is the Milestone 1 body unchanged.
--
-- WHAT IS NOT CHANGED
--   No trigger is added, dropped or altered (the Milestone 1 trigger list stays exactly as it is). record_attendance,
--   book_appointment, confirm_appointment, cancel_appointment, reschedule_appointment, every follow_ups function,
--   record_session_follow_up_decision and all RLS policies and grants of existing objects are unchanged.
--   The missed appointment, its session and its own recommendation_id are never changed. No backfill: appointments
--   that were already Missed before this is applied keep their recommendations as they are
--   (see supabase/deploy/20261206130000_missed_before_deployment_diagnostic.sql, read-only). No unique constraint.
--   NOTE: the step runs only when a trigger fires for an appointment status CHANGE to Missed. Calling
--   _sync_follow_ups_for_appointment by hand (database owner only; not callable through the API) for an appointment
--   that was already Missed would reopen its recommendation too, so do not run a manual re-sync over old appointments
--   unless that backfill has been reviewed and approved.
--
-- PERMISSIONS
--   No new caller-facing function. The step runs inside whichever existing, permission-checked function recorded the
--   attendance (staff, or the appointment's own psychologist). _sync_follow_ups_for_appointment stays not executable
--   by anon or authenticated.
--
-- PREREQUISITES (checked below; the migration refuses to run otherwise)
--   20261205120000 applied with its sync function unchanged (md5 3198b4f4...), or exactly this migration's own
--   version on a re-run (md5 bc25e003...); any other body is refused. The functions whose statement order the sync
--   relies on must be byte-identical to the repository (md5 of the body).
--
-- ROLLBACK (restores the Milestone 1 behaviour; recommendations already reopened stay Open; activity_log rows stay)
--   Run only these two statements, in one transaction:
--     1. copied unchanged from 20261205120000, the single statement
--          CREATE OR REPLACE FUNCTION public._sync_follow_ups_for_appointment(p_appointment_id uuid) ... AS $$ ... $$;
--        (section 1 of that file; nothing else from section 1: not _log_follow_up_sync, not the
--        trigger function, not the DROP / CREATE TRIGGER statements, which this migration never changed);
--     2. REVOKE ALL ON FUNCTION public._sync_follow_ups_for_appointment(uuid) FROM PUBLIC, anon, authenticated;
--        (this function's part of the section 5 REVOKE of 20261205120000).
--   Then check that md5(replace(prosrc, E'\r', '')) of the function is 3198b4f4511929fe94cf58cbf943efba.
--   Do not re-run the whole of 20261205120000 or its section 1.
--
-- Safe to re-run: a second run finds this file's own function body (exact md5) and replaces it with the same body.

BEGIN;

/* =====================================================================
   0. Prerequisites and fingerprints
   ===================================================================== */
DO $$
DECLARE
  r record;
  v_body text;
  v_triggers text;
BEGIN
  IF to_regprocedure('public._sync_follow_ups_for_appointment(uuid)') IS NULL
     OR to_regprocedure('public.follow_ups_lifecycle_trigger()') IS NULL
     OR to_regclass('public.follow_up_recommendations_with_state') IS NULL THEN
    RAISE EXCEPTION 'Apply 20261205120000 (Milestone 1) first.';
  END IF;

  SELECT string_agg(t.tgname::text, ',' ORDER BY t.tgname) INTO v_triggers
  FROM pg_trigger AS t
  WHERE NOT t.tgisinternal AND t.tgname IN ('appointments_sync_follow_ups', 'appointments_sync_follow_ups_replacement',
    'sessions_sync_follow_ups_insert', 'sessions_sync_follow_ups_status');
  IF v_triggers IS DISTINCT FROM 'appointments_sync_follow_ups,appointments_sync_follow_ups_replacement,sessions_sync_follow_ups_insert,sessions_sync_follow_ups_status' THEN
    RAISE EXCEPTION 'Milestone 1 sync triggers are not all present (%). Apply 20261205120000 first.', v_triggers;
  END IF;

  -- The sync step relies on record_attendance updating the appointment (status Missed) before the session, and on
  -- cancel_appointment / reschedule_appointment / book_appointment handling recommendations as in the repository.
  FOR r IN SELECT * FROM (VALUES
    ('public.record_attendance(uuid,boolean,text)',                           'b5acfeb14dad087caf5c38438d612a48'),
    ('public.book_appointment(uuid,uuid,uuid,timestamptz,text,uuid,text)',    '0c25ffb3cfa622fdeb53041a496b7ade'),
    ('public.cancel_appointment(uuid,text)',                                  'ac4778a4b105e7e242dc6db37bbdfd37'),
    ('public.reschedule_appointment(uuid,timestamptz,uuid,text)',             'b2dfe8c23125444174baece37fdc9bb1'),
    ('public.confirm_follow_up_slot(uuid)',                                   '4fd37a52584daf63cf721a5e3ca12790'),
    ('public.record_session_follow_up_decision(uuid,boolean,text,date,text)', '6cacf78f0871f9351af70aabe5a1d475'),
    ('public.follow_ups_lifecycle_trigger()',                                 '4413cdff85328a6c0ed0063311a8299c'),
    ('public._log_follow_up_sync(public.follow_ups,text,jsonb)',              'eadb6afd4b472e8aaf9d4eb59cd9c580')
  ) AS v(sig, md5) LOOP
    IF to_regprocedure(r.sig) IS NULL THEN
      RAISE EXCEPTION 'Missing function %.', r.sig;
    END IF;
    SELECT replace(p.prosrc, E'\r', '') INTO v_body FROM pg_proc AS p WHERE p.oid = to_regprocedure(r.sig);
    IF md5(v_body) <> r.md5 THEN
      RAISE EXCEPTION '% differs from the repository version (md5 %). Review before applying.', r.sig, md5(v_body);
    END IF;
  END LOOP;

  -- The function replaced below must be exactly the Milestone 1 version (first run) or exactly this migration's own
  -- version (re-run). Any other body, including a later migration's (for example Milestone 2 part 2), is refused so
  -- that re-running this file can never overwrite it.
  SELECT replace(p.prosrc, E'\r', '') INTO v_body FROM pg_proc AS p
  WHERE p.oid = to_regprocedure('public._sync_follow_ups_for_appointment(uuid)');
  IF md5(v_body) NOT IN ('3198b4f4511929fe94cf58cbf943efba',   -- 20261205120000 (Milestone 1)
                         'bc25e00345413ea047b6d1c265545be0') THEN -- 20261206120000 (this file, section 1)
    RAISE EXCEPTION '_sync_follow_ups_for_appointment is neither the 20261205120000 nor the 20261206120000 version (md5 %). Review before applying.', md5(v_body);
  END IF;
END
$$;

/* =====================================================================
   1. Sync: a missed appointment also reopens its recommendation
   ===================================================================== */
-- Internal: bring every OPEN Type A follow-up linked to p_appointment_id in step with that appointment, and (part 1)
-- reopen the recommendation of a missed appointment. Idempotent. Returns the number of rows changed. Trigger-only.
CREATE OR REPLACE FUNCTION public._sync_follow_ups_for_appointment(p_appointment_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  appt public.appointments%ROWTYPE;
  nxt public.appointments%ROWTYPE;
  ses public.sessions%ROWTYPE;
  f public.follow_ups%ROWTYPE;
  v_current uuid := p_appointment_id;
  v_changed integer := 0;
  v_hops integer := 0;
  v_next_session uuid;
  v_rec record;
BEGIN
  WHILE v_current IS NOT NULL AND v_hops < 50 LOOP
    v_hops := v_hops + 1;
    SELECT * INTO appt FROM public.appointments WHERE id = v_current;
    IF NOT FOUND THEN
      RETURN v_changed;
    END IF;
    v_current := NULL;

    -- Milestone 2 part 1 (20261206120000), marker kappiness-m2p1:missed-reopens-recommendation.
    -- A Missed appointment reopens the recommendation booked on it, exactly as cancel_appointment already does for
    -- a cancellation, so it can be booked again (book_appointment only accepts an Open recommendation) and the new
    -- appointment is linked to it and gets its reminders. Only recommendations still 'Scheduled' on THIS appointment
    -- change; the missed appointment keeps its own recommendation_id (history). Idempotent: a second call finds no
    -- 'Scheduled' recommendation on the appointment and changes nothing. Runs whether or not a follow-up row exists.
    IF appt.status = 'Missed' THEN
      FOR v_rec IN
        UPDATE public.follow_up_recommendations AS r
          SET status = 'Open', appointment_id = NULL, updated_at = now()
          WHERE r.appointment_id = appt.id AND r.status = 'Scheduled'
          RETURNING r.id, r.client_id, r.psychologist_id, r.session_id
      LOOP
        INSERT INTO public.activity_log (entity_type, entity_id, action, actor, actor_name, details, client_id, psychologist_id)
        VALUES ('recommendation', v_rec.id, 'Recommendation reopened: appointment missed', auth.uid(), public.current_actor_name(),
                jsonb_build_object('previous_appointment_id', appt.id, 'session_id', v_rec.session_id,
                                   'source', 'follow_up_lifecycle_sync'),
                v_rec.client_id, v_rec.psychologist_id);
        v_changed := v_changed + 1;
      END LOOP;
    END IF;

    FOR f IN
      SELECT * FROM public.follow_ups
      WHERE appointment_id = appt.id AND follow_up_type = 'Type A'
        AND status NOT IN ('Completed', 'No Follow-up Required')
      ORDER BY created_at, id
      FOR UPDATE
    LOOP
      IF appt.status = 'Rescheduled' THEN
        -- The replacement is inserted after the original is marked Rescheduled; until it exists, wait.
        SELECT * INTO nxt FROM public.appointments WHERE rescheduled_from_id = appt.id;
        IF NOT FOUND THEN
          CONTINUE;
        END IF;
        SELECT s.id INTO v_next_session FROM public.sessions AS s WHERE s.appointment_id = nxt.id;
        UPDATE public.follow_ups
          SET appointment_id = nxt.id,
              session_id = v_next_session,
              psychologist_id = nxt.psychologist_id,
              proposed_starts_at = CASE WHEN status IN ('Tentative', 'Pending Confirmation') THEN proposed_starts_at ELSE nxt.starts_at END,
              proposed_ends_at = CASE WHEN status IN ('Tentative', 'Pending Confirmation') THEN proposed_ends_at ELSE nxt.ends_at END,
              proposed_blocked_until = CASE WHEN status IN ('Tentative', 'Pending Confirmation') THEN proposed_blocked_until ELSE nxt.blocked_until END,
              due_on = (nxt.starts_at AT TIME ZONE public.clinic_timezone())::date,
              updated_by = auth.uid(), updated_by_name = public.current_actor_name(), updated_at = now()
          WHERE id = f.id
          RETURNING * INTO f;
        PERFORM public._log_follow_up_sync(f, 'Follow-up moved to rescheduled appointment',
          jsonb_build_object('previous_appointment_id', appt.id, 'previous_session_id',
                             (SELECT s.id FROM public.sessions AS s WHERE s.appointment_id = appt.id),
                             'appointment_id', nxt.id, 'session_id', v_next_session));
        v_changed := v_changed + 1;
        v_current := nxt.id; -- follow the chain (the replacement may itself have changed in this transaction)

      ELSIF appt.status IN ('Cancelled', 'Missed') THEN
        UPDATE public.follow_ups
          SET appointment_id = NULL,
              session_id = NULL,
              proposed_starts_at = CASE WHEN status IN ('Tentative', 'Pending Confirmation') THEN proposed_starts_at END,
              proposed_ends_at = CASE WHEN status IN ('Tentative', 'Pending Confirmation') THEN proposed_ends_at END,
              proposed_blocked_until = CASE WHEN status IN ('Tentative', 'Pending Confirmation') THEN proposed_blocked_until END,
              proposed_service_id = CASE WHEN status IN ('Tentative', 'Pending Confirmation') THEN proposed_service_id END,
              confirmation_status = CASE WHEN status IN ('Tentative', 'Pending Confirmation') THEN confirmation_status ELSE 'Not Requested' END,
              updated_by = auth.uid(), updated_by_name = public.current_actor_name(), updated_at = now()
          WHERE id = f.id
          RETURNING * INTO f;
        PERFORM public._log_follow_up_sync(f,
          CASE appt.status WHEN 'Missed' THEN 'Follow-up reopened: appointment missed'
                           ELSE 'Follow-up reopened: appointment cancelled' END,
          jsonb_build_object('previous_appointment_id', appt.id, 'previous_session_id',
                             (SELECT s.id FROM public.sessions AS s WHERE s.appointment_id = appt.id),
                             'appointment_status', appt.status));
        v_changed := v_changed + 1;

      ELSIF appt.status = 'Completed' THEN
        SELECT * INTO ses FROM public.sessions WHERE appointment_id = appt.id;
        IF NOT FOUND OR ses.status <> 'Completed' THEN
          -- record_attendance updates the session right after the appointment; the session trigger finishes this.
          CONTINUE;
        END IF;
        IF ses.session_type = 'Follow-up' THEN
          UPDATE public.follow_ups
            SET status = 'Completed', session_id = ses.id,
                notes = left(concat_ws(E'\n', notes,
                  format('Closed automatically: the linked Follow-up session on %s was attended.',
                         to_char(ses.starts_at AT TIME ZONE public.clinic_timezone(), 'DD Mon YYYY'))), 2000),
                closed_at = now(), closed_by = auth.uid(), closed_by_name = public.current_actor_name(),
                updated_by = auth.uid(), updated_by_name = public.current_actor_name(), updated_at = now()
            WHERE id = f.id
            RETURNING * INTO f;
          PERFORM public._log_follow_up_sync(f, 'Follow-up completed: linked Follow-up session attended',
            jsonb_build_object('appointment_id', appt.id, 'session_id', ses.id));
          v_changed := v_changed + 1;
        ELSIF NOT EXISTS (
          SELECT 1 FROM public.activity_log AS l
          WHERE l.entity_type = 'follow_up' AND l.entity_id = f.id
            AND l.action = 'Follow-up needs review: attended session is not Follow-up'
            AND l.details ->> 'session_id' = ses.id::text
        ) THEN
          -- Agreed rule: only a completed linked session of type 'Follow-up' satisfies the requirement.
          PERFORM public._log_follow_up_sync(f, 'Follow-up needs review: attended session is not Follow-up',
            jsonb_build_object('appointment_id', appt.id, 'session_id', ses.id, 'session_type', ses.session_type));
        END IF;

      ELSIF appt.status IN ('Scheduled', 'Confirmed') THEN
        -- Fill the session link once the replacement session exists (reschedule inserts it last).
        SELECT s.id INTO v_next_session FROM public.sessions AS s WHERE s.appointment_id = appt.id;
        IF v_next_session IS NOT NULL AND f.session_id IS DISTINCT FROM v_next_session THEN
          UPDATE public.follow_ups
            SET session_id = v_next_session,
                updated_by = auth.uid(), updated_by_name = public.current_actor_name(), updated_at = now()
            WHERE id = f.id;
          v_changed := v_changed + 1;
        END IF;
      END IF;
    END LOOP;
  END LOOP;
  RETURN v_changed;
END;
$$;

-- CREATE OR REPLACE keeps the Milestone 1 privileges; restated so the self-check is authoritative.
REVOKE ALL ON FUNCTION public._sync_follow_ups_for_appointment(uuid) FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION public._sync_follow_ups_for_appointment(uuid) IS
  'Keeps open Type A follow_ups in step with their linked appointment (attended / missed / cancelled / rescheduled) and reopens the recommendation of a missed appointment. Internal; called by triggers (20261205120000, 20261206120000).';

/* =====================================================================
   2. Self-check
   ===================================================================== */
-- Trigger inventory = the verified production inventory (5 Dec 2026): Sariga's 202612040001 ran after
-- 20261205120000, so appointments_sync_follow_ups calls Sariga's follow_ups_sync_from_appointment, not M1's
-- function. Every trigger accepted beyond the Milestone 1 list is pinned to its table, function and the
-- production body fingerprint; any other trigger, or any change to these, still fails.
DO $$
DECLARE
  v text;
  r record;
BEGIN
  IF position('kappiness-m2p1:missed-reopens-recommendation' IN
              (SELECT prosrc FROM pg_proc WHERE oid = 'public._sync_follow_ups_for_appointment(uuid)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'Self-check: the sync function was not replaced.';
  END IF;
  SELECT string_agg(t.tgname::text, ',' ORDER BY t.tgname) INTO v
  FROM pg_trigger AS t WHERE t.tgrelid = 'public.appointments'::regclass AND NOT t.tgisinternal;
  IF v IS DISTINCT FROM 'appointments_before_write,appointments_cancel_pending_reminders,appointments_create_reminders,appointments_log_status,appointments_respect_follow_up_holds,appointments_sync_follow_ups,appointments_sync_follow_ups_insert,appointments_sync_follow_ups_replacement' THEN
    RAISE EXCEPTION 'Self-check: appointments triggers changed (%)', v;
  END IF;
  SELECT string_agg(t.tgname::text, ',' ORDER BY t.tgname) INTO v
  FROM pg_trigger AS t WHERE t.tgrelid = 'public.sessions'::regclass AND NOT t.tgisinternal;
  IF v IS DISTINCT FROM 'sessions_audit_session_type,sessions_force_follow_up_type,sessions_link_follow_ups,sessions_log_status,sessions_log_status_insert,sessions_sync_follow_ups_insert,sessions_sync_follow_ups_status' THEN
    RAISE EXCEPTION 'Self-check: sessions triggers changed (%)', v;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_trigger AS t WHERE t.tgrelid IN ('public.follow_ups'::regclass,
               'public.follow_up_recommendations'::regclass, 'public.session_follow_up_decisions'::regclass)
             AND NOT t.tgisinternal
             AND (t.tgrelid, t.tgname::text) NOT IN (('public.follow_ups'::regclass, 'follow_ups_mark_session_type'),
               ('public.session_follow_up_decisions'::regclass, 'session_follow_up_decisions_clear_reason'))) THEN
    RAISE EXCEPTION 'Self-check: unexpected trigger on follow_ups, follow_up_recommendations or session_follow_up_decisions.';
  END IF;
  -- sessions_sync_follow_ups_status is pinned too: on production it is the trigger that runs the missed step
  -- (record_attendance sets the session Missed after the appointment), because appointments_sync_follow_ups no
  -- longer calls the Milestone 1 function.
  FOR r IN SELECT * FROM (VALUES
    ('public.appointments',                'appointments_sync_follow_ups',             'follow_ups_sync_from_appointment',         '22f12bbe8296d4f15f70a893748667de'),
    ('public.appointments',                'appointments_sync_follow_ups_insert',      'follow_ups_sync_from_appointment',         '22f12bbe8296d4f15f70a893748667de'),
    ('public.appointments',                'appointments_sync_follow_ups_replacement', 'follow_ups_lifecycle_trigger',             '4413cdff85328a6c0ed0063311a8299c'),
    ('public.sessions',                    'sessions_sync_follow_ups_status',          'follow_ups_lifecycle_trigger',             '4413cdff85328a6c0ed0063311a8299c'),
    ('public.sessions',                    'sessions_force_follow_up_type',            'sessions_force_follow_up_type',            '7b40ef88ff874debdb311a5b6a9f9058'),
    ('public.sessions',                    'sessions_link_follow_ups',                 'sessions_link_follow_ups',                 '43ecf4aefa76a6bd594d80ed3cbd436d'),
    ('public.follow_ups',                 'follow_ups_mark_session_type',             'follow_ups_mark_session_type',             'ba1bb4c02ad7ba3651b3760495282048'),
    ('public.session_follow_up_decisions', 'session_follow_up_decisions_clear_reason', 'session_follow_up_decisions_clear_reason', '0156b31d782ba19f93015f0e8c4ef08d')
  ) AS x(tbl, tg, fn, md5) LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_trigger AS t JOIN pg_proc AS p ON p.oid = t.tgfoid
                   WHERE t.tgrelid = r.tbl::regclass AND t.tgname = r.tg AND NOT t.tgisinternal
                     AND p.pronamespace = 'public'::regnamespace AND p.proname = r.fn
                     AND md5(replace(p.prosrc, E'\r', '')) = r.md5) THEN
      RAISE EXCEPTION 'Self-check: trigger % on % is missing or no longer calls public.% (md5 %).', r.tg, r.tbl, r.fn, r.md5;
    END IF;
  END LOOP;
  IF has_function_privilege('authenticated', 'public._sync_follow_ups_for_appointment(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public._sync_follow_ups_for_appointment(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Self-check: the sync function must not be executable through the API.';
  END IF;
END
$$;

COMMIT;
