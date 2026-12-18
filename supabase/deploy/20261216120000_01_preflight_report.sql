-- Kappiness CRM: PREFLIGHT REPORT for supabase/proposed/20261216120000_lead_previous_client_follow_up_number.sql
-- (lead management Task 1; proposed, not applied).
-- Run BEFORE the migration, in the SQL Editor, as one script. Read-only: it ends in ROLLBACK and changes nothing.
-- Rows marked blocking = true must say ok = true, or the migration will refuse to run. Rows with blocking = false are
-- information about existing data: they never stop the migration, but read them before deploying.

BEGIN;
SET TRANSACTION READ ONLY;

SELECT check_name, blocking, ok, detail FROM (VALUES
  ('enforce_lead_workflow is the 20261204140000 version', true,
   (SELECT md5(replace(prosrc, E'\r', '')) FROM pg_proc WHERE oid = to_regprocedure('public.enforce_lead_workflow()'))
     IS NOT DISTINCT FROM '6825deee78111b9c4536dfa9cea23ce6',
   'md5 of prosrc; a different value means someone changed it since 4 Dec'),
  ('update_lead_with_history is the 20261123161850 version', true,
   (SELECT md5(replace(prosrc, E'\r', '')) FROM pg_proc
     WHERE oid = to_regprocedure('public.update_lead_with_history(uuid,text,jsonb,jsonb)'))
     IS NOT DISTINCT FROM '0a62ea753396e7da751446e34373c29e',
   'md5 of prosrc'),
  ('leads_status_check is the eight-status constraint', true,
   (SELECT pg_get_constraintdef(oid) FROM pg_constraint
     WHERE conrelid = 'public.leads'::regclass AND conname = 'leads_status_check')
     IS NOT DISTINCT FROM 'CHECK ((status = ANY (ARRAY[''New Lead''::text, ''Contacted''::text, ''Interested''::text, ''Follow-up Required''::text, ''Awaiting Confirmation''::text, ''Confirmed''::text, ''Not Interested''::text, ''Lost Lead''::text])))',
   'the migration replaces it with nine statuses'),
  ('every lead has one of the eight statuses', true,
   NOT EXISTS (SELECT 1 FROM public.leads WHERE status IS NULL OR status NOT IN ('New Lead', 'Contacted', 'Interested',
     'Follow-up Required', 'Awaiting Confirmation', 'Confirmed', 'Not Interested', 'Lost Lead')),
   coalesce((SELECT string_agg(format('%s (%s)', coalesce(s.status, 'NULL'), s.n), ', ') FROM (
     SELECT status, count(*) AS n FROM public.leads WHERE status IS NULL OR status NOT IN ('New Lead', 'Contacted', 'Interested',
       'Follow-up Required', 'Awaiting Confirmation', 'Confirmed', 'Not Interested', 'Lost Lead') GROUP BY status) AS s), 'none')),
  ('not applied yet: no follow_up_number column, list_leads_by_date or leads_follow_up_fields', true,
   NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'leads'
               AND column_name = 'follow_up_number')
     AND to_regprocedure('public.list_leads_by_date(text,date,date)') IS NULL
     AND NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.leads'::regclass AND tgname = 'leads_follow_up_fields'),
   'the migration creates them'),
  ('clinic_timezone() is Asia/Kolkata', true,
   to_regprocedure('public.clinic_timezone()') IS NOT NULL AND public.clinic_timezone() = 'Asia/Kolkata',
   'list_leads_by_date uses it for day boundaries'),
  ('triggers on leads (information)', false, true,
   (SELECT string_agg(t.tgname::text || ':' || t.tgenabled::text, ',' ORDER BY t.tgname)
    FROM pg_trigger AS t WHERE t.tgrelid = 'public.leads'::regclass AND NOT t.tgisinternal)),
  -- Existing New Lead records without a next follow-up date. The new rule applies only when a lead is CREATED, so
  -- these rows stay valid and editable; the CRM shows them as "Not scheduled yet". Staff may want to add dates.
  ('New Lead records without a next follow-up date (information)', false, true,
   (SELECT format('%s of %s New Lead records; created %s to %s (clinic days)',
                  count(*) FILTER (WHERE next_follow_up_at IS NULL), count(*),
                  coalesce(to_char(min(created_at AT TIME ZONE 'Asia/Kolkata') FILTER (WHERE next_follow_up_at IS NULL), 'YYYY-MM-DD'), '-'),
                  coalesce(to_char(max(created_at AT TIME ZONE 'Asia/Kolkata') FILTER (WHERE next_follow_up_at IS NULL), 'YYYY-MM-DD'), '-'))
    FROM public.leads WHERE status = 'New Lead')),
  ('... of those, created in the last 30 days (information)', false, true,
   (SELECT count(*)::text FROM public.leads
    WHERE status = 'New Lead' AND next_follow_up_at IS NULL AND created_at >= now() - interval '30 days')),
  ('leads per status (information)', false, true,
   (SELECT string_agg(format('%s: %s', s.status, s.n), ', ' ORDER BY s.status)
    FROM (SELECT status, count(*) AS n FROM public.leads GROUP BY status) AS s)),
  ('index on leads.created_at already present (information)', false, true,
   coalesce((SELECT string_agg(indexname, ', ') FROM pg_indexes
             WHERE schemaname = 'public' AND tablename = 'leads' AND indexdef LIKE '%(created_at)%'), 'none; the migration adds idx_leads_created_at'))
) AS c(check_name, blocking, ok, detail);

ROLLBACK;
