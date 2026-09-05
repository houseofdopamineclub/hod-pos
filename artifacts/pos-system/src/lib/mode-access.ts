import type { StaffMember, StaffRole } from "./types";

export function staffRoles(staff: StaffMember | null): Set<StaffRole> {
  if (!staff) return new Set();
  return new Set(
    staff.roles && staff.roles.length > 0 ? staff.roles : [staff.role],
  );
}

export function hasOperationalManagerAccess(staff: StaffMember | null): boolean {
  const roles = staffRoles(staff);
  return roles.has("admin") || roles.has("manager");
}

export function canAccessBossMode(staff: StaffMember | null): boolean {
  return staffRoles(staff).has("admin");
}

export function canAccessMenu(staff: StaffMember | null): boolean {
  return hasOperationalManagerAccess(staff) || staff?.menuAccess === true;
}