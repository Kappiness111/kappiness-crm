"use client";

import { useState } from "react";
import { validatePsychologist } from "../../lib/psychologists";
import Dialog from "./Dialog";

/* Add / edit psychologist profile.
   Login email: the email the psychologist signs in with. Saving it links their login through the database
   function set_psychologist_login (staff only); auth_user_id itself is never an input. */
export default function PsychologistForm({ mode, psychologist, onSubmit, onClose }) {
  const editing = mode === "edit";
  const [values, setValues] = useState({
    name: editing ? psychologist.name : "",
    phone: editing ? psychologist.phone : "",
    active: editing ? psychologist.active : true,
    loginEmail: editing ? psychologist.loginEmail || "" : "",
  });
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");

  const errors = validatePsychologist(values);
  const email = values.loginEmail.trim();
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) errors.loginEmail = "Enter a valid email address.";
  const showError = (field) => (submitted ? errors[field] : undefined);
  const setField = (field) => (event) => setValues((current) => ({ ...current, [field]: event.target.value }));

  async function handleSubmit(event) {
    event.preventDefault();
    if (saving) return;
    setSubmitted(true);
    setFormError("");
    if (Object.keys(errors).length > 0) return;

    setSaving(true);
    const result = await onSubmit({ name: values.name.trim(), phone: values.phone.trim(), active: values.active, loginEmail: email });
    setSaving(false);

    if (!result || !result.ok) setFormError((result && result.message) || "Could not save. Please try again.");
  }

  return (
    <Dialog
      titleId="psychologist-form-title"
      title={editing ? "Edit psychologist profile" : "Add psychologist"}
      subtitle={editing ? "Update the profile details." : "Create the psychologist's profile."}
      onClose={onClose}
      busy={saving}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={saving}>Cancel</button>
          <button type="submit" form="psychologist-form" className="btn btn-primary" disabled={saving}>
            {saving ? "Saving..." : editing ? "Save changes" : "Add psychologist"}
          </button>
        </>
      }
    >
      <form id="psychologist-form" className="modal-body" onSubmit={handleSubmit} noValidate>
        {formError ? <div className="form-alert" role="alert">{formError}</div> : null}

        <div className="field">
          <label htmlFor="psy-name">Full name <span className="required">*</span></label>
          <input
            id="psy-name"
            aria-invalid={Boolean(showError("name"))}
            value={values.name}
            onChange={setField("name")}
            placeholder="Dr. Anita Menon"
            autoComplete="off"
                        autoFocus
          />
          {showError("name") ? <p className="field-error" role="alert">{errors.name}</p> : null}
        </div>

        <div className="field">
          <label htmlFor="psy-phone">Phone number <span className="required">*</span></label>
          <input
            id="psy-phone"
            type="tel"
            aria-invalid={Boolean(showError("phone"))}
            value={values.phone}
            onChange={setField("phone")}
            placeholder="+91 98765 43210"
            autoComplete="off"
                      />
          {showError("phone") ? <p className="field-error" role="alert">{errors.phone}</p> : null}
        </div>

        <div className="field">
          <label htmlFor="psy-email">Login email</label>
          <input
            id="psy-email"
            type="email"
            aria-invalid={Boolean(showError("loginEmail"))}
            value={values.loginEmail}
            onChange={setField("loginEmail")}
            placeholder="name@gmail.com"
            autoComplete="off"
          />
          {showError("loginEmail") ? (
            <p className="field-error" role="alert">{errors.loginEmail}</p>
          ) : (
            <p className="field-hint">
              {editing && psychologist.hasLogin
                ? "Linked. Change it only if they now sign in with a different email; clear it to remove their access."
                : "The email they sign in with. They open the CRM and choose Continue with Google (or use a password you created), and they're linked automatically."}
            </p>
          )}
        </div>

        <label className="check-row">
          <input
            type="checkbox"
            checked={values.active}
            onChange={(event) => setValues((current) => ({ ...current, active: event.target.checked }))}
          />
          <div>
            <strong>Account active</strong>
            <span>Inactive psychologists stay on record but are marked as unavailable for work.</span>
          </div>
        </label>
      </form>
    </Dialog>
  );
}