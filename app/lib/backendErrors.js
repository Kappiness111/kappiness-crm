/* Recognising a database object that is not there yet. A screen whose migration has not been applied gets one of
   these codes: PostgREST cannot find the table or view (PGRST205) or the function (PGRST202), or PostgreSQL reports
   an undefined table (42P01) or function (42883). Kept free of the Supabase client so it can be unit-tested. */

const MISSING_BACKEND = new Set(["PGRST205", "42P01", "PGRST202", "42883"]);

export function isMissingBackend(error) {
  return Boolean(error && MISSING_BACKEND.has(error.code));
}

/* What a screen should do with a failed load: "missing" (the migration is not applied yet: an expected state, shown
   as a neutral notice or by hiding the screen, and not logged) or "error" (a real failure: logged with console.error,
   or the given logger, and shown as an error). */
export function classifyLoadError(error, label, log = console.error) {
  if (isMissingBackend(error)) return "missing";
  log(label, error);
  return "error";
}
