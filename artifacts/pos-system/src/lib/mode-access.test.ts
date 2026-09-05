import assert from "node:assert/strict";
import {
  canAccessBossMode,
  canAccessMenu,
  hasOperationalManagerAccess,
} from "./mode-access.ts";
import type { StaffMember } from "./types.ts";

const captainWithMenu = {
  id: "HOD084",
  name: "Menu Captain",
  role: "captain",
  roles: ["captain"],
  active: true,
  menuAccess: true,
} as StaffMember;

const captainManager = {
  ...captainWithMenu,
  roles: ["captain", "manager"],
} as StaffMember;

const captainBoss = {
  ...captainWithMenu,
  roles: ["captain", "admin"],
} as StaffMember;

assert.equal(canAccessMenu(captainWithMenu), true);
assert.equal(canAccessBossMode(captainWithMenu), false);

assert.equal(hasOperationalManagerAccess(captainManager), true);
assert.equal(canAccessMenu(captainManager), true);
assert.equal(canAccessBossMode(captainManager), false);

assert.equal(canAccessBossMode(captainBoss), true);

console.log("Mode access tests passed");