-- Kappiness CRM: psychologist incentives and monthly goal tracking.
-- Owner: Aswathy (psychologist dashboard / My profile / admin incentives).
--
-- STATUS: NOT APPLIED ANYWHERE. Reviewable artifact. Tested only on a disposable in-memory PGlite database
-- (supabase/tests/psychologist_incentives_test.sql). Do NOT deploy with `supabase db push`. Deployment needs its own
-- approval.
--
-- RULES (agreed 7 Dec 2026, follow-up rule revised 11 Dec 2026; one place: public.incentive_rates())
--   Scheme start   = 1 December 2026 (clinic time). Sessions before it count for nothing: not for the 110 target, not
--                    for follow-up numbering, not for any amount. No month before December 2026 can have overtime or be
--                    closed, and none appears in the incentive views.
--   Month          = calendar month in the clinic timezone (public.clinic_timezone(), Asia/Kolkata) of the session's
--                    starts_at: the same day convention as psychologist_daily_session_counts (202612040004).
--   Sessions       = sessions with status 'Completed'. Scheduled, Missed and Cancelled never count.
--   Goal / base    = 110 completed sessions (any session_type) in the month -> Rs 5,000, once per month however far
--                    above 110 the month goes. The target resets every month.
--   Follow-ups     = completed sessions with session_type 'Follow-up', numbered per (psychologist, client) in
--                    chronological order (starts_at, then id) from the scheme start. Sessions with other psychologists,
--                    other session types and clinic-wide client totals are never used.
--                      follow-ups 1-5   Rs 0
--                      follow-ups 6-10  Rs 50 each
--                      follow-up 11 on  Rs 100 each (replaces the Rs 50; not added to it)
--                    Example: 12 follow-ups with one psychologist = 5 x 50 + 2 x 100 = Rs 450.
--                    Each paid follow-up belongs to the month in which the session took place.
--   Overtime       = Rs 250 per hour, hours entered by an administrator per psychologist and month.
--   Total          = base + follow-ups + overtime (+ adjustments for corrections to closed months, see below).
--
-- FOLLOW-UP LEDGER (no double or missed payments after a month is closed)
--   Closing a month writes every follow-up amount it settles to public.psychologist_incentive_follow_up_ledger
--   (append-only), one row per session and closing month. Per session the ledger total is the amount paid for it so
--   far, and a trigger keeps it at Rs 0, 50 or 100: a session can never be paid twice.
--   Due now = (the session's amount in the current data) - (its ledger total). A due amount is settled in its pay month:
--     - session in an open month                -> that month, as a normal follow-up payment;
--     - session in a closed month, not yet paid -> the first open month, as a +adjustment (attendance recorded late,
--                                                  session type corrected, an earlier follow-up removed);
--     - paid, but now worth less or nothing     -> the first open month, as a -adjustment (session cancelled or
--                                                  retyped, or an earlier follow-up added so it is numbered lower);
--     - paid, and still worth the same          -> nothing.
--   Months are closed in order (each month needs the previous scheme month closed), so "the first open month" is
--   always the month after the last closed one. Closed snapshots are never changed.
--
-- LOCKING
--   set_psychologist_overtime, the overtime guard trigger and close_incentive_month all take the same transaction-level
--   advisory lock for the month (public._incentive_month_lock) BEFORE they check or write anything; closing also takes
--   one clinic-wide closing lock. An overtime save therefore either commits before the close reads the month (and is in
--   the snapshot) or waits and is then refused because the month is closed. Session writes use that same month lock;
--   rescheduling takes both affected month locks in chronological order before it changes the session rows.
--
-- WHAT THIS ADDS (existing scheduling RPCs and policies remain; database triggers guard their write paths)
--   functions  incentive_rates(), incentive_follow_up_amount(integer), incentive_clinic_today(),
--              incentive_first_open_month(), _incentive_month_lock(date), _incentive_lock_session_months(...),
--              set_psychologist_overtime(...), close_incentive_month(date), session month, reschedule lock and
--              staff-only appointment-write trigger functions
--   tables     psychologist_overtime_entries, incentive_month_closings, psychologist_incentive_snapshots,
--              psychologist_incentive_follow_up_ledger
--   views      psychologist_incentive_sessions, psychologist_incentive_follow_ups_due, psychologist_incentive_live,
--              psychologist_incentive_months, psychologist_incentive_follow_up_items (per-client detail)
--
-- PERMISSIONS
--   Administrators (public.is_crm_admin()) read every psychologist's rows; a psychologist reads only their own
--   (public.current_psychologist_id()); other staff and anon read nothing. Only administrators can write, and only
--   through set_psychologist_overtime and close_incentive_month. All views are security_invoker.
--
-- TESTING HOOK
--   public.incentive_clinic_today() is the only clock the functions use. The SQL tests redefine it inside their own
--   transaction (owner only, rolled back) to close future months. Nobody else can change it.
--
-- ROLLBACK (only while no month has been closed that must be kept; snapshots and the ledger are the payroll record)
--   DROP VIEW public.psychologist_incentive_follow_up_items, public.psychologist_incentive_months,
--             public.psychologist_incentive_live, public.psychologist_incentive_follow_ups_due,
--             public.psychologist_incentive_sessions;
--   DROP TRIGGER sessions_incentive_month_guard ON public.sessions;
--   DROP TRIGGER zzz_appointments_incentive_reschedule_guard ON public.appointments;
--   DROP TRIGGER appointments_authorization_guard ON public.appointments;
--   DROP FUNCTION public.close_incentive_month(date), public.set_psychologist_overtime(uuid, date, numeric, text);
--   DROP TABLE public.psychologist_incentive_follow_up_ledger, public.psychologist_incentive_snapshots,
--              public.incentive_month_closings, public.psychologist_overtime_entries;
--   DROP FUNCTION public.incentive_records_append_only(), public.psychologist_overtime_guard_closed(),
--                 public.incentive_follow_up_ledger_check_net(), public.incentive_first_open_month(),
--                 public.psychologist_incentive_session_guard(), public.appointments_incentive_reschedule_guard(),
--                 public.appointments_staff_write_guard(), public._incentive_lock_session_months(timestamptz, timestamptz),
--                 public._incentive_month_lock(date), public.incentive_clinic_today(), public.incentive_follow_up_amount(integer),
--                 public.incentive_rates();
--
-- Safe to re-run on a database that has this exact version: objects are created with IF NOT EXISTS / CREATE OR
-- REPLACE, triggers and policies are dropped and recreated, and no data is changed.

BEGIN;

/* =====================================================================
   0. Prerequisites
   ===================================================================== */
DO $$
BEGIN
  IF to_regclass('public.sessions') IS NULL OR to_regclass('public.psychologists') IS NULL
     OR to_regclass('public.clients') IS NULL OR to_regclass('public.crm_staff_members') IS NULL
     OR to_regprocedure('public.clinic_timezone()') IS NULL OR to_regprocedure('public.is_crm_admin()') IS NULL
     OR to_regprocedure('public.current_psychologist_id()') IS NULL
     OR to_regprocedure('public.current_actor_name()') IS NULL THEN
    RAISE EXCEPTION 'Apply 202611040001 and 202611130001 first.';
  END IF;
  IF public.clinic_timezone() IS DISTINCT FROM 'Asia/Kolkata' THEN
    RAISE EXCEPTION 'clinic_timezone() is %, expected Asia/Kolkata: review month boundaries before applying.', public.clinic_timezone();
  END IF;
END
$$;

/* =====================================================================
   1. Rules, clock and lock
   ===================================================================== */
CREATE OR REPLACE FUNCTION public.incentive_rates()
RETURNS TABLE (
  scheme_start date, goal_sessions integer, base_amount numeric,
  follow_up_paid_from integer, follow_up_amount numeric, follow_up_higher_from integer, follow_up_higher_amount numeric,
  overtime_hourly_amount numeric
)
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT date '2026-12-01', 110, 5000::numeric, 6, 50::numeric, 11, 100::numeric, 250::numeric;
$$;

COMMENT ON FUNCTION public.incentive_rates() IS
  'Incentive rules: scheme from 1 Dec 2026; goal 110 completed sessions/month -> Rs 5000 once; per client-psychologist pair, follow-ups 6-10 Rs 50 each and 11 onward Rs 100 each; Rs 250 per overtime hour (20261207120000).';

-- The amount earned by a pair's p_number-th completed follow-up (1-based): 0 for 1-5, 50 for 6-10, 100 from 11.
CREATE OR REPLACE FUNCTION public.incentive_follow_up_amount(p_number integer)
RETURNS numeric
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_number IS NULL THEN 0::numeric
    WHEN p_number >= r.follow_up_higher_from THEN r.follow_up_higher_amount
    WHEN p_number >= r.follow_up_paid_from THEN r.follow_up_amount
    ELSE 0::numeric
  END
  FROM public.incentive_rates() AS r;
$$;

COMMENT ON FUNCTION public.incentive_follow_up_amount(integer) IS
  'Amount for the n-th completed follow-up of a client with one psychologist: 1-5 Rs 0, 6-10 Rs 50, 11+ Rs 100 (20261207120000).';

-- Today in the clinic. The single clock of the incentive functions (the tests redefine it in a rolled-back transaction).
CREATE OR REPLACE FUNCTION public.incentive_clinic_today()
RETURNS date
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT (now() AT TIME ZONE public.clinic_timezone())::date;
$$;

-- Transaction-level advisory lock for one incentive month (key: class 726001, months since year 0).
CREATE OR REPLACE FUNCTION public._incentive_month_lock(p_month date)
RETURNS void
LANGUAGE sql
VOLATILE
SET search_path = ''
AS $$
  SELECT pg_catalog.pg_advisory_xact_lock(726001,
    (extract(year FROM p_month)::integer * 12 + extract(month FROM p_month)::integer - 1));
$$;

-- Lock every affected incentive month in chronological order. Dates are interpreted in the clinic timezone.
CREATE OR REPLACE FUNCTION public._incentive_lock_session_months(p_old_starts_at timestamptz, p_new_starts_at timestamptz)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_start date := (SELECT r.scheme_start FROM public.incentive_rates() AS r);
  v_old_month date;
  v_new_month date;
BEGIN
  IF p_old_starts_at IS NOT NULL THEN
    v_old_month := date_trunc('month', p_old_starts_at AT TIME ZONE public.clinic_timezone())::date;
    IF v_old_month < v_start THEN v_old_month := NULL; END IF;
  END IF;
  IF p_new_starts_at IS NOT NULL THEN
    v_new_month := date_trunc('month', p_new_starts_at AT TIME ZONE public.clinic_timezone())::date;
    IF v_new_month < v_start THEN v_new_month := NULL; END IF;
  END IF;

  IF v_old_month IS NULL THEN
    IF v_new_month IS NOT NULL THEN PERFORM public._incentive_month_lock(v_new_month); END IF;
  ELSIF v_new_month IS NULL OR v_old_month = v_new_month THEN
    PERFORM public._incentive_month_lock(v_old_month);
  ELSIF v_old_month < v_new_month THEN
    PERFORM public._incentive_month_lock(v_old_month);
    PERFORM public._incentive_month_lock(v_new_month);
  ELSE
    PERFORM public._incentive_month_lock(v_new_month);
    PERFORM public._incentive_month_lock(v_old_month);
  END IF;
END;
$$;

/* =====================================================================
   2. Tables
   ===================================================================== */
CREATE TABLE IF NOT EXISTS public.psychologist_overtime_entries (
  psychologist_id uuid NOT NULL REFERENCES public.psychologists(id) ON DELETE RESTRICT,
  month date NOT NULL CHECK (month = date_trunc('month', month)::date AND month >= date '2026-12-01'),
  hours numeric(5,2) NOT NULL CHECK (hours > 0 AND hours <= 300),
  note text CHECK (char_length(note) <= 500),
  updated_by uuid,
  updated_by_name text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (psychologist_id, month)
);

CREATE TABLE IF NOT EXISTS public.incentive_month_closings (
  month date PRIMARY KEY CHECK (month = date_trunc('month', month)::date AND month >= date '2026-12-01'),
  closed_at timestamptz NOT NULL DEFAULT now(),
  closed_by uuid,
  closed_by_name text
);

CREATE TABLE IF NOT EXISTS public.psychologist_incentive_snapshots (
  month date NOT NULL REFERENCES public.incentive_month_closings(month) ON DELETE RESTRICT,
  psychologist_id uuid NOT NULL REFERENCES public.psychologists(id) ON DELETE RESTRICT,
  psychologist_name text NOT NULL,
  completed_sessions integer NOT NULL CHECK (completed_sessions >= 0),
  goal_sessions integer NOT NULL,
  goal_met boolean NOT NULL,
  base_amount numeric(10,2) NOT NULL,
  follow_up_sessions integer NOT NULL CHECK (follow_up_sessions >= 0),    -- completed follow-ups in the month
  follow_up_paid_lower integer NOT NULL CHECK (follow_up_paid_lower >= 0), -- of those, paid at the Rs 50 rate
  follow_up_paid_higher integer NOT NULL CHECK (follow_up_paid_higher >= 0), -- of those, paid at the Rs 100 rate
  follow_up_amount numeric(10,2) NOT NULL,
  adjustment_items integer NOT NULL CHECK (adjustment_items >= 0),       -- corrected sessions of closed months
  adjustment_amount numeric(10,2) NOT NULL,
  overtime_hours numeric(5,2) NOT NULL,
  overtime_amount numeric(10,2) NOT NULL,
  total_amount numeric(10,2) NOT NULL,
  rates jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (month, psychologist_id),
  CONSTRAINT snapshot_total_matches
    CHECK (total_amount = base_amount + follow_up_amount + adjustment_amount + overtime_amount)
);
CREATE INDEX IF NOT EXISTS idx_incentive_snapshots_psychologist ON public.psychologist_incentive_snapshots (psychologist_id, month);

-- Follow-up ledger: what each closing paid (or took back) for each follow-up session. Per session the total is the
-- amount paid so far (0, 50 or 100).
CREATE TABLE IF NOT EXISTS public.psychologist_incentive_follow_up_ledger (
  month date NOT NULL REFERENCES public.incentive_month_closings(month) ON DELETE RESTRICT,
  session_id uuid NOT NULL,      -- no FK: the session row can change later; the ledger keeps what was paid
  psychologist_id uuid NOT NULL REFERENCES public.psychologists(id) ON DELETE RESTRICT,
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE RESTRICT,
  session_starts_at timestamptz NOT NULL,
  follow_up_number integer CHECK (follow_up_number IS NULL OR follow_up_number >= 1), -- NULL: no longer a paid follow-up
  amount numeric(10,2) NOT NULL CHECK (amount <> 0),
  is_adjustment boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, month),
  CONSTRAINT follow_up_ledger_reduction_is_adjustment CHECK (amount > 0 OR is_adjustment)
);
CREATE INDEX IF NOT EXISTS idx_incentive_follow_up_ledger_month ON public.psychologist_incentive_follow_up_ledger (month);
CREATE INDEX IF NOT EXISTS idx_incentive_follow_up_ledger_psychologist
  ON public.psychologist_incentive_follow_up_ledger (psychologist_id, month);

COMMENT ON TABLE public.psychologist_overtime_entries IS
  'Overtime hours per psychologist and clinic month, entered by an administrator through set_psychologist_overtime (20261207120000).';
COMMENT ON TABLE public.incentive_month_closings IS
  'Closed incentive months. Append-only; the primary key prevents closing a month twice; closed in order (20261207120000).';
COMMENT ON TABLE public.psychologist_incentive_snapshots IS
  'Frozen incentive breakdown per psychologist for a closed month. Append-only (20261207120000).';
COMMENT ON TABLE public.psychologist_incentive_follow_up_ledger IS
  'Follow-up ledger written by close_incentive_month: the amount paid (+) or taken back (-) per follow-up session and closing month; per session the total is 0, 50 or 100. Append-only (20261207120000).';

/* =====================================================================
   3. Guards
   ===================================================================== */
CREATE OR REPLACE FUNCTION public.incentive_records_append_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'Closed incentive months are final and cannot be changed or removed.' USING ERRCODE = 'P0001';
END;
$$;

DROP TRIGGER IF EXISTS incentive_month_closings_append_only ON public.incentive_month_closings;
CREATE TRIGGER incentive_month_closings_append_only
  BEFORE UPDATE OR DELETE ON public.incentive_month_closings
  FOR EACH ROW EXECUTE FUNCTION public.incentive_records_append_only();
DROP TRIGGER IF EXISTS incentive_month_closings_no_truncate ON public.incentive_month_closings;
CREATE TRIGGER incentive_month_closings_no_truncate
  BEFORE TRUNCATE ON public.incentive_month_closings
  FOR EACH STATEMENT EXECUTE FUNCTION public.incentive_records_append_only();
DROP TRIGGER IF EXISTS incentive_snapshots_append_only ON public.psychologist_incentive_snapshots;
CREATE TRIGGER incentive_snapshots_append_only
  BEFORE UPDATE OR DELETE ON public.psychologist_incentive_snapshots
  FOR EACH ROW EXECUTE FUNCTION public.incentive_records_append_only();
DROP TRIGGER IF EXISTS incentive_snapshots_no_truncate ON public.psychologist_incentive_snapshots;
CREATE TRIGGER incentive_snapshots_no_truncate
  BEFORE TRUNCATE ON public.psychologist_incentive_snapshots
  FOR EACH STATEMENT EXECUTE FUNCTION public.incentive_records_append_only();
DROP TRIGGER IF EXISTS incentive_follow_up_ledger_append_only ON public.psychologist_incentive_follow_up_ledger;
CREATE TRIGGER incentive_follow_up_ledger_append_only
  BEFORE UPDATE OR DELETE ON public.psychologist_incentive_follow_up_ledger
  FOR EACH ROW EXECUTE FUNCTION public.incentive_records_append_only();
DROP TRIGGER IF EXISTS incentive_follow_up_ledger_no_truncate ON public.psychologist_incentive_follow_up_ledger;
CREATE TRIGGER incentive_follow_up_ledger_no_truncate
  BEFORE TRUNCATE ON public.psychologist_incentive_follow_up_ledger
  FOR EACH STATEMENT EXECUTE FUNCTION public.incentive_records_append_only();

-- A follow-up session can never be paid twice: its ledger total stays one of the follow-up amounts (0, 50 or 100), and
-- all its rows name the same psychologist and client.
CREATE OR REPLACE FUNCTION public.incentive_follow_up_ledger_check_net()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_net numeric;
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.psychologist_incentive_follow_up_ledger AS l
    WHERE l.session_id = NEW.session_id
      AND (l.psychologist_id IS DISTINCT FROM NEW.psychologist_id OR l.client_id IS DISTINCT FROM NEW.client_id)
  ) THEN
    RAISE EXCEPTION 'This follow-up session was paid for another psychologist or client.' USING ERRCODE = 'P0001';
  END IF;
  SELECT coalesce(sum(l.amount), 0) + NEW.amount INTO v_net
  FROM public.psychologist_incentive_follow_up_ledger AS l
  WHERE l.session_id = NEW.session_id;
  IF v_net NOT IN (SELECT 0 UNION ALL SELECT r.follow_up_amount FROM public.incentive_rates() AS r
                   UNION ALL SELECT r.follow_up_higher_amount FROM public.incentive_rates() AS r) THEN
    RAISE EXCEPTION 'This follow-up session would be paid % in total: a session is paid once, at one rate.', v_net
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS incentive_follow_up_ledger_check_net ON public.psychologist_incentive_follow_up_ledger;
CREATE TRIGGER incentive_follow_up_ledger_check_net
  BEFORE INSERT ON public.psychologist_incentive_follow_up_ledger
  FOR EACH ROW EXECUTE FUNCTION public.incentive_follow_up_ledger_check_net();

-- Overtime of a closed month cannot change. Takes the month lock first, so it waits for a close in progress.
CREATE OR REPLACE FUNCTION public.psychologist_overtime_guard_closed()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    PERFORM public._incentive_month_lock(OLD.month);
  END IF;
  IF TG_OP <> 'DELETE' THEN
    PERFORM public._incentive_month_lock(NEW.month);
  END IF;
  IF (TG_OP <> 'INSERT' AND EXISTS (SELECT 1 FROM public.incentive_month_closings AS c WHERE c.month = OLD.month))
     OR (TG_OP <> 'DELETE' AND EXISTS (SELECT 1 FROM public.incentive_month_closings AS c WHERE c.month = NEW.month)) THEN
    RAISE EXCEPTION 'This month is closed: its overtime can no longer be changed.' USING ERRCODE = 'P0001';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

DROP TRIGGER IF EXISTS psychologist_overtime_guard_closed ON public.psychologist_overtime_entries;
CREATE TRIGGER psychologist_overtime_guard_closed
  BEFORE INSERT OR UPDATE OR DELETE ON public.psychologist_overtime_entries
  FOR EACH ROW EXECUTE FUNCTION public.psychologist_overtime_guard_closed();

-- Session inserts, deletions and incentive-relevant updates (status, session type, time, psychologist, client) share
-- the close lock. Status and session-type corrections remain allowed after closing, so they can be settled as
-- follow-up adjustments in the next open month.
CREATE OR REPLACE FUNCTION public.psychologist_incentive_session_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_start date := (SELECT r.scheme_start FROM public.incentive_rates() AS r);
  v_old_month date;
  v_new_month date;
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.status IS NOT DISTINCT FROM OLD.status
     AND NEW.session_type IS NOT DISTINCT FROM OLD.session_type
     AND NEW.starts_at IS NOT DISTINCT FROM OLD.starts_at
     AND NEW.psychologist_id IS NOT DISTINCT FROM OLD.psychologist_id
     AND NEW.client_id IS NOT DISTINCT FROM OLD.client_id THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    PERFORM public._incentive_lock_session_months(NULL, NEW.starts_at);
    v_new_month := date_trunc('month', NEW.starts_at AT TIME ZONE public.clinic_timezone())::date;
    IF v_new_month >= v_start
       AND EXISTS (SELECT 1 FROM public.incentive_month_closings AS c WHERE c.month = v_new_month) THEN
      RAISE EXCEPTION 'This incentive month is closed: a session cannot be added to it.' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    PERFORM public._incentive_lock_session_months(OLD.starts_at, NULL);
    v_old_month := date_trunc('month', OLD.starts_at AT TIME ZONE public.clinic_timezone())::date;
    IF v_old_month >= v_start
       AND EXISTS (SELECT 1 FROM public.incentive_month_closings AS c WHERE c.month = v_old_month) THEN
      RAISE EXCEPTION 'This incentive month is closed: a session cannot be deleted.' USING ERRCODE = 'P0001';
    END IF;
    RETURN OLD;
  END IF;

  PERFORM public._incentive_lock_session_months(OLD.starts_at, NEW.starts_at);
  v_old_month := date_trunc('month', OLD.starts_at AT TIME ZONE public.clinic_timezone())::date;
  v_new_month := date_trunc('month', NEW.starts_at AT TIME ZONE public.clinic_timezone())::date;
  IF (v_old_month >= v_start AND EXISTS (
        SELECT 1 FROM public.incentive_month_closings AS c WHERE c.month = v_old_month))
     OR (v_new_month >= v_start AND EXISTS (
        SELECT 1 FROM public.incentive_month_closings AS c WHERE c.month = v_new_month)) THEN
    IF NEW.starts_at IS DISTINCT FROM OLD.starts_at
       OR NEW.psychologist_id IS DISTINCT FROM OLD.psychologist_id
       OR NEW.client_id IS DISTINCT FROM OLD.client_id THEN
      RAISE EXCEPTION 'This incentive month is closed: a session cannot be moved or reassigned.' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF NEW.status = 'Scheduled' AND v_new_month >= v_start
     AND EXISTS (SELECT 1 FROM public.incentive_month_closings AS c WHERE c.month = v_new_month) THEN
    RAISE EXCEPTION 'This incentive month is closed: a session cannot be marked Scheduled.' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS sessions_incentive_month_guard ON public.sessions;
CREATE TRIGGER sessions_incentive_month_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.sessions
  FOR EACH ROW EXECUTE FUNCTION public.psychologist_incentive_session_guard();

-- This check runs after the existing follow-up slot-lock trigger (trigger names sort alphabetically). For a
-- reschedule, lock the old session row before its month locks to avoid row/advisory-lock inversion.
CREATE OR REPLACE FUNCTION public.appointments_incentive_reschedule_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_old_starts_at timestamptz;
BEGIN
  IF NEW.rescheduled_from_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT s.starts_at INTO v_old_starts_at
  FROM public.sessions AS s
  WHERE s.appointment_id = NEW.rescheduled_from_id
  FOR UPDATE;

  IF NOT FOUND THEN
    SELECT a.starts_at INTO v_old_starts_at
    FROM public.appointments AS a
    WHERE a.id = NEW.rescheduled_from_id;
  END IF;

  PERFORM public._incentive_lock_session_months(v_old_starts_at, NEW.starts_at);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS zzz_appointments_incentive_reschedule_guard ON public.appointments;
CREATE TRIGGER zzz_appointments_incentive_reschedule_guard
  BEFORE INSERT ON public.appointments
  FOR EACH ROW
  WHEN (NEW.rescheduled_from_id IS NOT NULL)
  EXECUTE FUNCTION public.appointments_incentive_reschedule_guard();

-- Appointment RPCs are SECURITY DEFINER, so enforce the front-desk policy at the table boundary.
-- Psychologists retain the existing session-management and notes-only appointment update permissions.
CREATE OR REPLACE FUNCTION public.appointments_staff_write_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF auth.uid() IS NULL OR public.is_crm_staff() THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    RAISE EXCEPTION 'Only CRM staff can book appointments.' USING ERRCODE = '42501';
  ELSIF NEW.client_id IS DISTINCT FROM OLD.client_id
     OR NEW.psychologist_id IS DISTINCT FROM OLD.psychologist_id
     OR NEW.service_id IS DISTINCT FROM OLD.service_id
     OR NEW.service_type IS DISTINCT FROM OLD.service_type
     OR NEW.starts_at IS DISTINCT FROM OLD.starts_at
     OR NEW.ends_at IS DISTINCT FROM OLD.ends_at
     OR NEW.buffer_minutes IS DISTINCT FROM OLD.buffer_minutes
     OR NEW.blocked_until IS DISTINCT FROM OLD.blocked_until
     OR NEW.status IS DISTINCT FROM OLD.status
     OR NEW.recommendation_id IS DISTINCT FROM OLD.recommendation_id
     OR NEW.rescheduled_from_id IS DISTINCT FROM OLD.rescheduled_from_id
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_by_name IS DISTINCT FROM OLD.created_by_name
     OR NEW.confirmed_at IS DISTINCT FROM OLD.confirmed_at
     OR NEW.confirmed_by IS DISTINCT FROM OLD.confirmed_by
     OR NEW.confirmed_by_name IS DISTINCT FROM OLD.confirmed_by_name
     OR NEW.cancelled_at IS DISTINCT FROM OLD.cancelled_at
     OR NEW.cancelled_by IS DISTINCT FROM OLD.cancelled_by
     OR NEW.cancelled_by_name IS DISTINCT FROM OLD.cancelled_by_name
     OR NEW.cancellation_reason IS DISTINCT FROM OLD.cancellation_reason
     OR NEW.rescheduled_at IS DISTINCT FROM OLD.rescheduled_at
     OR NEW.rescheduled_by IS DISTINCT FROM OLD.rescheduled_by
     OR NEW.rescheduled_by_name IS DISTINCT FROM OLD.rescheduled_by_name
     OR NEW.attendance_marked_at IS DISTINCT FROM OLD.attendance_marked_at
     OR NEW.attendance_marked_by IS DISTINCT FROM OLD.attendance_marked_by
     OR NEW.attendance_marked_by_name IS DISTINCT FROM OLD.attendance_marked_by_name THEN
    RAISE EXCEPTION 'Only CRM staff can book, reschedule, cancel or record attendance for appointments.'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS appointments_staff_write_guard ON public.appointments;
DROP TRIGGER IF EXISTS appointments_authorization_guard ON public.appointments;
DROP FUNCTION IF EXISTS public.appointments_staff_booking_guard();
CREATE TRIGGER appointments_authorization_guard
  BEFORE INSERT OR UPDATE ON public.appointments
  FOR EACH ROW EXECUTE FUNCTION public.appointments_staff_write_guard();

-- The first month that is not closed (months are closed in order from the scheme start).
CREATE OR REPLACE FUNCTION public.incentive_first_open_month()
RETURNS date
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT greatest(
    (SELECT r.scheme_start FROM public.incentive_rates() AS r),
    (SELECT (max(c.month) + interval '1 month')::date FROM public.incentive_month_closings AS c)
  );
$$;

/* =====================================================================
   4. Views
   ===================================================================== */
-- Completed sessions since the scheme start. Follow-ups are numbered per psychologist-client pair in chronological order
-- (starts_at, then id); follow_up_amount is what that follow-up earns (incentive_follow_up_amount).
CREATE OR REPLACE VIEW public.psychologist_incentive_sessions
WITH (security_invoker = true) AS
WITH completed AS (
  SELECT
    s.id,
    s.psychologist_id,
    s.client_id,
    s.starts_at,
    date_trunc('month', s.starts_at AT TIME ZONE public.clinic_timezone())::date AS month,
    (s.session_type = 'Follow-up') AS is_follow_up
  FROM public.sessions AS s
  CROSS JOIN public.incentive_rates() AS r
  WHERE s.status = 'Completed'
    AND s.starts_at >= (r.scheme_start::timestamp AT TIME ZONE public.clinic_timezone())
    AND (public.is_crm_admin() OR s.psychologist_id = public.current_psychologist_id())
),
numbered AS (
  SELECT
    c.*,
    CASE WHEN c.is_follow_up THEN
      row_number() OVER (PARTITION BY c.psychologist_id, c.client_id, c.is_follow_up ORDER BY c.starts_at, c.id)::integer
    END AS follow_up_number
  FROM completed AS c
)
SELECT
  n.id AS session_id,
  n.psychologist_id,
  n.client_id,
  n.starts_at,
  n.month,
  n.is_follow_up,
  n.follow_up_number,
  public.incentive_follow_up_amount(n.follow_up_number)::numeric(10,2) AS follow_up_amount
FROM numbered AS n;

COMMENT ON VIEW public.psychologist_incentive_sessions IS
  'Completed sessions since the incentive scheme start; follow-ups numbered per psychologist-client pair (starts_at, id) with the amount each earns. Admins see all, a psychologist their own. security_invoker (20261207120000).';

-- Follow-up amounts not yet settled: due = the session's amount now - what the ledger has paid for it;
-- pay_month = the month that settles it (its own month while open, otherwise the first open month).
CREATE OR REPLACE VIEW public.psychologist_incentive_follow_ups_due
WITH (security_invoker = true) AS
WITH earned AS (
  SELECT s.session_id, s.psychologist_id, s.client_id, s.starts_at, s.follow_up_number, s.follow_up_amount
  FROM public.psychologist_incentive_sessions AS s
  WHERE s.is_follow_up
),
ledger AS (
  SELECT l.session_id, l.psychologist_id, l.client_id, max(l.session_starts_at) AS session_starts_at,
         sum(l.amount) AS paid_amount
  FROM public.psychologist_incentive_follow_up_ledger AS l
  GROUP BY l.session_id, l.psychologist_id, l.client_id
),
items AS (
  SELECT
    coalesce(e.session_id, l.session_id) AS session_id,
    coalesce(e.psychologist_id, l.psychologist_id) AS psychologist_id,
    coalesce(e.client_id, l.client_id) AS client_id,
    coalesce(e.starts_at, l.session_starts_at) AS session_starts_at,
    date_trunc('month', coalesce(e.starts_at, l.session_starts_at) AT TIME ZONE public.clinic_timezone())::date AS session_month,
    e.follow_up_number,
    coalesce(e.follow_up_amount, 0)::numeric(10,2) AS earned_amount,
    coalesce(l.paid_amount, 0)::numeric(10,2) AS paid_amount,
    (coalesce(e.follow_up_amount, 0) - coalesce(l.paid_amount, 0))::numeric(10,2) AS due
  FROM earned AS e
  FULL JOIN ledger AS l ON l.session_id = e.session_id
)
SELECT
  i.session_id, i.psychologist_id, i.client_id, i.session_starts_at, i.session_month, i.follow_up_number,
  i.earned_amount, i.paid_amount, i.due,
  greatest(i.session_month, f.month) AS pay_month,
  (i.paid_amount <> 0 OR i.session_month < f.month) AS is_adjustment
FROM items AS i
CROSS JOIN (SELECT public.incentive_first_open_month() AS month) AS f
WHERE i.due <> 0;

COMMENT ON VIEW public.psychologist_incentive_follow_ups_due IS
  'Follow-up amounts still to settle per session: + to pay (normal, or an adjustment when the session is in a closed month), - to take back; pay_month is the open month that settles it. security_invoker (20261207120000).';

CREATE OR REPLACE VIEW public.psychologist_incentive_live
WITH (security_invoker = true) AS
WITH session_months AS (
  SELECT
    s.psychologist_id,
    s.month,
    count(*)::integer AS completed_sessions,
    count(*) FILTER (WHERE s.is_follow_up)::integer AS follow_up_sessions
  FROM public.psychologist_incentive_sessions AS s
  GROUP BY s.psychologist_id, s.month
),
due_months AS (
  SELECT
    d.psychologist_id,
    d.pay_month AS month,
    count(*) FILTER (WHERE NOT d.is_adjustment AND d.due = r.follow_up_amount)::integer AS follow_up_paid_lower,
    count(*) FILTER (WHERE NOT d.is_adjustment AND d.due = r.follow_up_higher_amount)::integer AS follow_up_paid_higher,
    coalesce(sum(d.due) FILTER (WHERE NOT d.is_adjustment), 0)::numeric(10,2) AS follow_up_amount,
    count(*) FILTER (WHERE d.is_adjustment)::integer AS adjustment_items,
    coalesce(sum(d.due) FILTER (WHERE d.is_adjustment), 0)::numeric(10,2) AS adjustment_amount
  FROM public.psychologist_incentive_follow_ups_due AS d
  CROSS JOIN public.incentive_rates() AS r
  GROUP BY d.psychologist_id, d.pay_month
),
months AS (
  SELECT sm.psychologist_id, sm.month FROM session_months AS sm
  UNION
  SELECT dm.psychologist_id, dm.month FROM due_months AS dm
  UNION
  SELECT o.psychologist_id, o.month FROM public.psychologist_overtime_entries AS o
),
figures AS (
  SELECT
    m.psychologist_id,
    m.month,
    coalesce(sm.completed_sessions, 0) AS completed_sessions,
    r.goal_sessions,
    coalesce(sm.completed_sessions, 0) >= r.goal_sessions AS goal_met,
    CASE WHEN coalesce(sm.completed_sessions, 0) >= r.goal_sessions THEN r.base_amount ELSE 0 END::numeric(10,2) AS base_amount,
    coalesce(sm.follow_up_sessions, 0) AS follow_up_sessions,
    coalesce(dm.follow_up_paid_lower, 0) AS follow_up_paid_lower,
    coalesce(dm.follow_up_paid_higher, 0) AS follow_up_paid_higher,
    coalesce(dm.follow_up_amount, 0)::numeric(10,2) AS follow_up_amount,
    coalesce(dm.adjustment_items, 0) AS adjustment_items,
    coalesce(dm.adjustment_amount, 0)::numeric(10,2) AS adjustment_amount,
    coalesce(o.hours, 0)::numeric(5,2) AS overtime_hours,
    round(coalesce(o.hours, 0) * r.overtime_hourly_amount, 2)::numeric(10,2) AS overtime_amount
  FROM months AS m
  CROSS JOIN public.incentive_rates() AS r
  LEFT JOIN session_months AS sm ON sm.psychologist_id = m.psychologist_id AND sm.month = m.month
  LEFT JOIN due_months AS dm ON dm.psychologist_id = m.psychologist_id AND dm.month = m.month
  LEFT JOIN public.psychologist_overtime_entries AS o ON o.psychologist_id = m.psychologist_id AND o.month = m.month
  WHERE m.month >= r.scheme_start
    AND (public.is_crm_admin() OR m.psychologist_id = public.current_psychologist_id())
)
SELECT
  f.*,
  (f.base_amount + f.follow_up_amount + f.adjustment_amount + f.overtime_amount)::numeric(10,2) AS total_amount
FROM figures AS f;

COMMENT ON VIEW public.psychologist_incentive_live IS
  'Live incentive calculation per psychologist and clinic month from the scheme start (sessions, goal, follow-ups and their adjustments, overtime). Admins see all, a psychologist their own. security_invoker (20261207120000).';

CREATE OR REPLACE VIEW public.psychologist_incentive_months
WITH (security_invoker = true) AS
SELECT
  s.psychologist_id, s.month, s.completed_sessions, s.goal_sessions, s.goal_met, s.base_amount,
  s.follow_up_sessions, s.follow_up_paid_lower, s.follow_up_paid_higher, s.follow_up_amount,
  s.adjustment_items, s.adjustment_amount, s.overtime_hours, s.overtime_amount, s.total_amount,
  true AS is_closed, c.closed_at, c.closed_by_name
FROM public.psychologist_incentive_snapshots AS s
JOIN public.incentive_month_closings AS c ON c.month = s.month
UNION ALL
SELECT
  l.psychologist_id, l.month, l.completed_sessions, l.goal_sessions, l.goal_met, l.base_amount,
  l.follow_up_sessions, l.follow_up_paid_lower, l.follow_up_paid_higher, l.follow_up_amount,
  l.adjustment_items, l.adjustment_amount, l.overtime_hours, l.overtime_amount, l.total_amount,
  false AS is_closed, NULL::timestamptz AS closed_at, NULL::text AS closed_by_name
FROM public.psychologist_incentive_live AS l
WHERE NOT EXISTS (SELECT 1 FROM public.incentive_month_closings AS c WHERE c.month = l.month);

COMMENT ON VIEW public.psychologist_incentive_months IS
  'Incentives per psychologist and month from the scheme start: the frozen snapshot for closed months, the live calculation otherwise. security_invoker (20261207120000).';

-- Per-client follow-up detail of each month: what a closed month paid (the ledger) and what an open month will pay.
-- client_name follows the clients table's own row-level security.
CREATE OR REPLACE VIEW public.psychologist_incentive_follow_up_items
WITH (security_invoker = true) AS
SELECT
  l.month, l.psychologist_id, l.client_id, c.full_name AS client_name, l.session_id, l.session_starts_at,
  l.follow_up_number, l.amount, l.is_adjustment, true AS is_closed
FROM public.psychologist_incentive_follow_up_ledger AS l
LEFT JOIN public.clients AS c ON c.id = l.client_id
UNION ALL
SELECT
  d.pay_month, d.psychologist_id, d.client_id, c.full_name, d.session_id, d.session_starts_at,
  d.follow_up_number, d.due, d.is_adjustment, false
FROM public.psychologist_incentive_follow_ups_due AS d
LEFT JOIN public.clients AS c ON c.id = d.client_id
WHERE NOT EXISTS (SELECT 1 FROM public.incentive_month_closings AS m WHERE m.month = d.pay_month);

COMMENT ON VIEW public.psychologist_incentive_follow_up_items IS
  'Follow-up incentive per session and month: ledger rows for closed months, amounts due for open months. Admins see all, a psychologist their own. security_invoker (20261207120000).';

/* =====================================================================
   5. Admin functions
   ===================================================================== */
CREATE OR REPLACE FUNCTION public.set_psychologist_overtime(
  p_psychologist_id uuid,
  p_month date,
  p_hours numeric,
  p_note text DEFAULT NULL
)
RETURNS public.psychologist_overtime_entries
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_month date := date_trunc('month', p_month)::date;
  v_current date := date_trunc('month', public.incentive_clinic_today())::date;
  v_start date := (SELECT r.scheme_start FROM public.incentive_rates() AS r);
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_row public.psychologist_overtime_entries;
BEGIN
  IF NOT public.is_crm_admin() THEN
    RAISE EXCEPTION 'Only an administrator can record overtime.' USING ERRCODE = '42501';
  END IF;
  IF p_psychologist_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.psychologists AS p WHERE p.id = p_psychologist_id) THEN
    RAISE EXCEPTION 'Choose a psychologist.' USING ERRCODE = '22023';
  END IF;
  IF p_month IS NULL THEN
    RAISE EXCEPTION 'Choose a month.' USING ERRCODE = '22023';
  END IF;
  IF v_month < v_start THEN
    RAISE EXCEPTION 'The incentive scheme starts in %: no overtime can be recorded before it.', to_char(v_start, 'FMMonth YYYY')
      USING ERRCODE = '22023';
  END IF;
  IF v_month > v_current THEN
    RAISE EXCEPTION 'Overtime can only be recorded for the current or a past month.' USING ERRCODE = '22023';
  END IF;
  IF p_hours IS NULL OR p_hours < 0 OR p_hours > 300 OR p_hours <> round(p_hours, 2) THEN
    RAISE EXCEPTION 'Enter overtime hours between 0 and 300 (up to two decimals).' USING ERRCODE = '22023';
  END IF;
  IF char_length(coalesce(v_note, '')) > 500 THEN
    RAISE EXCEPTION 'Keep the note under 500 characters.' USING ERRCODE = '22023';
  END IF;

  -- Same month lock as close_incentive_month, taken BEFORE the closed check: a close in progress finishes first.
  PERFORM public._incentive_month_lock(v_month);
  IF EXISTS (SELECT 1 FROM public.incentive_month_closings AS c WHERE c.month = v_month) THEN
    RAISE EXCEPTION 'This month is closed: its overtime can no longer be changed.' USING ERRCODE = 'P0001';
  END IF;

  IF p_hours = 0 THEN
    DELETE FROM public.psychologist_overtime_entries AS o
    WHERE o.psychologist_id = p_psychologist_id AND o.month = v_month
    RETURNING * INTO v_row;
    RETURN v_row;
  END IF;

  INSERT INTO public.psychologist_overtime_entries AS o (psychologist_id, month, hours, note, updated_by, updated_by_name, updated_at)
  VALUES (p_psychologist_id, v_month, p_hours, v_note, auth.uid(), public.current_actor_name(), now())
  ON CONFLICT (psychologist_id, month) DO UPDATE
    SET hours = EXCLUDED.hours, note = EXCLUDED.note, updated_by = EXCLUDED.updated_by,
        updated_by_name = EXCLUDED.updated_by_name, updated_at = EXCLUDED.updated_at
  RETURNING * INTO v_row;
  RETURN v_row;
END;
$$;

COMMENT ON FUNCTION public.set_psychologist_overtime(uuid, date, numeric, text) IS
  'Admin only: sets the overtime hours of a psychologist for a month (0 removes them). Refused before the scheme start, for future months and for closed months; takes the month lock (20261207120000).';

CREATE OR REPLACE FUNCTION public.close_incentive_month(p_month date)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_month date := date_trunc('month', p_month)::date;
  v_current date := date_trunc('month', public.incentive_clinic_today())::date;
  v_start date := (SELECT r.scheme_start FROM public.incentive_rates() AS r);
  v_first_open date;
  v_rates jsonb;
  v_count integer;
BEGIN
  IF NOT public.is_crm_admin() THEN
    RAISE EXCEPTION 'Only an administrator can close an incentive month.' USING ERRCODE = '42501';
  END IF;
  IF p_month IS NULL THEN
    RAISE EXCEPTION 'Choose a month.' USING ERRCODE = '22023';
  END IF;
  IF v_month < v_start THEN
    RAISE EXCEPTION 'The incentive scheme starts in %: earlier months cannot be closed.', to_char(v_start, 'FMMonth YYYY')
      USING ERRCODE = '22023';
  END IF;
  IF v_month >= v_current THEN
    RAISE EXCEPTION 'A month can only be closed after it has ended.' USING ERRCODE = '22023';
  END IF;

  -- One close at a time (clinic-wide), and the month lock shared with overtime saves; both BEFORE any check.
  PERFORM pg_catalog.pg_advisory_xact_lock(726002, 0);
  PERFORM public._incentive_month_lock(v_month);

  IF EXISTS (SELECT 1 FROM public.incentive_month_closings AS c WHERE c.month = v_month) THEN
    RAISE EXCEPTION 'The incentives for % are already closed.', to_char(v_month, 'FMMonth YYYY') USING ERRCODE = 'P0001';
  END IF;
  v_first_open := public.incentive_first_open_month();
  IF v_month <> v_first_open THEN
    RAISE EXCEPTION 'Close % first: months are closed in order.', to_char(v_first_open, 'FMMonth YYYY') USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.sessions AS s
    WHERE s.status = 'Scheduled'
      AND s.starts_at >= (v_month::timestamp AT TIME ZONE public.clinic_timezone())
      AND s.starts_at < ((v_month + interval '1 month')::timestamp AT TIME ZONE public.clinic_timezone())
  ) THEN
    RAISE EXCEPTION 'All session attendance must be recorded before this month can be closed. Scheduled sessions remain.'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT to_jsonb(r) INTO v_rates FROM public.incentive_rates() AS r;

  -- One statement: the live figures and the due follow-up amounts are read once, before the closing row exists, and
  -- the closing, the snapshot and the ledger are written from that same reading.
  WITH live AS (
    SELECT * FROM public.psychologist_incentive_live AS l WHERE l.month = v_month
  ),
  due AS (
    SELECT * FROM public.psychologist_incentive_follow_ups_due AS d WHERE d.pay_month = v_month
  ),
  closing AS (
    INSERT INTO public.incentive_month_closings (month, closed_at, closed_by, closed_by_name)
    VALUES (v_month, now(), auth.uid(), public.current_actor_name())
    RETURNING month
  ),
  ledger AS (
    INSERT INTO public.psychologist_incentive_follow_up_ledger (
      month, session_id, psychologist_id, client_id, session_starts_at, follow_up_number, amount, is_adjustment)
    SELECT v_month, d.session_id, d.psychologist_id, d.client_id, d.session_starts_at, d.follow_up_number, d.due,
           d.is_adjustment
    FROM due AS d
    RETURNING 1
  ),
  snap AS (
    INSERT INTO public.psychologist_incentive_snapshots (
      month, psychologist_id, psychologist_name, completed_sessions, goal_sessions, goal_met, base_amount,
      follow_up_sessions, follow_up_paid_lower, follow_up_paid_higher, follow_up_amount, adjustment_items,
      adjustment_amount, overtime_hours, overtime_amount, total_amount, rates)
    SELECT
      v_month, p.id, p.full_name,
      coalesce(l.completed_sessions, 0), coalesce(l.goal_sessions, (v_rates ->> 'goal_sessions')::integer),
      coalesce(l.goal_met, false), coalesce(l.base_amount, 0),
      coalesce(l.follow_up_sessions, 0), coalesce(l.follow_up_paid_lower, 0), coalesce(l.follow_up_paid_higher, 0),
      coalesce(l.follow_up_amount, 0), coalesce(l.adjustment_items, 0), coalesce(l.adjustment_amount, 0),
      coalesce(l.overtime_hours, 0), coalesce(l.overtime_amount, 0), coalesce(l.total_amount, 0), v_rates
    FROM public.psychologists AS p
    LEFT JOIN live AS l ON l.psychologist_id = p.id
    WHERE p.is_active OR l.psychologist_id IS NOT NULL
    RETURNING 1
  )
  SELECT (SELECT count(*) FROM snap)::integer + 0 * (SELECT count(*) FROM ledger) + 0 * (SELECT count(*) FROM closing)
  INTO v_count;

  -- The snapshot's follow-up and adjustment amounts and the ledger rows written for this month must agree, per
  -- psychologist.
  IF EXISTS (
    SELECT 1
    FROM (
      SELECT s.psychologist_id, (s.follow_up_amount + s.adjustment_amount) AS amount
      FROM public.psychologist_incentive_snapshots AS s WHERE s.month = v_month
    ) AS snap_side
    FULL JOIN (
      SELECT l.psychologist_id, sum(l.amount) AS amount
      FROM public.psychologist_incentive_follow_up_ledger AS l WHERE l.month = v_month
      GROUP BY l.psychologist_id
    ) AS ledger_side ON ledger_side.psychologist_id = snap_side.psychologist_id
    WHERE coalesce(snap_side.amount, 0) IS DISTINCT FROM coalesce(ledger_side.amount, 0)
  ) THEN
    RAISE EXCEPTION 'Internal check failed: the follow-up ledger and the snapshot for % disagree.', to_char(v_month, 'FMMonth YYYY');
  END IF;
  RETURN v_count;
END;
$$;

COMMENT ON FUNCTION public.close_incentive_month(date) IS
  'Admin only: freezes the incentive breakdown of every active psychologist (and any inactive one with activity) for an ended month, in order from the scheme start, and records its follow-up payments in the ledger. Once per month (20261207120000).';

/* =====================================================================
   6. Row Level Security and grants
   ===================================================================== */
ALTER TABLE public.psychologist_overtime_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.incentive_month_closings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.psychologist_incentive_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.psychologist_incentive_follow_up_ledger ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS overtime_read ON public.psychologist_overtime_entries;
CREATE POLICY overtime_read ON public.psychologist_overtime_entries FOR SELECT TO authenticated
  USING (public.is_crm_admin() OR psychologist_id = public.current_psychologist_id());

-- Which months are closed is not personal; psychologists need it so the months view hides live figures for them.
DROP POLICY IF EXISTS incentive_closings_read ON public.incentive_month_closings;
CREATE POLICY incentive_closings_read ON public.incentive_month_closings FOR SELECT TO authenticated
  USING (public.is_crm_admin() OR public.current_psychologist_id() IS NOT NULL);

DROP POLICY IF EXISTS incentive_snapshots_read ON public.psychologist_incentive_snapshots;
CREATE POLICY incentive_snapshots_read ON public.psychologist_incentive_snapshots FOR SELECT TO authenticated
  USING (public.is_crm_admin() OR psychologist_id = public.current_psychologist_id());

DROP POLICY IF EXISTS incentive_follow_up_ledger_read ON public.psychologist_incentive_follow_up_ledger;
CREATE POLICY incentive_follow_up_ledger_read ON public.psychologist_incentive_follow_up_ledger FOR SELECT TO authenticated
  USING (public.is_crm_admin() OR psychologist_id = public.current_psychologist_id());

REVOKE ALL ON TABLE public.psychologist_overtime_entries, public.incentive_month_closings,
  public.psychologist_incentive_snapshots, public.psychologist_incentive_follow_up_ledger,
  public.psychologist_incentive_sessions, public.psychologist_incentive_follow_ups_due,
  public.psychologist_incentive_live, public.psychologist_incentive_months, public.psychologist_incentive_follow_up_items
  FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.psychologist_overtime_entries, public.incentive_month_closings,
  public.psychologist_incentive_snapshots, public.psychologist_incentive_follow_up_ledger,
  public.psychologist_incentive_sessions, public.psychologist_incentive_follow_ups_due,
  public.psychologist_incentive_live, public.psychologist_incentive_months, public.psychologist_incentive_follow_up_items
  TO authenticated;

REVOKE ALL ON FUNCTION public.incentive_rates(), public.incentive_follow_up_amount(integer), public.incentive_clinic_today(),
  public._incentive_month_lock(date),
  public._incentive_lock_session_months(timestamptz, timestamptz),
  public.incentive_first_open_month(), public.incentive_records_append_only(), public.incentive_follow_up_ledger_check_net(),
  public.psychologist_overtime_guard_closed(), public.psychologist_incentive_session_guard(),
  public.appointments_incentive_reschedule_guard(), public.appointments_staff_write_guard(),
  public.set_psychologist_overtime(uuid, date, numeric, text),
  public.close_incentive_month(date) FROM PUBLIC, anon, authenticated;
-- incentive_rates, incentive_follow_up_amount and incentive_first_open_month are read by the security_invoker views.
GRANT EXECUTE ON FUNCTION public.incentive_rates(), public.incentive_follow_up_amount(integer), public.incentive_first_open_month(),
  public.set_psychologist_overtime(uuid, date, numeric, text), public.close_incentive_month(date) TO authenticated;

/* =====================================================================
   7. Self-check
   ===================================================================== */
DO $$
DECLARE
  v text;
BEGIN
  FOREACH v IN ARRAY ARRAY['public.psychologist_incentive_sessions', 'public.psychologist_incentive_follow_ups_due',
                           'public.psychologist_incentive_live', 'public.psychologist_incentive_months',
                           'public.psychologist_incentive_follow_up_items'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_class AS c WHERE c.oid = v::regclass
                   AND 'security_invoker=true' = ANY (coalesce(c.reloptions, ARRAY[]::text[]))) THEN
      RAISE EXCEPTION '% must be security_invoker.', v;
    END IF;
    IF has_table_privilege('anon', v, 'SELECT') THEN
      RAISE EXCEPTION 'anon must not read %.', v;
    END IF;
  END LOOP;
  FOREACH v IN ARRAY ARRAY['public.psychologist_overtime_entries', 'public.incentive_month_closings',
                           'public.psychologist_incentive_snapshots', 'public.psychologist_incentive_follow_up_ledger'] LOOP
    IF NOT (SELECT c.relrowsecurity FROM pg_class AS c WHERE c.oid = v::regclass) THEN
      RAISE EXCEPTION 'RLS must be enabled on %.', v;
    END IF;
    IF has_table_privilege('authenticated', v, 'INSERT') OR has_table_privilege('authenticated', v, 'UPDATE')
       OR has_table_privilege('authenticated', v, 'DELETE') OR has_table_privilege('anon', v, 'SELECT') THEN
      RAISE EXCEPTION '% must be read-only for authenticated and closed to anon.', v;
    END IF;
  END LOOP;
  IF has_function_privilege('anon', 'public.close_incentive_month(date)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.set_psychologist_overtime(uuid, date, numeric, text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.incentive_clinic_today()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public._incentive_month_lock(date)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public._incentive_lock_session_months(timestamptz, timestamptz)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.psychologist_incentive_session_guard()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.appointments_incentive_reschedule_guard()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.appointments_staff_write_guard()', 'EXECUTE') THEN
    RAISE EXCEPTION 'Incentive internals must not be executable by anon or authenticated.';
  END IF;
END
$$;

COMMIT;
