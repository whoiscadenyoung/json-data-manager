import { Badge } from "@caden/ui/components/badge";
import { Button } from "@caden/ui/components/button";
import { Input } from "@caden/ui/components/input";
import { Label } from "@caden/ui/components/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@caden/ui/components/select";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, UserPlus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { errorMessage } from "@/lib/errors";
import * as basesStore from "@/lib/store/bases";
import {
  listMembersQueryOptions as listProjectMembersQueryOptions,
  ROLE_LABELS,
  type ProjectRole,
} from "@/lib/store/project-members";

import { displayName, mergeAccessRows, type BaseAccessRow } from "../lib/member-rows";

const ROLES: readonly ProjectRole[] = ["owner", "manager", "contributor", "viewer"];
const NONE = "none";
const BASE_ROLE_LABELS: Record<string, string> = { ...ROLE_LABELS, [NONE]: "No base role" };

function isRole(value: unknown): value is ProjectRole {
  return ROLES.some((role) => role === value);
}

/** The owner's add-by-email form: grants a base role to any account (a contractor needs no project seat). */
function AddMemberForm({ baseId, onAdded }: { baseId: string; onAdded: () => void }) {
  const [email, setEmail] = useState(""),
    [role, setRole] = useState<ProjectRole>("contributor"),
    [busy, setBusy] = useState(false),
    submit = async (): Promise<void> => {
      if (email.trim() === "") {
        toast.error("Enter the email of the account to add.");
        return;
      }
      setBusy(true);
      try {
        const member = await basesStore.addMember({ baseId, email: email.trim(), role });
        if (member === null) {
          toast.error("The member wasn't added. You may not manage this base.");
          return;
        }
        toast.success(`Added ${displayName(member)} as ${ROLE_LABELS[role]}.`);
        setEmail("");
        onAdded();
      } catch (error) {
        toast.error(errorMessage(error, "Adding the member failed."));
      } finally {
        setBusy(false);
      }
    };
  return (
    <form
      className="flex flex-wrap items-end gap-2 rounded-lg border p-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="flex min-w-48 flex-1 flex-col gap-1.5">
        <Label htmlFor="base-member-email">Add by email</Label>
        <Input
          autoComplete="off"
          id="base-member-email"
          onChange={(event) => {
            setEmail(event.target.value);
          }}
          placeholder="teammate@example.com"
          type="email"
          value={email}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="base-member-role">Base role</Label>
        <Select
          items={ROLE_LABELS}
          onValueChange={(value) => {
            if (isRole(value)) {
              setRole(value);
            }
          }}
          value={role}
        >
          <SelectTrigger className="w-36" id="base-member-role">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {ROLES.map((option) => (
              <SelectItem key={option} value={option}>
                {ROLE_LABELS[option]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <Button disabled={busy} type="submit">
        {busy ? (
          <Loader2 className="mr-2 size-4 animate-spin" />
        ) : (
          <UserPlus className="mr-2 size-4" />
        )}
        Add
      </Button>
    </form>
  );
}

/** One person: name, project seat, base role (a select for owners), effective role. */
function AccessRow({
  baseId,
  canManage,
  onChanged,
  row,
}: {
  baseId: string;
  canManage: boolean;
  onChanged: () => void;
  row: BaseAccessRow;
}) {
  const [busy, setBusy] = useState(false),
    change = async (value: string): Promise<void> => {
      setBusy(true);
      try {
        const affected = isRole(value)
          ? await basesStore.setMemberRole({ baseId, role: value, userId: row.userId })
          : await basesStore.removeMember({ baseId, userId: row.userId });
        if (affected === 0) {
          toast.error("Nothing changed. You may not manage this base.");
          return;
        }
        onChanged();
      } catch (error) {
        toast.error(errorMessage(error, "Changing the base role failed."));
      } finally {
        setBusy(false);
      }
    };
  return (
    <li className="flex items-center gap-3 py-2" data-testid="base-access-row">
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{displayName(row)}</p>
        <p className="truncate text-xs text-muted-foreground">
          {row.projectRole === undefined
            ? "Not a project member"
            : `Project ${ROLE_LABELS[row.projectRole].toLowerCase()}`}
        </p>
      </div>
      {canManage ? (
        <Select
          disabled={busy}
          items={BASE_ROLE_LABELS}
          onValueChange={(value) => {
            if (typeof value === "string") {
              void change(value);
            }
          }}
          value={row.baseRole ?? NONE}
        >
          <SelectTrigger aria-label={`Base role for ${displayName(row)}`} className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>No base role</SelectItem>
            {ROLES.map((option) => (
              <SelectItem key={option} value={option}>
                {ROLE_LABELS[option]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : row.baseRole === undefined ? null : (
        <Badge variant="outline">Base {ROLE_LABELS[row.baseRole].toLowerCase()}</Badge>
      )}
      <Badge className="w-24 justify-center" variant="secondary">
        {ROLE_LABELS[row.effective]}
      </Badge>
    </li>
  );
}

/**
 * Who can use this base (§9): every project member keeps their project role
 * here, and a base role can raise it for this base only (effective role =
 * the higher of the two). Owners add people by email and set base roles;
 * everyone else reads the list.
 */
export function BaseMembersPanel({
  baseId,
  canManage,
  projectId,
}: {
  baseId: string;
  canManage: boolean;
  projectId: string;
}) {
  const queryClient = useQueryClient(),
    projectMembers = useQuery(listProjectMembersQueryOptions({ projectId })),
    baseMembers = useQuery(basesStore.listMembersQueryOptions({ baseId })),
    rows = mergeAccessRows(projectMembers.data ?? [], baseMembers.data ?? []),
    refresh = (): void => {
      void queryClient.invalidateQueries({ queryKey: ["bases"] });
    };
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">
        Project members keep their project role in this base. A base role gives someone more access
        here only — the higher role wins.
      </p>
      {canManage ? <AddMemberForm baseId={baseId} onAdded={refresh} /> : null}
      {projectMembers.isPending || baseMembers.isPending ? (
        <p className="text-sm text-muted-foreground">Loading members…</p>
      ) : (
        <ul className="divide-y">
          {rows.map((row) => (
            <AccessRow
              baseId={baseId}
              canManage={canManage}
              key={row.userId}
              onChanged={refresh}
              row={row}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
