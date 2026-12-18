"use client";

import { useMemo, useState } from "react";
import Field, { fieldProps } from "./Field";
import Icon from "./Icon";
import ModalShell from "./ModalShell";
import MonthGrid from "./MonthGrid";
import SlotPicker from "./ui/SlotPicker";
import CustomTimePicker from "./ui/CustomTimePicker";
import ClientCombobox from "./ui/ClientCombobox";
import { NOTES_LIMIT, formatDateTime } from "../lib/leads";
import { checkCustomTime, dayHasFreeSlot, periodsFor, slotsForDay } from "../lib/appointmentSlots";
import { formatClock, isoWeekday, startOfDay, formatTimeOfDay } from "../lib/calendar";
import { clientIdLabel } from "../lib/clientsApi";

/* Book a new appointment or reschedule an existing one.
   - Booking needs an existing client, a psychologist, a service and a free slot.
   - Slots come from the psychologist's weekly periods (several per day, breaks respected), the service's
     duration and buffer, existing active bookings and blocked periods.
   - Rescheduling keeps the original record (it becomes Rescheduled) and books a new Scheduled appointment.
   - Converting a lead (Day 23) uses the same picker: on save, one database transaction confirms the lead, creates or
     links its client profile and books this first appointment and its session. Nothing is saved if any part fails.
   - Day 24: an enquiry linked to an existing client (linkedClient) is booked for that client. Otherwise, when other
     clients share the enquiry's phone number (phoneMatches; shared numbers are allowed), staff must choose
     explicitly: book for one of those clients (the enquiry is linked to it), or create a separate client profile.
   The database checks every rule again when saving.
   BookingModal shows the form in a dialog; BookingForm with `inline` puts the same form inside another panel
   (the lead drawer uses it so confirming a lead and booking happen in one place). */
export default function BookingModal(props) {
  return <BookingForm {...props} inline={false} />;
}

export function BookingForm({
  inline = false,
  mode = "book", // "book" | "reschedule" | "convert"
  clients = [], // clients this user may book for
  lockedClient = null, // booking for a known client: the client is fixed
  lead = null, // mode "convert": the lead being converted (not a client yet)
  linkedClient = null, // mode "convert": the existing client this enquiry is already linked to (Day 24)
  phoneMatches = [], // mode "convert": every client with the same phone number (Day 24), none pre-selected
  appointment = null, // the appointment being rescheduled
  recommendation = null, // booking from a follow-up recommendation
  preset = null, // { psychologistId, serviceId, day, slotStart } when opened from a schedule slot
  pickOnly = false, // Add Lead form: only choose the time; it is saved together with the new lead
  psychologists = [], // psychologists this user may schedule for
  services = [], // active services
  availability = [],
  blocks = [],
  appointments = [],
  now,
  onClose,
  onSubmit,
}) {
  const reschedule = mode === "reschedule" && appointment;
  const convert = mode === "convert" && lead;
  const today = startOfDay(now || new Date());

  const [clientId, setClientId] = useState(() => {
    if (lockedClient) return String(lockedClient.id);
    if (reschedule) return String(appointment.client_id);
    if (recommendation) return String(recommendation.client_id);
    return "";
  });
  const client = lockedClient || clients.find((item) => String(item.id) === clientId) || null;

  const [psychologistId, setPsychologistId] = useState(() => {
    const canUse = (id) => id && psychologists.some((item) => String(item.id) === String(id));
    if (reschedule && canUse(appointment.psychologist_id)) return String(appointment.psychologist_id);
    if (recommendation && canUse(recommendation.psychologist_id)) return String(recommendation.psychologist_id);
    if (preset && canUse(preset.psychologistId)) return String(preset.psychologistId);
    const primary = lockedClient
      ? lockedClient.primary_psychologist_id
      : convert
        ? (linkedClient && linkedClient.primary_psychologist_id) || lead.assigned_psychologist_id
        : null;
    if (canUse(primary)) return String(primary);
    return psychologists.length === 1 ? String(psychologists[0].id) : "";
  });
  const [serviceId, setServiceId] = useState(() => {
    if (reschedule && appointment.service_id) return String(appointment.service_id);
    if (preset && preset.serviceId && services.some((item) => String(item.id) === String(preset.serviceId))) return String(preset.serviceId);
    const interest = (client || (convert ? lead : null) || {}).service_interest;
    const match = interest && services.find((item) => item.name === interest);
    if (match) return String(match.id);
    return services.length === 1 ? String(services[0].id) : "";
  });
  const [anchor, setAnchor] = useState(() => {
    let base = today;
    if (reschedule) base = new Date(appointment.starts_at);
    else if (recommendation) base = new Date(`${recommendation.recommended_date}T00:00`);
    else if (preset && preset.day) base = preset.day;
    return new Date(base.getFullYear(), base.getMonth(), 1);
  });
  const [pickedDay, setDay] = useState(() => (preset && preset.day ? startOfDay(preset.day) : null));
  const [showNotes, setShowNotes] = useState(false);
  const [slotStart, setSlotStart] = useState(() => (preset && preset.slotStart ? new Date(preset.slotStart).toISOString() : null)); // ISO string
  const [customSlot, setCustomSlot] = useState(null); // a checked off-grid time (e.g. 3:45), see CustomTimePicker
  const [notes, setNotes] = useState(reschedule ? appointment.notes || "" : "");
  const [reason, setReason] = useState(() => (preset && preset.reason) || "");
  // Day 24: "" = not chosen yet, a client id = book for that existing client, "new" = separate client profile.
  const [clientChoice, setClientChoice] = useState(() => (linkedClient ? String(linkedClient.id) : phoneMatches.length ? "" : "new"));
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  // Rescheduling keeps the original length and buffer; booking uses the chosen service.
  const service = services.find((item) => String(item.id) === serviceId) || null;
  const durationMinutes = reschedule
    ? Math.round((new Date(appointment.ends_at) - new Date(appointment.starts_at)) / 60000)
    : service
      ? service.duration_minutes
      : 0;
  const bufferMinutes = reschedule ? appointment.buffer_minutes || 0 : service ? service.buffer_minutes : 0;

  const periods = useMemo(() => (psychologistId ? periodsFor(availability, psychologistId) : []), [availability, psychologistId]);
  const slotOptions = {
    psychologistId,
    ignoreId: reschedule ? appointment.id : null,
    now: now || new Date(),
    durationMinutes,
    bufferMinutes,
    blocks,
  };
  const ready = Boolean(psychologistId && durationMinutes);
  // In the lead drawer the first date with a free time is opened for you, so the times show straight away.
  let autoDay = null;
  if (inline && ready && !pickedDay) {
    for (let i = 0; i < 62 && !autoDay; i += 1) {
      const candidate = new Date(today.getFullYear(), today.getMonth(), today.getDate() + i);
      if (dayHasFreeSlot(periods, candidate, appointments, slotOptions)) autoDay = candidate;
    }
  }
  const day = pickedDay || autoDay;
  const slots = day && ready ? slotsForDay(periods, day, appointments, slotOptions) : [];
  const findSlot = (iso) =>
    slots.find((slot) => slot.start.toISOString() === iso) || (customSlot && customSlot.start.toISOString() === iso ? customSlot : null);

  function pickSlot(iso) {
    setSlotStart(iso);
    setCustomSlot(null);
  }

  const errors = {};
  if (!clientId && !convert) errors.client = "Choose a client.";
  if (convert && !clientChoice) errors.clientChoice = "Choose the existing client this enquiry is for, or create a separate client profile.";
  if (!psychologistId) errors.psychologist = "Choose a psychologist.";
  if (!reschedule && !serviceId) errors.service = "Choose a service.";
  if (!slotStart) errors.slot = "Pick a date and a time slot.";
  if (notes.length > NOTES_LIMIT) errors.notes = `Keep notes under ${NOTES_LIMIT} characters.`;
  const visible = (field) => (submitted ? errors[field] : undefined);

  // A date can be opened when it is today or later and the psychologist works that weekday, even if every time is
  // taken or has passed: the slot list then says why, instead of the date silently being greyed out.
  function getMeta(date) {
    const before = date.getTime() < today.getTime();
    const works = periods.some((period) => Number(period.day_of_week) === isoWeekday(date));
    const free = !before && ready ? dayHasFreeSlot(periods, date, appointments, slotOptions) : false;
    return { available: free, disabled: before || !ready || !works };
  }

  // Why the chosen day has no bookable time (only used when none is free).
  function noSlotReason() {
    if (slots.length === 0) {
      return `The working hours on this day are too short for a ${durationMinutes}-minute session.`;
    }
    if (slots.every((slot) => slot.past)) return "All of today's times have passed. Please choose another date.";
    if (slots.every((slot) => slot.blocked || slot.past)) return "The psychologist is unavailable (blocked) for the rest of this day.";
    if (slots.every((slot) => slot.taken || slot.past || slot.blocked)) return "Every time on this day is already booked.";
    return "";
  }

  function resetSlot() {
    setDay(null);
    pickSlot(null);
  }

  async function submit(event) {
    event.preventDefault();
    if (saving) return;
    setSubmitted(true);
    if (Object.keys(errors).length > 0) return;

    const chosen = findSlot(slotStart);
    if (!chosen || !chosen.free) {
      setError("That slot is no longer available. Please pick another one.");
      return;
    }

    setSaving(true);
    setError("");
    const result = await onSubmit({
      client_id: convert ? null : clientId,
      lead_id: convert ? lead.id : client ? client.lead_id : null,
      expected_status: convert ? lead.status : null,
      existing_client_id: convert && clientChoice && clientChoice !== "new" ? clientChoice : null,
      psychologist_id: psychologistId,
      service_id: serviceId || null,
      starts_at: chosen.start.toISOString(),
      notes: notes.trim(),
      reason: reason.trim(),
      recommendation_id: recommendation ? recommendation.id : null,
    });
    setSaving(false);

    if (!result || !result.ok) {
      setError((result && result.message) || "Could not save the appointment. Please try again.");
      return;
    }
    onClose();
  }

  // Review of what will be saved, shown once a time is picked.
  const chosenSlot = slotStart ? findSlot(slotStart) : null;
  const psychologistName = (psychologists.find((item) => String(item.id) === psychologistId) || {}).name || "";
  const clientName = convert ? lead.full_name : client ? client.full_name : appointment ? appointment.client_name : "";
  const existingClient = convert
    ? linkedClient || phoneMatches.find((item) => String(item.id) === clientChoice) || null
    : null;
  const existingInactive = Boolean(existingClient && existingClient.is_active === false);
  const when = (start, end) =>
    `${start.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}, ${formatClock(start)} – ${formatClock(end)}`;

  const title = pickOnly
    ? "Choose the appointment"
    : reschedule
    ? "Reschedule appointment"
    : convert
      ? "Confirm lead and book appointment"
      : recommendation
        ? "Book recommended follow-up"
        : "Book appointment";
  const subtitle = pickOnly
    ? "Booked when you save the lead."
    : reschedule
    ? "The original appointment is kept as Rescheduled and a new one is booked."
    : convert
      ? existingClient
        ? "Confirms this enquiry, links it to the existing client and books the session for them in one step. If any part fails, nothing is saved."
        : "Confirms this lead, creates its client profile and books the first session in one step. If any part fails, nothing is saved."
      : "Choose a client, a psychologist, a service and a free time. New bookings wait for the client's confirmation.";

  const noticesBlock = (
        <>
          {reschedule && (
            <p className="subtle-text">
              Currently booked for <strong>{formatDateTime(appointment.starts_at)}</strong>
              {appointment.service_type ? ` (${appointment.service_type}, ${durationMinutes} min)` : ""}. Pick a new date and slot.
            </p>
          )}
          {convert && linkedClient && (
            <div className={`notice ${existingInactive ? "warn" : ""}`} role="status">
              <Icon name="info" />
              <div className="match-card">
                <strong>
                  Linked to existing client: {linkedClient.full_name} ({clientIdLabel(linkedClient.id)})
                </strong>
                <span>
                  {existingInactive
                    ? "This client is inactive. Reactivate the client profile before booking."
                    : "The appointment is booked for this client. No new client profile is created, the client's referral source stays as it is, and the enquiry keeps its own source and history. To book a separate profile instead, unlink the enquiry in the lead drawer first."}
                </span>
              </div>
            </div>
          )}
          {convert && !linkedClient && phoneMatches.length > 0 && clientChoice === "new" && (
            // "Someone else" chosen: the list is hidden and only the choice is shown, with a way to change it.
            <p className="al-choice-made" role="status">
              <Icon name="checkCircle" /> Someone else: a separate client profile will be created.{" "}
              <button type="button" className="link-btn" onClick={() => setClientChoice("")}>
                Change
              </button>
            </p>
          )}
          {convert && !linkedClient && phoneMatches.length > 0 && clientChoice !== "new" && (
            <fieldset className={`notice warn`} style={{ display: "block" }} aria-describedby={visible("clientChoice") ? "booking-choice-error" : undefined}>
              <legend className="field-label" style={{ padding: 0 }}>
                {phoneMatches.length === 1 ? "1 existing client has" : `${phoneMatches.length} existing clients have`} this phone number. Who is this
                enquiry for? <span className="required">*</span>
              </legend>
              <div className="match-card" role="radiogroup">
                {phoneMatches.map((item) => (
                  <label key={item.id} style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                    <input
                      type="radio"
                      name="booking-client-choice"
                      value={item.id}
                      checked={clientChoice === String(item.id)}
                      disabled={item.is_active === false}
                      onChange={() => setClientChoice(String(item.id))}
                    />
                    <span>
                      <strong>{item.full_name}</strong> <span className="client-id">{clientIdLabel(item.id)}</span>
                      <small className="muted block">
                        {item.is_active === false ? "Inactive: reactivate the profile to book for them" : "Active"}
                        {item.referral_source ? ` · Referral source: ${item.referral_source}` : ""}
                        {" · "}book for this existing client and link the enquiry to them
                      </small>
                    </span>
                  </label>
                ))}
                <label style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                  <input type="radio" name="booking-client-choice" value="new" checked={clientChoice === "new"} onChange={() => setClientChoice("new")} />
                  <span>
                    <strong>Someone else: create a separate client profile</strong>
                    <small className="muted block">For example a family member who shares this phone number.</small>
                  </span>
                </label>
              </div>
              {visible("clientChoice") && (
                <p className="field-error" id="booking-choice-error" role="alert">
                  {visible("clientChoice")}
                </p>
              )}
            </fieldset>
          )}
          {recommendation && (
            <div className="notice" role="status">
              <Icon name="info" />
              <div>
                <strong>
                  Recommended for {new Date(`${recommendation.recommended_date}T00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}
                  {recommendation.recommended_time ? ` at ${formatTimeOfDay(recommendation.recommended_time)}` : ""}
                </strong>
                {recommendation.recommendation}
              </div>
            </div>
          )}
        </>
  );

  const fixedClient = convert || lockedClient || reschedule || recommendation;
  const fieldsBlock = (
          <div className="field-grid">
            {inline && fixedClient ? null : (
            <Field id="booking-client" label={convert ? "Lead" : "Client"} required error={visible("client")}>
              {convert ? (
                <input id="booking-client" value={`${lead.full_name}${lead.lead_code ? ` · ${lead.lead_code}` : ""}`} readOnly />
              ) : lockedClient || reschedule || recommendation ? (
                <input id="booking-client" value={client ? client.full_name : appointment ? appointment.client_name : ""} readOnly />
              ) : (
                <ClientCombobox
                  id="booking-client"
                  clients={clients}
                  value={clientId}
                  onChange={setClientId}
                  invalid={Boolean(visible("client"))}
                  describedBy={visible("client") ? "booking-client-error" : undefined}
                />
              )}
            </Field>
            )}

            <Field id="booking-psychologist" label="Psychologist" required error={visible("psychologist")}>
              <select
                {...fieldProps("booking-psychologist", visible("psychologist"))}
                value={psychologistId}
                disabled={psychologists.length <= 1}
                onChange={(event) => {
                  setPsychologistId(event.target.value);
                  resetSlot();
                }}
              >
                <option value="">{psychologists.length ? "Select a psychologist" : "No psychologists available"}</option>
                {psychologists.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </Field>

            {!reschedule && (
              <Field id="booking-service" label="Service" required error={visible("service")}>
                <select
                  {...fieldProps("booking-service", visible("service"))}
                  value={serviceId}
                  onChange={(event) => {
                    setServiceId(event.target.value);
                    pickSlot(null); // keep the chosen date; times depend on the service length
                  }}
                >
                  <option value="">{services.length ? "Select a service" : "No active services configured"}</option>
                  {services.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name} · {item.duration_minutes} min
                    </option>
                  ))}
                </select>
              </Field>
            )}
          </div>
  );

  const availabilityNote = psychologistId && periods.length === 0 && (
            <p className="subtle-text" role="status">
              This psychologist has no active weekly availability yet, so there are no slots to offer.
            </p>
  );

  const calendarBlock = (
            <MonthGrid
              anchor={anchor}
              onAnchorChange={setAnchor}
              selected={day}
              today={today}
              getMeta={getMeta}
              onSelect={(date) => {
                setDay(date);
                pickSlot(null);
              }}
            />
  );

  const slotBlock = (
            <div className="slot-panel">
              <h4>{day ? day.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" }) : "Available slots"}</h4>

              {!ready && <p className="subtle-text">Choose a psychologist{reschedule ? "" : " and a service"} to see available dates.</p>}
              {ready && !day && <p className="subtle-text">Pick a highlighted date to see its time slots.</p>}
              {day && !slots.some((slot) => slot.free) && !customSlot && (
                <p className="subtle-text" role="status">
                  {noSlotReason()}
                </p>
              )}

              <SlotPicker slots={slots} value={slotStart} onChange={pickSlot} />
              {day && ready && (
                <CustomTimePicker
                  key={`${psychologistId}|${serviceId}|${day.toDateString()}`}
                  id="booking-custom-time"
                  selected={customSlot}
                  check={(time) => checkCustomTime(periods, day, appointments, time, slotOptions)}
                  onPick={(slot) => {
                    setCustomSlot(slot);
                    setSlotStart(slot ? slot.start.toISOString() : null);
                  }}
                  disabled={saving}
                />
              )}

              {visible("slot") && (
                <p className="field-error" role="alert">
                  {visible("slot")}
                </p>
              )}
            </div>
  );

  const extraBlock = reschedule ? (
            <Field id="booking-reason" label="Reason (optional)">
              <input id="booking-reason" value={reason} maxLength={200} onChange={(event) => setReason(event.target.value)} />
            </Field>
          ) : (
            <Field
              id="booking-notes"
              label="Notes (optional)"
              error={visible("notes")}
              hint={
                <>
                  Practical details only.
                  <span className="char-count">
                    {notes.length}/{NOTES_LIMIT}
                  </span>
                </>
              }
            >
              <textarea {...fieldProps("booking-notes", visible("notes"), "notes")} rows={inline ? 1 : 2} value={notes} onChange={(event) => setNotes(event.target.value)} />
            </Field>
  );

  const reviewBlock = chosenSlot && (
            <div className="booking-review" role="status" aria-live="polite">
              <strong>{reschedule ? "Please check the new time" : "Please check before booking"}</strong>
              <dl>
                <dt>{convert ? "Lead" : "Client"}</dt>
                <dd>{clientName || "—"}</dd>
                {convert ? (
                  <>
                    <dt>Lead status</dt>
                    <dd>
                      {lead.status} → <strong>Confirmed</strong>
                    </dd>
                    <dt>Client profile</dt>
                    <dd>
                      {existingClient ? (
                        <>
                          Existing client <strong>{existingClient.full_name}</strong> ({clientIdLabel(existingClient.id)}); this enquiry is linked to it
                        </>
                      ) : (
                        "Created from the lead's details (the lead and its history are kept)"
                      )}
                    </dd>
                    {lead.next_follow_up_at ? (
                      <>
                        <dt>Follow-up call</dt>
                        <dd>
                          <s>{formatDateTime(lead.next_follow_up_at)}</s> <span className="muted">(cleared; kept in the lead history)</span>
                        </dd>
                      </>
                    ) : null}
                  </>
                ) : null}
                <dt>Psychologist</dt>
                <dd>
                  {psychologistName || "—"}
                  {convert && lead.assigned_psychologist_id && String(lead.assigned_psychologist_id) !== psychologistId ? (
                    <span className="muted"> (replaces the psychologist currently assigned to this lead)</span>
                  ) : null}
                </dd>
                {!reschedule && service ? (
                  <>
                    <dt>Service</dt>
                    <dd>
                      {service.name} ({service.duration_minutes} min)
                    </dd>
                  </>
                ) : null}
                {reschedule ? (
                  <>
                    <dt>Current time</dt>
                    <dd>
                      <s>{when(new Date(appointment.starts_at), new Date(appointment.ends_at))}</s> <span className="muted">(will be freed)</span>
                    </dd>
                  </>
                ) : null}
                <dt>{reschedule ? "New time" : "Time"}</dt>
                <dd>
                  <strong>{when(chosenSlot.start, chosenSlot.end)}</strong>
                </dd>
              </dl>
              <small className="muted">
                {reschedule
                  ? "The original appointment is kept in the history as Rescheduled."
                  : convert
                    ? "The lead, client profile and appointment are saved together or not at all. The appointment starts as awaiting client confirmation."
                    : "The appointment starts as awaiting client confirmation."}{" "}
                The time is checked again when you save.
              </small>
            </div>
  );

  const dayLabel = day ? day.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }) : "";
  const stepHead = (number, label, done, extra = null) => (
    <header className={`bk-step-head ${done ? "is-done" : ""}`}>
      <span className="bk-num" aria-hidden="true">
        {done ? <Icon name="check" /> : number}
      </span>
      <span className="bk-step-title">{label}</span>
      {extra}
    </header>
  );

  // Lead drawer layout: three numbered steps side by side, then one bar with the summary and the button.
  const inlineBody = (
    <>
      {noticesBlock}
      <div className="bk-steps">
        <section className="bk-step" aria-label="Step 1: psychologist and service">
          {stepHead(1, reschedule ? "Psychologist" : "Psychologist & service", Boolean(psychologistId && (reschedule || serviceId)))}
          {fieldsBlock}
          {availabilityNote}
          {reschedule || showNotes || notes ? (
            extraBlock
          ) : (
            <button type="button" className="bk-add-note" onClick={() => setShowNotes(true)}>
              <Icon name="plus" /> Add a note
            </button>
          )}
        </section>
        <section className="bk-step" aria-label="Step 2: date">
          {stepHead(2, "Date", Boolean(day), day ? <span className="bk-step-value">{dayLabel}</span> : null)}
          {calendarBlock}
        </section>
        <section className="bk-step bk-step-times" aria-label="Step 3: time">
          {stepHead(3, "Time", Boolean(chosenSlot), chosenSlot ? <span className="bk-step-value">{formatClock(chosenSlot.start)}</span> : null)}
          {slotBlock}
        </section>
      </div>
    </>
  );

  const inlineBar = (
    <div className="bk-bar">
      <div className="bk-bar-summary" role="status" aria-live="polite">
        {chosenSlot ? (
          <>
            <strong>
              {when(chosenSlot.start, chosenSlot.end)}
            </strong>
            <span>
              {psychologistName}
              {service ? ` · ${service.name}` : ""}
              {convert ? ` · ${lead.status} → Confirmed` : ""}
              {convert ? (existingClient ? ` · linked to ${existingClient.full_name}` : " · new client profile") : ""}
            </span>
          </>
        ) : (
          <span className="muted">{ready ? "Pick a time to continue." : `Choose a psychologist${reschedule ? "" : " and a service"} first.`}</span>
        )}
        {error && (
          <span className="field-error" role="alert">
            {error}
          </span>
        )}
      </div>
      <button type="button" className="secondary-button" onClick={onClose} disabled={saving}>
        Cancel
      </button>
      <button type="submit" className="primary-button" disabled={saving || existingInactive || !chosenSlot}>
        {saving ? "Saving…" : reschedule ? "Save changes" : convert ? "Confirm and book" : "Book appointment"}
      </button>
    </div>
  );

  if (inline) {
    return (
      <form noValidate onSubmit={submit} className="booking-inline" aria-labelledby="booking-title">
        <div className="booking-inline-head">
          <h4 id="booking-title">{convert ? `Confirm ${lead.full_name} and book the first session` : reschedule ? "Edit appointment" : title}</h4>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close booking" disabled={saving}>
            <Icon name="close" />
          </button>
        </div>
        {inlineBody}
        {inlineBar}
      </form>
    );
  }

  const form = (
      <form noValidate onSubmit={submit}>
        <div className="modal-body">
          {noticesBlock}
          {fieldsBlock}
          {availabilityNote}
          <div className="booking-picker">
            {calendarBlock}
            {slotBlock}
          </div>
          {extraBlock}

          {reviewBlock}

          {error && (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}
        </div>

        <div className="modal-foot">
          <button type="button" className="secondary-button" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button type="submit" className="primary-button" disabled={saving || existingInactive}>
            {saving ? "Saving…" : pickOnly ? "Use this time" : reschedule ? "Reschedule" : convert ? "Confirm and book" : "Book appointment"}
          </button>
        </div>
      </form>
  );

  return (
    <ModalShell labelledBy="booking-title" onRequestClose={saving ? () => {} : onClose} size="lg">
      <header className="modal-head">
        <div>
          <h2 id="booking-title">{title}</h2>
          <p>{subtitle}</p>
        </div>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Close" disabled={saving}>
          <Icon name="close" />
        </button>
      </header>
      {form}
    </ModalShell>
  );
}
