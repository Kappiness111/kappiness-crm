"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import DailyChecklist from "../components/checklist/DailyChecklist";
import DailySessionCounts from "../components/sessions/DailySessionCounts";
import SessionsToolbar, { DEFAULT_SESSION_FILTERS } from "../components/sessions/SessionsToolbar";
import { dateKey } from "../lib/calendar";
import SessionHistory from "../components/checklist/SessionHistory";
import PageTabs from "../components/PageTabs";
import PsychologistShell from "../components/psychologists/PsychologistShell";
import { APPOINTMENT_TABS } from "../lib/navigation";
import Toast from "../components/Toast";
import StaffAccessNotice from "../components/scheduling/StaffAccessNotice";
import useStaffContext from "../components/scheduling/useStaffContext";

function SessionsView() {
  const router = useRouter();
  const params = useSearchParams();
  const { viewer, psychologistNames, notify, toast } = useStaffContext();
  const view = params.get("tab") === "history" ? "history" : "daily";
  // Day heading, range and kind filters (default: Daily, today, All).
  const [filters, setFilters] = useState(() => ({ ...DEFAULT_SESSION_FILTERS, day: dateKey(new Date()) }));
  const setFilter = (field) => (value) => setFilters((current) => ({ ...current, [field]: value }));
  const tabs = [
    { id: "daily", label: "Daily Sessions" },
    { id: "history", label: "Session History" },
  ];

  return (
    <PsychologistShell activeId="Appointments" crumbs={[{ label: "Appointments", href: "/?view=Appointments" }, { label: "Sessions" }]}>
      <StaffAccessNotice viewer={viewer} />
      <PageTabs
        label="Appointments"
        activeId="Sessions"
        onSelect={(id) => router.push(id === "Sessions" ? "/sessions" : `/?view=${id}`)}
        items={APPOINTMENT_TABS}
      />
      <header className="page-head">
        <div>
          <h1>Session Management</h1>
          <p>{view === "history" ? "Find and review appointment records." : "Each client’s sessions and their progress, by day or over a period."}</p>
        </div>
      </header>
      <PageTabs
        items={tabs}
        activeId={view}
        onSelect={(id) => router.push(id === "history" ? "/sessions?tab=history" : "/sessions")}
        label="Session views"
      />
      {view === "history" ? (
        <SessionHistory
          viewer={viewer}
          psychologistNames={psychologistNames}
          notify={notify}
          onOpenClient={(id) => router.push(`/clients/${id}`)}
        />
      ) : (
        <>
          <SessionsToolbar
            day={filters.day}
            range={filters.range}
            kind={filters.kind}
            onDayChange={setFilter("day")}
            onRangeChange={setFilter("range")}
            onKindChange={setFilter("kind")}
            showCounts
          />
          <DailyChecklist
            viewer={viewer}
            psychologistNames={psychologistNames}
            notify={notify}
            onOpenClient={(id) => router.push(`/clients/${id}`)}
            sessionManagement
            day={filters.day}
            range={filters.range}
            kind={filters.kind}
            onDayChange={(day) => setFilters((current) => ({ ...current, day, range: "daily" }))}
          />
          {/* Sessions handled per psychologist on the selected day (total, new, follow-up). */}
          <DailySessionCounts psychologistNames={psychologistNames} title="Sessions per psychologist" day={filters.day} />
        </>
      )}
      <Toast toast={toast} />
    </PsychologistShell>
  );
}

export default function SessionsPage() {
  return (
    <Suspense fallback={null}>
      <SessionsView />
    </Suspense>
  );
}
