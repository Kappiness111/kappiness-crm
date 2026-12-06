"use client";

import { useEffect, useMemo, useState } from "react";
import Dialog from "../Dialog";
import Icon from "../Icon";
import IncentiveProgressCard from "./IncentiveProgressCard";
import { computeProgress, listCompletedSince, listIncentiveTargets, periodNoun, periodRange } from "../../lib/incentivesApi";

/* Top-bar chip for a psychologist: "Incentive 12 / 40". Opens the full progress card.
   Hidden until an admin has set a target (or while the database update is missing). */
export default function IncentiveChip({ psychologistId, now }) {
  const [data, setData] = useState({ target: null, completed: [] });
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!psychologistId) return undefined;
    let cancelled = false;
    async function load() {
      try {
        const targets = await listIncentiveTargets();
        const target = targets.supported ? targets.rows.find((row) => row.psychologist_id === psychologistId) || null : null;
        const completed = target ? await listCompletedSince(periodRange(target.period).start, psychologistId) : [];
        if (!cancelled) setData({ target, completed });
      } catch (error) {
        console.error("Failed to load incentive progress:", error);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [psychologistId]);

  const progress = useMemo(() => (data.target ? computeProgress(data.target, data.completed, now) : null), [data, now]);
  if (!progress) return null;

  return (
    <>
      <button
        type="button"
        className={`btn btn-ghost btn-sm incentive-chip ${progress.pace === "achieved" ? "is-done" : ""}`}
        onClick={() => setOpen(true)}
        title={`Incentive: ${progress.completed} of ${progress.required} sessions completed this ${periodNoun(progress.period)}`}
      >
        <Icon name="checkCircle" />
        <span className="incentive-chip-label">Incentive</span>
        <b className="num">
          {progress.completed}/{progress.required}
        </b>
      </button>
      {open && (
        <Dialog titleId="incentive-dialog-title" title="Your incentive progress" size="md" onClose={() => setOpen(false)}>
          <div className="modal-body">
            <IncentiveProgressCard psychologistId={psychologistId} now={now} />
          </div>
        </Dialog>
      )}
    </>
  );
}
