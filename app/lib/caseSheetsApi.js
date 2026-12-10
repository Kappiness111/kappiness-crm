import { createClient } from "../../utils/supabase/client";
import { isMissingBackend } from "./appointmentsApi";

/* Case sheets: PDF files on a client profile (migration 20261204120000_session_records_and_case_sheets.sql).
     client_case_sheets   one row per file: client_id, storage_path, file_name, size_bytes, note, uploaded_by(_name)
     bucket "case-sheets"  private, PDF only, 10 MB. Path: <client_id>/<uuid>.pdf
   Row-level security decides who may see, upload and delete; files open through short-lived signed URLs.
   Until the migration is applied, listCaseSheets resolves to { supported: false } and the profile says so. */

const TABLE = "client_case_sheets";
const BUCKET = "case-sheets";
export const CASE_SHEET_MAX_BYTES = 10 * 1024 * 1024;

function newId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

// The storage bucket is missing when the migration has not been applied.
function isMissingBucket(error) {
  const text = String((error && (error.message || error.error)) || "").toLowerCase();
  return text.includes("bucket not found") || (error && String(error.statusCode) === "404" && text.includes("bucket"));
}

export function formatFileSize(bytes) {
  if (!bytes) return "";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// Checks a chosen file before uploading. Returns an error message, or "".
export function validateCaseSheet(file) {
  if (!file) return "Choose a PDF file.";
  const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name || "");
  if (!isPdf) return "Only PDF files can be uploaded as case sheets.";
  if (file.size > CASE_SHEET_MAX_BYTES) return `This file is ${formatFileSize(file.size)}. Case sheets must be 10 MB or smaller.`;
  if (file.size === 0) return "This file is empty.";
  return "";
}

export async function listCaseSheets(clientId) {
  const supabase = createClient();
  const { data, error } = await supabase.from(TABLE).select("*").eq("client_id", clientId).order("created_at", { ascending: false });
  if (error) {
    if (isMissingBackend(error)) return { supported: false, rows: [] };
    throw error;
  }
  return { supported: true, rows: data || [] };
}

// Uploads the file, then records it. If recording fails, the uploaded file is removed again.
export async function uploadCaseSheet(clientId, file, note = "") {
  const problem = validateCaseSheet(file);
  if (problem) throw new Error(problem);
  const supabase = createClient();
  const path = `${clientId}/${newId()}.pdf`;
  const upload = await supabase.storage.from(BUCKET).upload(path, file, { contentType: "application/pdf", upsert: false });
  if (upload.error) {
    if (isMissingBucket(upload.error)) throw new Error("Case sheet storage is not set up yet. Ask the backend team to apply the case sheets migration.");
    throw upload.error;
  }
  const { data, error } = await supabase
    .from(TABLE)
    .insert({
      client_id: clientId,
      storage_path: path,
      file_name: String(file.name || "case-sheet.pdf").slice(0, 200),
      size_bytes: file.size,
      note: note.trim() ? note.trim().slice(0, 300) : null,
    })
    .select()
    .single();
  if (error) {
    await supabase.storage.from(BUCKET).remove([path]);
    throw error;
  }
  return data;
}

// A link that works for a few minutes, for viewing or downloading one case sheet.
export async function caseSheetUrl(sheet, { download = false } = {}) {
  const supabase = createClient();
  const { data, error } = await supabase.storage
    .from(BUCKET)
    .createSignedUrl(sheet.storage_path, 300, download ? { download: sheet.file_name } : undefined);
  if (error) throw error;
  return data.signedUrl;
}

// Removes the record first (row-level security decides who may), then the file.
export async function deleteCaseSheet(sheet) {
  const supabase = createClient();
  const { error, count } = await supabase.from(TABLE).delete({ count: "exact" }).eq("id", sheet.id);
  if (error) throw error;
  if (count === 0) throw new Error("You can delete only case sheets you uploaded.");
  const removed = await supabase.storage.from(BUCKET).remove([sheet.storage_path]);
  if (removed.error) console.error("Case sheet file was not removed from storage:", removed.error);
}

export async function currentUserId() {
  const supabase = createClient();
  const { data } = await supabase.auth.getUser();
  return data && data.user ? data.user.id : null;
}
