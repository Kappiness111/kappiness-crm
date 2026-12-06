import { createClient } from "../../utils/supabase/client";
import { createFollowUp, describeFollowUpError, listFollowUps, proposeFollowUpSlot } from "./followUpsApi";
import { listRecommendations } from "./sessionsApi";

export async function listSessionFollowUpFlags(sessionIds) {
  const ids = [...new Set(sessionIds.filter(Boolean))];
  if (!ids.length) return {};
  const supabase = createClient();
  const flags = {};
  for (let i = 0; i < ids.length; i += 150) {
    const { data, error } = await supabase
      .from("session_follow_up_decisions")
      .select("session_id, follow_up_required, follow_up_date")
      .in("session_id", ids.slice(i, i + 150));
    if (error) throw error;
    (data || []).forEach((row) => {
      flags[row.session_id] = { required: row.follow_up_required, date: row.follow_up_date };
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

export async function getSessionFollowUpDecision(sessionId) {
  const supabase = createClient();
  const { data, error } = await supabase.rpc("get_session_follow_up_decision", { p_session_id: sessionId });
  if (error) throw error;
  const decision = Array.isArray(data) ? data[0] || null : data;
  if (decision && !decision.follow_up_required && decision.no_follow_up_reason === undefined) {
    // The reason column (202612040006) is not part of get_session_follow_up_decision; read it directly.
    const reason = await supabase.from("session_follow_up_decisions").select("no_follow_up_reason").eq("session_id", sessionId).maybeSingle();
    if (!reason.error && reason.data) decision.no_follow_up_reason = reason.data.no_follow_up_reason;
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

// "YYYY-MM-DD" + "HH:MM" (24-hour) -> Date in the browser's (clinic) time zone, or null when not valid.
export function followUpStart(date, time) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "") || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time || "")) return null;
  const value = new Date(`${date}T${time}`);
  return Number.isNaN(value.getTime()) ? null : value;
}

/* The psychologist's after-session decision, as real records (Aswathy's review, items 1 and 11):
     follow-up required  1. record_session_follow_up_decision (the private decision row, as before)
                         2. create_follow_up: a "Next session" follow-up for the client, due on the chosen date,
                            linked to this session's open recommendation when there is one. An open, not yet
                            booked next-session follow-up of the client is reused instead of creating a second one.
                         3. propose_follow_up_slot: holds the chosen date and time as Tentative (service of the
                            session's appointment). The database checks working hours, leave, bookings and capacity.
     not required        record_session_follow_up_decision only. No follow-up record is created. (follow_ups
                         'No Follow-up Required' is set only by close_follow_up, which is staff-only.)
   Every step reports its own result, so a later failure never hides what was already saved.
   Resolves to { decision, followUp, steps: [{ ok, text }] }. Throws only when step 1 fails. */
export async function recordFollowUpDecision(context, values) {
  const steps = [];
  if (!values.followUpRequired && values.noFollowUpReason) {
    // One call records the decision and keeps the reason (no_follow_up_reason, 202612040006).
    const saved = await saveNoFurtherSession(context.id, values.noFollowUpReason);
    steps.push({ ok: true, text: "Recorded: no follow-up required, with the reason. No follow-up record was created." });
    return { decision: saved, followUp: null, steps };
  }
  const decision = await saveSessionFollowUpDecision(context.id, {
    followUpRequired: values.followUpRequired,
    purpose: values.followUpRequired ? values.purpose : "",
    date: values.followUpRequired ? values.date : "",
    details: values.followUpRequired ? values.details : "",
  });
  if (!values.followUpRequired) {
    steps.push({ ok: true, text: "Recorded: no follow-up required. No follow-up record was created." });
    return { decision, followUp: null, steps };
  }
  steps.push({ ok: true, text: "Follow-up decision saved." });

  let followUp = null;
  try {
    const open = await listFollowUps({ clientId: context.client_id, type: "Type A", openOnly: true });
    const booked = open.find((row) => row.appointment_id);
    if (booked) {
      steps.push({
        ok: false,
        text: "This client already has a booked next session, so no new follow-up was created. Open Follow-ups to review it.",
      });
      return { decision, followUp: booked, steps };
    }
    followUp = open[0] || null;
    if (followUp) {
      steps.push({ ok: true, text: "The client's open next-session follow-up was used (no duplicate created)." });
    } else {
      const recommendations = await listRecommendations({ clientId: context.client_id, statuses: ["Open"] }).catch(() => []);
      const linked = recommendations.find((rec) => rec.session_id === context.id) || null;
      followUp = await createFollowUp({
        clientId: context.client_id,
        type: "Type A",
        recommendationId: linked ? linked.id : null,
        dueOn: values.date,
        notes: values.purpose,
      });
      steps.push({ ok: true, text: "Follow-up created (Next session)." });
    }
  } catch (error) {
    steps.push({ ok: false, text: `The follow-up record was not created. ${describeFollowUpError(error, "Please try again.")}` });
    return { decision, followUp: null, steps };
  }

  const startsAt = followUpStart(values.date, values.time);
  if (!context.service_id) {
    steps.push({ ok: false, text: "The time was not held: this session's appointment has no service. The clinic team will choose a time in Follow-ups." });
    return { decision, followUp, steps };
  }
  try {
    followUp = await proposeFollowUpSlot(followUp.id, { startsAt, serviceId: context.service_id, status: "Tentative" });
    steps.push({ ok: true, text: `Time held as Tentative: ${values.date} at ${values.time}. The clinic team confirms it with the client.` });
  } catch (error) {
    steps.push({
      ok: false,
      text: `The follow-up exists, but ${values.date} at ${values.time} could not be held. ${describeFollowUpError(error, "Please try again.")} Choose another time, or the clinic team will pick one in Follow-ups.`,
    });
  }
  return { decision, followUp, steps };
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
