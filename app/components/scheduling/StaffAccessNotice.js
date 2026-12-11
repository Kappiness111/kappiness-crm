"use client";

import Icon from "../Icon";
import { staffAccessNotice } from "../../lib/staffMembership";

/* Explains why staff actions are missing when CRM staff membership could not be verified (useStaffContext).
   Fails closed: this only explains; it never grants anything. Renders nothing otherwise. */
export default function StaffAccessNotice({ viewer }) {
  const notice = staffAccessNotice(viewer);
  if (!notice) return null;
  return (
    <div className="state" role="alert" style={{ marginBottom: 16 }}>
      <Icon name="alert" />
      <strong>{notice.title}</strong>
      <span>{notice.message}</span>
      {viewer.retryMembership && (
        <button type="button" className="btn btn-sm" onClick={viewer.retryMembership}>
          Check again
        </button>
      )}
    </div>
  );
}
