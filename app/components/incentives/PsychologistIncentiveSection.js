"use client";

import { useEffect, useState } from "react";
import IncentiveProgressCard from "./IncentiveProgressCard";
import { isCrmAdmin } from "../../lib/incentivesApi";

/* Incentive progress on a psychologist's profile page, for admins only: Completed sessions this clinic month against
   the 110-session monthly goal. The full incentive breakdown is on the Incentives page. */
export default function PsychologistIncentiveSection({ psychologistId }) {
  const [admin, setAdmin] = useState(false);
  const [now] = useState(() => new Date());

  useEffect(() => {
    let cancelled = false;
    isCrmAdmin().then((value) => {
      if (!cancelled) setAdmin(value);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!admin || !psychologistId) return null;
  return (
    <div className="section">
      <IncentiveProgressCard psychologistId={psychologistId} now={now} />
    </div>
  );
}
