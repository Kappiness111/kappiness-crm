/* Staff permissions in the UI come from active CRM staff membership, the same source the database uses
   (public.is_crm_staff() / public.is_crm_admin(): an active public.crm_staff_members row, admin for access_level
   'admin'). The JWT role is NOT used to decide staff actions. Pure module (no imports), unit-tested in Node.

   Fail closed: until membership is known, or if it cannot be read, staff-only buttons are hidden. The database
   refuses unauthorised writes either way; this only keeps the screen honest. */

// membership: { status: 'loading' | 'ready' | 'error', isStaff?: boolean, isAdmin?: boolean }
export function resolveStaffViewer(membership) {
  const ready = Boolean(membership && membership.status === "ready");
  const isStaff = ready && membership.isStaff === true;
  return {
    isStaff,
    isAdmin: isStaff && membership.isAdmin === true,
    membershipChecked: ready,
    membershipError: Boolean(membership && membership.status === "error"),
  };
}

// Results of rpc('is_crm_staff') and rpc('is_crm_admin') -> membership. Anything but a clean `true` means no.
export function membershipFromRpc(staffResult, adminResult) {
  if (!staffResult || staffResult.error) return { status: "error", isStaff: false, isAdmin: false };
  const isStaff = staffResult.data === true;
  const isAdmin = isStaff && Boolean(adminResult) && !adminResult.error && adminResult.data === true;
  return { status: "ready", isStaff, isAdmin };
}

/* What to tell the user about their staff access, or null. Shown when membership could not be verified (staff
   actions are hidden, never granted); nothing is shown while it is still loading or once it is known. */
export function staffAccessNotice(viewer) {
  if (!viewer || !viewer.membershipError) return null;
  return {
    tone: "warning",
    title: "Staff access could not be verified",
    message:
      "Booking and other staff actions are hidden until your CRM staff membership is confirmed. Check your connection and try again. If this keeps happening, ask your clinic administrator to check that your staff account is active.",
  };
}
