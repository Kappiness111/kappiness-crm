# Proposed database changes (not applied)

Files here are **not** live and are kept out of `supabase/migrations/` so the Supabase CLI never treats them as
pending. Each one needs review by the backend owner before it is applied, and then moves into `migrations/` with
the status table in `migrations/README.md` updated.

| File | Owner | Reviewer | What it does |
|------|-------|----------|--------------|
| `202611240001_dashboard_views.sql` | Aavani | Aswathy | Four read-only, SECURITY INVOKER views for the main dashboard counts: `dashboard_appointment_daily`, `dashboard_lead_daily`, `dashboard_follow_up_calls`, `dashboard_leave_daily`. No tables, columns, policies or functions change. Select is granted to `authenticated` only. |
| `20261206120000_follow_up_lifecycle_m2_part1.sql` | Aswathy | Aswathy | A missed appointment reopens its follow-up recommendation. Moved here unchanged from `migrations/`: its header says it is not applied and needs approval, and it shared version `20261206120000` with an applied migration, which made the Supabase check fail. Give it a new, unique version when it moves back. |
| `20261207120000_psychologist_incentives.sql` | Aswathy | Aswathy | Incentive rates, overtime entries, month closings and snapshots. Moved here unchanged from `migrations/`: its header says it is not applied and needs approval, and the Supabase integration would otherwise apply it to production when `main` changes. |

Until the views are applied, the dashboard calculates the same counts in the browser (`app/lib/dashboardApi.js`
returns null when a view is missing). Tested on a local Postgres with sample rows: clinic-day (Asia/Kolkata)
rollover, Lost leads excluded from follow-up calls, full-day vs part-day leave, `security_invoker=true` on all four.
