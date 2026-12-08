"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import FollowUpsList from "../components/followups/FollowUpsList";
import ReceptionContactList from "../components/followups/ReceptionContactList";
import PageTabs from "../components/PageTabs";
import PageHeader from "../components/ui/PageHeader";
import PsychologistShell from "../components/psychologists/PsychologistShell";
import Toast from "../components/Toast";
import ScheduleBoard from "../components/schedule/ScheduleBoard";
import useStaffContext from "../components/scheduling/useStaffContext";

function FollowUpsView() {
  const router = useRouter();
  const params = useSearchParams();
  const { viewer, psychologistNames, notify, toast } = useStaffContext();
  const [recordView, setRecordView] = useState(() => {
    const requestedView = params.get("view");
    return ["today", "upcoming", "missed"].includes(requestedView) ? requestedView : "today";
  });
  const tabs = [
    { id: "follow-ups", label: "Follow-ups" },
    ...(viewer.isStaff ? [{ id: "contacts", label: "Reception contacts" }, { id: "availability", label: "Availability & leave" }] : []),
  ];
  const requested = params.get("tab");
  const tab = tabs.some((item) => item.id === requested) ? requested : "follow-ups";
  const selectTab = (id) => router.push(id === "follow-ups" ? "/follow-ups" : `/follow-ups?tab=${id}`);
  const openClient = (id) => router.push(`/clients/${id}`);

  return (
    <PsychologistShell activeId="Availability" crumbs={[{ label: "Follow-ups" }]}>
      <PageHeader
        title={tab === "availability" ? "Availability, Leave & Capacity" : tab === "contacts" ? "Reception contacts" : "Follow-ups"}
        description={
          tab === "availability"
            ? "Each psychologist's day as numbered slots: who is booked, which slots are free, who is on leave and how full the clinic is. Select a free slot to book it, a booking to confirm or reschedule it, or a psychologist to mark leave. Weekly working hours are set on each psychologist's profile."
            : tab === "contacts"
              ? "Review clients who are due to be contacted and keep a record of each conversation."
              : "Review and manage next sessions and client contacts by due date."
        }
      />
      <PageTabs items={tabs} activeId={tab} onSelect={selectTab} label="Follow-up sections" />
      {tab === "follow-ups" && (
        <FollowUpsList
          key={params.get("focus") || "all"}
          viewer={viewer}
          psychologistNames={psychologistNames}
          notify={notify}
          onOpenClient={openClient}
          initialFocusId={params.get("focus")}
          recordView={recordView}
          onRecordViewChange={setRecordView}
        />
      )}
      {tab === "contacts" && viewer.isStaff && (
        <ReceptionContactList viewer={viewer} psychologistNames={psychologistNames} notify={notify} onOpenClient={openClient} />
      )}
      {tab === "availability" && viewer.isStaff && (
        <ScheduleBoard viewer={viewer} notify={notify} onOpenClient={openClient} />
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
