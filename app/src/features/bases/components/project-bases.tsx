import { Button } from "@caden/ui/components/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@caden/ui/components/empty";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Plus, Table2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { errorMessage } from "@/lib/errors";
import * as basesStore from "@/lib/store/bases";
import type { BaseRow } from "@/lib/store/bases";

import type { BaseDetails } from "./base-details-form";
import { NewBaseDialog } from "./new-base-dialog";

const MANAGER_REASON = "Only project managers and owners can create bases.";

/** One base card: icon, name, description; opens the base. */
function BaseCard({ base }: { base: BaseRow }) {
  return (
    <Link
      className="flex flex-col gap-1 rounded-lg border p-4 hover:bg-muted"
      data-testid="base-card"
      params={{ baseId: base.id, projectId: base.projectId }}
      to="/projects/$projectId/bases/$baseId"
    >
      <span className="flex items-center gap-2">
        <span aria-hidden className="text-xl leading-none">
          {base.icon ?? "🗂️"}
        </span>
        <span className="truncate font-medium">{base.name}</span>
      </span>
      {base.description === null ? null : (
        <span className="line-clamp-2 text-sm text-muted-foreground">{base.description}</span>
      )}
    </Link>
  );
}

/** The project's bases as cards (also embedded at the top of the catalog). */
export function BaseCards({ bases }: { bases: readonly BaseRow[] }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {bases.map((base) => (
        <BaseCard base={base} key={base.id} />
      ))}
    </div>
  );
}

/** Create-a-base flow: the dialog, the RPC, then open the new base. */
function useCreateBase(projectId: string) {
  const queryClient = useQueryClient(),
    navigate = useNavigate(),
    [busy, setBusy] = useState(false),
    create = async (values: BaseDetails): Promise<boolean> => {
      setBusy(true);
      try {
        const baseId = await basesStore.create({
          description: values.description,
          icon: values.icon,
          name: values.name,
          projectId,
        });
        void queryClient.invalidateQueries({ queryKey: ["bases"] });
        void queryClient.invalidateQueries({ queryKey: ["projects"] });
        await navigate({ params: { baseId, projectId }, to: "/projects/$projectId/bases/$baseId" });
        return true;
      } catch (error) {
        toast.error(errorMessage(error, "Creating the base failed."));
        return false;
      } finally {
        setBusy(false);
      }
    };
  return { busy, create };
}

/**
 * The project's Bases section (`/projects/$projectId/bases`): every base the
 * caller can see, and — for project managers and owners — "New base".
 * `startNew` opens the dialog on arrival (the shell's "Add new → Base").
 */
export function ProjectBases({
  canCreate,
  onStartNewHandled,
  projectId,
  startNew,
}: {
  canCreate: boolean;
  onStartNewHandled: () => void;
  projectId: string;
  startNew: boolean;
}) {
  const basesQuery = useQuery(basesStore.listForProjectQueryOptions({ projectId })),
    [open, setOpen] = useState(startNew && canCreate),
    { busy, create } = useCreateBase(projectId),
    bases = basesQuery.data ?? [],
    close = (): void => {
      setOpen(false);
      if (startNew) {
        onStartNewHandled();
      }
    },
    submit = async (values: BaseDetails): Promise<void> => {
      if (await create(values)) {
        setOpen(false);
      }
    };
  return (
    <div className="flex flex-col gap-4 p-6">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Bases</h1>
          <p className="text-sm text-muted-foreground">
            Sets of linked tables, edited and shared together.
          </p>
        </div>
        <Button
          disabled={!canCreate}
          onClick={() => {
            setOpen(true);
          }}
          title={canCreate ? undefined : MANAGER_REASON}
          type="button"
        >
          <Plus className="mr-1 size-4" />
          New base
        </Button>
      </div>
      {basesQuery.isPending ? (
        <p className="text-sm text-muted-foreground">Loading bases…</p>
      ) : null}
      {!basesQuery.isPending && bases.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Table2 />
            </EmptyMedia>
            <EmptyTitle>No bases yet</EmptyTitle>
            <EmptyDescription>
              A base holds related tables — like manufacturers, models and features — linked to each
              other.
            </EmptyDescription>
          </EmptyHeader>
          {canCreate ? (
            <EmptyContent>
              <Button
                onClick={() => {
                  setOpen(true);
                }}
                type="button"
              >
                <Plus className="mr-1 size-4" />
                New base
              </Button>
            </EmptyContent>
          ) : null}
        </Empty>
      ) : (
        <BaseCards bases={bases} />
      )}
      {open ? (
        <NewBaseDialog
          busy={busy}
          onOpenChange={(next) => {
            if (!next) {
              close();
            }
          }}
          onSubmit={(values) => {
            void submit(values);
          }}
        />
      ) : null}
    </div>
  );
}
