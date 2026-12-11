"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import FollowUpsList from "../components/followups/FollowUpsList";
import PageTabs from "../components/PageTabs";
import PsychologistShell from "../components/psychologists/PsychologistShell";
import ScheduleBoard from "../components/schedule/ScheduleBoard";
import Toast from "../components/Toast";
import StaffAccessNotice from "../components/scheduling/StaffAccessNotice";
import useStaffContext from "../components/scheduling/useStaffContext";
import { dateKey } from "../lib/calendar";

function FollowUpsView() {
  const router = useRouter();
  const params = useSearchParams();
  const { viewer, psychologistNames, notify, toast } = useStaffContext();
  const [recordView, setRecordView] = useState("all");
  const localToday = dateKey(new Date());
  const openClient = (id) => router.push(`/clients/${id}`);
  const tabs = [
    ...(viewer.isStaff ? [{ id: "schedule", label: "Daily schedule" }] : []),
    { id: "follow-ups", label: "Follow-up records" },
  ];
  const requested = params.get("tab");
  const tab = tabs.some((item) => item.id === requested) ? requested : viewer.isStaff ? "schedule" : "follow-ups";
  const selectTab = (id) => router.push(id === "schedule" ? "/follow-ups" : `/follow-ups?tab=${id}`);

  return (
    <PsychologistShell activeId={tab === "schedule" ? "Availability" : "FollowUpSessions"} crumbs={[{ label: "Follow-ups" }]}>
      <StaffAccessNotice viewer={viewer} />
      <header className="page-head">
        <div>
          <h1>Follow-ups</h1>
          <p>Book follow-ups and manage each psychologist&apos;s day, or review follow-up records and client contact history.</p>
        </div>
      </header>
      <PageTabs items={tabs} activeId={tab} onSelect={selectTab} label="Follow-up views" />
      {tab === "schedule" && viewer.isStaff && (
        <section aria-label="Daily scheduling tools">
          <Suspense fallback={<p className="appt-empty" role="status">Loading daily schedule…</p>}>
            <ScheduleBoard viewer={viewer} notify={notify} onOpenClient={openClient} />
          </Suspense>
        </section>
      )}
      {tab === "follow-ups" && (
        <FollowUpsList
          key={params.get("focus") || "all"}
          viewer={viewer}
          psychologistNames={psychologistNames}
          notify={notify}
          onOpenClient={openClient}
          recordView={recordView}
          onRecordViewChange={setRecordView}
          localToday={localToday}
          initialFocusId={params.get("focus")}
        />
      )}
      <Toast toast={toast} />
    </PsychologistShell>
  );
}

export default function FollowUpsPage() {
  return (
    <Suspense fallback={null}>
      <FollowUpsView />
    </Suspense>
  );
}
