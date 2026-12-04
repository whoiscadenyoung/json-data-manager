import { maxRole, type BaseMemberRow } from "@/lib/store/bases";
import type { MemberProfile, ProjectMemberRow, ProjectRole } from "@/lib/store/project-members";

/** One person with access to a base: their project seat, their base grant, and the effective role (the max). */
export interface BaseAccessRow {
  userId: string;
  profile: MemberProfile;
  projectRole: ProjectRole | undefined;
  baseRole: ProjectRole | undefined;
  effective: ProjectRole;
}

const RANK: Record<ProjectRole, number> = { contributor: 2, manager: 3, owner: 4, viewer: 1 };

/** Project members and base grants merged per person, highest effective role first, then by name. */
export function mergeAccessRows(
  projectMembers: readonly ProjectMemberRow[],
  baseMembers: readonly BaseMemberRow[],
): BaseAccessRow[] {
  const byUser = new Map<string, Omit<BaseAccessRow, "effective">>();
  for (const member of projectMembers) {
    byUser.set(member.userId, {
      baseRole: undefined,
      profile: member.profile,
      projectRole: member.role,
      userId: member.userId,
    });
  }
  for (const member of baseMembers) {
    const existing = byUser.get(member.userId);
    byUser.set(member.userId, {
      baseRole: member.role,
      profile: existing === undefined ? member.profile : existing.profile,
      projectRole: existing === undefined ? undefined : existing.projectRole,
      userId: member.userId,
    });
  }
  const rows: BaseAccessRow[] = [];
  for (const row of byUser.values()) {
    const effective = maxRole(row.projectRole, row.baseRole);
    if (effective !== undefined) {
      rows.push({ ...row, effective });
    }
  }
  return rows.toSorted(
    (left, right) =>
      RANK[right.effective] - RANK[left.effective] ||
      displayName(left).localeCompare(displayName(right)),
  );
}

/** The member's display name (fallback "Member <id prefix>"). */
export function displayName(row: { profile: MemberProfile; userId: string }): string {
  return row.profile.name !== null && row.profile.name !== ""
    ? row.profile.name
    : `Member ${row.userId.slice(0, 8)}`;
}
