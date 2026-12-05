"use client";

import { useCallback, useEffect, useState } from "react";
import { createClient } from "../../../utils/supabase/client";
import { membershipFromRpc } from "../../lib/staffMembership";

/* Reads the signed-in user's active CRM staff membership through the database's own helpers
   (is_crm_staff / is_crm_admin, granted to authenticated). Returns { status, isStaff, isAdmin, retry }.
   retry() checks again (status goes back to 'loading', so nothing is granted meanwhile). */
export default function useStaffMembership() {
  const [membership, setMembership] = useState({ status: "loading", isStaff: false, isAdmin: false });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const supabase = createClient();
    Promise.all([supabase.rpc("is_crm_staff"), supabase.rpc("is_crm_admin")])
      .then(([staff, admin]) => {
        if (staff.error) console.error("Could not check CRM staff membership:", staff.error);
        if (!cancelled) setMembership(membershipFromRpc(staff, admin));
      })
      .catch((error) => {
        console.error("Could not check CRM staff membership:", error);
        if (!cancelled) setMembership({ status: "error", isStaff: false, isAdmin: false });
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const retry = useCallback(() => {
    setMembership({ status: "loading", isStaff: false, isAdmin: false });
    setAttempt((value) => value + 1);
  }, []);

  return { ...membership, retry };
}
