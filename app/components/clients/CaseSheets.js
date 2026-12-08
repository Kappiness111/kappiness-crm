"use client";

import { useEffect, useRef, useState } from "react";
import Icon from "../Icon";
import ConfirmDialog from "../ConfirmDialog";
import { formatDateTime } from "../../lib/leads";
import {
  caseSheetUrl,
  currentUserId,
  deleteCaseSheet,
  formatFileSize,
  listCaseSheets,
  uploadCaseSheet,
  validateCaseSheet,
} from "../../lib/caseSheetsApi";
import { MAX_IMAGES, imagesToPdf, isImageFile } from "../../lib/imagesToPdf";

// What was chosen: one PDF, or one or more photos that become one PDF. Returns an error message, or "".
function checkChoice(files) {
  if (files.length === 0) return "Choose a PDF or photos of the case sheet.";
  if (files.every(isImageFile)) {
    if (files.length > MAX_IMAGES) return `Choose up to ${MAX_IMAGES} photos at a time.`;
    if (files.some((f) => f.size > 25 * 1024 * 1024)) return "Each photo must be 25 MB or smaller.";
    return "";
  }
  if (files.length > 1) return "Choose one PDF, or only photos (they are joined into one PDF).";
  return validateCaseSheet(files[0]).replace("Only PDF files can be uploaded as case sheets.", "Choose a PDF or photos (JPG or PNG).");
}

function pdfNameFor(files) {
  const base = String(files[0].name || "case-sheet").replace(/\.[^.]+$/, "").slice(0, 150) || "case-sheet";
  return `${base}${files.length > 1 ? ` (${files.length} pages)` : ""}.pdf`;
}

/* Case sheets on a client profile: upload a PDF or photos of a paper case sheet (joined into one PDF before upload),
   open or download them, delete (staff, or the person who uploaded).
   Staff and the client's psychologists see this section; the database decides who may do what. */
export default function CaseSheets({ clientId, viewer, notify }) {
  const [state, setState] = useState({ status: "loading", rows: [], error: "" }); // loading | ready | unsupported | error
  const [files, setFiles] = useState([]);
  const [phase, setPhase] = useState(""); // "" | converting | uploading
  const [note, setNote] = useState("");
  const [formError, setFormError] = useState("");
  const uploading = Boolean(phase);
  const [busyId, setBusyId] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [userId, setUserId] = useState(null);
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef(null);

  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const result = await listCaseSheets(clientId);
        if (cancelled) return;
        setState(result.supported ? { status: "ready", rows: result.rows, error: "" } : { status: "unsupported", rows: [], error: "" });
      } catch (error) {
        if (!cancelled) setState({ status: "error", rows: [], error: (error && error.message) || "Could not load case sheets." });
      }
      try {
        const id = await currentUserId();
        if (!cancelled) setUserId(id);
      } catch {
        // without the id only staff see delete buttons
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [clientId, reloadKey]);

  function choose(list) {
    const chosen = Array.from(list || []);
    setFormError(chosen.length ? checkChoice(chosen) : "");
    setFiles(chosen);
  }

  async function upload(event) {
    event.preventDefault();
    if (uploading) return;
    const problem = checkChoice(files);
    if (problem) {
      setFormError(problem);
      return;
    }
    setFormError("");
    try {
      let pdf = files[0];
      if (files.every(isImageFile)) {
        setPhase("converting");
        pdf = await imagesToPdf(files, { fileName: pdfNameFor(files) });
      }
      setPhase("uploading");
      const saved = await uploadCaseSheet(clientId, pdf, note);
      setState((current) => ({ ...current, rows: [saved, ...current.rows] }));
      setFiles([]);
      setNote("");
      if (inputRef.current) inputRef.current.value = "";
      if (notify) notify(pdf === files[0] ? "Case sheet uploaded" : "Photos saved as one PDF case sheet");
    } catch (error) {
      setFormError((error && error.message) || "Could not upload the case sheet. Please try again.");
    } finally {
      setPhase("");
    }
  }

  const photos = files.length > 0 && files.every(isImageFile);

  async function open(sheet, download = false) {
    setBusyId(sheet.id);
    // Open the tab first so the browser does not block it as a pop-up, then point it at the signed link.
    const tab = download ? null : window.open("", "_blank");
    try {
      const url = await caseSheetUrl(sheet, { download });
      if (download) window.location.assign(url);
      else if (tab) tab.location.href = url;
      else window.open(url, "_blank", "noopener");
    } catch (error) {
      if (tab) tab.close();
      if (notify) notify((error && error.message) || "Could not open the case sheet.", "error");
    } finally {
      setBusyId(null);
    }
  }

  async function remove() {
    const sheet = deleting;
    try {
      await deleteCaseSheet(sheet);
      setState((current) => ({ ...current, rows: current.rows.filter((row) => row.id !== sheet.id) }));
      if (notify) notify("Case sheet deleted");
      return { ok: true };
    } catch (error) {
      return { ok: false, message: (error && error.message) || "Could not delete the case sheet." };
    }
  }

  const canDelete = (sheet) => Boolean(viewer && viewer.isStaff) || (userId && sheet.uploaded_by === userId);

  return (
    <section className="section">
      <div className="section-head">
        <div>
          <h2>
            Case sheets {state.status === "ready" ? <span className="muted num">{state.rows.length}</span> : null}
          </h2>
          <p>
            Upload a PDF, or photos of a paper case sheet (saved as one PDF). Only staff and this client&apos;s psychologists can
            open them.
          </p>
        </div>
      </div>
      <div className="panel panel-pad case-sheets">
        {state.status === "loading" && <p className="subtle-text">Loading case sheets…</p>}
        {state.status === "error" && (
          <p className="field-error" role="alert">
            {state.error}{" "}
            <button type="button" className="text-button" onClick={() => setReloadKey((key) => key + 1)}>
              Try again
            </button>
          </p>
        )}
        {state.status === "unsupported" && (
          <p className="subtle-text" role="note">
            Case sheet uploads are not set up yet: the database update
            (20261204120000_session_records_and_case_sheets.sql) has not been applied.
          </p>
        )}

        {state.status === "ready" && (
          <>
            <form className="cs-upload" onSubmit={upload} noValidate>
              <label
                className={`cs-drop ${dragOver ? "is-over" : ""} ${files.length ? "has-file" : ""}`}
                onDragOver={(event) => {
                  event.preventDefault();
                  setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(event) => {
                  event.preventDefault();
                  setDragOver(false);
                  choose(event.dataTransfer.files);
                }}
              >
                <input
                  ref={inputRef}
                  type="file"
                  multiple
                  accept="application/pdf,.pdf,image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
                  className="sr-only"
                  onChange={(event) => choose(event.target.files)}
                />
                <Icon name="note" />
                {files.length === 0 ? (
                  <span>
                    <strong>Choose a PDF or photos</strong>
                    <small>or drop them here · photos are joined into one PDF, one page each</small>
                  </span>
                ) : photos ? (
                  <span>
                    <strong>
                      {files.length === 1 ? "1 photo" : `${files.length} photos`} → one PDF ({files.length}{" "}
                      {files.length === 1 ? "page" : "pages"})
                    </strong>
                    <small>
                      {files.map((f) => f.name).join(", ")} · click to choose again
                    </small>
                  </span>
                ) : (
                  <span>
                    <strong>{files[0].name}</strong>
                    <small>{formatFileSize(files[0].size)} · click to choose another</small>
                  </span>
                )}
              </label>
              <div className="cs-upload-row">
                <input
                  type="text"
                  aria-label="Note (optional)"
                  placeholder="Note (optional), for example: Intake case sheet"
                  maxLength={300}
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                />
                <button type="submit" className="btn btn-primary btn-sm" disabled={uploading || files.length === 0}>
                  {phase === "converting" ? "Making PDF…" : phase === "uploading" ? "Uploading…" : "Upload case sheet"}
                </button>
              </div>
              {formError && (
                <p className="field-error" role="alert">
                  {formError}
                </p>
              )}
            </form>

            {state.rows.length === 0 ? (
              <p className="appt-empty">No case sheets uploaded yet.</p>
            ) : (
              <ul className="cs-list">
                {state.rows.map((sheet) => (
                  <li key={sheet.id}>
                    <span className="cs-file" aria-hidden="true">
                      PDF
                    </span>
                    <span className="cs-main">
                      <strong title={sheet.file_name}>{sheet.file_name}</strong>
                      <small className="muted">
                        {formatFileSize(sheet.size_bytes)} · {formatDateTime(sheet.created_at)}
                        {sheet.uploaded_by_name ? ` · ${sheet.uploaded_by_name}` : ""}
                      </small>
                      {sheet.note ? <small>{sheet.note}</small> : null}
                    </span>
                    <span className="cs-actions">
                      <button type="button" className="btn btn-sm" disabled={busyId === sheet.id} onClick={() => void open(sheet)}>
                        View
                      </button>
                      <button type="button" className="btn btn-sm" disabled={busyId === sheet.id} onClick={() => void open(sheet, true)}>
                        Download
                      </button>
                      {canDelete(sheet) && (
                        <button type="button" className="btn btn-sm btn-ghost" onClick={() => setDeleting(sheet)} aria-label={`Delete ${sheet.file_name}`}>
                          <Icon name="trash" />
                        </button>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>

      {deleting && (
        <ConfirmDialog
          title="Delete case sheet?"
          confirmLabel="Delete"
          danger
          onClose={() => setDeleting(null)}
          onConfirm={remove}
        >
          <p>
            <strong>{deleting.file_name}</strong> will be removed from this client&apos;s profile. This cannot be undone.
          </p>
        </ConfirmDialog>
      )}
    </section>
  );
}
