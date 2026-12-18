-- Kappiness CRM: PREFLIGHT REPORT for supabase/proposed/20261218120000_individual_counselling_60_minutes.sql
-- (Task 2: Individual counselling 60 minutes, no gap; proposed, not applied).
-- Run BEFORE the migration, in the SQL Editor, as one script. Read-only: it ends in ROLLBACK and changes nothing.
-- Rows marked blocking = true must say ok = true, or the migration will refuse to run. Rows with blocking = false are
-- information: they never stop the migration, but read them before deploying.
--
-- What the change means for existing data (nothing is rewritten):
--   * Booked appointments keep their own times. A future 50 + 10 Individual counselling booking already holds the
--     same hour as 60 + 0, so it causes no new clashes; it stays 50 minutes (also when rescheduled).
--   * An open follow-up hold keeps its 50 + 10 times until it is confirmed. Confirming books 60 minutes through
--     book_appointment, which checks working hours and leave/blocks against the new 60-minute end, so a hold in the
--     last hour of a working period ending at :50-:59, or with leave starting in its last 10 minutes, will be
--     refused at confirmation and needs a new time.
--   * Working periods whose length leaves 50-59 minutes after the last whole hour lose that last Individual slot.

BEGIN;
SET TRANSACTION READ ONLY;

WITH svc AS (
  SELECT * FROM public.services WHERE lower(btrim(name)) = 'individual counselling'
)
SELECT check_name, blocking, ok, detail FROM (VALUES
  ('exactly one Individual counselling service', true,
   (SELECT count(*) FROM svc) = 1,
   coalesce((SELECT string_agg(format('%s "%s"', id, name), ', ') FROM svc), 'none')),
  ('Individual counselling is 50 + 10 (or already 60 + 0)', true,
   (SELECT count(*) FROM svc WHERE (duration_minutes, buffer_minutes) IN ((50, 10), (60, 0))) = 1,
   coalesce((SELECT string_agg(format('%s + %s min, active %s, updated %s', duration_minutes, buffer_minutes, CASE WHEN is_active THEN 'yes' ELSE 'no' END,
                                      to_char(updated_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI')), ', ') FROM svc), '-')),
  ('services_buffer_minutes check allows 0', true,
   EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.services'::regclass AND contype = 'c'
           AND pg_get_constraintdef(oid) LIKE '%buffer_minutes >= 0%'),
   coalesce((SELECT string_agg(pg_get_constraintdef(oid), '; ') FROM pg_constraint
             WHERE conrelid = 'public.services'::regclass AND contype = 'c'
               AND pg_get_constraintdef(oid) LIKE '%buffer_minutes%'), 'no buffer check found')),
  ('no user triggers on services (information)', false, true,
   coalesce((SELECT string_agg(tgname::text, ', ') FROM pg_trigger
             WHERE tgrelid = 'public.services'::regclass AND NOT tgisinternal), 'none')),
  ('all services: name, minutes + gap, active (information; only Individual counselling changes)', false, true,
   (SELECT string_agg(format('%s: %s + %s%s', name, duration_minutes, buffer_minutes, CASE WHEN is_active THEN '' ELSE ' (inactive)' END),
                      '; ' ORDER BY name) FROM public.services)),
  ('future Scheduled/Confirmed Individual counselling appointments, by length + gap (information; unchanged)', false, true,
   coalesce((SELECT string_agg(format('%s + %s min: %s', d, b, n), '; ' ORDER BY d, b) FROM (
     SELECT (extract(epoch FROM a.ends_at - a.starts_at) / 60)::int AS d, a.buffer_minutes AS b, count(*) AS n
     FROM public.appointments AS a JOIN svc ON svc.id = a.service_id
     WHERE a.status IN ('Scheduled', 'Confirmed') AND a.starts_at >= now()
     GROUP BY 1, 2) AS x), 'none')),
  ('... latest of those (information)', false, true,
   coalesce((SELECT to_char(max(a.starts_at) AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI')
             FROM public.appointments AS a JOIN svc ON svc.id = a.service_id
             WHERE a.status IN ('Scheduled', 'Confirmed') AND a.starts_at >= now()), '-')),
  ('open Individual counselling follow-up holds, future (information)', false, true,
   (SELECT format('%s holds (%s Tentative, %s Pending Confirmation)', count(*),
                  count(*) FILTER (WHERE f.status = 'Tentative'), count(*) FILTER (WHERE f.status = 'Pending Confirmation'))
    FROM public.follow_ups AS f JOIN svc ON svc.id = f.proposed_service_id
    WHERE f.status IN ('Tentative', 'Pending Confirmation') AND f.proposed_starts_at >= now())),
  -- Each listed hold would be refused by confirm_follow_up_slot after the change (60 minutes no longer fit).
  ('... holds whose 60-minute session would not fit working hours or leave (information; re-pick a time)', false, true,
   coalesce((SELECT string_agg(format('follow-up %s, %s, %s', f.id, p.full_name,
                                      to_char(f.proposed_starts_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI')),
                               '; ' ORDER BY f.proposed_starts_at)
             FROM public.follow_ups AS f
             JOIN svc ON svc.id = f.proposed_service_id
             JOIN public.psychologists AS p ON p.id = f.psychologist_id
             WHERE f.status IN ('Tentative', 'Pending Confirmation') AND f.proposed_starts_at >= now()
               AND (
                 NOT EXISTS (
                   SELECT 1 FROM public.psychologist_availability AS a
                   WHERE a.psychologist_id = f.psychologist_id AND a.is_active
                     AND a.day_of_week = extract(isodow FROM f.proposed_starts_at AT TIME ZONE public.clinic_timezone())::int
                     AND a.start_time <= (f.proposed_starts_at AT TIME ZONE public.clinic_timezone())::time
                     AND a.end_time >= ((f.proposed_starts_at + interval '60 minutes') AT TIME ZONE public.clinic_timezone())::time)
                 OR EXISTS (
                   SELECT 1 FROM public.psychologist_availability_exceptions AS e
                   WHERE e.psychologist_id = f.psychologist_id
                     AND e.starts_at < f.proposed_starts_at + interval '60 minutes' AND f.proposed_starts_at < e.ends_at))),
            'none')),
  -- Periods where a 50-minute session fitted after the last whole hour but a 60-minute one does not.
  ('working periods that lose their last Individual slot (information)', false, true,
   coalesce((SELECT string_agg(format('%s, day %s, %s-%s', p.full_name, a.day_of_week,
                                      to_char(a.start_time, 'HH24:MI'), to_char(a.end_time, 'HH24:MI')),
                               '; ' ORDER BY p.full_name, a.day_of_week, a.start_time)
             FROM public.psychologist_availability AS a
             JOIN public.psychologists AS p ON p.id = a.psychologist_id
             WHERE a.is_active AND p.is_active
               AND (extract(epoch FROM a.end_time - a.start_time) / 60)::int % 60 >= 50),
            'none')),
  ('not applied yet (information)', false, true,
   CASE WHEN (SELECT count(*) FROM svc WHERE duration_minutes = 60 AND buffer_minutes = 0) = 1
        THEN 'already 60 + 0: the migration will change nothing' ELSE 'not applied' END)
) AS c(check_name, blocking, ok, detail);

ROLLBACK;
