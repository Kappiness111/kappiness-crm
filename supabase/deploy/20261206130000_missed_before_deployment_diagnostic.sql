-- Kappiness CRM: MISSED-APPOINTMENT RECOMMENDATION DIAGNOSTIC (follow-up lifecycle Milestone 2 part 1).
-- READ-ONLY: one SELECT in a READ ONLY transaction. Owner: Aswathy (client follow-up tracking).
-- Nothing here changes data, objects, settings or migration history. NOT EXECUTED ANYWHERE YET: reviewable artifact.
--
-- WHY
--   Migration 20261206120000 makes a miss reopen its recommendation (status 'Scheduled' -> 'Open', appointment_id
--   cleared), as cancel_appointment already does for a cancellation. It runs only when an appointment CHANGES to
--   Missed after the migration is applied: it does NOT backfill. Recommendations left 'Scheduled' on appointments
--   that were missed before that stay as they are. This report counts them, and shows whether the client was already
--   booked again (probably without the recommendation, because book_appointment refused it), so that Sariga can
--   decide: leave them, fix them by hand, or approve a separate, reviewed one-off backfill. Nothing is decided here.
--
-- HOW TO RUN
--   Supabase SQL Editor of the MAIN project, a NEW query tab, paste the WHOLE file, nothing selected, Run.
--   Can run before or after 20261205120000 / 20261206120000 are applied (row 13 says which are installed).
--   The last statement is the report itself. There is no COMMIT or ROLLBACK: the four SET statements and the SELECT
--   run as one implicit transaction that has nothing to save.
--   It returns exactly 14 rows (ord 0-13), columns: ord, section, check_name, value, result.
--   Row 0 must be OK: it proves the READ ONLY transaction and the restricted search_path were in force.
--   An error, a different number of rows, or row 0 not OK means the report did not run as designed: send the
--   error text or the rows; do not try to fix anything on production.
--
-- RESULTS
--   INFO    a count or a breakdown, for planning.
--   ZERO    an anomaly count that is 0 (good).
--   REVIEW  an anomaly count above 0: needs a decision (nothing is changed automatically).
--   N/A     a table this row reads does not exist, so the row was not evaluated.
--   Breakdowns are written as  category=count; category=count  in one cell.
--
-- PRIVACY
--   Only counts, months and fixed category names: no ids, names, phone numbers, emails, notes, outcomes,
--   recommendation text or any other free text.
--
-- READ-ONLY SAFETY
--   * SET TRANSACTION READ ONLY: PostgreSQL refuses any data or schema change in this transaction. Row 0 checks it.
--   * The report is a single SELECT with no INSERT / UPDATE / DELETE / DDL, and it calls no project function.
--   * search_path is pg_catalog, pg_temp; project tables are always written schema-qualified (public.xxx).
--   * The data rows run fixed SELECT statements, written in this file, through the built-in query_to_xml(); each runs
--     only when every table it reads exists, and only aggregates. query_to_xml() also runs them read-only.
--   * statement_timeout 60s and lock_timeout 5s; only ACCESS SHARE locks (plain reads).
--
-- WHAT IT CANNOT SHOW
--   * Whether a later appointment was meant to replace the missed one: "booked again" means the client has a later
--     Scheduled / Confirmed / Completed appointment, a candidate from timing only.
--   * Dates use Asia/Kolkata months.

SET TRANSACTION READ ONLY;
SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL statement_timeout = '60s';
SET LOCAL lock_timeout = '5s';

WITH
-- Recommendations still 'Scheduled' on a Missed appointment: the rows part 1 would have reopened had it been live.
-- (Shared by several rows below; each row repeats it so it can run on its own through query_to_xml.)
data_queries (ord, section, check_name, kind, needs, sql) AS (
  VALUES
    (1, 'A. missed appointments', 'Missed appointments (all)', 'info',
     ARRAY['public.appointments'],
     $q$SELECT count(*)::text AS v FROM public.appointments WHERE status = 'Missed'$q$),
    (2, 'A. missed appointments', 'Missed appointments booked with a recommendation', 'info',
     ARRAY['public.appointments'],
     $q$SELECT count(*)::text AS v FROM public.appointments WHERE status = 'Missed' AND recommendation_id IS NOT NULL$q$),
    (3, 'B. gap rows', 'Recommendations still Scheduled on a Missed appointment (not reopened; part 1 does not backfill)', 'anomaly',
     ARRAY['public.appointments', 'public.follow_up_recommendations'],
     $q$SELECT count(*)::text AS v FROM public.follow_up_recommendations AS r
        JOIN public.appointments AS a ON a.id = r.appointment_id
        WHERE r.status = 'Scheduled' AND a.status = 'Missed'$q$),
    (4, 'B. gap rows', 'Row 3 by month of the missed appointment (Asia/Kolkata)', 'info',
     ARRAY['public.appointments', 'public.follow_up_recommendations'],
     $q$SELECT coalesce(string_agg(m || '=' || n, '; ' ORDER BY m), 'none') AS v FROM (
          SELECT to_char(a.starts_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM') AS m, count(*) AS n
          FROM public.follow_up_recommendations AS r JOIN public.appointments AS a ON a.id = r.appointment_id
          WHERE r.status = 'Scheduled' AND a.status = 'Missed' GROUP BY 1) AS x$q$),
    (5, 'B. gap rows', 'Row 3 where the client was booked again later (probably without the recommendation)', 'anomaly',
     ARRAY['public.appointments', 'public.follow_up_recommendations'],
     $q$SELECT count(*)::text AS v FROM public.follow_up_recommendations AS r
        JOIN public.appointments AS a ON a.id = r.appointment_id
        WHERE r.status = 'Scheduled' AND a.status = 'Missed'
          AND EXISTS (SELECT 1 FROM public.appointments AS l WHERE l.client_id = a.client_id AND l.id <> a.id
                      AND l.starts_at > a.starts_at AND l.status IN ('Scheduled', 'Confirmed', 'Completed'))$q$),
    (6, 'B. gap rows', 'Row 3 where the client has no later appointment (still needs booking)', 'anomaly',
     ARRAY['public.appointments', 'public.follow_up_recommendations'],
     $q$SELECT count(*)::text AS v FROM public.follow_up_recommendations AS r
        JOIN public.appointments AS a ON a.id = r.appointment_id
        WHERE r.status = 'Scheduled' AND a.status = 'Missed'
          AND NOT EXISTS (SELECT 1 FROM public.appointments AS l WHERE l.client_id = a.client_id AND l.id <> a.id
                          AND l.starts_at > a.starts_at AND l.status IN ('Scheduled', 'Confirmed', 'Completed'))$q$),
    (7, 'B. gap rows', 'Row 3 for clients that are no longer active', 'info',
     ARRAY['public.appointments', 'public.follow_up_recommendations', 'public.clients'],
     $q$SELECT count(*)::text AS v FROM public.follow_up_recommendations AS r
        JOIN public.appointments AS a ON a.id = r.appointment_id
        JOIN public.clients AS c ON c.id = r.client_id
        WHERE r.status = 'Scheduled' AND a.status = 'Missed' AND NOT c.is_active$q$),
    (8, 'B. gap rows', 'Row 3 that also have an open follow-up requirement (follow_ups.recommendation_id)', 'info',
     ARRAY['public.appointments', 'public.follow_up_recommendations', 'public.follow_ups'],
     $q$SELECT count(*)::text AS v FROM public.follow_up_recommendations AS r
        JOIN public.appointments AS a ON a.id = r.appointment_id
        WHERE r.status = 'Scheduled' AND a.status = 'Missed'
          AND EXISTS (SELECT 1 FROM public.follow_ups AS f WHERE f.recommendation_id = r.id AND f.closed_at IS NULL)$q$),
    (9, 'C. related', 'Open follow-ups still linked to a Missed appointment (Milestone 1 reopens these only on a change)', 'anomaly',
     ARRAY['public.appointments', 'public.follow_ups'],
     $q$SELECT count(*)::text AS v FROM public.follow_ups AS f JOIN public.appointments AS a ON a.id = f.appointment_id
        WHERE f.closed_at IS NULL AND a.status = 'Missed'$q$),
    (10, 'C. related', 'Recommendations still Scheduled on a Cancelled appointment (cancel_appointment reopens them)', 'anomaly',
     ARRAY['public.appointments', 'public.follow_up_recommendations'],
     $q$SELECT count(*)::text AS v FROM public.follow_up_recommendations AS r
        JOIN public.appointments AS a ON a.id = r.appointment_id
        WHERE r.status = 'Scheduled' AND a.status = 'Cancelled'$q$),
    (11, 'C. related', 'Recommendations still Scheduled on a Rescheduled appointment (reschedule_appointment moves them)', 'anomaly',
     ARRAY['public.appointments', 'public.follow_up_recommendations'],
     $q$SELECT count(*)::text AS v FROM public.follow_up_recommendations AS r
        JOIN public.appointments AS a ON a.id = r.appointment_id
        WHERE r.status = 'Scheduled' AND a.status = 'Rescheduled'$q$),
    (12, 'C. related', 'Missed appointments with more than one recommendation Scheduled on them', 'anomaly',
     ARRAY['public.appointments', 'public.follow_up_recommendations'],
     $q$SELECT count(*)::text AS v FROM (
          SELECT a.id FROM public.follow_up_recommendations AS r JOIN public.appointments AS a ON a.id = r.appointment_id
          WHERE r.status = 'Scheduled' AND a.status = 'Missed' GROUP BY a.id HAVING count(*) > 1) AS x$q$)
),
data_rows AS (
  SELECT q.ord, q.section, q.check_name, r.v AS value,
         CASE WHEN NOT r.ready THEN 'N/A'
              WHEN q.kind = 'info' THEN 'INFO'
              WHEN r.v = '0' THEN 'ZERO'
              ELSE 'REVIEW' END AS result
  FROM data_queries AS q
  CROSS JOIN LATERAL (
    SELECT bool_and(to_regclass(n) IS NOT NULL) AS ready FROM unnest(q.needs) AS n
  ) AS g
  CROSS JOIN LATERAL (
    SELECT g.ready,
           CASE WHEN g.ready
                THEN (xpath('/row/v/text()', query_to_xml(q.sql, false, true, '')))[1]::text
                ELSE 'missing: ' || (SELECT string_agg(n, ', ') FROM unnest(q.needs) AS n WHERE to_regclass(n) IS NULL) END AS v
  ) AS r
),
-- Row 13: which lifecycle migrations are installed (by marker in the sync body; no function is called).
install_row AS (
  SELECT 13, 'D. installed', 'Follow-up lifecycle migrations installed',
         CASE WHEN to_regprocedure('public._sync_follow_ups_for_appointment(uuid)') IS NULL
                THEN '20261205120000 not installed; 20261206120000 not installed'
              WHEN position('kappiness-m2p1:missed-reopens-recommendation' IN
                            (SELECT p.prosrc FROM pg_catalog.pg_proc AS p
                             WHERE p.oid = to_regprocedure('public._sync_follow_ups_for_appointment(uuid)'))) > 0
                THEN '20261205120000 installed; 20261206120000 installed'
              ELSE '20261205120000 installed; 20261206120000 not installed' END,
         'INFO'
),
-- Row 0: the guards above are really in force (if the Editor ran the statements separately, they would not be).
guard_rows AS (
  SELECT 0, '0. guards', 'READ ONLY transaction and restricted search_path are in force',
         'transaction_read_only=' || current_setting('transaction_read_only') || '; search_path=' || current_setting('search_path'),
         CASE WHEN current_setting('transaction_read_only') = 'on' AND current_setting('search_path') = 'pg_catalog, pg_temp'
              THEN 'OK' ELSE 'FAIL' END
),
checks (ord, section, check_name, value, result) AS (
  SELECT * FROM guard_rows
  UNION ALL SELECT * FROM data_rows
  UNION ALL SELECT * FROM install_row
)
SELECT ord, section, check_name, value, result
FROM checks
ORDER BY ord;
