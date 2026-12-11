"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { describeAppointmentError, recordAttendance } from "../../lib/appointmentsApi";
import { listChecklistActivity, listChecklists, updateChecklist } from "../../lib/checklistApi";

// Same rule as Session Management: these appointments have no Session Progress.
export const NO_PROGRESS_STATUSES = ["Cancelled", "Rescheduled", "Missed"];

/* Session Progress for the sessions in a client's profile: the existing per-appointment checklists
   (public.session_checklists, read under RLS) and their activity log, keyed by appointment id. Nothing new is
   stored: ticks go through update_session_checklist via SessionChecklist, exactly as on the Sessions page.
   appointmentIds: the appointment of each session shown. reloadKey: the profile's reload counter. */
export default function useClientSessionProgress(appointmentIds, reloadKey) {
  const idsKey = useMemo(() => [...new Set(appointmentIds.filter(Boolean).map(String))].sort().join(","), [appointmentIds]);
  const [tick, setTick] = useState(0);
  const key = `${idsKey}|${reloadKey}|${tick}`;
  const [data, setData] = useState({ key: "", status: "loading", message: "", checklists: {}, activity: {} });

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const ids = idsKey ? idsKey.split(",") : [];
        const checklists = await listChecklists(ids);
        const activity = await listChecklistActivity(Object.values(checklists).map((row) => row.id));
        if (!cancelled) setData({ key, status: "ready", message: "", checklists, activity });
      } catch (error) {
        console.error("Failed to load Session Progress:", error);
        if (!cancelled) {
          setData((current) => ({ ...current, key, status: "error", message: describeAppointmentError(error, "Could not load Session Progress.") }));
        }
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [idsKey, key]);

  const reload = useCallback(() => setTick((value) => value + 1), []);
  // Keep showing the last loaded checklists while a reload runs, so ticking does not flash "Loading".
  const status = data.key ? data.status : "loading";
  return { status, message: data.message, checklists: data.checklists, activity: data.activity, reload };
}

/* "Session completed" in Session Progress, as on the Sessions page: the existing attendance function first
   (unless the appointment is already Completed), then the checklist tick. */
export async function completeSessionProgress(appointment) {
  if (appointment.status !== "Completed") await recordAttendance(appointment.id, true);
  try {
    return await updateChecklist(appointment.id, { session_completed: true });
  } catch (error) {
    throw Object.assign(
      new Error(`Session completed, but Session Progress could not be saved: ${describeAppointmentError(error, "Please try again.")}`),
      { plain: true }
    );
  }
}
