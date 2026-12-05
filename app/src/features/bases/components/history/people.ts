import type { MemberProfile } from "@/lib/store/project-members";

/** Actor id → display name for change log lines ("You", a profile name, or a fallback). */
export function personNamer(
  profiles: readonly MemberProfile[] | undefined,
  userId: string,
): (id: string | null) => string {
  return (id) => {
    if (id === null) {
      return "Someone";
    }
    if (id === userId) {
      return "You";
    }
    const profile = (profiles ?? []).find((candidate) => candidate.id === id);
    return profile === undefined || profile.name === null ? "A member" : profile.name;
  };
}
