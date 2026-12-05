"use client";

import { useParams, useRouter } from "next/navigation";
import { Suspense } from "react";
import ClientDetails from "../../components/clients/ClientDetails";
import PsychologistShell from "../../components/psychologists/PsychologistShell";
import Toast from "../../components/Toast";
import StaffAccessNotice from "../../components/scheduling/StaffAccessNotice";
import useStaffContext from "../../components/scheduling/useStaffContext";

function ClientView() {
  const router = useRouter();
  const params = useParams();
  const id = Array.isArray(params.id) ? params.id[0] : params.id;
  const { viewer, psychologists, notify, toast } = useStaffContext();

  return (
    <PsychologistShell activeId="Clients" crumbs={[{ label: "Clients", href: "/clients" }, { label: "Client profile" }]}>
      <StaffAccessNotice viewer={viewer} />
      <ClientDetails
        key={id}
        clientId={id}
        viewer={viewer}
        psychologists={psychologists}
        notify={notify}
        onBack={() => router.push("/clients")}
        onOpenLead={(leadId) => router.push(`/?view=Leads&lead=${encodeURIComponent(leadId)}`)}
        onOpenClient={(otherId) => router.push(`/clients/${encodeURIComponent(otherId)}`)}
      />
      <Toast toast={toast} />
    </PsychologistShell>
  );
}

export default function ClientPage() {
  return (
    <Suspense fallback={null}>
      <ClientView />
    </Suspense>
  );
}
