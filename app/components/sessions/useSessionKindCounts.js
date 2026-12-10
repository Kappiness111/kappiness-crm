"use client";

import { useEffect, useState } from "react";
import { isFollowUpSession, listSessions } from "../../lib/sessionsApi";

/* Session counts for the Sessions toolbar: new, follow-up and total for one window, ignoring the kind filter.
   Follow-up = session_type 'Follow-up' (strict definition); every other type is new. Cancelled sessions are not
   counted (same rule as the My day cards). window: { from: Date, to: Date | null }. psychologistId: one
   psychologist, or null for everyone the viewer may see (row-level security applies).
   enabled=false skips loading. Resolves to { loading, error, counts: { total, newSessions, followUps } | null }. */
export default function useSessionKindCounts({ window, psychologistId = null, enabled = true }) {
  const from = window && window.from ? +window.from : null;
  const to = window && window.to ? +window.to : null;
  const key = enabled && from !== null ? `${from}|${to}|${psychologistId || "all"}` : "";
  const [state, setState] = useState({ key: "", counts: null, error: "" });

  useEffect(() => {
    if (!key) return undefined;
    let cancelled = false;
    listSessions({ psychologistId, from: new Date(from), to: to === null ? null : new Date(to) })
      .then((rows) => {
        if (cancelled) return;
        const counted = rows.filter((row) => row.status !== "Cancelled");
        const followUps = counted.filter(isFollowUpSession).length;
        setState({ key, counts: { total: counted.length, newSessions: counted.length - followUps, followUps }, error: "" });
      })
      .catch((error) => {
        console.error("Could not load session counts:", error);
        if (!cancelled) setState({ key, counts: null, error: "Session counts could not be loaded." });
      });
    return () => {
      cancelled = true;
    };
    // from / to / psychologistId are part of key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return { loading: Boolean(key) && state.key !== key, error: state.key === key ? state.error : "", counts: state.key === key ? state.counts : null };
}
