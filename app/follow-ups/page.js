"use client";

import { useRouter } from "next/navigation";
import { Suspense } from "react";
import PageHeader from "../components/ui/PageHeader";
import PsychologistShell from "../components/psychologists/PsychologistShell";
import Toast from "../components/Toast";
import ScheduleBoard from "../components/schedule/ScheduleBoard";
import useStaffContext from "../components/scheduling/useStaffContext";

function FollowUpsView() {
  const router = useRouter();
  const { viewer, notify, toast } = useStaffContext();
  const openClient = (id) => router.push(`/clients/${id}`);

  return (
    <PsychologistShell activeId="Availability" crumbs={[{ label: "Follow-ups" }]}>
      <PageHeader
        title="Follow-ups"
        description="Review psychologists’ daily schedules and manage clinic bookings."
      />
      {viewer.isStaff && (
        <section aria-label="Daily scheduling tools">
          <Suspense fallback={<p className="appt-empty" role="status">Loading daily schedule…</p>}>
            <ScheduleBoard viewer={viewer} notify={notify} onOpenClient={openClient} />
          </Suspense>
        </section>
      )}
      <Toast toast={toast} />
    </PsychologistShell>
  );
}

export default function FollowUpsPage() {
  return <FollowUpsView />;
}
