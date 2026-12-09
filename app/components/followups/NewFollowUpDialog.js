"use client";

import { useEffect, useMemo, useState } from "react";
import Dialog from "../Dialog";
import Field from "../Field";
import ClientCombobox from "../ui/ClientCombobox";
import { FilterChips } from "../ui/Controls";
import useCurrentUser from "../psychologists/useCurrentUser";
import { listClients } from "../../lib/clientsApi";
import { createFollowUp, describeFollowUpError, FOLLOW_UP_TYPE_META, todayInputValue } from "../../lib/followUpsApi";

// Stored follow_up_type values with the words staff see (never the stored value itself).
const KINDS = [
  { value: "Type A", hint: "Plan the client's next session. Reception then agrees a time and books it." },
  { value: "Type B", hint: "Reception calls or messages the client again." },
];

/* Staff: start a follow-up for a client from the Follow-ups section (existing create_follow_up function; the
   database checks permissions, the due date and that the client has no other open follow-up of the same kind).
   staffNames { [userId]: name } are the staff known from follow-up activity (crm_staff_members has no names).
   onCreated(row) receives the new follow-up. */
export default function NewFollowUpDialog({ staffNames = {}, notify, onClose, onCreated }) {
  const { user } = useCurrentUser();
  const [clients, setClients] = useState({ status: "loading", rows: [], message: "" });
  const [values, setValues] = useState({ clientId: "", type: "Type A", dueOn: todayInputValue(), assignedStaffId: "", notes: "" });
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    listClients()
      .then((rows) => {
        if (!cancelled) {
          const active = rows.filter((row) => row.is_active).sort((a, b) => String(a.full_name).localeCompare(String(b.full_name)));
          setClients({ status: "ready", rows: active, message: "" });
        }
      })
      .catch((err) => {
        console.error("Could not load clients:", err);
        if (!cancelled) setClients({ status: "error", rows: [], message: describeFollowUpError(err, "The client list could not be loaded.") });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const staffOptions = useMemo(() => {
    const options = { ...staffNames };
    if (user && user.id) options[user.id] = `${staffNames[user.id] || "Me"} (me)`;
    return options;
  }, [staffNames, user]);

  const today = todayInputValue();
  const errors = {};
  if (!values.clientId) errors.clientId = "Choose the client.";
  if (values.dueOn && values.dueOn < today) errors.dueOn = "Choose today or a later date.";
  if (values.notes.length > 2000) errors.notes = "Please keep the notes under 2000 characters.";
  const visible = (field) => (submitted ? errors[field] : undefined);
  const set = (field) => (value) => setValues((current) => ({ ...current, [field]: value }));

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    setSubmitted(true);
    setError("");
    if (Object.keys(errors).length > 0) return;
    setBusy(true);
    try {
      const saved = await createFollowUp({
        clientId: values.clientId,
        type: values.type,
        dueOn: values.dueOn || null,
        assignedStaffId: values.assignedStaffId || null,
        notes: values.notes,
      });
      const client = clients.rows.find((row) => String(row.id) === String(values.clientId));
      notify(`Follow-up created for ${(client && client.full_name) || "the client"}.`);
      onCreated(saved);
    } catch (err) {
      setError(
        err && err.code === "23505"
          ? "This client already has an open follow-up of this kind. Find it in the list and update it there."
          : describeFollowUpError(err, "The follow-up could not be created. Please try again.")
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      titleId="new-follow-up-title"
      title="New follow-up"
      subtitle="For scheduling and contact only. Clinical details stay in the session notes."
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" form="new-follow-up-form" className="btn btn-primary" disabled={busy || clients.status !== "ready"}>
            {busy ? "Saving…" : "Create follow-up"}
          </button>
        </>
      }
    >
      <form id="new-follow-up-form" className="modal-body" noValidate onSubmit={submit} style={{ display: "grid", gap: 14 }}>
        <Field id="new-fu-client" label="Client" required error={visible("clientId")}>
          {clients.status === "loading" ? (
            <p className="subtle-text" style={{ margin: 0 }}>Loading clients…</p>
          ) : clients.status === "error" ? (
            <p className="field-error" role="alert">{clients.message}</p>
          ) : (
            <ClientCombobox
              id="new-fu-client"
              clients={clients.rows}
              value={values.clientId}
              onChange={set("clientId")}
              invalid={Boolean(visible("clientId"))}
              describedBy={visible("clientId") ? "new-fu-client-error" : undefined}
            />
          )}
        </Field>

        <Field id="new-fu-kind" label="What is needed" group hint={KINDS.find((item) => item.value === values.type).hint}>
          <FilterChips
            label="What is needed"
            value={values.type}
            onChange={set("type")}
            options={KINDS.map((item) => ({ value: item.value, label: FOLLOW_UP_TYPE_META[item.value].label }))}
          />
        </Field>

        <Field id="new-fu-due" label="Due date" error={visible("dueOn")} hint="Leave as today if it can be done straight away.">
          <input id="new-fu-due" type="date" min={today} value={values.dueOn} onChange={(event) => set("dueOn")(event.target.value)} />
        </Field>

        <Field id="new-fu-staff" label="Reception staff (optional)">
          <select id="new-fu-staff" value={values.assignedStaffId} onChange={(event) => set("assignedStaffId")(event.target.value)}>
            <option value="">Not assigned yet</option>
            {Object.entries(staffOptions).map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </Field>

        <Field id="new-fu-notes" label="Administrative notes (optional)" error={visible("notes")} hint="For scheduling and contact only. Do not write clinical details here.">
          <textarea id="new-fu-notes" rows={3} maxLength={2000} value={values.notes} onChange={(event) => set("notes")(event.target.value)} />
        </Field>

        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </Dialog>
  );
}
