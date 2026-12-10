/* Reasons offered when a follow-up is cancelled (closed as not needed) or when a psychologist decides no further
   follow-up is required. Saved as text with the remarks, so the list can change without touching the database. */

export const FOLLOW_UP_CANCEL_REASONS = [
  "Client declined",
  "Client not reachable",
  "Client feels better, not needed now",
  "Client moved to another clinic or therapist",
  "Cost or affordability",
  "Scheduling conflict",
  "Psychologist advised no follow-up",
  "Other",
];

export const NO_FOLLOW_UP_REASONS = [
  "Goals achieved",
  "Client is stable, review only if needed",
  "Referred to another professional",
  "Client declined further sessions",
  "One-time consultation",
  "Other",
];
