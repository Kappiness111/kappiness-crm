-- DEMO DATA for presentations. NOT a migration: run by hand in the SQL editor.
-- Every demo lead has notes starting with '[Demo data]' and a phone starting with +91 90000 1.
-- Everything else hangs off those leads (clients, appointments, sessions, reminders, follow-ups ...).
-- Remove it all with supabase/demo/demo_cleanup.sql.
CREATE OR REPLACE FUNCTION pg_temp.ist(d date, t time) RETURNS timestamptz LANGUAGE sql AS $f$ SELECT (d + t) AT TIME ZONE 'Asia/Kolkata' $f$;

CREATE OR REPLACE FUNCTION pg_temp.lead(p_name text, p_phone text, p_status text, p_source text, p_service text, p_psy uuid,
  p_created timestamptz, p_next timestamptz DEFAULT NULL, p_reason text DEFAULT NULL, p_priority text DEFAULT 'Normal')
RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid;
BEGIN
  INSERT INTO public.leads (full_name, phone, email, source, assigned_staff, status, next_follow_up_at, not_converted_reason,
    created_at, updated_at, city, preferred_language, preferred_contact, best_time, service_interest, priority, notes,
    contact_method, assigned_psychologist_id)
  VALUES (p_name, p_phone, lower(replace(p_name, ' ', '.')) || '@example.com', p_source, 'Demo', p_status, p_next, p_reason,
    p_created, p_created, 'Kochi', 'English', 'WhatsApp', 'Evening', p_service, p_priority,
    '[Demo data] Sample enquiry for the demo.', 'WhatsApp', p_psy)
  RETURNING id INTO v;
  INSERT INTO public.lead_activities (lead_id, activity_type, staff_member, occurred_at, notes)
  VALUES (v, 'Lead created', 'Demo', p_created, '[Demo data]');
  RETURN v;
END $f$;

CREATE OR REPLACE FUNCTION pg_temp.appt(p_lead uuid, p_psy uuid, p_svc uuid, p_start timestamptz, p_status text,
  p_session_status text, p_type text, p_arrived boolean DEFAULT false, p_note text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v_client uuid; v_appt uuid; v_sess uuid; s public.services%ROWTYPE;
BEGIN
  SELECT id INTO v_client FROM public.clients WHERE lead_id = p_lead;
  SELECT * INTO s FROM public.services WHERE id = p_svc;
  INSERT INTO public.appointments (client_id, psychologist_id, service_id, service_type, starts_at, ends_at, buffer_minutes,
    blocked_until, status, notes, created_by_name, confirmed_at, confirmed_by_name, cancelled_at, cancelled_by_name,
    cancellation_reason, attendance_marked_at, attendance_marked_by_name, created_at)
  VALUES (v_client, p_psy, s.id, s.name, p_start, p_start + make_interval(mins => s.duration_minutes), s.buffer_minutes,
    p_start + make_interval(mins => s.duration_minutes + s.buffer_minutes), p_status, '[Demo data]', 'Demo',
    CASE WHEN p_status IN ('Confirmed', 'Completed') THEN p_start - interval '1 day' END,
    CASE WHEN p_status IN ('Confirmed', 'Completed') THEN 'Demo' END,
    CASE WHEN p_status = 'Cancelled' THEN p_start - interval '1 day' END,
    CASE WHEN p_status = 'Cancelled' THEN 'Demo' END,
    CASE WHEN p_status = 'Cancelled' THEN 'Client unwell, will rebook' END,
    CASE WHEN p_status IN ('Completed', 'Missed') THEN p_start + interval '5 minutes' END,
    CASE WHEN p_status IN ('Completed', 'Missed') THEN 'Demo' END,
    least(now(), p_start - interval '3 days'))
  RETURNING id INTO v_appt;
  INSERT INTO public.sessions (appointment_id, client_id, psychologist_id, starts_at, ends_at, status, session_type, outcome, updated_by_name)
  VALUES (v_appt, v_client, p_psy, p_start, p_start + make_interval(mins => s.duration_minutes), p_session_status, p_type,
    CASE WHEN p_session_status = 'Completed' THEN 'Session went well.' END, 'Demo')
  RETURNING id INTO v_sess;
  IF p_status = 'Completed' OR p_arrived THEN
    INSERT INTO public.session_checklists (appointment_id, session_id, client_id, psychologist_id, client_arrived, client_arrived_at,
      session_started, session_started_at, session_completed, session_completed_at, updated_by_name)
    VALUES (v_appt, v_sess, v_client, p_psy, true, p_start - interval '5 minutes',
      p_status = 'Completed' OR p_arrived, p_start,
      p_status = 'Completed', CASE WHEN p_status = 'Completed' THEN p_start + make_interval(mins => s.duration_minutes) END, 'Demo');
  END IF;
  IF p_note IS NOT NULL THEN
    INSERT INTO public.session_notes (session_id, notes, updated_by_name) VALUES (v_sess, p_note, 'Demo');
  END IF;
  RETURN v_sess;
END $f$;

DO $$
DECLARE
  annie constant uuid := 'aceb61ed-22a6-4fa7-b16c-0148f105c533';
  testp constant uuid := 'fefb2330-3cb0-46e1-8e29-62fc6bc11723';
  ind constant uuid := '0c2f2c00-70bc-469f-89ec-ecdd20c24e41';
  cou constant uuid := '48f149c3-0b5e-46cc-811a-3b1f4809ed6e';
  chi constant uuid := '47880ba9-cdf2-425d-b205-71be0fcbda7f';
  car constant uuid := '2ba72558-edff-4a25-9b09-295b48360388';
  d0 date := (now() AT TIME ZONE 'Asia/Kolkata')::date; -- today
  meera uuid; rahul uuid; ananya uuid; arjun uuid; sneha uuid; fathima uuid; vivek uuid; divya uuid;
  s uuid; c uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM public.leads WHERE notes LIKE '[Demo data]%') THEN
    RAISE EXCEPTION 'Demo data is already loaded. Run demo_cleanup.sql first.';
  END IF;

  -- Leads in every status
  PERFORM pg_temp.lead('Karthik Suresh', '+91 90000 10001', 'New Lead', 'Google Ad', 'Individual counselling', NULL, now() - interval '40 minutes', NULL, NULL, 'High');
  PERFORM pg_temp.lead('Nisha Joseph', '+91 90000 10002', 'New Lead', 'Instagram', 'Couples counselling', NULL, now() - interval '3 hours');
  PERFORM pg_temp.lead('Aditya Varma', '+91 90000 10003', 'New Lead', 'Meta Ad', 'Career guidance', NULL, now() - interval '1 day');
  PERFORM pg_temp.lead('Lakshmi Prasad', '+91 90000 10004', 'Contacted', 'Website', 'Individual counselling', NULL, now() - interval '2 days');
  PERFORM pg_temp.lead('Rohan Das', '+91 90000 10005', 'Interested', 'Referral', 'Family counselling', annie, now() - interval '3 days');
  PERFORM pg_temp.lead('Priya George', '+91 90000 10006', 'Follow-up Required', 'Google Ad', 'Individual counselling', NULL, now() - interval '4 days', pg_temp.ist(d0 + 1, '11:00'));
  PERFORM pg_temp.lead('Siddharth Rao', '+91 90000 10007', 'Follow-up Required', 'Meta Ad', 'Career guidance', NULL, now() - interval '5 days', pg_temp.ist(d0, '17:00'), NULL, 'High');
  PERFORM pg_temp.lead('Kavya Shetty', '+91 90000 10008', 'Awaiting Confirmation', 'Instagram', 'Child & adolescent', annie, now() - interval '2 days');
  PERFORM pg_temp.lead('Manoj Kumar', '+91 90000 10009', 'Not Interested', 'Google Ad', 'Individual counselling', NULL, now() - interval '8 days', NULL, 'Cost concerns');
  PERFORM pg_temp.lead('Reshma Ali', '+91 90000 10010', 'Lost Lead', 'Website', 'Couples counselling', NULL, now() - interval '12 days', NULL, 'No response after 3 calls');

  -- Confirmed leads become clients (trigger creates the client profile)
  meera   := pg_temp.lead('Meera Nair', '+91 90000 10011', 'Confirmed', 'Google Ad', 'Individual counselling', annie, now() - interval '20 days');
  rahul   := pg_temp.lead('Rahul Menon', '+91 90000 10012', 'Confirmed', 'Referral', 'Couples counselling', annie, now() - interval '15 days');
  ananya  := pg_temp.lead('Ananya Iyer', '+91 90000 10013', 'Confirmed', 'Instagram', 'Individual counselling', annie, now() - interval '14 days');
  arjun   := pg_temp.lead('Arjun Pillai', '+91 90000 10014', 'Confirmed', 'Meta Ad', 'Career guidance', testp, now() - interval '6 days');
  sneha   := pg_temp.lead('Sneha Thomas', '+91 90000 10015', 'Confirmed', 'Google Ad', 'Individual counselling', testp, now() - interval '13 days');
  fathima := pg_temp.lead('Fathima Rasheed', '+91 90000 10016', 'Confirmed', 'Website', 'Child & adolescent', annie, now() - interval '10 days');
  vivek   := pg_temp.lead('Vivek Krishnan', '+91 90000 10017', 'Confirmed', 'Google Ad', 'Individual counselling', annie, now() - interval '9 days');
  divya   := pg_temp.lead('Divya Menon', '+91 90000 10018', 'Confirmed', 'Referral', 'Couples counselling', testp, now() - interval '18 days');

  -- Past sessions (this month's numbers)
  PERFORM pg_temp.appt(meera, annie, ind, pg_temp.ist(d0 - 14, '10:00'), 'Completed', 'Completed', 'Initial', false, 'First session. Work stress and poor sleep. Agreed weekly sessions.');
  PERFORM pg_temp.appt(meera, annie, ind, pg_temp.ist(d0 - 7, '10:00'), 'Completed', 'Completed', 'Follow-up', false, 'Sleep improving. Practised breathing exercises.');
  PERFORM pg_temp.appt(rahul, annie, cou, pg_temp.ist(d0 - 9, '14:00'), 'Completed', 'Completed', 'Initial', false, 'Couple session. Communication goals set.');
  PERFORM pg_temp.appt(ananya, annie, ind, pg_temp.ist(d0 - 10, '11:00'), 'Completed', 'Completed', 'Initial', false, 'Exam anxiety. Started a thought diary.');
  PERFORM pg_temp.appt(sneha, testp, ind, pg_temp.ist(d0 - 8, '10:00'), 'Missed', 'Missed', 'Initial');
  PERFORM pg_temp.appt(fathima, annie, chi, pg_temp.ist(d0 - 6, '15:00'), 'Cancelled', 'Cancelled', 'Initial');
  PERFORM pg_temp.appt(vivek, annie, ind, pg_temp.ist(d0 - 4, '12:00'), 'Completed', 'Completed', 'Initial', false, 'Low mood after job change. Plan: activity scheduling.');
  PERFORM pg_temp.appt(divya, testp, cou, pg_temp.ist(d0 - 16, '12:00'), 'Completed', 'Completed', 'Initial', false, 'Couple session. Parenting disagreements.');
  PERFORM pg_temp.appt(divya, testp, cou, pg_temp.ist(d0 - 2, '12:00'), 'Completed', 'Completed', 'Follow-up', false, 'Good progress. Will decide on next session after discussing at home.');

  -- Today
  s := pg_temp.appt(meera, annie, ind, pg_temp.ist(d0, '10:00'), 'Completed', 'Completed', 'Follow-up', false, 'Steady progress. Next session in one week.');
  SELECT id INTO c FROM public.clients WHERE lead_id = meera;
  INSERT INTO public.session_follow_up_decisions (session_id, client_id, psychologist_id, follow_up_required, follow_up_purpose, follow_up_date, follow_up_details, updated_by, updated_by_name)
  VALUES (s, c, annie, true, 'Next session', d0 + 7, '[Demo data] Weekly session', (SELECT auth_user_id FROM public.psychologists WHERE id = annie), 'Demo');
  INSERT INTO public.follow_ups (follow_up_type, status, session_id, client_id, psychologist_id, due_on, notes, created_by_name, updated_by_name)
  VALUES ('Type A', 'Upcoming', s, c, annie, d0 + 7, 'Next session', 'Demo', 'Demo');

  s := pg_temp.appt(rahul, annie, cou, pg_temp.ist(d0, '12:00'), 'Completed', 'Completed', 'Follow-up', false, 'Discussed progress. Couple to decide on more sessions.');
  SELECT id INTO c FROM public.clients WHERE lead_id = rahul;
  INSERT INTO public.follow_ups (follow_up_type, status, session_id, client_id, psychologist_id, due_on, notes, created_by_name, updated_by_name)
  VALUES ('Type B', 'Contact Needed', s, c, annie, d0 + 2, 'Decision pending: couple will discuss and let us know. Call on Monday.', 'Dr Annie', 'Dr Annie');

  PERFORM pg_temp.appt(arjun, testp, car, pg_temp.ist(d0, '18:30'), 'Confirmed', 'Scheduled', 'Initial', true);  -- arrived, in session now
  PERFORM pg_temp.appt(ananya, annie, ind, pg_temp.ist(d0, '19:30'), 'Confirmed', 'Scheduled', 'Follow-up');      -- next client, not arrived yet

  -- Tomorrow and next week (reminders)
  PERFORM pg_temp.appt(fathima, annie, chi, pg_temp.ist(d0 + 1, '12:00'), 'Scheduled', 'Scheduled', 'Initial');
  PERFORM pg_temp.appt(vivek, annie, ind, pg_temp.ist(d0 + 1, '14:00'), 'Confirmed', 'Scheduled', 'Follow-up');
  PERFORM pg_temp.appt(meera, annie, ind, pg_temp.ist(d0 + 1, '15:45'), 'Scheduled', 'Scheduled', 'Follow-up'); -- custom time
  PERFORM pg_temp.appt(sneha, testp, ind, pg_temp.ist(d0 + 4, '11:00'), 'Scheduled', 'Scheduled', 'Initial');
  PERFORM pg_temp.appt(divya, testp, cou, pg_temp.ist(d0 + 5, '15:00'), 'Scheduled', 'Scheduled', 'Follow-up');

  -- Reminder states: Vivek's sent and confirmed by the client
  UPDATE public.appointment_reminders r SET delivery_status = 'Sent', sent_at = now() - interval '2 hours',
    delivery_updated_by_name = 'Demo', client_response = 'Confirmed', responded_at = now() - interval '1 hour', response_recorded_by_name = 'Demo'
  FROM public.appointments a JOIN public.clients cl ON cl.id = a.client_id
  WHERE r.appointment_id = a.id AND cl.lead_id = vivek AND r.reminder_number = 1;

  -- Follow-ups: held slot (Tentative), contact needed, completed
  SELECT id INTO c FROM public.clients WHERE lead_id = ananya;
  INSERT INTO public.follow_ups (follow_up_type, status, client_id, psychologist_id, due_on, proposed_starts_at, proposed_ends_at,
    proposed_blocked_until, proposed_service_id, confirmation_status, notes, created_by_name, updated_by_name)
  VALUES ('Type A', 'Tentative', c, annie, d0 + 7, pg_temp.ist(d0 + 7, '11:00'), pg_temp.ist(d0 + 7, '11:50'), pg_temp.ist(d0 + 7, '12:00'),
    ind, 'Not Requested', 'Next session', 'Demo', 'Demo');
  SELECT id INTO c FROM public.clients WHERE lead_id = divya;
  INSERT INTO public.follow_ups (follow_up_type, status, client_id, psychologist_id, due_on, notes, created_by_name, updated_by_name)
  VALUES ('Type B', 'Contact Needed', c, testp, d0, 'Call to check how they are doing and offer a next session.', 'Demo', 'Demo');
  SELECT id INTO c FROM public.clients WHERE lead_id = sneha;
  INSERT INTO public.follow_ups (follow_up_type, status, client_id, psychologist_id, due_on, notes, created_by_name, updated_by_name)
  VALUES ('Type B', 'Contact Needed', c, testp, d0 - 1, 'Missed the first session. Call to rebook.', 'Demo', 'Demo');

  -- Psychologist leave (shows on the schedule)
  INSERT INTO public.psychologist_availability_exceptions (psychologist_id, starts_at, ends_at, reason, created_by_name)
  VALUES (testp, pg_temp.ist(d0 + 6, '09:00'), pg_temp.ist(d0 + 6, '18:00'), '[Demo data] Training day', 'Demo');
END $$;
