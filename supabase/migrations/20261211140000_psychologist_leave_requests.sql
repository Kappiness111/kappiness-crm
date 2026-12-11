-- Psychologist leave requests (clinic request, 11 Dec 2026).
--   * A psychologist asks for time off: whole days (a week off, a single day) or part of one day.
--   * Cutoff: the first day off must be at least 2 days ahead in clinic time, so a Friday off is requested by
--     Wednesday; a request made on Thursday for that Friday is refused.
--   * Staff approve or decline. Approving blocks exactly the requested dates/times (one
--     psychologist_availability_exceptions row); the weekly schedule is never turned off.
--   * The psychologist can withdraw a request while it is still pending.
-- RLS: staff read all; a psychologist reads their own. Writes only through the functions below.

CREATE TABLE IF NOT EXISTS public.psychologist_leave_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  psychologist_id uuid NOT NULL REFERENCES public.psychologists(id) ON DELETE CASCADE,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  reason text,
  status text NOT NULL DEFAULT 'Pending',
  exception_id uuid REFERENCES public.psychologist_availability_exceptions(id) ON DELETE SET NULL,
  requested_by uuid,
  requested_by_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  decided_by uuid,
  decided_by_name text,
  decision_note text,
  CONSTRAINT leave_requests_status CHECK (status IN ('Pending', 'Approved', 'Declined', 'Withdrawn')),
  CONSTRAINT leave_requests_range CHECK (ends_at > starts_at AND ends_at - starts_at <= interval '31 days'),
  CONSTRAINT leave_requests_reason CHECK (reason IS NULL OR char_length(reason) <= 300),
  CONSTRAINT leave_requests_note CHECK (decision_note IS NULL OR char_length(decision_note) <= 300)
);
CREATE INDEX IF NOT EXISTS idx_leave_requests_psychologist ON public.psychologist_leave_requests (psychologist_id, starts_at);
CREATE INDEX IF NOT EXISTS idx_leave_requests_pending ON public.psychologist_leave_requests (status) WHERE status = 'Pending';

ALTER TABLE public.psychologist_leave_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.psychologist_leave_requests FROM anon, authenticated;
GRANT SELECT ON public.psychologist_leave_requests TO authenticated;
DROP POLICY IF EXISTS leave_requests_read ON public.psychologist_leave_requests;
CREATE POLICY leave_requests_read ON public.psychologist_leave_requests FOR SELECT TO authenticated
  USING (coalesce(public.is_crm_staff(), false) OR psychologist_id = public.current_psychologist_id());

-- Psychologist: ask for time off.
CREATE OR REPLACE FUNCTION public.request_leave(p_starts_at timestamptz, p_ends_at timestamptz, p_reason text DEFAULT NULL)
RETURNS public.psychologist_leave_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  me uuid := public.current_psychologist_id();
  first_day date;
  today date := (now() AT TIME ZONE public.clinic_timezone())::date;
  saved public.psychologist_leave_requests%ROWTYPE;
BEGIN
  IF me IS NULL THEN
    RAISE EXCEPTION 'Only a psychologist can request leave.' USING ERRCODE = '42501';
  END IF;
  IF p_starts_at IS NULL OR p_ends_at IS NULL OR p_ends_at <= p_starts_at THEN
    RAISE EXCEPTION 'The leave must end after it starts.' USING ERRCODE = '22023';
  END IF;
  IF p_ends_at - p_starts_at > interval '31 days' THEN
    RAISE EXCEPTION 'Request at most 31 days at a time.' USING ERRCODE = '22023';
  END IF;
  first_day := (p_starts_at AT TIME ZONE public.clinic_timezone())::date;
  IF first_day < today + 2 THEN
    RAISE EXCEPTION 'Leave must be requested at least 2 days ahead. The earliest day you can request now is %.',
      to_char(today + 2, 'FMDay DD Mon') USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.psychologist_leave_requests AS r
    WHERE r.psychologist_id = me AND r.status IN ('Pending', 'Approved')
      AND r.starts_at < p_ends_at AND p_starts_at < r.ends_at
  ) THEN
    RAISE EXCEPTION 'You already have a leave request for this time.' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO public.psychologist_leave_requests (psychologist_id, starts_at, ends_at, reason, requested_by, requested_by_name)
  VALUES (me, p_starts_at, p_ends_at, nullif(btrim(p_reason), ''), auth.uid(), public.current_actor_name())
  RETURNING * INTO saved;
  RETURN saved;
END;
$$;

-- Psychologist: withdraw a pending request.
CREATE OR REPLACE FUNCTION public.withdraw_leave_request(p_id uuid)
RETURNS public.psychologist_leave_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  saved public.psychologist_leave_requests%ROWTYPE;
BEGIN
  UPDATE public.psychologist_leave_requests
    SET status = 'Withdrawn', decided_at = now(), decided_by = auth.uid(), decided_by_name = public.current_actor_name()
    WHERE id = p_id AND status = 'Pending' AND psychologist_id = public.current_psychologist_id()
    RETURNING * INTO saved;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This request can no longer be withdrawn.' USING ERRCODE = 'P0001';
  END IF;
  RETURN saved;
END;
$$;

-- Staff: approve (blocks exactly the requested time) or decline.
CREATE OR REPLACE FUNCTION public.decide_leave_request(p_id uuid, p_approve boolean, p_note text DEFAULT NULL)
RETURNS public.psychologist_leave_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  req public.psychologist_leave_requests%ROWTYPE;
  clash integer;
  block_id uuid;
BEGIN
  IF NOT coalesce(public.is_crm_staff(), false) THEN
    RAISE EXCEPTION 'Only staff can approve or decline leave.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO req FROM public.psychologist_leave_requests WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR req.status <> 'Pending' THEN
    RAISE EXCEPTION 'This request has already been answered.' USING ERRCODE = 'P0001';
  END IF;

  IF p_approve THEN
    PERFORM 1 FROM public.psychologists WHERE id = req.psychologist_id FOR UPDATE;
    SELECT count(*) INTO clash FROM public.appointments AS a
    WHERE a.psychologist_id = req.psychologist_id AND a.status IN ('Scheduled', 'Confirmed')
      AND a.starts_at < req.ends_at AND req.starts_at < a.ends_at;
    IF clash > 0 THEN
      RAISE EXCEPTION '% appointment(s) are booked in this time. Reschedule them first, then approve.', clash USING ERRCODE = 'P0001';
    END IF;
    INSERT INTO public.psychologist_availability_exceptions (psychologist_id, starts_at, ends_at, reason, created_by, created_by_name)
    VALUES (req.psychologist_id, req.starts_at, req.ends_at, left('Leave' || coalesce(': ' || req.reason, ''), 300), auth.uid(), public.current_actor_name())
    RETURNING id INTO block_id;
  END IF;

  UPDATE public.psychologist_leave_requests
    SET status = CASE WHEN p_approve THEN 'Approved' ELSE 'Declined' END,
        exception_id = block_id, decided_at = now(), decided_by = auth.uid(),
        decided_by_name = public.current_actor_name(), decision_note = nullif(btrim(p_note), '')
    WHERE id = p_id
    RETURNING * INTO req;
  RETURN req;
END;
$$;

REVOKE ALL ON FUNCTION public.request_leave(timestamptz, timestamptz, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.withdraw_leave_request(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.decide_leave_request(uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_leave(timestamptz, timestamptz, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.withdraw_leave_request(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.decide_leave_request(uuid, boolean, text) TO authenticated;
