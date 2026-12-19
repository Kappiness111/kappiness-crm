-- DEMO DATA for testing (19 Dec 2026). NOT a migration: run by hand in the SQL editor.
-- Same tags as demo_data.sql (notes start with '[Demo data]', phones start with +91 90000 1), so
-- supabase/demo/demo_cleanup.sql removes these too.
--
-- What it gives you to test:
--   Reminders  today 3:30 PM session  -> "Call 1 hour before" due now
--              tomorrow (Sun 20 Dec)  -> confirmation calls due today (No answer / Confirmed / Reschedule)
--              Mon 21 Dec             -> WhatsApp reminders due today ("Send all WhatsApp")
--   Red alert  Dr Annie has fewer than 4 sessions on these days
--   Leads      one of each status, incl. Previous Client (follow-up 3), a New Lead due today,
--              and a New Lead sharing a client's phone (tests "Someone else" when confirming)
-- Phones are dummy numbers: put your own number on a demo client to receive a real test WhatsApp.

CREATE OR REPLACE FUNCTION pg_temp.ist(d date, t time) RETURNS timestamptz LANGUAGE sql AS $f$ SELECT (d + t) AT TIME ZONE 'Asia/Kolkata' $f$;

CREATE OR REPLACE FUNCTION pg_temp.lead(p_name text, p_phone text, p_status text, p_service text, p_psy uuid,
  p_next timestamptz DEFAULT NULL, p_number integer DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v uuid;
BEGIN
  INSERT INTO public.leads (full_name, phone, email, source, assigned_staff, status, next_follow_up_at, created_at, updated_at,
    city, preferred_language, preferred_contact, best_time, service_interest, priority, notes, contact_method,
    assigned_psychologist_id, follow_up_number)
  VALUES (p_name, p_phone, lower(replace(p_name, ' ', '.')) || '@example.com', 'Google Ad', 'Demo', p_status, p_next,
    now() - interval '1 day', now() - interval '1 day', 'Kochi', 'English', 'WhatsApp', 'Evening', p_service, 'Normal',
    '[Demo data] Test record.', 'WhatsApp', p_psy, p_number)
  RETURNING id INTO v;
  INSERT INTO public.lead_activities (lead_id, activity_type, staff_member, occurred_at, notes)
  VALUES (v, 'Lead created', 'Demo', now() - interval '1 day', '[Demo data]');
  RETURN v;
END $f$;

CREATE OR REPLACE FUNCTION pg_temp.appt(p_lead uuid, p_psy uuid, p_svc uuid, p_start timestamptz, p_status text)
RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v_client uuid; v_appt uuid; s public.services%ROWTYPE;
BEGIN
  SELECT id INTO v_client FROM public.clients WHERE lead_id = p_lead;
  SELECT * INTO s FROM public.services WHERE id = p_svc;
  INSERT INTO public.appointments (client_id, psychologist_id, service_id, service_type, starts_at, ends_at, buffer_minutes,
    blocked_until, status, notes, created_by_name, confirmed_at, confirmed_by_name, created_at)
  VALUES (v_client, p_psy, s.id, s.name, p_start, p_start + make_interval(mins => s.duration_minutes), s.buffer_minutes,
    p_start + make_interval(mins => s.duration_minutes + s.buffer_minutes), p_status, '[Demo data]', 'Demo',
    CASE WHEN p_status = 'Confirmed' THEN now() END, CASE WHEN p_status = 'Confirmed' THEN 'Demo' END,
    now() - interval '3 days')
  RETURNING id INTO v_appt;
  INSERT INTO public.sessions (appointment_id, client_id, psychologist_id, starts_at, ends_at, status, session_type, updated_by_name)
  VALUES (v_appt, v_client, p_psy, p_start, p_start + make_interval(mins => s.duration_minutes), 'Scheduled', 'Initial', 'Demo');
  RETURN v_appt;
END $f$;

DO $$
DECLARE
  d0 date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  annie uuid := 'aceb61ed-22a6-4fa7-b16c-0148f105c533';
  testp uuid := 'fefb2330-3cb0-46e1-8e29-62fc6bc11723';
  ind uuid := (SELECT id FROM public.services WHERE name = 'Individual counselling');
  car uuid := (SELECT id FROM public.services WHERE name = 'Career guidance');
  fam uuid := (SELECT id FROM public.services WHERE name = 'Family counselling');
  anjali uuid; karthik uuid; nisha uuid; joel uuid; reshma uuid; abhay uuid; teena uuid;
BEGIN
  -- Clients (Confirmed leads get their client profile from the lead trigger).
  anjali  := pg_temp.lead('Anjali Menon',   '+91 90000 10201', 'Confirmed', 'Individual counselling', annie);
  karthik := pg_temp.lead('Karthik Nair',   '+91 90000 10202', 'Confirmed', 'Individual counselling', annie);
  nisha   := pg_temp.lead('Nisha Thomas',   '+91 90000 10203', 'Confirmed', 'Career guidance', annie);
  joel    := pg_temp.lead('Joel Mathew',    '+91 90000 10204', 'Confirmed', 'Individual counselling', annie);
  reshma  := pg_temp.lead('Reshma Pillai',  '+91 90000 10205', 'Confirmed', 'Family counselling', annie);
  abhay   := pg_temp.lead('Abhay Varma',    '+91 90000 10206', 'Confirmed', 'Individual counselling', annie);
  teena   := pg_temp.lead('Teena Joseph',   '+91 90000 10207', 'Confirmed', 'Individual counselling', testp);

  -- Today 3:30 PM: the "call 1 hour before" is due now.
  PERFORM pg_temp.appt(anjali, annie, ind, pg_temp.ist(d0, '15:30'), 'Confirmed');
  -- Tomorrow: confirmation calls due today.
  PERFORM pg_temp.appt(karthik, annie, ind, pg_temp.ist(d0 + 1, '10:00'), 'Scheduled');
  PERFORM pg_temp.appt(nisha,   annie, car, pg_temp.ist(d0 + 1, '12:00'), 'Scheduled');
  PERFORM pg_temp.appt(joel,    annie, ind, pg_temp.ist(d0 + 1, '14:15'), 'Scheduled');
  -- Day after tomorrow: WhatsApp reminders due today.
  PERFORM pg_temp.appt(reshma, annie, fam, pg_temp.ist(d0 + 2, '10:00'), 'Scheduled');
  PERFORM pg_temp.appt(abhay,  annie, ind, pg_temp.ist(d0 + 2, '13:30'), 'Scheduled');
  PERFORM pg_temp.appt(teena,  testp, ind, pg_temp.ist(d0 + 2, '09:00'), 'Scheduled');

  -- Leads in each open status.
  PERFORM pg_temp.lead('Sandeep Kumar',  '+91 90000 10211', 'New Lead', 'Individual counselling', NULL, pg_temp.ist(d0, '17:00'));
  PERFORM pg_temp.lead('Gayathri Das',   '+91 90000 10212', 'Will Inform', 'Child & adolescent', NULL, pg_temp.ist(d0 + 1, '11:00'));
  PERFORM pg_temp.lead('Rohit Menon',    '+91 90000 10213', 'Yet to Confirm', 'Couples counselling', annie, pg_temp.ist(d0 + 1, '16:00'));
  PERFORM pg_temp.lead('Lekha Suresh',   '+91 90000 10214', 'Interested', 'Career guidance', NULL, pg_temp.ist(d0 + 2, '12:00'));
  PERFORM pg_temp.lead('Maya Krishnan',  '+91 90000 10215', 'Previous Client', 'Individual counselling', annie, pg_temp.ist(d0 + 1, '10:30'), 3);
  -- Shares Anjali's phone: confirming it asks "existing client or someone else".
  PERFORM pg_temp.lead('Neha Menon',     '+91 90000 10201', 'New Lead', 'Individual counselling', NULL, pg_temp.ist(d0, '18:00'));
END $$;
