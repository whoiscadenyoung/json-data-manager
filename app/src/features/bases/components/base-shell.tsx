import { Button } from "@caden/ui/components/button";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { GitBranch, History, Settings, Upload } from "lucide-react";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";

import { ConfirmDeleteDialog } from "#/components/confirm-delete-dialog";
import { useSession } from "@/integrations/supabase/provider";
import { errorMessage } from "@/lib/errors";
import * as basesStore from "@/lib/store/bases";
import type { BaseRow, BaseTableRow } from "@/lib/store/bases";

import { baseAccess, tableAfterRemoval, type BaseAccess } from "../lib/base-access";
import { BaseShellContext, type BaseShellValue } from "./base-context";
import { BaseSettingsDialog } from "./base-settings-dialog";
import { ActivitySheet } from "./history/activity-sheet";
import { useRevert } from "./history/use-revert";
import { useUndoShortcut } from "./history/use-undo-shortcut";
import { ExportMenu } from "./import/export-menu";
import { ImportDialog } from "./import/import-dialog";
import { NameDialog } from "./name-dialog";
import { TableTabs } from "./table-tabs";
import { VersionsSheet } from "./versions/versions-sheet";

type ShellDialog =
  | { type: "add" }
  | { type: "rename"; table: BaseTableRow }
  | { type: "delete"; table: BaseTableRow }
  | { type: "settings" };

/** Runs one write: toasts the denial/failure, refreshes on success. Returns whether it landed. */
async function runWrite(
  action: () => Promise<number | string>,
  denied: string,
  refresh: () => void,
): Promise<boolean> {
  try {
    const result = await action();
    if (result === 0) {
      toast.error(denied);
      return false;
    }
    refresh();
    return true;
  } catch (error) {
    toast.error(errorMessage(error, "Something went wrong."));
    return false;
  }
}

/** Provides the shell's state (the React Compiler memoizes the value). */
function ShellProvider({ children, value }: { children: ReactNode; value: BaseShellValue }) {
  return <BaseShellContext.Provider value={value}>{children}</BaseShellContext.Provider>;
}

/** The base's icon, name, description and the settings button. */
function BaseHeader({
  base,
  canImport,
  onOpenActivity,
  onOpenImport,
  onOpenSettings,
  onOpenVersions,
  tableId,
}: {
  base: BaseRow;
  canImport: boolean;
  onOpenActivity: () => void;
  onOpenImport: () => void;
  onOpenSettings: () => void;
  onOpenVersions: () => void;
  tableId: string | undefined;
}) {
  return (
    <div className="flex items-center gap-3 px-4 pt-3 pb-2">
      <span aria-hidden className="text-2xl leading-none">
        {base.icon ?? "🗂️"}
      </span>
      <div className="min-w-0 flex-1">
        <h1 className="truncate text-lg font-semibold">{base.name}</h1>
        {base.description === null ? null : (
          <p className="truncate text-sm text-muted-foreground">{base.description}</p>
        )}
      </div>
      {canImport ? (
        <Button onClick={onOpenImport} size="sm" type="button" variant="ghost">
          <Upload className="mr-1 size-3.5" />
          Import
        </Button>
      ) : null}
      <ExportMenu tableId={tableId} />
      <Button onClick={onOpenVersions} size="sm" type="button" variant="ghost">
        <GitBranch className="mr-1 size-3.5" />
        Versions
        {base.lifecycle === "published" ? (
          <span className="ml-1 rounded bg-primary/10 px-1 text-[10px] text-primary">live</span>
        ) : null}
      </Button>
      <Button onClick={onOpenActivity} size="sm" type="button" variant="ghost">
        <History className="mr-1 size-3.5" />
        Activity
      </Button>
      <Button onClick={onOpenSettings} size="sm" type="button" variant="outline">
        <Settings className="mr-1 size-3.5" />
        Base settings
      </Button>
    </div>
  );
}

/** Ctrl/⌘+Z outside the grid: undo my last batch here. */
function UndoShortcut({
  access,
  baseId,
  undo,
  userId,
}: {
  access: BaseAccess;
  baseId: string;
  undo: ReturnType<typeof useRevert>;
  userId: string;
}) {
  useUndoShortcut({ baseId, enabled: access.canEditData, revert: undo.revert, userId });
  return null;
}

/** The base header + tab bar + the shell's dialogs, once the base has loaded. */
function BaseShellBody({
  access,
  base,
  children,
  projectId,
  tables,
  userId,
}: {
  access: BaseAccess;
  base: BaseRow;
  children: ReactNode;
  projectId: string;
  tables: BaseTableRow[];
  userId: string;
}) {
  const queryClient = useQueryClient(),
    navigate = useNavigate(),
    params = useParams({ strict: false }),
    activeId = params.tableId,
    [showHidden, setShowHidden] = useState(false),
    [dialog, setDialog] = useState<ShellDialog>(),
    [busy, setBusy] = useState(false),
    [activityOpen, setActivityOpen] = useState(false),
    [importOpen, setImportOpen] = useState(false),
    [versionsOpen, setVersionsOpen] = useState(false),
    undo = useRevert(),
    refresh = (): void => {
      void queryClient.invalidateQueries({ queryKey: ["bases"] });
      void queryClient.invalidateQueries({ queryKey: ["projects"] });
      void queryClient.invalidateQueries({ queryKey: ["datasets"] });
    },
    close = (): void => {
      setDialog(undefined);
    },
    openTable = async (tableId: string | undefined): Promise<void> => {
      await (tableId === undefined
        ? navigate({
            params: { baseId: base.id, projectId },
            to: "/projects/$projectId/bases/$baseId",
          })
        : navigate({
            params: { baseId: base.id, projectId, tableId },
            to: "/projects/$projectId/bases/$baseId/$tableId",
          }));
    },
    write = async (
      action: () => Promise<number | string>,
      denied: string,
      after?: () => Promise<void>,
    ): Promise<void> => {
      setBusy(true);
      const landed = await runWrite(action, denied, refresh);
      setBusy(false);
      if (landed) {
        close();
        if (after !== undefined) {
          await after();
        }
      }
    };

  return (
    <ShellProvider value={{ access, base, projectId, refresh, tables, userId }}>
      <div className="flex h-full min-h-0 flex-col" data-testid="base-shell">
        <BaseHeader
          base={base}
          canImport={access.canEditSchema}
          onOpenActivity={() => {
            setActivityOpen(true);
          }}
          onOpenImport={() => {
            setImportOpen(true);
          }}
          onOpenVersions={() => {
            setVersionsOpen(true);
          }}
          tableId={activeId}
          onOpenSettings={() => {
            setDialog({ type: "settings" });
          }}
        />
        <TableTabs
          access={access}
          actions={{
            onAddBlank: () => {
              setDialog({ type: "add" });
            },
            onDelete: (table) => {
              setDialog({ table, type: "delete" });
            },
            onRename: (table) => {
              setDialog({ table, type: "rename" });
            },
            onToggleJunction: (table) => {
              void write(
                async () =>
                  await basesStore.setJunction({
                    isJunction: !table.isJunction,
                    tableId: table.id,
                  }),
                "The table wasn't changed. You may not have access.",
              );
            },
          }}
          activeId={activeId}
          baseId={base.id}
          onToggleHidden={() => {
            setShowHidden(!showHidden);
          }}
          projectId={projectId}
          showHidden={showHidden}
          tables={tables}
        />
        <div className="min-h-0 flex-1">{children}</div>
      </div>

      {dialog !== undefined && dialog.type === "add" ? (
        <NameDialog
          busy={busy}
          description="The table starts with one Text field, “Name”. Add more fields from the grid."
          missingMessage="A table needs a name."
          onOpenChange={close}
          onSubmit={(title) => {
            let created = "";
            void write(
              async () => {
                created = await basesStore.createTable({ baseId: base.id, title });
                return created;
              },
              "The table wasn't created. You may not have access.",
              async () => {
                await openTable(created);
              },
            );
          }}
          submitLabel="Create table"
          title="New table"
        />
      ) : null}
      {dialog !== undefined && dialog.type === "rename" ? (
        <NameDialog
          busy={busy}
          description="Renaming keeps the table's rows, fields and links."
          initial={dialog.table.title}
          missingMessage="A table needs a name."
          onOpenChange={close}
          onSubmit={(title) => {
            void write(
              async () => await basesStore.renameTable({ tableId: dialog.table.id, title }),
              "The table wasn't renamed. You may not have access.",
            );
          }}
          submitLabel="Rename"
          title="Rename table"
        />
      ) : null}
      <ConfirmDeleteDialog
        description="Its rows are deleted, and link fields in other tables that point at it are removed. This can't be undone."
        entityLabel="table"
        isPending={busy}
        name={dialog !== undefined && dialog.type === "delete" ? dialog.table.title : undefined}
        onCancel={close}
        onConfirm={() => {
          if (dialog !== undefined && dialog.type === "delete") {
            const next = tableAfterRemoval(tables, dialog.table.id);
            void write(
              async () => await basesStore.removeTable({ tableId: dialog.table.id }),
              "The table wasn't deleted. You may not have access.",
              async () => {
                await openTable(next);
              },
            );
          }
        }}
      />
      <ActivitySheet onOpenChange={setActivityOpen} open={activityOpen} />
      {importOpen ? <ImportDialog onOpenChange={setImportOpen} /> : null}
      <VersionsSheet onOpenChange={setVersionsOpen} open={versionsOpen} />
      <UndoShortcut access={access} baseId={base.id} undo={undo} userId={userId} />
      {undo.dialog}
      {dialog !== undefined && dialog.type === "settings" ? (
        <BaseSettingsDialog
          access={access}
          base={base}
          onDeleted={() => {
            close();
            refresh();
            void navigate({ params: { projectId }, to: "/projects/$projectId/bases" });
          }}
          onOpenChange={close}
          onSaved={refresh}
        />
      ) : null}
    </ShellProvider>
  );
}

/** A base that is missing, hidden, or belongs to another project. */
function BaseNotFound({ projectId }: { projectId: string }) {
  return (
    <div className="flex flex-col items-center gap-3 p-10 text-center">
      <p className="text-lg font-medium">Base not found</p>
      <p className="text-sm text-muted-foreground">
        It may have been deleted, or you don't have access to it.
      </p>
      <Link className="text-sm underline" params={{ projectId }} to="/projects/$projectId/bases">
        All bases
      </Link>
    </div>
  );
}

/**
 * The base page shell (design §2/§5): the base's name and settings, the
 * table tabs, and the table page below (`children`). It reads the base, its
 * tables and the caller's effective role once and shares them through
 * {@link BaseShellContext}.
 */
export function BaseShell({
  baseId,
  children,
  projectId,
}: {
  baseId: string;
  children: ReactNode;
  projectId: string;
}) {
  const { session } = useSession(),
    userId = session === null ? "" : session.user.id,
    baseQuery = useQuery(basesStore.getQueryOptions({ baseId })),
    tablesQuery = useQuery(basesStore.listTablesQueryOptions({ baseId })),
    roleQuery = useQuery({
      ...basesStore.myRoleQueryOptions({ baseId, userId }),
      enabled: userId !== "",
    });
  if (baseQuery.isPending || tablesQuery.isPending || roleQuery.isPending) {
    return (
      <div className="flex min-h-60 items-center justify-center">
        <div className="size-8 animate-spin rounded-full border-b-2 border-primary" />
      </div>
    );
  }
  const base = baseQuery.data;
  if (base === null || base === undefined || base.projectId !== projectId) {
    return <BaseNotFound projectId={projectId} />;
  }
  return (
    <BaseShellBody
      access={baseAccess(roleQuery.data)}
      base={base}
      projectId={projectId}
      tables={tablesQuery.data ?? []}
      userId={userId}
    >
      {children}
    </BaseShellBody>
  );
}
