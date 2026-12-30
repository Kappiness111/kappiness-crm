-- Removes everything demo_data.sql added. NOT a migration: run by hand in the SQL editor.
-- Finds the demo leads ('[Demo data]' notes), their clients, appointments, sessions and follow-ups, and deletes every
-- row in any public table that points at them. Triggers are paused for this transaction only (reminders normally
-- cannot be deleted).
BEGIN;
SET LOCAL session_replication_role = replica;

CREATE TEMP TABLE demo_ids (kind text, id uuid) ON COMMIT DROP;
INSERT INTO demo_ids SELECT 'lead_id', id FROM public.leads WHERE notes LIKE '[Demo data]%';
INSERT INTO demo_ids SELECT 'client_id', c.id FROM public.clients c JOIN demo_ids d ON d.kind = 'lead_id' AND d.id = c.lead_id;
INSERT INTO demo_ids SELECT 'appointment_id', a.id FROM public.appointments a JOIN demo_ids d ON d.kind = 'client_id' AND d.id = a.client_id;
INSERT INTO demo_ids SELECT 'session_id', s.id FROM public.sessions s JOIN demo_ids d ON d.kind = 'client_id' AND d.id = s.client_id;
INSERT INTO demo_ids SELECT 'follow_up_id', f.id FROM public.follow_ups f JOIN demo_ids d ON d.kind = 'client_id' AND d.id = f.client_id;
INSERT INTO demo_ids SELECT 'reminder_id', r.id FROM public.appointment_reminders r JOIN demo_ids d ON d.kind = 'appointment_id' AND d.id = r.appointment_id;

DO $$
DECLARE r record;
BEGIN
  -- Child rows first: every table with a column that references a demo id (except the owning tables themselves).
  FOR r IN
    SELECT c.table_name, c.column_name
    FROM information_schema.columns c
    JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
    WHERE c.table_schema = 'public' AND c.data_type = 'uuid'
      AND c.column_name IN ('lead_id', 'client_id', 'appointment_id', 'session_id', 'follow_up_id', 'reminder_id')
      AND c.table_name NOT IN ('leads', 'clients', 'appointments', 'sessions', 'follow_ups', 'appointment_reminders')
  LOOP
    EXECUTE format('DELETE FROM public.%I WHERE %I IN (SELECT id FROM demo_ids WHERE kind = %L)', r.table_name, r.column_name, r.column_name);
  END LOOP;
END $$;

DELETE FROM public.activity_log WHERE entity_id IN (SELECT id FROM demo_ids);
DELETE FROM public.appointment_reminders WHERE id IN (SELECT id FROM demo_ids WHERE kind = 'reminder_id');
DELETE FROM public.follow_ups WHERE id IN (SELECT id FROM demo_ids WHERE kind = 'follow_up_id');
DELETE FROM public.sessions WHERE id IN (SELECT id FROM demo_ids WHERE kind = 'session_id');
DELETE FROM public.appointments WHERE id IN (SELECT id FROM demo_ids WHERE kind = 'appointment_id');
DELETE FROM public.clients WHERE id IN (SELECT id FROM demo_ids WHERE kind = 'client_id');
DELETE FROM public.leads WHERE id IN (SELECT id FROM demo_ids WHERE kind = 'lead_id');
DELETE FROM public.psychologist_leave_requests WHERE reason LIKE '[Demo data]%';
DELETE FROM public.psychologist_availability_exceptions WHERE reason LIKE '[Demo data]%';
COMMIT;
