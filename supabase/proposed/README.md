# Proposed database changes (not applied)

Files here are **not** live and are kept out of `supabase/migrations/` so the Supabase CLI never treats them as
pending. Each one needs review by the backend owner before it is applied, and then moves into `migrations/` with
the status table in `migrations/README.md` updated.

| File | Owner | Reviewer | What it does |
|------|-------|----------|--------------|
| `202611240001_dashboard_views.sql` | Aavani | Aswathy | Four read-only, SECURITY INVOKER views for the main dashboard counts: `dashboard_appointment_daily`, `dashboard_lead_daily`, `dashboard_follow_up_calls`, `dashboard_leave_daily`. No tables, columns, policies or functions change. Select is granted to `authenticated` only. |
| `20261206120000_follow_up_lifecycle_m2_part1.sql` | Aswathy | Aswathy | A missed appointment reopens its follow-up recommendation. Moved here unchanged from `migrations/`: its header says it is not applied and needs approval, and it shared version `20261206120000` with an applied migration, which made the Supabase check fail. Give it a new, unique version when it moves back. |
| `20261212100000_psychologist_incentives.sql` | Aswathy | Aswathy | **Moved to `migrations/` as `20261211184322_psychologist_incentives.sql`: applied to production on 11 Dec 2026 (18:43 UTC) and recorded in its migration history as version `20261211184322`, name `20261212100000_psychologist_incentives`.** The file is unchanged from what production ran (checked against `supabase migration fetch --remote`). Incentive rates, overtime entries, month closings, snapshots and the per-session follow-up ledger: 110 completed sessions in a clinic month earn Rs 5,000 once; per client–psychologist pair, completed follow-ups 6–10 earn Rs 50 each and from the 11th Rs 100 each (replacing the Rs 50), from 1 Dec 2026; overtime Rs 250/hour entered by an admin. No appointment or attendance permission changes (an earlier draft's staff-only appointment trigger was removed). Tests: `supabase/tests/psychologist_incentives_test.sql`, `supabase/tests/psychologist_incentives_concurrency.mjs` (R1–R12) and `supabase/tests/psychologist_attendance_permissions_test.sql`, all on disposable local Postgres only. |

Until the views are applied, the dashboard calculates the same counts in the browser (`app/lib/dashboardApi.js`
returns null when a view is missing). Tested on a local Postgres with sample rows: clinic-day (Asia/Kolkata)
rollover, Lost leads excluded from follow-up calls, full-day vs part-day leave, `security_invoker=true` on all four.
