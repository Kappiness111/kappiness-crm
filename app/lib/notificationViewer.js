/* Who the notification bell is loading for. Every notification source is staff / psychologist data that only the
   `authenticated` role may read; a request sent without a session runs as `anon`, which has no grant on those tables
   (for example "permission denied for table leads"). So the bell loads nothing without a signed-in session.
   session: from supabase.auth.getSession() (or null). nameOf(user): display name for the account.
   Returns { id, name } for a signed-in account, or null when there is no usable session. */
export function notificationViewer(session, nameOf = () => "") {
  const user = session && session.user;
  if (!user || typeof user.id !== "string" || !user.id) return null;
  return { id: user.id, name: nameOf(user) };
}
