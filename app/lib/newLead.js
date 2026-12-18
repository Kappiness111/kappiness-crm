/* Rules for the Add Lead form: which status a new lead may start in, what a lead created directly as Confirmed needs,
   what is inserted, and the history entry it gets. Shared by AddLeadModal.js and page.js.

   The database stays the authority. Lead triggers also run on INSERT: the workflow trigger refuses a Confirmed lead
   without an active psychologist, the assignment guard rejects inactive psychologists, and sync_client_from_lead
   creates its one client profile in the same transaction. Nothing here creates an appointment or a session. */

import {
  buildLostReason,
  CONFIRMED_STATUS,
  CONFIRM_NEEDS_PSYCHOLOGIST,
  DEFAULT_STATUS,
  followUpNumberError,
  formatDateTime,
  isPreviousClient,
  isReasonRequired,
  NEW_LEAD_NEEDS_FOLLOW_UP,
  needsFollowUpDateOnCreate,
  parseDate,
  parseFollowUpNumber,
  PREVIOUS_CLIENT_STATUS,
  STATUSES,
} from "./leads.js";
import { normalizePhone } from "./phone.js";

export const INITIAL_STATUSES = [...STATUSES];

export const CONFIRM_NEEDS_ACTIVE_PSYCHOLOGIST = "The selected psychologist is not active. Choose an active psychologist.";
export const CONFIRM_NEEDS_CLIENT_CHOICE =
  "Confirm that this is a different person, or save as New Lead and link it to the existing client.";

// Existing clients with the same normalised number. Shared numbers are allowed: this is only a suggestion.
export function clientsWithPhone(phone, clients) {
  const wanted = normalizePhone(phone);
  return wanted ? clients.filter((item) => (item.phone_normalized || normalizePhone(item.phone)) === wanted) : [];
}

// Identifies the matching clients staff were shown. "Different person" is stored as this key, so it stops counting
// as soon as the phone number changes or another match appears.
export function matchKey(clients) {
  return clients
    .map((item) => String(item.id))
    .sort()
    .join(",");
}

// Validate an optional psychologist assignment, and the extra requirements for a Confirmed lead.
export function confirmedLeadErrors(values, { psychologists = [], matches = [] } = {}) {
  const errors = {};
  const psychologist = values.assigned_psychologist_id
    ? psychologists.find((item) => String(item.id) === String(values.assigned_psychologist_id))
    : null;
  if (values.assigned_psychologist_id && (!psychologist || !psychologist.active)) {
    errors.assigned_psychologist_id = CONFIRM_NEEDS_ACTIVE_PSYCHOLOGIST;
  } else if (values.status === CONFIRMED_STATUS && !values.assigned_psychologist_id) {
    errors.assigned_psychologist_id = CONFIRM_NEEDS_PSYCHOLOGIST;
  }
  if (values.status !== CONFIRMED_STATUS) return errors;

  // A Confirmed lead gets its own client at once and can never be linked to another one afterwards
  // (link_lead_to_client refuses it), so with matching clients staff must choose, as in the Day 24 booking dialog.
  if (matches.length > 0 && values.separate_client_key !== matchKey(matches)) {
    errors.separate_client = CONFIRM_NEEDS_CLIENT_CHOICE;
  }
  return errors;
}

// Fields a new lead needs for its starting status (Task 1 migration 20261216110000, which enforces the same rules):
// a New Lead needs its next follow-up date, a Previous Client its follow-up number.
export function newLeadFieldErrors(values) {
  const errors = {};
  if (needsFollowUpDateOnCreate(values.status) && !String(values.next_follow_up_at || "").trim()) {
    errors.next_follow_up_at = NEW_LEAD_NEEDS_FOLLOW_UP;
  }
  const numberError = followUpNumberError(values.follow_up_number, values.status || DEFAULT_STATUS);
  if (numberError) errors.follow_up_number = numberError;
  return errors;
}

// The row inserted into leads. `id` stays the same when a failed save is retried, so a save whose response was lost
// cannot create a second lead (and with it a second client).
export function newLeadPayload(values, id) {
  const status = values.status || DEFAULT_STATUS;
  return {
    id,
    full_name: values.full_name,
    phone: values.phone,
    email: values.email || null,
    source: values.source,
    contact_method: values.contact_method,
    service_interest: values.service_interest,
    notes: values.notes || null,
    assigned_staff: values.assigned_staff || null,
    next_follow_up_at: values.next_follow_up_at ? parseDate(values.next_follow_up_at)?.toISOString() || null : null,
    status,
    ...(isReasonRequired(status)
      ? { not_converted_reason: buildLostReason(values.lost_reason, values.lost_detail) }
      : {}),
    ...(values.assigned_psychologist_id ? { assigned_psychologist_id: values.assigned_psychologist_id } : {}),
    // Only a Previous Client lead may have a follow-up number (the database refuses it for other statuses).
    ...(isPreviousClient(status) ? { follow_up_number: parseFollowUpNumber(values.follow_up_number) } : {}),
  };
}

// True when the insert failed because this form entry's lead id already exists: an earlier attempt was saved.
export function isAlreadySaved(error) {
  return Boolean(error) && error.code === "23505" && /leads_pkey/.test(`${error.message || ""} ${error.details || ""}`);
}

// True when the database (or PostgREST, before running anything) definitely refused the insert. Every other error is
// treated as unknown: a lost response, a timeout or a gateway error can follow an insert that was saved.
export function isRejected(error) {
  const code = String(error?.code || "");
  return /^(22|23|42|P0)[0-9A-Z]{3}$/.test(code) || /^PGRST(20|30)\d$/.test(code);
}

// Starting history, built from the row that is inserted. A lead created as Confirmed never had another status, so its
// creation entry says so and there is no "Status change" entry.
export function newLeadEvents(lead, psychologistName = "") {
  const created = `Lead created from ${lead.source}`;
  const events = [
    {
      type: "created",
      text:
        lead.status === CONFIRMED_STATUS
          ? `${created} as ${CONFIRMED_STATUS}. Psychologist assigned: ${psychologistName || "selected psychologist"}`
          : isPreviousClient(lead.status)
            ? `${created} as ${PREVIOUS_CLIENT_STATUS}. Follow-ups already taken: ${lead.follow_up_number ?? "not given"}`
            : created,
    },
  ];
  if (lead.next_follow_up_at) {
    events.push({ type: "followup", text: `Follow up scheduled for ${formatDateTime(lead.next_follow_up_at)}` });
  }
  return events;
}
