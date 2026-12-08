"use client";

import { useEffect, useState } from "react";
import IncentiveProgressCard from "./IncentiveProgressCard";
import { isCrmAdmin } from "../../lib/incentivesApi";

/* Incentive progress on a psychologist's profile page, for admins only (the database lets only admins read other
   psychologists' targets). Targets are set in Reports > Incentives. */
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
      <IncentiveProgressCard psychologistId={psychologistId} now={now} forAdmin />
    </div>
  );
}
