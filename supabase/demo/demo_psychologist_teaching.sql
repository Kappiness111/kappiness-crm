-- TEACHING DATA for the psychologist dashboard (Dr Annie). NOT a migration: run by hand in the SQL editor.
-- Everything is placed around the moment you run it (today and the current hour), so run it on the teaching day,
-- ideally a few hours into the working day. The "in session" client starts within the last hour. To run it again on another day, first run
-- demo_psychologist_teaching_cleanup.sql. demo_cleanup.sql also removes it (same '[Demo data]' tag).
--
-- Tags: lead notes start with '[Demo data] Teaching', phones start with +91 90000 2, appointment notes and
-- leave/blocked-time reasons start with '[Demo data] Teaching'.
--
-- What each client shows (all with Dr Annie):
--   My day / Sessions (today)
--     Asha Varghese    long-term client: 4 earlier sessions + today's, notes written, follow-up decided and booked
--     Ben Mathew       done today, notes written, follow-up decision NOT made yet (Follow-ups > decisions)
--     Chitra Nair      done today, notes NOT written yet
--     Deepak Jose      missed today; staff have a "call to rebook" task
--     Elsa Thomas      in session right now (arrived and started), assessment session
--     Farhan Ali       next client, confirmed; WhatsApp reminder sent and confirmed by the client
--     Gita Menon       later today, first session (Initial), not confirmed yet
--     Hari Krishnan    later today but cancelled by the client; rebooked for tomorrow
--   Other days
--     Lina Joseph      yesterday's session still has no attendance (past, not marked)
--     Manu Prakash     rescheduled: the old time is crossed out, new time in two days
--     Isha & Jacob     couples session (2 hours) next week; a held slot is waiting for their confirmation
--     Neha Saji        a follow-up slot is held (tentative) in three days
--     Omar Khan        follow-up needed in ten days, time not set yet
--     Priya Raj        staff follow-up call is overdue; the client did not answer
--     Kiran Das        finished: no more follow-ups needed (reason recorded); client marked inactive
--   Follow-ups > recommendations: open, overdue, scheduled, completed and dismissed, with Normal/High/Urgent priority
--   My availability: one blocked afternoon, and leave requests that are pending, approved, declined and withdrawn
-- Phones are dummy numbers.

CREATE OR REPLACE FUNCTION pg_temp.ist(d date, t time) RETURNS timestamptz LANGUAGE sql AS $f$ SELECT (d + t) AT TIME ZONE 'Asia/Kolkata' $f$;

CREATE OR REPLACE FUNCTION pg_temp.client(p_name text, p_phone text, p_service text, p_psy uuid, p_story text, p_days_ago integer)
RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid; c uuid;
BEGIN
  INSERT INTO public.leads (full_name, phone, email, source, assigned_staff, status, created_at, updated_at, city,
    preferred_language, preferred_contact, best_time, service_interest, priority, notes, contact_method, assigned_psychologist_id)
  VALUES (p_name, p_phone, lower(replace(replace(p_name, ' & ', '.'), ' ', '.')) || '@example.com', 'Google Ad', 'Demo', 'Confirmed',
    now() - make_interval(days => p_days_ago), now() - make_interval(days => p_days_ago), 'Kochi', 'English', 'WhatsApp', 'Evening',
    p_service, 'Normal', '[Demo data] Teaching: ' || p_story, 'WhatsApp', p_psy)
  RETURNING id INTO v;
  INSERT INTO public.lead_activities (lead_id, activity_type, staff_member, occurred_at, notes)
  VALUES (v, 'Lead created', 'Demo', now() - make_interval(days => p_days_ago), '[Demo data]');
  SELECT id INTO c FROM public.clients WHERE lead_id = v; -- created by the leads trigger
  RETURN c;
END $f$;

-- One appointment with its session. Returns the session id.
-- p_status: appointment status. Session status follows it (Completed / Missed / Cancelled, otherwise Scheduled).
-- p_step: 'arrived' (client here), 'started' (in session), 'done' (completed) for the session checklist.
CREATE OR REPLACE FUNCTION pg_temp.appt(p_client uuid, p_psy uuid, p_svc uuid, p_start timestamptz, p_status text, p_type text,
  p_step text DEFAULT NULL, p_note text DEFAULT NULL, p_from uuid DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v_appt uuid; v_sess uuid; s public.services%ROWTYPE; v_end timestamptz; v_sess_status text;
BEGIN
  SELECT * INTO s FROM public.services WHERE id = p_svc;
  v_end := p_start + make_interval(mins => s.duration_minutes);
  v_sess_status := CASE p_status WHEN 'Completed' THEN 'Completed' WHEN 'Missed' THEN 'Missed'
                                 WHEN 'Cancelled' THEN 'Cancelled' WHEN 'Rescheduled' THEN 'Cancelled' ELSE 'Scheduled' END;
  INSERT INTO public.appointments (client_id, psychologist_id, service_id, service_type, starts_at, ends_at, buffer_minutes,
    blocked_until, status, notes, created_by_name, confirmed_at, confirmed_by_name, cancelled_at, cancelled_by_name,
    cancellation_reason, rescheduled_from_id, attendance_marked_at, attendance_marked_by_name, created_at)
  VALUES (p_client, p_psy, s.id, s.name, p_start, v_end, s.buffer_minutes, v_end + make_interval(mins => s.buffer_minutes),
    p_status, '[Demo data] Teaching', 'Demo',
    CASE WHEN p_status IN ('Confirmed', 'Completed', 'Missed') THEN p_start - interval '1 day' END,
    CASE WHEN p_status IN ('Confirmed', 'Completed', 'Missed') THEN 'Demo' END,
    CASE WHEN p_status = 'Cancelled' THEN least(now(), p_start) - interval '2 hours' END,
    CASE WHEN p_status = 'Cancelled' THEN 'Demo' END,
    CASE WHEN p_status = 'Cancelled' THEN 'Client has a family emergency, asked to rebook' END,
    p_from,
    CASE WHEN p_status IN ('Completed', 'Missed') THEN p_start + interval '10 minutes' END,
    CASE WHEN p_status IN ('Completed', 'Missed') THEN 'Demo' END,
    least(now(), p_start) - interval '3 days')
  RETURNING id INTO v_appt;
  INSERT INTO public.sessions (appointment_id, client_id, psychologist_id, starts_at, ends_at, status, session_type, outcome, updated_by_name)
  VALUES (v_appt, p_client, p_psy, p_start, v_end, v_sess_status, p_type,
    CASE WHEN v_sess_status = 'Completed' THEN 'Session went well.' END, 'Demo')
  RETURNING id INTO v_sess;
  IF p_step IS NOT NULL THEN
    INSERT INTO public.session_checklists (appointment_id, session_id, client_id, psychologist_id, client_arrived, client_arrived_at,
      session_started, session_started_at, session_completed, session_completed_at, next_follow_up_discussed,
      next_follow_up_discussed_at, updated_by_name)
    VALUES (v_appt, v_sess, p_client, p_psy, true, p_start - interval '5 minutes',
      p_step IN ('started', 'done'), CASE WHEN p_step IN ('started', 'done') THEN p_start END,
      p_step = 'done', CASE WHEN p_step = 'done' THEN v_end END,
      p_step = 'done', CASE WHEN p_step = 'done' THEN v_end END, 'Demo');
  END IF;
  IF p_note IS NOT NULL THEN
    INSERT INTO public.session_notes (session_id, notes, updated_by_name) VALUES (v_sess, p_note, 'Dr Annie');
  END IF;
  RETURN v_sess;
END $f$;

CREATE OR REPLACE FUNCTION pg_temp.appt_of(p_session uuid) RETURNS uuid LANGUAGE sql AS $f$ SELECT appointment_id FROM public.sessions WHERE id = p_session $f$;

DO $$
DECLARE
  annie constant uuid := 'aceb61ed-22a6-4fa7-b16c-0148f105c533';
  annie_user uuid := (SELECT auth_user_id FROM public.psychologists WHERE id = 'aceb61ed-22a6-4fa7-b16c-0148f105c533');
  ind constant uuid := '0c2f2c00-70bc-469f-89ec-ecdd20c24e41'; -- Individual counselling 60 min
  cou constant uuid := '48f149c3-0b5e-46cc-811a-3b1f4809ed6e'; -- Couples counselling 120 min
  car constant uuid := '2ba72558-edff-4a25-9b09-295b48360388'; -- Career guidance 60 min
  d0 date := (now() AT TIME ZONE 'Asia/Kolkata')::date;     -- today
  t0 timestamptz := date_trunc('hour', now());               -- start of the current hour (the "in session" slot)
  asha uuid; ben uuid; chitra uuid; deepak uuid; elsa uuid; farhan uuid; gita uuid; hari uuid;
  lina uuid; manu uuid; isha uuid; neha uuid; omar uuid; priya uuid; kiran uuid;
  s uuid; s2 uuid; a uuid; f uuid; ex uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM public.leads WHERE notes LIKE '[Demo data] Teaching%') THEN
    RAISE EXCEPTION 'Teaching data is already loaded. Run demo_psychologist_teaching_cleanup.sql first.';
  END IF;

  asha   := pg_temp.client('Asha Varghese', '+91 90000 20001', 'Individual counselling', annie, 'Long-term client, weekly sessions.', 35);
  ben    := pg_temp.client('Ben Mathew', '+91 90000 20002', 'Individual counselling', annie, 'Follow-up decision still to be made.', 12);
  chitra := pg_temp.client('Chitra Nair', '+91 90000 20003', 'Career guidance', annie, 'Session notes still to be written.', 9);
  deepak := pg_temp.client('Deepak Jose', '+91 90000 20004', 'Individual counselling', annie, 'Missed today.', 8);
  elsa   := pg_temp.client('Elsa Thomas', '+91 90000 20005', 'Individual counselling', annie, 'In session now (assessment).', 6);
  farhan := pg_temp.client('Farhan Ali', '+91 90000 20006', 'Individual counselling', annie, 'Next client, confirmed.', 20);
  gita   := pg_temp.client('Gita Menon', '+91 90000 20007', 'Individual counselling', annie, 'First session later today.', 2);
  hari   := pg_temp.client('Hari Krishnan', '+91 90000 20008', 'Individual counselling', annie, 'Cancelled today, rebooked tomorrow.', 15);
  lina   := pg_temp.client('Lina Joseph', '+91 90000 20009', 'Individual counselling', annie, 'Yesterday''s attendance not marked.', 10);
  manu   := pg_temp.client('Manu Prakash', '+91 90000 20010', 'Career guidance', annie, 'Rescheduled session.', 11);
  isha   := pg_temp.client('Isha & Jacob', '+91 90000 20011', 'Couples counselling', annie, 'Couples counselling.', 18);
  neha   := pg_temp.client('Neha Saji', '+91 90000 20012', 'Individual counselling', annie, 'Follow-up slot held.', 13);
  omar   := pg_temp.client('Omar Khan', '+91 90000 20013', 'Individual counselling', annie, 'Follow-up time not set yet.', 16);
  priya  := pg_temp.client('Priya Raj', '+91 90000 20014', 'Individual counselling', annie, 'Overdue follow-up call.', 14);
  kiran  := pg_temp.client('Kiran Das', '+91 90000 20015', 'Career guidance', annie, 'Finished, no more sessions needed.', 25);

  -- Asha: a full history this month, then today's session with a booked follow-up next week
  PERFORM pg_temp.appt(asha, annie, ind, pg_temp.ist(d0 - 28, '10:00'), 'Completed', 'Initial', 'done', 'First session. Work stress and poor sleep for 3 months. Goals: sleep 7 hours, fewer panic moments at work.');
  PERFORM pg_temp.appt(asha, annie, ind, pg_temp.ist(d0 - 21, '10:00'), 'Completed', 'Regular', 'done', 'Practised box breathing. Started a sleep diary.');
  PERFORM pg_temp.appt(asha, annie, ind, pg_temp.ist(d0 - 14, '10:00'), 'Completed', 'Regular', 'done', 'Sleep diary shows 6 hours on average. Worked on worry time.');
  PERFORM pg_temp.appt(asha, annie, ind, pg_temp.ist(d0 - 7, '10:00'), 'Completed', 'Follow-up', 'done', 'One panic moment this week, handled with breathing. Good progress.');
  s := pg_temp.appt(asha, annie, ind, t0 - interval '5 hours', 'Completed', 'Follow-up', 'done', 'Sleeping 7 hours most nights. Plan: one more session, then monthly check-ins.');
  INSERT INTO public.session_follow_up_decisions (session_id, client_id, psychologist_id, follow_up_required, follow_up_purpose, follow_up_date, follow_up_details, updated_by, updated_by_name)
  VALUES (s, asha, annie, true, 'Next session', d0 + 7, 'Review sleep diary and plan monthly check-ins.', annie_user, 'Dr Annie');
  s2 := pg_temp.appt(asha, annie, ind, pg_temp.ist(d0 + 7, '10:00'), 'Confirmed', 'Follow-up');
  INSERT INTO public.follow_ups (follow_up_type, status, appointment_id, session_id, previous_session_id, client_id, psychologist_id, session_number,
    due_on, proposed_starts_at, proposed_ends_at, proposed_blocked_until, proposed_service_id, confirmation_status, notes, created_by_name, updated_by_name)
  SELECT 'Type A', 'Upcoming', a2.id, s2, s, asha, annie, 6, d0 + 7, a2.starts_at, a2.ends_at, a2.blocked_until, ind, 'Confirmed',
    'Next session booked.', 'Dr Annie', 'Demo'
  FROM public.appointments a2 WHERE a2.id = pg_temp.appt_of(s2);
  INSERT INTO public.follow_up_recommendations (session_id, client_id, psychologist_id, recommendation, recommended_date, priority, status, appointment_id, created_by_name)
  VALUES (s, asha, annie, 'Weekly session to review the sleep diary.', d0 + 7, 'Normal', 'Scheduled', pg_temp.appt_of(s2), 'Dr Annie');

  -- Ben: done today with notes, decision not made yet
  PERFORM pg_temp.appt(ben, annie, ind, pg_temp.ist(d0 - 12, '11:00'), 'Completed', 'Initial', 'done', 'Grief after losing his father. Low energy.');
  PERFORM pg_temp.appt(ben, annie, ind, t0 - interval '210 minutes', 'Completed', 'Follow-up', 'done', 'Talked about his father. Sleeping a little better. Needs to think about more sessions.');

  -- Chitra: done today, no notes yet
  PERFORM pg_temp.appt(chitra, annie, car, t0 - interval '140 minutes', 'Completed', 'Initial', 'done');

  -- Deepak: missed today, staff will call
  s := pg_temp.appt(deepak, annie, ind, t0 - interval '70 minutes', 'Missed', 'Follow-up');
  INSERT INTO public.follow_ups (follow_up_type, status, previous_session_id, client_id, psychologist_id, due_on, notes, created_by_name, updated_by_name)
  VALUES ('Type B', 'Contact Needed', s, deepak, annie, d0, 'Missed today''s session. Call to rebook.', 'Demo', 'Demo');

  -- Elsa: in session right now
  PERFORM pg_temp.appt(elsa, annie, ind, t0, 'Confirmed', 'Assessment', 'started');

  -- Farhan: next client, reminder sent and confirmed
  PERFORM pg_temp.appt(farhan, annie, ind, pg_temp.ist(d0 - 13, '15:00'), 'Completed', 'Initial', 'done', 'Anxiety about a new job. Agreed fortnightly sessions.');
  s := pg_temp.appt(farhan, annie, ind, t0 + interval '90 minutes', 'Confirmed', 'Follow-up');
  UPDATE public.appointment_reminders SET delivery_status = 'Sent', sent_at = now() - interval '3 hours', delivery_updated_by_name = 'Demo',
    client_response = 'Confirmed', responded_at = now() - interval '2 hours', response_recorded_by_name = 'Demo'
  WHERE appointment_id = pg_temp.appt_of(s) AND reminder_number = 1;

  -- Gita: first session later today, not confirmed yet
  PERFORM pg_temp.appt(gita, annie, ind, t0 + interval '3 hours', 'Scheduled', 'Initial');

  -- Hari: cancelled today, rebooked tomorrow
  PERFORM pg_temp.appt(hari, annie, ind, pg_temp.ist(d0 - 15, '12:00'), 'Completed', 'Initial', 'done', 'Relationship stress. Learning to set boundaries.');
  PERFORM pg_temp.appt(hari, annie, ind, t0 + interval '270 minutes', 'Cancelled', 'Follow-up');
  PERFORM pg_temp.appt(hari, annie, ind, pg_temp.ist(d0 + 1, '12:00'), 'Scheduled', 'Follow-up');

  -- Lina: yesterday, attendance not marked
  PERFORM pg_temp.appt(lina, annie, ind, pg_temp.ist(d0 - 1, '17:30'), 'Scheduled', 'Initial');

  -- Manu: rescheduled from two days ago to two days from now
  s := pg_temp.appt(manu, annie, car, pg_temp.ist(d0 - 2, '11:00'), 'Rescheduled', 'Initial');
  UPDATE public.appointments SET rescheduled_at = now() - interval '3 days', rescheduled_by_name = 'Demo' WHERE id = pg_temp.appt_of(s);
  PERFORM pg_temp.appt(manu, annie, car, pg_temp.ist(d0 + 2, '11:00'), 'Scheduled', 'Initial', NULL, NULL, pg_temp.appt_of(s));

  -- Isha & Jacob: couples, past session and one next week; a slot held for them, waiting for their reply
  s := pg_temp.appt(isha, annie, cou, pg_temp.ist(d0 - 10, '14:00'), 'Completed', 'Initial', 'done', 'Couple session. Arguments about finances. Goal: one calm weekly money talk.');
  INSERT INTO public.session_follow_up_decisions (session_id, client_id, psychologist_id, follow_up_required, follow_up_purpose, follow_up_date, follow_up_details, updated_by, updated_by_name)
  VALUES (s, isha, annie, true, 'Couple follow-up', d0 + 4, 'Check how the weekly money talk is going.', annie_user, 'Dr Annie');
  PERFORM pg_temp.appt(isha, annie, cou, pg_temp.ist(d0 + 6, '14:00'), 'Confirmed', 'Regular');

  -- Neha: follow-up decided, slot held (tentative)
  s := pg_temp.appt(neha, annie, ind, pg_temp.ist(d0 - 6, '11:00'), 'Completed', 'Initial', 'done', 'Exam anxiety. Started a thought diary.');
  INSERT INTO public.session_follow_up_decisions (session_id, client_id, psychologist_id, follow_up_required, follow_up_purpose, follow_up_date, follow_up_details, updated_by, updated_by_name)
  VALUES (s, neha, annie, true, 'Review thought diary', d0 + 3, 'Before her exams start.', annie_user, 'Dr Annie');
  INSERT INTO public.follow_up_recommendations (session_id, client_id, psychologist_id, recommendation, recommended_date, recommended_time, priority, status, created_by_name)
  VALUES (s, neha, annie, 'See her again before the exams start.', d0 + 3, '11:00', 'High', 'Open', 'Dr Annie');

  -- Omar: follow-up needed, time not set yet
  s := pg_temp.appt(omar, annie, ind, pg_temp.ist(d0 - 3, '12:00'), 'Completed', 'Follow-up', 'done', 'Mood steady. Check in after his holiday.');
  INSERT INTO public.session_follow_up_decisions (session_id, client_id, psychologist_id, follow_up_required, follow_up_purpose, follow_up_date, updated_by, updated_by_name)
  VALUES (s, omar, annie, true, 'Check-in after holiday', d0 + 10, annie_user, 'Dr Annie');
  INSERT INTO public.follow_ups (follow_up_type, status, previous_session_id, client_id, psychologist_id, due_on, notes, created_by_name, updated_by_name)
  VALUES ('Type A', 'Upcoming', s, omar, annie, d0 + 10, 'Check-in after his holiday. Time to be set.', 'Dr Annie', 'Demo');
  s2 := pg_temp.appt(omar, annie, ind, pg_temp.ist(d0 - 17, '12:00'), 'Completed', 'Initial', 'done', 'Low mood after moving city.');
  INSERT INTO public.follow_up_recommendations (session_id, client_id, psychologist_id, recommendation, recommended_date, priority, status, outcome, completed_at, completed_by_name, created_by_name)
  VALUES (s2, omar, annie, 'Follow-up session in two weeks.', d0 - 3, 'Normal', 'Completed', 'Attended the follow-up session.', pg_temp.ist(d0 - 3, '13:00'), 'Demo', 'Dr Annie');

  -- Priya: overdue staff call, client did not answer
  s := pg_temp.appt(priya, annie, ind, pg_temp.ist(d0 - 9, '15:00'), 'Completed', 'Initial', 'done', 'Work-life balance. Wants to try two more sessions.');
  INSERT INTO public.session_follow_up_decisions (session_id, client_id, psychologist_id, follow_up_required, follow_up_purpose, follow_up_date, updated_by, updated_by_name)
  VALUES (s, priya, annie, true, 'Offer next session', d0 - 2, annie_user, 'Dr Annie');
  INSERT INTO public.follow_ups (follow_up_type, status, previous_session_id, client_id, psychologist_id, due_on, communication_status, communication_updated_at, notes, created_by_name, updated_by_name)
  VALUES ('Type B', 'Contact Needed', s, priya, annie, d0 - 2, 'No Response', now() - interval '1 day', 'Call to offer the next session.', 'Dr Annie', 'Demo')
  RETURNING id INTO f;
  INSERT INTO public.follow_up_contacts (follow_up_id, client_id, previous_status, communication_status, note, contacted_by_name, contacted_at)
  VALUES (f, priya, 'Reminder Pending', 'No Response', 'Called twice, no answer.', 'Demo', now() - interval '1 day');
  INSERT INTO public.follow_up_recommendations (session_id, client_id, psychologist_id, recommendation, recommended_date, priority, status, created_by_name)
  VALUES (s, priya, annie, 'Offer two more sessions on work-life balance.', d0 - 2, 'Urgent', 'Open', 'Dr Annie');

  -- Kiran: finished, no follow-up needed, client inactive
  s := pg_temp.appt(kiran, annie, car, pg_temp.ist(d0 - 20, '16:00'), 'Completed', 'Initial', 'done', 'Choosing between two job offers.');
  s2 := pg_temp.appt(kiran, annie, car, pg_temp.ist(d0 - 5, '16:00'), 'Completed', 'Follow-up', 'done', 'Accepted the new job and feels settled. Goals met.');
  INSERT INTO public.session_follow_up_decisions (session_id, client_id, psychologist_id, follow_up_required, no_follow_up_reason, updated_by, updated_by_name)
  VALUES (s2, kiran, annie, false, 'Goals met. Client will contact the clinic if needed.', annie_user, 'Dr Annie');
  INSERT INTO public.follow_ups (follow_up_type, status, previous_session_id, client_id, psychologist_id, due_on, notes, closed_at, closed_by_name, created_by_name, updated_by_name)
  VALUES ('Type A', 'No Follow-up Required', s2, kiran, annie, d0 - 5, 'Goals met.', now() - interval '5 days', 'Dr Annie', 'Dr Annie', 'Dr Annie');
  INSERT INTO public.follow_up_recommendations (session_id, client_id, psychologist_id, recommendation, recommended_date, priority, status, outcome, completed_at, completed_by_name, created_by_name)
  VALUES (s, kiran, annie, 'Career check-in after two weeks.', d0 - 6, 'Normal', 'Dismissed', 'Client already decided; no extra session needed.', pg_temp.ist(d0 - 5, '17:00'), 'Dr Annie', 'Dr Annie');
  UPDATE public.clients SET is_active = false WHERE id = kiran;

  -- Held follow-up slots (after the appointments: a hold blocks new bookings at its time)
  INSERT INTO public.follow_ups (follow_up_type, status, previous_session_id, client_id, psychologist_id, due_on, proposed_starts_at, proposed_ends_at,
    proposed_blocked_until, proposed_service_id, confirmation_status, notes, created_by_name, updated_by_name)
  SELECT 'Type A', 'Tentative', d.session_id, neha, annie, d0 + 3, pg_temp.ist(d0 + 3, '11:00'), pg_temp.ist(d0 + 3, '12:00'), pg_temp.ist(d0 + 3, '12:10'),
    ind, 'Not Requested', 'Slot held before her exams.', 'Dr Annie', 'Demo'
  FROM public.session_follow_up_decisions d WHERE d.client_id = neha;
  INSERT INTO public.follow_ups (follow_up_type, status, previous_session_id, client_id, psychologist_id, due_on, proposed_starts_at, proposed_ends_at,
    proposed_blocked_until, proposed_service_id, confirmation_status, communication_status, communication_updated_at, notes, created_by_name, updated_by_name)
  SELECT 'Type A', 'Pending Confirmation', d.session_id, isha, annie, d0 + 4, pg_temp.ist(d0 + 4, '15:00'), pg_temp.ist(d0 + 4, '17:00'), pg_temp.ist(d0 + 4, '17:10'),
    cou, 'Awaiting Client', 'Message Sent', now() - interval '4 hours', 'WhatsApp sent, waiting for the couple to confirm.', 'Dr Annie', 'Demo'
  FROM public.session_follow_up_decisions d WHERE d.client_id = isha;

  -- Availability: a blocked afternoon and leave requests in every state
  INSERT INTO public.psychologist_availability_exceptions (psychologist_id, starts_at, ends_at, reason, created_by_name)
  VALUES (annie, pg_temp.ist(d0 + 9, '14:00'), pg_temp.ist(d0 + 9, '17:00'), '[Demo data] Teaching: Training workshop', 'Dr Annie');
  INSERT INTO public.psychologist_availability_exceptions (psychologist_id, starts_at, ends_at, reason, created_by_name)
  VALUES (annie, pg_temp.ist(d0 + 20, '00:00'), pg_temp.ist(d0 + 21, '00:00'), '[Demo data] Teaching: Family wedding (approved leave)', 'Demo')
  RETURNING id INTO ex;
  INSERT INTO public.psychologist_leave_requests (psychologist_id, starts_at, ends_at, reason, status, exception_id, requested_by, requested_by_name, created_at, decided_at, decided_by_name, decision_note)
  VALUES
    (annie, pg_temp.ist(d0 + 12, '00:00'), pg_temp.ist(d0 + 13, '00:00'), '[Demo data] Teaching: Conference in Bengaluru', 'Pending', NULL, annie_user, 'Dr Annie', now() - interval '1 day', NULL, NULL, NULL),
    (annie, pg_temp.ist(d0 + 20, '00:00'), pg_temp.ist(d0 + 21, '00:00'), '[Demo data] Teaching: Family wedding', 'Approved', ex, annie_user, 'Dr Annie', now() - interval '6 days', now() - interval '5 days', 'Demo', 'Approved. Enjoy the wedding.'),
    (annie, pg_temp.ist(d0 + 8, '09:00'), pg_temp.ist(d0 + 8, '13:00'), '[Demo data] Teaching: Personal work', 'Declined', NULL, annie_user, 'Dr Annie', now() - interval '4 days', now() - interval '3 days', 'Demo', 'Clinic is fully booked that morning. Please pick another day.'),
    (annie, pg_temp.ist(d0 + 15, '00:00'), pg_temp.ist(d0 + 16, '00:00'), '[Demo data] Teaching: Travel', 'Withdrawn', NULL, annie_user, 'Dr Annie', now() - interval '3 days', now() - interval '2 days', 'Dr Annie', NULL);
END $$;
