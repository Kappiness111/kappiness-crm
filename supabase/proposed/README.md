# Proposed database changes

Files here are kept out of `supabase/migrations/` so the Supabase CLI never treats them as pending. None of them is
applied. Each needs review by the backend owner before it is applied; it then moves into `migrations/` under a
version no other file uses, and `migrations/README.md` is updated.

## In this folder (not applied)

| File | Owner | Reviewer | What it does |
|------|-------|----------|--------------|
| `202611240001_dashboard_views.sql` | Aavani | Aswathy | Four read-only, SECURITY INVOKER views for the main dashboard counts: `dashboard_appointment_daily`, `dashboard_lead_daily`, `dashboard_follow_up_calls`, `dashboard_leave_daily`. No tables, columns, policies or functions change. Select is granted to `authenticated` only. |
| `20261206120000_follow_up_lifecycle_m2_part1.sql` | Aswathy | Aswathy | A missed appointment reopens its follow-up recommendation. Moved here unchanged from `migrations/`: its header says it is not applied and needs approval, and it shared version `20261206120000` with an applied migration, which made the Supabase check fail. Give it a new, unique version when it moves back. Its pinned fingerprints also need review first: the `record_attendance` pin predates `20261204120000` (which redefines it), so it currently refuses to run, and its pinned `sessions` / `appointments` trigger lists do not include the incentive triggers (`sessions_incentive_month_guard`, `zzz_appointments_incentive_reschedule_guard`) if the incentives migration is applied first. |
| `20261218150000_late_arrival_shift.sql` | Aswathy | Aswathy | Task 3, late arrival. New `apply_late_arrival_shift(appointment_id)`, called by the app only from the reception "Arrived" button, right after the arrival is saved (checklist ticks never call it; a Completed appointment cannot trigger it). The delay is the recorded arrival time (`session_checklists.client_arrived_at`) minus the appointment's start, in whole minutes. The same psychologist's later Scheduled / Confirmed appointments that clinic day move by it, in place (same ids and statuses; Scheduled session rows and Pending reminders move with them). Every one is checked first (not started, working hours, blocked periods incl. leave, other bookings, follow-up holds); any conflict refuses the whole shift with each conflict named. Two new columns on `session_checklists` record the shift so the same arrival cannot move anything twice. Until it is applied the app saves arrivals as before and moves nothing. Tests: `supabase/tests/late_arrival_shift_test.sql` (disposable database only), `tests/late-arrival.test.mjs`. |

Until the views are applied, the dashboard calculates the same counts in the browser (`app/lib/dashboardApi.js`
returns null when a view is missing). Tested on a local Postgres with sample rows: clinic-day (Asia/Kolkata)
rollover, Lost leads excluded from follow-up calls, full-day vs part-day leave, `security_invoker=true` on all four.

## Left this folder

- `20261212100000_psychologist_incentives.sql`: now `migrations/20261211184322_psychologist_incentives.sql`, applied
  to production on 11 Dec 2026 (see `migrations/README.md`).
- `20261216120000_lead_previous_client_follow_up_number.sql` (lead management Task 1): now
  `migrations/20261216110000_lead_previous_client_follow_up_number.sql`, applied to production by hand on
  18 Dec 2026. Only its header comments changed.
- `20261216120000_lead_statuses_will_inform_previous_client.sql` (Aavani): the copy kept here was deleted; the
  migration is `migrations/20261216120000_lead_statuses_will_inform_previous_client.sql`, unchanged from `main` and
  applied to production on 18 Dec 2026.
- `20261218120000_individual_counselling_60_minutes.sql` (60 + 0) and its preflight report: dropped and deleted,
  never applied.
- `20261218130000_individual_counselling_60_plus_10.sql`: deleted, never applied. Not needed:
  `migrations/20261216120000` already sets Individual counselling to 60 minutes (gap stays 10).

The order of the three lead migrations and the migration-history step for Task 1 are in `migrations/README.md`
("Lead statuses and follow-up number").

Individual counselling is 60 + 10 on production (checked in the production services table, Dec 2026) and on a fresh
database built from `migrations/`. `supabase/tests/individual_counselling_60_test.sql` checks bookings, follow-up
holds and the gap at 60 + 10 (disposable database only); `tests/appointment-slots.test.mjs` and
`tests/follow-up-booking.test.mjs` check the same in the frontend.
