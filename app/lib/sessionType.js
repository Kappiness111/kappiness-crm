export const FOLLOW_UP_SESSION_TYPE = "Follow-up";

export function isFollowUpSession(session) {
  return Boolean(session) && session.session_type === FOLLOW_UP_SESSION_TYPE;
}

export function sessionKind(session) {
  if (!session || typeof session.session_type !== "string" || !session.session_type) return { followUp: null, label: null };
  const followUp = isFollowUpSession(session);
  return { followUp, label: followUp ? "Follow-up" : "New Session" };
}
