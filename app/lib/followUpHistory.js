/* Client follow-up history: one entry per follow-up requirement, with everything that belongs to it attached.
   Pure module (no imports), so it can be unit-tested in Node. Display only: nothing here writes, and no input row
   is changed.

   Sources, all read under the normal RLS rules (a psychologist only sees their own rows):
     followUps        follow_ups_with_status rows (Type A requirements and Type B contact tasks)
     recommendations  follow_up_recommendations_with_state rows (20261205120000), or plain follow_up_recommendations
                      rows where that view does not exist yet
     sessions         the client's sessions
     appointments     the client's appointments (including Rescheduled / Cancelled / Missed ones)
     events           activity_log rows with entity_type 'follow_up' (the lifecycle sync writes
                      details.previous_appointment_id when it moves or reopens a requirement)

   Deduplication. The same requirement can be reached through several sources; it is shown once:
     1. Every follow-up row is one entry. Its recommendation, current appointment, the reschedule chain of that
        appointment, earlier appointments it was moved away from or reopened after (events) and the appointments
        booked for its recommendation are attached to it.
     2. A recommendation that no follow-up row points at is its own entry, with its appointments attached.
     3. A session of type 'Follow-up' whose appointment is not attached to any entry above is its own entry
        ("No linked requirement"). A reschedule chain of such sessions is one entry, not one per appointment.
   Nothing is merged across two different requirements, even for the same client and date (two open Type A
   requirements from different sessions stay two entries). */

export const ACTIVE_APPOINTMENT = ["Scheduled", "Confirmed"];
const HELD_STATUSES = ["Tentative", "Pending Confirmation"];
const CLOSED_FOLLOW_UP = ["Completed", "No Follow-up Required"];
const REVIEW_ACTION = "Follow-up needs review: attended session is not Follow-up";

export const HISTORY_STATES = {
  open: { label: "Not booked", tone: "warning", active: true },
  held: { label: "Awaiting client confirmation", tone: "warning", active: true },
  scheduled: { label: "Scheduled", tone: "info", active: true },
  awaiting_attendance: { label: "Awaiting attendance", tone: "warning", active: true },
  needs_review: { label: "Needs review", tone: "danger", active: true },
  missed: { label: "Missed", tone: "danger", active: false },
  cancelled: { label: "Cancelled", tone: "neutral", active: false },
  completed: { label: "Completed", tone: "success", active: false },
  not_required: { label: "No follow-up required", tone: "neutral", active: false },
  dismissed: { label: "Dismissed", tone: "neutral", active: false },
  contact_needed: { label: "Contact needed", tone: "warning", active: true },
};

function time(value) {
  if (!value) return null;
  const t = new Date(value).getTime();
  return Number.isNaN(t) ? null : t;
}

function byId(rows) {
  const map = new Map();
  (rows || []).forEach((row) => {
    if (row && row.id) map.set(String(row.id), row);
  });
  return map;
}

const key = (value) => (value === null || value === undefined ? null : String(value));

/* Appointment ids of the whole reschedule chain that contains `appointmentId` (oldest first). */
export function rescheduleChain(appointmentId, appointmentsById, replacementOf) {
  const start = key(appointmentId);
  if (!start || !appointmentsById.has(start)) return start ? [start] : [];
  const seen = new Set([start]);
  const back = [];
  let current = appointmentsById.get(start);
  while (current && current.rescheduled_from_id && !seen.has(key(current.rescheduled_from_id))) {
    const prev = key(current.rescheduled_from_id);
    seen.add(prev);
    back.unshift(prev);
    current = appointmentsById.get(prev);
  }
  const forward = [];
  let next = replacementOf.get(start);
  while (next && !seen.has(next)) {
    seen.add(next);
    forward.push(next);
    next = replacementOf.get(next);
  }
  return [...back, start, ...forward];
}

/* The state of one appointment and its session, as a person reads it. */
export function appointmentState(appointment, session, now) {
  if (!appointment) return null;
  const nowMs = time(now);
  switch (appointment.status) {
    case "Scheduled":
    case "Confirmed": {
      const start = time(appointment.starts_at);
      return start !== null && nowMs !== null && start <= nowMs ? "awaiting_attendance" : "scheduled";
    }
    case "Completed":
      // Only a completed session of type 'Follow-up' satisfies a follow-up requirement (agreed rule).
      return session && session.status === "Completed" && session.session_type === "Follow-up" ? "completed" : "needs_review";
    case "Missed":
      return "missed";
    case "Cancelled":
      return "cancelled";
    default:
      return null; // Rescheduled: the replacement decides
  }
}

/* Build the history. Returns entries sorted with what still needs attention first, then newest first. */
export function buildFollowUpHistory({ followUps = [], recommendations = [], sessions = [], appointments = [], events = [], now = new Date() } = {}) {
  const appointmentsById = byId(appointments);
  const recommendationsById = byId(recommendations);
  const sessionsById = byId(sessions);
  const replacementOf = new Map();
  (appointments || []).forEach((a) => {
    if (a && a.rescheduled_from_id) replacementOf.set(key(a.rescheduled_from_id), key(a.id));
  });
  const sessionByAppointment = new Map();
  (sessions || []).forEach((s) => {
    if (s && s.appointment_id) sessionByAppointment.set(key(s.appointment_id), s);
  });
  const eventsByFollowUp = new Map();
  (events || []).forEach((e) => {
    if (!e || (e.entity_type && e.entity_type !== "follow_up")) return;
    const id = key(e.entity_id);
    if (!eventsByFollowUp.has(id)) eventsByFollowUp.set(id, []);
    eventsByFollowUp.get(id).push(e);
  });
  const appointmentsForRecommendation = new Map();
  (appointments || []).forEach((a) => {
    if (a && a.recommendation_id) {
      const id = key(a.recommendation_id);
      if (!appointmentsForRecommendation.has(id)) appointmentsForRecommendation.set(id, []);
      appointmentsForRecommendation.get(id).push(key(a.id));
    }
  });

  const claimed = new Set(); // appointment ids attached to an entry
  const chainOf = (id) => rescheduleChain(id, appointmentsById, replacementOf);
  const tailOf = (id) => {
    const chain = chainOf(id);
    return chain[chain.length - 1] || null;
  };

  function collect(ids) {
    const all = new Set();
    ids.filter(Boolean).forEach((id) => chainOf(id).forEach((c) => all.add(c)));
    return [...all];
  }

  /* Timeline order follows the real relationships, not appointment dates (a reschedule can move a session earlier):
     each reschedule chain runs from the original booking to its latest replacement (rescheduled_from_id), and
     separate chains (e.g. a missed appointment, then a new booking) follow the order they were booked in
     (created_at of the chain's original appointment; its start time only when created_at is missing). */
  function timelineFor(ids) {
    const wanted = new Set(ids.filter((id) => appointmentsById.has(id)));
    const chains = [];
    const placed = new Set();
    wanted.forEach((id) => {
      if (placed.has(id)) return;
      const chain = chainOf(id).filter((c) => wanted.has(c));
      chain.forEach((c) => placed.add(c));
      if (chain.length) chains.push(chain);
    });
    const booked = (chain) => {
      const root = appointmentsById.get(chain[0]);
      return time(root.created_at) ?? time(root.starts_at) ?? 0;
    };
    chains.sort((a, b) => booked(a) - booked(b) || (time(appointmentsById.get(a[0]).starts_at) ?? 0) - (time(appointmentsById.get(b[0]).starts_at) ?? 0));
    return chains.flatMap((chain, chainIndex) =>
      chain.map((id) => {
        const a = appointmentsById.get(id);
        const session = sessionByAppointment.get(id) || null;
        return {
          appointmentId: id,
          chainIndex,
          starts_at: a.starts_at,
          ends_at: a.ends_at,
          status: a.status,
          psychologist_id: a.psychologist_id,
          service_type: a.service_type || null,
          rescheduled_from_id: key(a.rescheduled_from_id),
          session_id: session ? key(session.id) : null,
          session_type: session ? session.session_type : null,
          session_status: session ? session.status : null,
        };
      })
    );
  }

  const entries = [];
  const recommendationsWithFollowUp = new Set();

  /* 1. Follow-up requirements (and Type B contact tasks). */
  (followUps || []).forEach((f) => {
    if (!f || !f.id) return;
    const rec = f.recommendation_id ? recommendationsById.get(key(f.recommendation_id)) || null : null;
    if (f.recommendation_id) recommendationsWithFollowUp.add(key(f.recommendation_id));
    const followUpEvents = eventsByFollowUp.get(key(f.id)) || [];
    const previousIds = followUpEvents.map((e) => key(e.details && e.details.previous_appointment_id)).filter(Boolean);
    const recIds = f.recommendation_id ? appointmentsForRecommendation.get(key(f.recommendation_id)) || [] : [];
    const ids = f.follow_up_type === "Type A" ? collect([key(f.appointment_id), ...previousIds, ...recIds]) : [];
    ids.forEach((id) => claimed.add(id));
    const timeline = timelineFor(ids);

    const currentId = f.appointment_id ? tailOf(key(f.appointment_id)) : null;
    const current = currentId ? appointmentsById.get(currentId) || null : null;
    const currentSession = current ? sessionByAppointment.get(currentId) || null : null;

    let state;
    if (f.follow_up_type === "Type B") {
      state = f.status === "Completed" ? "completed" : f.status === "No Follow-up Required" ? "not_required" : "contact_needed";
    } else if (f.status === "Completed") {
      state = "completed";
    } else if (f.status === "No Follow-up Required") {
      state = "not_required";
    } else if (current) {
      state = appointmentState(current, currentSession, now) || "open";
    } else if (HELD_STATUSES.includes(f.status)) {
      state = "held";
    } else {
      state = "open";
    }
    // The lifecycle sync flags an attended non-Follow-up session for review and keeps the requirement open.
    if (!CLOSED_FOLLOW_UP.includes(f.status) && followUpEvents.some((e) => e.action === REVIEW_ACTION && (!current || key(e.details && e.details.appointment_id) === currentId))) {
      state = "needs_review";
    }
    // Reopened after a missed / cancelled appointment: say so, it needs booking again.
    const last = timeline[timeline.length - 1] || null;
    const reopenedAfter = !current && !CLOSED_FOLLOW_UP.includes(f.status) && last && ["Missed", "Cancelled"].includes(last.status) ? last.status : null;

    // Only a recommendation ties a requirement to its originating session reliably. previous_session_id may be a
    // guess (create_follow_up fills it with the latest completed session), so it is only ever shown as probable,
    // and never for a Type B contact task.
    const originReliable = Boolean(rec && rec.session_id);
    const originSessionId = originReliable ? key(rec.session_id) : f.follow_up_type === "Type A" ? key(f.previous_session_id) : null;
    entries.push({
      key: `follow-up:${f.id}`,
      kind: "requirement",
      type: f.follow_up_type,
      followUp: f,
      recommendation: rec,
      state,
      reopenedAfter,
      needsScheduling: f.follow_up_type === "Type A" && !CLOSED_FOLLOW_UP.includes(f.status) && !current && !HELD_STATUSES.includes(f.status),
      date: current ? current.starts_at : f.proposed_starts_at || f.due_date || f.due_on || null,
      psychologist_id: current ? current.psychologist_id : f.psychologist_id || (rec && rec.psychologist_id) || null,
      originSessionId,
      originSession: originSessionId ? sessionsById.get(originSessionId) || null : null,
      originReliable,
      currentAppointmentId: currentId,
      currentSessionId: currentSession ? key(currentSession.id) : null,
      outcome: (rec && rec.outcome) || (currentSession && currentSession.outcome) || null,
      timeline,
    });
  });

  /* 2. Recommendations that no follow-up row points at. */
  (recommendations || []).forEach((rec) => {
    if (!rec || !rec.id || recommendationsWithFollowUp.has(key(rec.id))) return;
    const ids = collect([key(rec.appointment_id), ...(appointmentsForRecommendation.get(key(rec.id)) || [])]);
    ids.forEach((id) => claimed.add(id));
    const timeline = timelineFor(ids);
    const currentId = rec.appointment_id ? tailOf(key(rec.appointment_id)) : null;
    const current = currentId ? appointmentsById.get(currentId) || null : null;
    const currentSession = current ? sessionByAppointment.get(currentId) || null : null;

    let state;
    if (rec.status === "Completed") state = "completed";
    else if (rec.status === "Dismissed") state = "dismissed";
    else if (rec.status === "Open") state = "open";
    else state = (current && appointmentState(current, currentSession, now)) || "open";

    const last = timeline[timeline.length - 1] || null;
    entries.push({
      key: `recommendation:${rec.id}`,
      kind: "recommendation",
      type: "Type A",
      followUp: null,
      recommendation: rec,
      state,
      reopenedAfter: state === "open" && last && ["Missed", "Cancelled"].includes(last.status) ? last.status : null,
      // book_appointment only accepts an Open recommendation.
      needsScheduling: rec.status === "Open",
      date: current ? current.starts_at : rec.recommended_date || null,
      psychologist_id: current ? current.psychologist_id : rec.psychologist_id || null,
      originSessionId: key(rec.session_id),
      originSession: rec.session_id ? sessionsById.get(key(rec.session_id)) || null : null,
      originReliable: Boolean(rec.session_id),
      currentAppointmentId: currentId,
      currentSessionId: currentSession ? key(currentSession.id) : null,
      outcome: rec.outcome || (currentSession && currentSession.outcome) || null,
      timeline,
    });
  });

  /* 3. Follow-up sessions with no requirement or recommendation (kept as they are, never reclassified). */
  const seenChains = new Set();
  (sessions || []).forEach((s) => {
    if (!s || s.session_type !== "Follow-up" || !s.appointment_id) return;
    const apptId = key(s.appointment_id);
    if (claimed.has(apptId)) return;
    const chain = chainOf(apptId);
    const tail = chain[chain.length - 1];
    if (seenChains.has(tail)) return;
    seenChains.add(tail);
    // Only appointments whose session is a Follow-up session belong to this entry.
    const ids = chain.filter((id) => {
      const linked = sessionByAppointment.get(id);
      return !claimed.has(id) && linked && linked.session_type === "Follow-up";
    });
    const current = appointmentsById.get(tail) || appointmentsById.get(apptId) || null;
    const currentSession = current ? sessionByAppointment.get(key(current.id)) || null : s;
    entries.push({
      key: `session:${tail}`,
      kind: "session",
      type: "Type A",
      followUp: null,
      recommendation: null,
      state: (current && appointmentState(current, currentSession, now)) || (s.status === "Completed" ? "completed" : "open"),
      reopenedAfter: null,
      needsScheduling: false,
      date: current ? current.starts_at : s.starts_at,
      psychologist_id: current ? current.psychologist_id : s.psychologist_id,
      originSessionId: null,
      originSession: null,
      originReliable: false,
      currentAppointmentId: current ? key(current.id) : null,
      currentSessionId: currentSession ? key(currentSession.id) : null,
      outcome: (currentSession && currentSession.outcome) || null,
      timeline: timelineFor(ids.length ? ids : [apptId]),
    });
  });

  return entries.sort((a, b) => {
    const activeA = HISTORY_STATES[a.state] && HISTORY_STATES[a.state].active ? 0 : 1;
    const activeB = HISTORY_STATES[b.state] && HISTORY_STATES[b.state].active ? 0 : 1;
    if (activeA !== activeB) return activeA - activeB;
    return (time(b.date) ?? 0) - (time(a.date) ?? 0);
  });
}

// A slot is held for the client (Tentative / Pending Confirmation).
export function isHeldFollowUp(row) {
  return Boolean(row) && HELD_STATUSES.includes(row.status);
}

// An open next-session follow-up with no appointment yet: it can be booked (or its hold answered) through
// FollowUpBookingDialog. propose_follow_up_slot / confirm_follow_up_slot check the same rules again.
export function needsBooking(row) {
  return Boolean(row) && row.follow_up_type === "Type A" && !CLOSED_FOLLOW_UP.includes(row.status) && !row.appointment_id;
}

/* Counts per state, for the section header. */
export function summarizeHistory(entries) {
  const counts = {};
  (entries || []).forEach((entry) => {
    counts[entry.state] = (counts[entry.state] || 0) + 1;
  });
  return counts;
}

/* Scheduling from the client profile, without creating duplicates:
     - an open Type A requirement that is not booked or held      -> book that one (the hold -> confirm flow)
     - an Open recommendation with no requirement                 -> create the requirement for it, then book
     - a new requirement only when neither exists: no open Type A requirement in ANY state (not booked, held for
       the client, scheduled, awaiting attendance, missed, needs review) and no Open recommendation.
   Distinct requirements are never merged; this only decides whether another one may be added.
   blockedBy: the entry that stops a new requirement (shown to staff as the reason), or null. */
export function schedulingOptions(entries) {
  const list = entries || [];
  const bookable = list.filter((e) => e.kind === "requirement" && e.type === "Type A" && e.needsScheduling);
  const recommendations = list.filter((e) => e.kind === "recommendation" && e.needsScheduling);
  const openRequirements = list.filter((e) => e.kind === "requirement" && e.type === "Type A" && !CLOSED_FOLLOW_UP.includes(e.followUp && e.followUp.status));
  const blockedBy = openRequirements[0] || recommendations[0] || null;
  return {
    bookable,
    recommendations,
    openRequirements,
    blockedBy,
    canCreateNew: !blockedBy,
  };
}

// Why "Schedule new follow-up" is not offered, in plain words.
export function newFollowUpBlockedReason(options) {
  const entry = options && options.blockedBy;
  if (!entry) return "";
  if (entry.kind === "recommendation") return "This client has an open recommendation. Book it below instead of adding a new follow-up.";
  const label = (HISTORY_STATES[entry.state] || { label: entry.state }).label.toLowerCase();
  return `This client already has an open next-session follow-up (${label}). Book, answer or close that one before adding another.`;
}

/* Bug 6 (RLS): a psychologist only sees their own rows, so a follow-up record moved to another psychologist is
   hidden from them. Never claim a record does not exist when the viewer may simply not see it: only staff (who
   read every follow-up) get the definite wording. */
export function entryKindLabel(entry, viewer = {}) {
  const isStaff = Boolean(viewer && viewer.isStaff);
  if (!entry) return "";
  if (entry.kind === "requirement") return entry.type === "Type B" ? "Contact task" : "Follow-up requirement";
  if (entry.kind === "recommendation") {
    return isStaff ? "Recommendation (no follow-up record yet)" : "Recommendation · linked follow-up details aren't available in this view";
  }
  return isStaff ? "Follow-up session · no linked requirement" : "Follow-up session · linked follow-up details aren't available in this view";
}

/* Bug 5: the originating session, worded by how reliable the link is. formatDate: (value) => string. */
export function originLabel(entry, formatDate = (value) => String(value)) {
  if (!entry || !entry.originSessionId) return "";
  const session = entry.originSession;
  const what = session ? `the ${session.session_type ? `${session.session_type} ` : ""}session on ${formatDate(session.starts_at)}` : "an earlier session";
  return entry.originReliable ? `From ${what}` : `Probably from ${what} (not confirmed)`;
}

/* Milestone 2 part 1: an open next-session requirement already linked to a recommendation must be booked through
   that requirement (FollowUpBookingDialog), not by booking the recommendation directly beside it, which would leave
   the requirement unbooked next to a second appointment. After a miss the database reopens both the requirement and
   its recommendation, so this case is common. Returns { [recommendationId]: entry } (first open Type A requirement). */
export function openRequirementsByRecommendation(entries) {
  const map = {};
  (entries || []).forEach((entry) => {
    if (!entry || entry.kind !== "requirement" || entry.type !== "Type A" || !entry.followUp) return;
    if (CLOSED_FOLLOW_UP.includes(entry.followUp.status) || !entry.followUp.recommendation_id) return;
    const id = String(entry.followUp.recommendation_id);
    if (!map[id]) map[id] = entry;
  });
  return map;
}

/* What the recommendations list offers staff for an Open recommendation.
   lookup: { status: 'loading' | 'ready' | 'error', map } reported by the follow-up history.
     'checking'     history not loaded yet: wait (no direct booking that could duplicate a requirement)
     'requirement'  an open requirement exists: go to it (entry)
     'direct'       none exists, or the history could not be loaded (unchanged behaviour)
   This is the only place the duplicate is prevented. The database does NOT check for an existing open requirement:
   book_appointment only requires the recommendation to be Open, so a direct booking made anyway (history load error,
   another tab, a psychologist) is accepted and leaves the requirement unbooked beside the new appointment. */
export function recommendationBookingAction(recommendationId, lookup) {
  if (!lookup || lookup.status === "loading") return { action: "checking", entry: null };
  if (lookup.status !== "ready") return { action: "direct", entry: null };
  const entry = (lookup.map || {})[String(recommendationId)] || null;
  return entry ? { action: "requirement", entry } : { action: "direct", entry: null };
}

// DOM id of a history entry, so other sections can take staff straight to it.
export function historyAnchorId(entry) {
  return `follow-up-history-${String((entry && entry.key) || "").replace(/[^A-Za-z0-9_-]/g, "-")}`;
}

/* Bug 1: the history is derived from the follow-up sources (fetched) and the profile's own appointment and session
   lists (passed in), so a change to either is reflected without fetching the follow-up sources again. */
export function deriveFollowUpHistory(sources, appointments, sessions, now = new Date()) {
  if (!sources) return [];
  return buildFollowUpHistory({ ...sources, appointments: appointments || [], sessions: sessions || [], now });
}
