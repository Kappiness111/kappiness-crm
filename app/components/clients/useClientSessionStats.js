"use client";

import { useEffect, useState } from "react";
import { listClientFollowUpSessionCounts } from "../../lib/clientsApi";
import { listClientRecommendationsWithState } from "../../lib/followUpsApi";
import { recommendationCountsBySession } from "../../lib/sessionCounts";

/* Read-only figures for one client's profile, loaded on their own so the profile never depends on them:
     followUpSessions          completed follow-up sessions (client_follow_up_session_counts), or null if unavailable
     recommendationsBySession  follow-up recommendations per originating session, by effective state
                               (follow_up_recommendations_with_state), or null if unavailable
   RLS applies to both reads: a psychologist sees only their own sessions and recommendations. */
export default function useClientSessionStats(clientId, reload) {
  const [stats, setStats] = useState({ key: "", followUpSessions: null, recommendationsBySession: null });
  const key = clientId ? `${clientId}|${reload}` : "";

  useEffect(() => {
    if (!key) return undefined;
    let cancelled = false;
    Promise.all([
      listClientFollowUpSessionCounts({ clientId }).catch((error) => {
        console.error("Failed to load follow-up session count:", error);
        return null;
      }),
      listClientRecommendationsWithState(clientId).catch((error) => {
        console.error("Failed to load recommendations per session:", error);
        return null;
      }),
    ]).then(([counts, recommendations]) => {
      if (cancelled) return;
      setStats({
        key,
        followUpSessions: counts ? counts[clientId] || 0 : null,
        recommendationsBySession: recommendations ? recommendationCountsBySession(recommendations) : null,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [key, clientId]);

  return stats.key === key ? stats : { key, followUpSessions: null, recommendationsBySession: null };
}
