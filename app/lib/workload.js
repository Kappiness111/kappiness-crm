/* Psychologist workload, counted from real records (staff access through RLS):
     clients    active clients whose primary psychologist this is
     upcoming   booked appointments (Scheduled or Confirmed) from now on
     followUps  follow-ups recommended or booked and still open (Open or Scheduled)
   This calendar month (clinic's local time):
     completed         sessions completed
     followUpSessions  completed sessions that were follow-up sessions
     newSessions       completed sessions that were first (new) sessions
     missed            sessions the client did not attend
     newClients        clients added with this psychologist as their primary psychologist */

import { ACTIVE_APPOINTMENT_STATUSES, listAppointments } from "./appointmentsApi";
import { listClients } from "./clientsApi";
import { isFollowUpSession, listRecommendations, listSessions } from "./sessionsApi";

const EMPTY = { clients: 0, upcoming: 0, followUps: 0, completed: 0, followUpSessions: 0, newSessions: 0, missed: 0, newClients: 0 };

export async function loadWorkload({ psychologistId = null, now = new Date() } = {}) {
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const nextMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  const [clients, upcoming, followUps, monthSessions] = await Promise.all([
    listClients({ psychologistId }),
    listAppointments({ from: new Date(), statuses: ACTIVE_APPOINTMENT_STATUSES, psychologistId }),
    listRecommendations({ psychologistId, statuses: ["Open", "Scheduled"] }),
    // Optional: the list still works without this month's figures.
    listSessions({ psychologistId, from: monthStart, to: nextMonth }).catch((error) => {
      console.error("Could not load this month's sessions:", error);
      return null;
    }),
  ]);
  const byId = {};
  const entry = (id) => (byId[id] = byId[id] || { ...EMPTY, monthLoaded: Boolean(monthSessions) });
  clients.filter((item) => item.is_active).forEach((item) => (entry(item.primary_psychologist_id).clients += 1));
  clients
    .filter((item) => item.primary_psychologist_id && item.created_at && new Date(item.created_at) >= monthStart && new Date(item.created_at) < nextMonth)
    .forEach((item) => (entry(item.primary_psychologist_id).newClients += 1));
  upcoming.forEach((item) => (entry(item.psychologist_id).upcoming += 1));
  followUps.forEach((item) => (entry(item.psychologist_id).followUps += 1));
  (monthSessions || []).forEach((session) => {
    const row = entry(session.psychologist_id);
    if (session.status === "Completed") {
      row.completed += 1;
      if (isFollowUpSession(session)) row.followUpSessions += 1;
      else row.newSessions += 1;
    } else if (session.status === "Missed") {
      row.missed += 1;
    }
  });
  return { byId, clients, upcoming, followUps, monthSessions: monthSessions || [] };
}
