"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { fieldProps } from "./Field";
import Icon from "./Icon";
import ModalShell from "./ModalShell";
import BookingModal from "./BookingModal";
import PsychologistPicker from "./PsychologistPicker";
import { normalizePhone, phoneInputError } from "../lib/phone";
import { FilterChips } from "./ui/Controls";
import { clientIdLabel } from "../lib/clientsApi";
import { INITIAL_STATUSES, clientsWithPhone, confirmedLeadErrors, matchKey } from "../lib/newLead";
import {
  CONFIRMED_STATUS,
  DEFAULT_STATUS,
  LOST_DETAIL_LIMIT,
  LOST_REASONS,
  LOST_REASON_OTHER,
  NOTES_LIMIT,
  CONTACT_METHODS,
  NEXT_FOLLOW_UP_REQUIRED,
  PREVIOUS_CLIENT_STATUS,
  followUpNumberError,
  isReasonRequired,
  needsNextFollowUp,
  reasonLabel,
  SERVICES,
  SOURCES,
  formatDate,
  nextLeadCode,
  parseDate,
  quickFollowUpValue,
  toInputValue,
  validateLostReason,
} from "../lib/leads";

function Box({ id, label, required = false, error, hint, className = "", children }) {
  return (
    <div className={`fwrap ${className}`}>
      <div className="fbox">
        <label htmlFor={id}>
          {label}
          {required && <span className="required"> *</span>}
        </label>
        {children}
      </div>
      {error ? (
        <p className="field-error" id={`${id}-error`} role="alert">
          {error}
        </p>
      ) : hint ? (
        <p className="field-hint" id={`${id}-hint`}>
          {hint}
        </p>
      ) : null}
    </div>
  );
}

// Assigned staff starts as the signed-in account's name.
function makeInitialValues(staffName = "") {
  return {
    full_name: "",
    phone: "",
    source: "",
    contact_method: "",
    service_interest: "Individual counselling",
    notes: "",
    assigned_staff: staffName,
    next_follow_up_at: "",
    status: DEFAULT_STATUS,
    // Optional for other statuses; required when the lead starts as Confirmed.
    assigned_psychologist_id: "",
    separate_client_key: "",
    lost_reason: "",
    lost_detail: "",
    follow_up_number: "",
  };
}

const FIELD_ORDER = [
  "full_name",
  "phone",
  "separate_client",
  "source",
  "contact_method",
  "assigned_psychologist_id",
  "lost_reason",
  "lost_detail",
  "follow_up_number",
  "notes",
  "next_follow_up_at",
];

// Clients with this number: what the database last found for it (phoneMatches), otherwise the ones already loaded.
function matchingClients(phone, clients, phoneMatches) {
  const wanted = normalizePhone(phone);
  return wanted && phoneMatches?.normalized === wanted ? phoneMatches.clients : clientsWithPhone(phone, clients);
}

function validate(values, leads, matches, psychologists, appointment = null) {
  const errors = confirmedLeadErrors(values, { psychologists, matches });
  // With a booked time the client is chosen in the booking calendar, as in the lead drawer.
  if (appointment) delete errors.separate_client;
  if (isReasonRequired(values.status)) {
    const reasonErrors = validateLostReason(values.lost_reason, values.lost_detail, values.status);
    if (reasonErrors.choice) errors.lost_reason = reasonErrors.choice;
    if (reasonErrors.detail) errors.lost_detail = reasonErrors.detail;
  }
  const name = values.full_name.trim();
  const phoneError = phoneInputError(values.phone);

  if (!SOURCES.includes(values.source)) errors.source = "Choose a lead source.";
  if (values.source && !CONTACT_METHODS.includes(values.contact_method)) {
    errors.contact_method = "Choose a contact method.";
  }

  if (!name) errors.full_name = "Enter the lead's full name.";
  else if (name.length < 2) errors.full_name = "That name looks too short.";

  // Day 25: validated with the same rules as normalizePhone (and the database), so "0091 98765 43210" or
  // "+971 50 123 4567 ext 12" are accepted while numbers it cannot read are still refused.
  if (phoneError) {
    errors.phone = phoneError;
  } else {
    // Day 24: compare normalised numbers (formatting and +91 do not matter; another country code is another number).
    // Only a still-open enquiry blocks a new one. A returning client or an earlier closed enquiry may enquire again:
    // that is shown as a notice. A New Lead can be linked to the existing client from the lead drawer until it is
    // Confirmed; a lead saved as Confirmed gets its own client at once and can't be linked.
    const duplicate = openLeadWithPhone(values.phone, leads);
    if (duplicate) errors.phone = `Already saved for ${duplicate.full_name} (${duplicate.lead_code}), which is still open. Update that lead instead.`;
  }

  // The notice with this checkbox is hidden while the number has an error, so it can't be answered yet.
  if (errors.phone) delete errors.separate_client;

  if (values.notes.length > NOTES_LIMIT) {
    errors.notes = `Keep notes under ${NOTES_LIMIT} characters.`;
  }

  const numberError = followUpNumberError(values.status, values.follow_up_number);
  if (numberError) errors.follow_up_number = numberError;

  if (!values.next_follow_up_at && needsNextFollowUp(values.status)) {
    errors.next_follow_up_at = NEXT_FOLLOW_UP_REQUIRED;
  } else if (values.next_follow_up_at) {
    const date = parseDate(values.next_follow_up_at);
    if (!date) errors.next_follow_up_at = "Enter a valid date and time.";
    else if (date.getTime() < Date.now() - 60000) errors.next_follow_up_at = "Pick a time in the future.";
  }

  return errors;
}

const CLOSED_OR_CONVERTED = ["Confirmed", "Not Interested", "Lost Lead"];

function openLeadWithPhone(phone, leads) {
  const wanted = normalizePhone(phone);
  return wanted ? leads.find((lead) => !CLOSED_OR_CONVERTED.includes(lead.status) && normalizePhone(lead.phone) === wanted) : null;
}

// Existing clients and earlier (closed or converted) enquiries with the same number: shown, never blocking.
function phoneNotice(phone, leads, matching) {
  const wanted = normalizePhone(phone);
  if (!wanted) return null;
  const earlier = leads.filter((lead) => CLOSED_OR_CONVERTED.includes(lead.status) && normalizePhone(lead.phone) === wanted);
  if (matching.length === 0 && earlier.length === 0) return null;
  return { clients: matching, earlier };
}

export default function AddLeadModal({
  leads,
  clients = [],
  staffOptions = [],
  currentStaffName = "",
  onClose,
  onCreate,
  saveState = { stage: "form" },
  phoneMatches = null,
  onCheckSave,
  onDiscardSave,
  onStartNew,
  onOpenSaved,
  canConfirm = false,
  psychologists = [],
  availability = [],
  psychologistsState = "ready",
  onRetryPsychologists,
  booking = null, // { psychologists, services, availability, blocks, appointments, now } when this user may confirm and book
}) {
  const initialValues = useMemo(() => makeInitialValues(currentStaffName), [currentStaffName]);
  const [values, setValues] = useState(initialValues);
  const [touched, setTouched] = useState({});
  const [submitted, setSubmitted] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [showMore, setShowMore] = useState(false);
  // The first appointment, chosen in the calendar over this form. Booked (lead Confirmed) when the lead is saved.
  const [appointment, setAppointment] = useState(null);
  const [picking, setPicking] = useState(false);
  const nameRef = useRef(null);
  const panelRef = useRef(null);

  // If the account name arrives after the form opened, fill it in (only while the field is still empty).
  useEffect(() => {
    if (!currentStaffName) return;
    // Intentional one-way sync from a prop that can arrive after mount; it only fills an empty field.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setValues((current) => (current.assigned_staff ? current : { ...current, assigned_staff: currentStaffName }));
  }, [currentStaffName]);

  const matches = useMemo(
    () => matchingClients(values.phone, clients, phoneMatches),
    [values.phone, clients, phoneMatches]
  );
  const errors = useMemo(
    () => validate(values, leads, matches, psychologists, appointment),
    [values, leads, matches, psychologists, appointment]
  );
  const startsConfirmed = values.status === CONFIRMED_STATUS;
  const existingNotice = useMemo(
    () => (errors.phone ? null : phoneNotice(values.phone, leads, matches)),
    [errors.phone, values.phone, leads, matches]
  );
  const separateChosen = Boolean(existingNotice) && values.separate_client_key === matchKey(existingNotice.clients);
  const errorCount = Object.keys(errors).length;
  const isDirty = JSON.stringify(values) !== JSON.stringify(initialValues);
  // An earlier save must be dealt with before anything can be saved from this form (app/lib/leadSaver.js).
  const blocked = saveState.stage === "saved" || saveState.stage === "unconfirmed";
  const isChecking = saveState.stage === "checking";

  // The panel replaces the form: move focus to it, so it is announced and focus stays in the dialog.
  useEffect(() => {
    if (blocked) panelRef.current?.focus();
  }, [blocked, saveState.stage]);

  const setField = (field, value) => setValues((current) => ({ ...current, [field]: value }));
  const onChange = (field) => (event) => setField(field, event.target.value);
  const onSourceChange = (event) => {
    const source = event.target.value;
    setValues((current) => ({ ...current, source, contact_method: "" }));
  };
  // A booked time makes the lead Confirmed; moving to another status drops the time.
  function onStatusChange(event) {
    const status = event.target.value;
    setValues((current) => ({ ...current, status }));
    if (status !== CONFIRMED_STATUS && appointment) setAppointment(null);
  }
  function pickAppointment(picked) {
    setAppointment(picked);
    setValues((current) => ({
      ...current,
      status: CONFIRMED_STATUS,
      assigned_psychologist_id: String(picked.psychologist_id),
      lost_reason: "",
      lost_detail: "",
    }));
  }
  const closedStatus = isReasonRequired(values.status);
  const onBlur = (field) => () => setTouched((current) => ({ ...current, [field]: true }));
  const visibleError = (field) => (touched[field] || submitted ? errors[field] : undefined);
  // Optional fields are shown or hidden only by the toggle. Values stay in state while hidden,
  // and a failed save re-opens the section if one of its fields has an error to fix.
  const moreOpen = showMore;

  function requestClose() {
    if (isSaving || picking) return;
    if (!blocked) {
      const question = saveState.unconfirmed
        ? "This lead may already be saved. If you close now, what you have entered will be cleared and you'll be asked to check the save before adding another lead. Close anyway?"
        : "Discard this lead? What you have entered will be lost.";
      if ((isDirty || saveState.unconfirmed) && !window.confirm(question)) return;
    }
    onClose();
  }

  function reset() {
    setValues(initialValues);
    setAppointment(null);
    setTouched({});
    setSubmitted(false);
  }

  // Runs one of the actions for an earlier save. Moving on to a new lead always starts with an empty form, so the
  // details of a lead that is already saved can't be saved again as a new one.
  async function runSaveAction(action, { resetAfter = false } = {}) {
    if (isSaving) return;
    setIsSaving(true);
    try {
      const result = await action();
      if (resetAfter && result?.stage === "form" && !result.unconfirmed) reset();
    } finally {
      setIsSaving(false);
    }
  }

  function discardSave() {
    if (!window.confirm("Discard this unconfirmed save? Check the leads list first: if the lead is there, don't add it again.")) return;
    void runSaveAction(onDiscardSave, { resetAfter: true });
  }

  async function submit(addAnother) {
    if (isSaving || isChecking || blocked) return;
    setSubmitted(true);

    if (errorCount > 0) {
      const first = FIELD_ORDER.find((field) => errors[field]);
      if (first) document.getElementById(`add-${first}`)?.focus();
      return;
    }

    setIsSaving(true);
    try {
      const created = await onCreate(
        {
          ...values,
          full_name: values.full_name.trim(),
          phone: values.phone.trim(),
          notes: values.notes.trim(),
          assigned_staff: values.assigned_staff.trim(),
        },
        { addAnother, appointment }
      );

      if (created === false) return;

      if (addAnother) {
        reset();
        nameRef.current?.focus();
      }
    } finally {
      setIsSaving(false);
    }
  }

  const props = (field, hint) => fieldProps(`add-${field}`, visibleError(field), hint);
  const leadCode = nextLeadCode(leads);

  return (
    <ModalShell labelledBy="add-lead-title" onRequestClose={requestClose} className="add-lead" size="lg">
      <button type="button" className="icon-btn al-close" onClick={requestClose} aria-label="Close form">
        <Icon name="close" />
      </button>

      <div className="al-head">
        <div className="al-title">
          <h2 id="add-lead-title">Add Lead</h2>
          <p>Name, mobile number and where the lead came from are required (marked *). Everything else can be added now or later.</p>
        </div>

        {!blocked && (
        <dl className="al-meta">
          <div>
            <dt>Lead ID</dt>
            <dd>{leadCode}</dd>
          </div>
          <div>
            <dt>Created date</dt>
            <dd>{formatDate(new Date().toISOString())}</dd>
          </div>
          <div>
            <dt>Created by</dt>
            <dd>{currentStaffName || "CRM Admin"}</dd>
          </div>
        </dl>
        )}
      </div>

      {saveState.stage === "saved" && (
        <div className="al-form" ref={panelRef} tabIndex={-1}>
          <div className="al-body">
            <div className="notice warn" role="alert">
              <Icon name="info" />
              <div>
                <strong>
                  {saveState.lead.full_name} is already saved as {saveState.lead.lead_code} ({saveState.lead.status})
                </strong>
                {saveState.edited && "Any changes made after that save were not saved. Open the lead to check its details. "}
                {!saveState.historySaved && "Its creation history could not be recorded yet. Try again before you continue. "}
                Start a new lead only for a different enquiry: this form will be cleared.
                {saveState.error && <p className="field-error">{saveState.error}</p>}
              </div>
            </div>
          </div>
          <div className="al-footer">
            {!saveState.historySaved && (
              <button type="button" className="secondary-button" onClick={() => void runSaveAction(onCheckSave)} disabled={isSaving}>
                Record history again
              </button>
            )}
            <button
              type="button"
              className="secondary-button"
              onClick={() => void runSaveAction(onStartNew, { resetAfter: true })}
              disabled={isSaving}
            >
              Start a new lead
            </button>
            <button type="button" className="primary-button" onClick={() => void runSaveAction(onOpenSaved)} disabled={isSaving}>
              Open saved lead
            </button>
          </div>
        </div>
      )}

      {saveState.stage === "unconfirmed" && (
        <div className="al-form" ref={panelRef} tabIndex={-1}>
          <div className="al-body">
            <div className="notice warn" role="alert">
              <Icon name="info" />
              <div>
                <strong>An earlier lead may not have been saved</strong>
                We didn&apos;t get an answer the last time you saved a lead. Settle that save before adding another lead, so it
                can&apos;t be added twice.
                {saveState.error && <p className="field-error">{saveState.error}</p>}
              </div>
            </div>
          </div>
          <div className="al-footer">
            {saveState.missing && (
              <button type="button" className="secondary-button" onClick={discardSave} disabled={isSaving}>
                Discard that save
              </button>
            )}
            <button type="button" className="primary-button" onClick={() => void runSaveAction(onCheckSave)} disabled={isSaving}>
              {isSaving ? "Checking..." : "Check now"}
            </button>
          </div>
        </div>
      )}

      {!blocked && (
      <form
        className="lead-form al-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit(false);
        }}
      >
        <div className="al-body">
          <div className="al-col">
            <Box id="add-full_name" label="Full name" required error={visibleError("full_name")}>
              <input
                {...props("full_name")}
                ref={nameRef}
                autoFocus
                autoComplete="off"
                value={values.full_name}
                onChange={onChange("full_name")}
                onBlur={onBlur("full_name")}
              />
            </Box>

            <Box
              id="add-phone"
              label="Mobile number"
              required
              error={visibleError("phone")}
              hint="Include the country code if outside India."
            >
              <input
                {...props("phone", "Include the country code if outside India.")}
                type="tel"
                inputMode="tel"
                autoComplete="off"
                value={values.phone}
                onChange={onChange("phone")}
                onBlur={onBlur("phone")}
                placeholder="+91 98765 43210"
              />
            </Box>
            {existingNotice && (
              <div className="notice warn" role="status">
                <Icon name="info" />
                <div>
                  <strong>
                    {existingNotice.clients.length
                      ? `${existingNotice.clients.length === 1 ? "1 existing client has" : `${existingNotice.clients.length} existing clients have`} this number`
                      : "This number has enquired before"}
                  </strong>
                  {existingNotice.clients.length > 0 && (
                    <ul style={{ margin: "4px 0", paddingLeft: 18 }}>
                      {existingNotice.clients.map((item) => (
                        <li key={item.id}>
                          {item.full_name} <span className="client-id">{clientIdLabel(item.id)}</span>
                          {item.is_active === false ? " (inactive)" : ""}
                        </li>
                      ))}
                    </ul>
                  )}
                  {existingNotice.earlier.length > 0 &&
                    `Earlier enquiries: ${existingNotice.earlier.map((lead) => `${lead.lead_code} (${lead.status})`).join(", ")}. `}
                  {separateChosen
                    ? null
                    : existingNotice.clients.length && startsConfirmed
                    ? "Saving as Confirmed always creates a new, separate client profile, and it can't be linked to another client afterwards. If this is one of these clients, choose New Lead instead, then link the enquiry from the lead drawer before confirming it."
                    : existingNotice.clients.length
                    ? "You can still save this enquiry. If it is from one of these clients, link it to them from the lead drawer; if it is someone else (for example a family member), it can become a separate client."
                    : "You can still save this new enquiry."}
                  {startsConfirmed && !appointment && existingNotice.clients.length > 0 && (
                    separateChosen ? (
                      // Chosen: the option is hidden and only the choice is shown, with a way to undo it.
                      <p className="al-choice-made">
                        <Icon name="checkCircle" /> Saving as a separate client profile.{" "}
                        <button type="button" className="link-btn" onClick={() => setField("separate_client_key", "")}>
                          Change
                        </button>
                      </p>
                    ) : (
                      <>
                        <label className="check-row" style={{ marginTop: 8 }}>
                          <input
                            {...props("separate_client")}
                            type="checkbox"
                            checked={false}
                            onChange={(event) =>
                              setField("separate_client_key", event.target.checked ? matchKey(existingNotice.clients) : "")
                            }
                          />
                          <div>
                            <strong>This is a different person: create a separate client profile</strong>
                            <span>For example, a family member who shares this number.</span>
                          </div>
                        </label>
                        {visibleError("separate_client") && (
                          <p className="field-error" id="add-separate_client-error" role="alert">
                            {visibleError("separate_client")}
                          </p>
                        )}
                      </>
                    )
                  )}
                </div>
              </div>
            )}

            <Box id="add-source" label="Lead source" required>
              <div className="dependent-selects">
                <select
                  {...props("source")}
                  className={values.source ? "" : "is-placeholder"}
                  value={values.source}
                  onChange={onSourceChange}
                  onBlur={onBlur("source")}
                  required
                >
                  <option className="is-placeholder" value="" disabled>Select lead source</option>
                  {SOURCES.map((source) => (
                    <option key={source} value={source}>{source}</option>
                  ))}
                </select>
                {visibleError("source") && (
                  <p className="field-error" id="add-source-error" role="alert">
                    {visibleError("source")}
                  </p>
                )}
                {values.source && (
                  <select
                    {...props("contact_method")}
                    aria-label="Contact method"
                    className={values.contact_method ? "" : "is-placeholder"}
                    value={values.contact_method}
                    onChange={onChange("contact_method")}
                    onBlur={onBlur("contact_method")}
                    required
                  >
                    <option className="is-placeholder" value="" disabled>Select contact method</option>
                    {CONTACT_METHODS.map((method) => (
                      <option key={method} value={method}>{method}</option>
                    ))}
                  </select>
                )}
                {values.source && visibleError("contact_method") && (
                  <p className="field-error" id="add-contact_method-error" role="alert">
                    {visibleError("contact_method")}
                  </p>
                )}
              </div>
            </Box>

            {/* Service choices are shown directly (not under "optional details"); one is always selected. */}
            <div className="fwrap">
              <span className="field-label" id="add-service_interest-label">Service of interest</span>
              <FilterChips
                label="Service of interest"
                value={values.service_interest}
                onChange={(service) => setField("service_interest", service)}
                options={SERVICES.map((service) => ({ value: service, label: service }))}
              />
            </div>
          </div>

          <div className="al-col">
            <fieldset className="al-panel">
              <legend>Assignment and follow up</legend>

              {canConfirm && (
                <Box id="add-status" label="Status">
                  <select {...props("status")} value={values.status} onChange={onStatusChange}>
                    {INITIAL_STATUSES.map((status) => (
                      <option key={status} value={status}>{status}</option>
                    ))}
                  </select>
                </Box>
              )}

              {values.status === PREVIOUS_CLIENT_STATUS && (
                <Box
                  id="add-follow_up_number"
                  label="Follow-up number"
                  required
                  error={visibleError("follow_up_number")}
                  hint="Which follow-up session this is, for example 3."
                >
                  <input
                    {...props("follow_up_number", "Which follow-up session this is, for example 3.")}
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={999}
                    step={1}
                    value={values.follow_up_number}
                    onChange={onChange("follow_up_number")}
                    onBlur={onBlur("follow_up_number")}
                    placeholder="e.g. 3"
                  />
                </Box>
              )}

              {closedStatus && (
                <>
                  <Box id="add-lost_reason" label={reasonLabel(values.status)} required error={visibleError("lost_reason")}>
                    <select {...props("lost_reason")} value={values.lost_reason} onChange={onChange("lost_reason")}>
                      <option value="" disabled>Choose a reason</option>
                      {LOST_REASONS.map((reason) => (
                        <option key={reason} value={reason}>{reason}</option>
                      ))}
                    </select>
                  </Box>
                  {values.lost_reason === LOST_REASON_OTHER && (
                    <Box
                      id="add-lost_detail"
                      label="Explanation"
                      required
                      error={visibleError("lost_detail")}
                      hint={`${values.lost_detail.length}/${LOST_DETAIL_LIMIT} characters`}
                    >
                      <input
                        {...props("lost_detail")}
                        type="text"
                        maxLength={LOST_DETAIL_LIMIT}
                        value={values.lost_detail}
                        onChange={onChange("lost_detail")}
                        placeholder="For example: Moved abroad for work"
                      />
                    </Box>
                  )}
                </>
              )}

              {booking && !closedStatus && (
                <div className="al-booking">
                  {appointment ? (
                    <div className="al-booked">
                      <Icon name="calendarCheck" />
                      <span>
                        <strong>
                          {new Date(appointment.starts_at).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })},{" "}
                          {new Date(appointment.starts_at).toLocaleTimeString("en-GB", { hour: "numeric", minute: "2-digit", hour12: true }).toUpperCase()}
                        </strong>
                        <small>
                          {(booking.psychologists.find((item) => String(item.id) === String(appointment.psychologist_id)) || {}).name || "Psychologist"}
                        </small>
                      </span>
                      <button type="button" className="link-btn" onClick={() => setPicking(true)}>
                        Change
                      </button>
                      <button type="button" className="link-btn" onClick={() => setAppointment(null)}>
                        Remove
                      </button>
                    </div>
                  ) : (
                    <button type="button" className="secondary-button al-book-btn" onClick={() => setPicking(true)}>
                      <Icon name="calendar" /> Book appointment
                    </button>
                  )}
                </div>
              )}

              <PsychologistPicker
                id="add-assigned_psychologist_id"
                label={startsConfirmed ? "Assigned psychologist *" : "Assigned psychologist"}
                psychologists={psychologists}
                availability={availability}
                value={values.assigned_psychologist_id || null}
                onChange={(value) => setField("assigned_psychologist_id", value ? String(value) : "")}
                disabled={isSaving || Boolean(appointment)}
                loadState={psychologistsState}
                onRetry={onRetryPsychologists}
                error={visibleError("assigned_psychologist_id")}
              />

              <Box
                id="add-next_follow_up_at"
                label="Next follow up"
                required={needsNextFollowUp(values.status)}
                error={visibleError("next_follow_up_at")}
              >
                <input
                  {...props("next_follow_up_at")}
                  type="datetime-local"
                  min={toInputValue(new Date())}
                  value={values.next_follow_up_at}
                  onChange={onChange("next_follow_up_at")}
                  onBlur={onBlur("next_follow_up_at")}
                />
              </Box>

              <div className="al-quick">
                {[
                  ["Tomorrow", 1],
                  ["In 3 days", 3],
                  ["Next week", 7],
                ].map(([label, days]) => (
                  <button
                    type="button"
                    key={label}
                    onClick={() => setField("next_follow_up_at", quickFollowUpValue(days))}
                  >
                    {label}
                  </button>
                ))}
                {values.next_follow_up_at && (
                  <button type="button" className="clear" onClick={() => setField("next_follow_up_at", "")}>
                    Clear
                  </button>
                )}
              </div>
            </fieldset>

            <Box
              id="add-notes"
              label="Enquiry notes"
              error={visibleError("notes")}
              hint={
                <>
                  Practical details only. Avoid sensitive clinical information.
                  <span className="char-count">
                    {values.notes.length}/{NOTES_LIMIT}
                  </span>
                </>
              }
            >
              <textarea
                {...props("notes", "notes")}
                rows={4}
                value={values.notes}
                onChange={onChange("notes")}
                onBlur={onBlur("notes")}
              />
            </Box>

            <div className="al-more">
              <button
                type="button"
                className="link-btn"
                aria-expanded={moreOpen}
                aria-controls="add-more-fields"
                onClick={() => setShowMore((open) => !open)}
              >
                <Icon name={moreOpen ? "chevronDown" : "chevronRight"} />
                {moreOpen ? "Hide optional details" : "Show optional details"}
              </button>
              {moreOpen && (
                <div id="add-more-fields" className="al-more-fields">
                  <Box id="add-assigned_staff" label="Assigned staff">
                    <input
                      {...props("assigned_staff")}
                      list="add-staff-options"
                      autoComplete="off"
                      value={values.assigned_staff}
                      onChange={onChange("assigned_staff")}
                      placeholder="Select or type a name"
                    />
                    <datalist id="add-staff-options">
                      {staffOptions.map((name) => (
                        <option key={name} value={name} />
                      ))}
                    </datalist>
                  </Box>
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="al-footer">
          {submitted && errorCount > 0 ? (
            <span className="footer-meta footer-error" role="alert">
              Please fix {errorCount} field{errorCount > 1 ? "s" : ""} to continue.
            </span>
          ) : isSaving ? (
            <span className="footer-meta" role="status">Saving lead...</span>
          ) : saveState.error ? (
            <span className="footer-meta footer-error" role="alert">
              {saveState.error}
            </span>
          ) : appointment ? (
            <span className="footer-meta">Saves the lead as Confirmed and books the appointment.</span>
          ) : startsConfirmed ? (
            <span className="footer-meta">Saving also creates the client profile. No appointment is booked yet.</span>
          ) : (
            <span className="footer-meta">New leads start as {DEFAULT_STATUS}. Next step: call them and update the status.</span>
          )}
          <button type="button" className="secondary-button" onClick={requestClose} disabled={isSaving}>
            Cancel
          </button>
          {/* Not tied to the fields above: they can have errors now (for example an inactive psychologist). */}
          {saveState.unconfirmed && (
            <button type="button" className="secondary-button" onClick={() => void runSaveAction(onCheckSave)} disabled={isSaving}>
              Check now
            </button>
          )}
          <button type="button" className="secondary-button" onClick={() => void submit(true)} disabled={isSaving || isChecking}>
            Save &amp; add another
          </button>
          <button type="submit" className="primary-button" disabled={isSaving || isChecking}>
            {isSaving ? "Saving..." : appointment ? "Save and book" : "Save lead"}
          </button>
        </div>
      </form>
      )}

      {/* The booking calendar opens over this form; choosing a time only fills in the appointment above. */}
      {picking && booking && (
        <BookingModal
          mode="convert"
          pickOnly
          lead={{
            id: "new",
            full_name: values.full_name.trim() || "New lead",
            phone: values.phone,
            status: DEFAULT_STATUS,
            service_interest: values.service_interest,
          }}
          phoneMatches={matches}
          preset={
            appointment
              ? { psychologistId: appointment.psychologist_id, serviceId: appointment.service_id, day: new Date(appointment.starts_at), slotStart: appointment.starts_at }
              : values.assigned_psychologist_id
              ? { psychologistId: values.assigned_psychologist_id }
              : null
          }
          psychologists={booking.psychologists}
          services={booking.services}
          availability={booking.availability}
          blocks={booking.blocks}
          appointments={booking.appointments}
          now={booking.now}
          onClose={() => setPicking(false)}
          onSubmit={async (picked) => {
            pickAppointment(picked);
            return { ok: true };
          }}
        />
      )}
    </ModalShell>
  );
}