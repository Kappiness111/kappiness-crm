import { createClient } from "../../utils/supabase/client";
import { listAppointments } from "./appointmentsApi";
import { checkCustomTime, periodsFor, slotsForDay } from "./appointmentSlots";
import { dateKey } from "./calendar";
import { createFollowUp, describeFollowUpError, listFollowUps, listSlotStatus, proposeFollowUpSlot } from "./followUpsApi";
import { listAvailability } from "./psychologistsApi";
import { listBlocks, listServices } from "./schedulingApi";
import { listRecommendations } from "./sessionsApi";

const UNDEFINED_COLUMN = "42703";
const BASE_FLAG_COLUMNS = "session_id, follow_up_required, follow_up_date";

/* { [sessionId]: { required, date, reason } }. reason = the "No follow-up required" reason (column added by
   202612040006); until that migration is applied the flags are read without it (reason = null). */
export async function listSessionFollowUpFlags(sessionIds) {
  const ids = [...new Set(sessionIds.filter(Boolean))];
  if (!ids.length) return {};
  const supabase = createClient();
  const flags = {};
  let columns = `${BASE_FLAG_COLUMNS}, no_follow_up_reason`;
  for (let i = 0; i < ids.length; i += 150) {
    let { data, error } = await supabase.from("session_follow_up_decisions").select(columns).in("session_id", ids.slice(i, i + 150));
    if (error && error.code === UNDEFINED_COLUMN) {
      columns = BASE_FLAG_COLUMNS;
      ({ data, error } = await supabase.from("session_follow_up_decisions").select(columns).in("session_id", ids.slice(i, i + 150)));
    }
    if (error) throw error;
    (data || []).forEach((row) => {
      flags[row.session_id] = { required: row.follow_up_required, date: row.follow_up_date, reason: row.no_follow_up_reason || null };
    });
  }
  return flags;
}

export async function listAppointmentSessionNumbers(appointmentIds) {
  const ids = [...new Set(appointmentIds.filter(Boolean))];
  if (!ids.length) return {};
  const supabase = createClient();
  const numbers = {};
  for (let i = 0; i < ids.length; i += 150) {
    const { data, error } = await supabase
      .from("follow_ups")
      .select("appointment_id, session_number")
      .in("appointment_id", ids.slice(i, i + 150));
    if (error) throw error;
    (data || []).forEach((row) => {
      if (row.appointment_id && row.session_number) numbers[row.appointment_id] = row.session_number;
    });
  }
  return numbers;
}

// The saved decision (existing function) plus the "No follow-up required" reason when it is stored.
export async function getSessionFollowUpDecision(sessionId) {
  const supabase = createClient();
  const { data, error } = await supabase.rpc("get_session_follow_up_decision", { p_session_id: sessionId });
  if (error) throw error;
  const decision = Array.isArray(data) ? data[0] || null : data;
  if (decision && !decision.follow_up_required && decision.no_follow_up_reason === undefined) {
    // The reason column (202612040006) is not part of get_session_follow_up_decision; read it directly.
    const reason = await supabase.from("session_follow_up_decisions").select("no_follow_up_reason").eq("session_id", sessionId).maybeSingle();
    if (reason.error && reason.error.code !== UNDEFINED_COLUMN) throw reason.error;
    if (reason.data) decision.no_follow_up_reason = reason.data.no_follow_up_reason;
  }
  return decision;
}

// "No further session needed", with the reason (record_session_no_further_session, 202612040006).
export async function saveNoFurtherSession(sessionId, reason) {
  const supabase = createClient();
  const { data, error } = await supabase.rpc("record_session_no_further_session", { p_session_id: sessionId, p_reason: reason });
  if (error) throw error;
  return Array.isArray(data) ? data[0] : data;
}

export async function saveSessionFollowUpDecision(sessionId, values) {
  const supabase = createClient();
  const { data, error } = await supabase.rpc("record_session_follow_up_decision", {
    p_session_id: sessionId,
    p_follow_up_required: values.followUpRequired,
    p_follow_up_purpose: values.purpose || null,
    p_follow_up_date: values.date || null,
    p_follow_up_details: values.details || null,
  });
  if (error) throw error;
  return Array.isArray(data) ? data[0] : data;
}

// The session plus what a follow-up needs from it: client, psychologist and the appointment's service.
export async function getSessionContext(sessionId) {
  const supabase = createClient();
  const { data, error } = await supabase
    .from("sessions")
    .select("id, client_id, psychologist_id, appointment_id, status, session_type, starts_at, client:clients(full_name), appointment:appointments(service_id)")
    .eq("id", sessionId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return {
    ...data,
    client_name: (data.client && data.client.full_name) || "Client",
    service_id: (data.appointment && data.appointment.service_id) || null,
  };
}

/* Free follow-up time slots for the session's psychologist on one day, built with the same rules as the staff
   booking slot picker (slotsForDay in appointmentSlots.js): weekly availability, minus leave / blocked periods,
   minus active bookings, minus slots held for other follow-ups (Tentative / Pending Confirmation), using the length
   and buffer of the session's service. Past times are left out. When the psychologist's daily follow-up limit is
   already reached that day (follow_up_slot_status), no slot is offered.
   The database checks everything again when the slot is held (propose_follow_up_slot).
   date: "YYYY-MM-DD". Resolves to { slots: [{ start, end, ... }], capacityFull }. */
export async function listFreeFollowUpSlots(context, date) {
  const psychologistId = context.psychologist_id;
  const day = new Date(`${date}T00:00`);
  const next = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
  const [availability, blocks, appointments, holds, services, slotStatus] = await Promise.all([
    listAvailability(psychologistId),
    listBlocks({ psychologistId, from: day }),
    listAppointments({ psychologistId, from: day, to: next }),
    listFollowUps({ psychologistId, dateFrom: date, dateTo: date, openOnly: true }),
    listServices(),
    listSlotStatus({ psychologistId, dateFrom: date, dateTo: date }),
  ]);
  const service = services.find((item) => item.id === context.service_id) || null;
  // Holds count as busy time, exactly like a booking still waiting for the client's answer.
  const held = holds
    .filter((row) => ["Tentative", "Pending Confirmation"].includes(row.status) && row.proposed_starts_at)
    .map((row) => ({
      id: `hold-${row.id}`,
      psychologist_id: row.psychologist_id,
      status: "Scheduled",
      starts_at: row.proposed_starts_at,
      ends_at: row.proposed_ends_at,
      blocked_until: row.proposed_blocked_until,
    }));
  const capacity = slotStatus[0];
  const capacityFull = Boolean(capacity && capacity.max_follow_up_slots_per_day !== null && capacity.day_remaining_slots <= 0);
  const periods = periodsFor(availability, psychologistId);
  const busy = [...appointments, ...held];
  const options = {
    psychologistId,
    durationMinutes: service ? service.duration_minutes : undefined,
    bufferMinutes: service ? service.buffer_minutes : 0,
    blocks,
  };
  const slots = capacityFull ? [] : slotsForDay(periods, day, busy, options).filter((slot) => slot.free);
  // Custom time ("HH:MM"): any start inside working hours that clashes with nothing.
  const checkTime = (time) => checkCustomTime(periods, day, busy, time, { ...options, now: new Date() });
  return { slots, capacityFull, checkTime };
}

// Purpose stored with "Follow-up required" (the decision function requires one; the form does not ask for it).
export const NEXT_SESSION_PURPOSE = "Next session";

/* The psychologist's after-session follow-up decision, as real records:
     Follow-up required     1. record_session_follow_up_decision with the chosen date (the private decision row)
                            2. create_follow_up: a next-session follow-up for the client, due on that date, linked to
                               this session's open recommendation when there is one. An open, not yet booked
                               follow-up of the client is reused instead of creating a second one.
                            3. propose_follow_up_slot holds the required chosen time as Tentative.
     No follow-up required  record_session_no_further_session with the reason. No follow-up record is created.
   Every step reports its own result, so a later failure never hides what was already saved.
   values: { followUpRequired, date, slotStart (ISO, required when follow-up is required), details, noFollowUpReason }.
   Resolves to { decision, followUp, steps: [{ ok, text }], slotTaken }. slotTaken = the chosen slot was taken in the
   meantime (the caller refreshes the slots). Throws only when the decision itself is not saved. */
export async function recordFollowUpDecision(context, values) {
  const steps = [];
  if (!values.followUpRequired) {
    if (!values.noFollowUpReason) {
      const error = new Error("Choose why no further session is needed.");
      error.code = "P0001";
      throw error;
    }
    const decision = await saveNoFurtherSession(context.id, values.noFollowUpReason);
    steps.push({ ok: true, text: "Recorded: no follow-up required, with the reason. No follow-up record was created." });
    return { decision, followUp: null, steps };
  }

  const selectedTime = new Date(values.slotStart);
  if (!values.date || !values.slotStart || Number.isNaN(selectedTime.getTime()) || dateKey(selectedTime) !== values.date) {
    const error = new Error("Choose a valid follow-up date and time.");
    error.code = "P0001";
    throw error;
  }

  const decision = await saveSessionFollowUpDecision(context.id, {
    followUpRequired: true,
    purpose: NEXT_SESSION_PURPOSE,
    date: values.date,
    details: values.details,
  });
  steps.push({ ok: true, text: `Follow-up decision saved for ${values.date}.` });

  let followUp = null;
  try {
    const open = await listFollowUps({ clientId: context.client_id, type: "Type A", openOnly: true });
    const booked = open.find((row) => row.appointment_id);
    if (booked) {
      steps.push({ ok: false, text: "This client already has a session booked, so no new follow-up was created. You can review it in Follow-ups." });
      return { decision, followUp: booked, steps, slotTaken: false };
    }
    if (open[0]) {
      followUp = open[0];
      steps.push({ ok: true, text: "The client's open follow-up was kept (no duplicate created)." });
    } else {
      const recommendations = await listRecommendations({ clientId: context.client_id, statuses: ["Open"] });
      const linked = recommendations.find((rec) => rec.session_id === context.id) || null;
      followUp = await createFollowUp({
        clientId: context.client_id,
        type: "Type A",
        recommendationId: linked ? linked.id : null,
        dueOn: values.date,
        notes: values.details,
      });
      steps.push({ ok: true, text: "Follow-up created." });
    }
  } catch (error) {
    steps.push({ ok: false, text: `The follow-up was not created. ${describeFollowUpError(error, "Please try again.")}` });
    return { decision, followUp: null, steps, slotTaken: false };
  }

  try {
    followUp = await proposeFollowUpSlot(followUp.id, { startsAt: values.slotStart, serviceId: context.service_id, status: "Tentative" });
    steps.push({ ok: true, text: "The chosen time is held as Tentative. The clinic team will confirm it with the client." });
    return { decision, followUp, steps, slotTaken: false };
  } catch (error) {
    steps.push({
      ok: false,
      text: `The follow-up was saved without a time: ${describeFollowUpError(error, "the chosen time could not be held.")} The free times have been refreshed; you can choose another one and save again.`,
    });
    return { decision, followUp, steps, slotTaken: true };
  }
}

export async function setChecklistNotApplicable(appointmentId, stepId, reason) {
  const supabase = createClient();
  const { data, error } = await supabase.rpc("set_session_checklist_not_applicable", {
    p_appointment_id: appointmentId,
    p_step_id: stepId,
    p_reason: reason || null,
  });
  if (error) throw error;
  return Array.isArray(data) ? data[0] : data;
}

/* "Decision pending": the client will decide about another session later. Opens one Type B "Contact client"
   follow-up, so staff see it on the Follow-ups page and call the client. No decision is saved for the session yet:
   once the client decides, staff book the session or close the follow-up. */
export const DECISION_PENDING_PREFIX = "Decision pending";

export function isDecisionPending(followUp) {
  return Boolean(followUp && String(followUp.notes || "").startsWith(DECISION_PENDING_PREFIX));
}

export async function recordDecisionPending(context, note = "") {
  const text = `${DECISION_PENDING_PREFIX}: ${note.trim() || "the client will decide about the next session"}. Please call the client to ask.`;
  try {
    const followUp = await createFollowUp({ clientId: context.client_id, type: "Type B", notes: text });
    return { followUp, existing: false };
  } catch (error) {
    if (error && error.code === "23505") {
      const [open] = await listFollowUps({ clientId: context.client_id, type: "Type B", openOnly: true });
      return { followUp: open || null, existing: true };
    }
    throw error;
  }
}
