import {
  fieldTreeFromRows,
  formatValue,
  sortedChildren,
  type FieldDef,
} from "@caden/data-core/fields";
import { Badge } from "@caden/ui/components/badge";
import { Button } from "@caden/ui/components/button";
import { Input } from "@caden/ui/components/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@caden/ui/components/sheet";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, GitCompare, Rocket } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import * as basesStore from "@/lib/store/bases";
import type { BaseVersionRow, TableRow } from "@/lib/store/bases";

import { buildBaseExport, type TableMaterial } from "../../lib/base-export";
import { describeRow } from "../../lib/change-text";
import { useBaseShell } from "../base-context";
import { useFieldNames } from "../history/use-field-names";

function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

/** Every frozen row of a version's table (pages to exhaustion). */
async function frozenRows(versionId: string, datasetId: string): Promise<TableRow[]> {
  const rows: TableRow[] = [];
  for (let offset = 0; ; offset += 1000) {
    const page = await basesStore.baseVersionRows({ datasetId, limit: 1000, offset, versionId });
    rows.push(
      ...page.rows.map((row) => ({
        ...row,
        computed: {},
        created_at: "",
        created_by: null,
        updated_at: "",
        updated_by: null,
      })),
    );
    if (page.rows.length < 1000) {
      return rows;
    }
  }
}

/** A published version as the re-importable base export (exports pin a version, design §8). */
async function exportVersion(
  baseName: string,
  version: BaseVersionRow,
  tables: readonly basesStore.BaseVersionTableRow[],
): Promise<void> {
  const materials: TableMaterial[] = await Promise.all(
    tables.map(async (table) => ({
      fields: fieldTreeFromRows(table.fields),
      rows: await frozenRows(version.id, table.datasetId),
      table: {
        baseId: version.baseId,
        createdAt: "",
        description: null,
        entryCount: 0,
        id: table.datasetId,
        isJunction: false,
        primaryFieldId: table.primaryFieldId,
        title: table.title,
      },
    })),
  );
  const blob = new Blob(
    [JSON.stringify(buildBaseExport(`${baseName} ${version.label}`, materials), null, 2)],
    {
      type: "application/json",
    },
  );
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${baseName.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-")}-${version.label}.base.json`;
  document.body.append(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** The frozen rows of one table of a version (read-only). */
function FrozenTable({ version }: { version: BaseVersionRow }) {
  const tables = useQuery(basesStore.baseVersionTablesQueryOptions({ versionId: version.id }));
  const [tableId, setTableId] = useState<string | null>(null);
  const table =
    (tables.data ?? []).find((candidate) => candidate.datasetId === tableId) ??
    (tables.data ?? [])[0];
  const tableKey = table === undefined ? "" : table.datasetId;
  const rows = useQuery({
    enabled: table !== undefined,
    queryFn: async () =>
      await basesStore.baseVersionRows({
        datasetId: tableKey,
        limit: 50,
        versionId: version.id,
      }),
    queryKey: ["bases", "versionRows", version.id, tableKey],
  });
  if (table === undefined) {
    return <p className="text-xs text-muted-foreground">Loading the snapshot…</p>;
  }
  const fields: FieldDef[] = sortedChildren(fieldTreeFromRows(table.fields)).slice(0, 4);
  return (
    <div className="flex flex-col gap-2" data-testid="frozen-table">
      <div className="flex flex-wrap gap-1">
        {(tables.data ?? []).map((candidate) => (
          <Button
            className="h-6 px-2 text-xs"
            key={candidate.datasetId}
            onClick={() => {
              setTableId(candidate.datasetId);
            }}
            size="sm"
            type="button"
            variant={candidate.datasetId === table.datasetId ? "secondary" : "ghost"}
          >
            {candidate.title}
          </Button>
        ))}
      </div>
      <table className="w-full text-xs">
        <thead>
          <tr className="text-left text-muted-foreground">
            {fields.map((field) => (
              <th className="pb-1 font-normal" key={field.key}>
                {field.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {(rows.data === undefined ? [] : rows.data.rows).map((row) => (
            <tr className="border-t" key={row.id}>
              {fields.map((field) => {
                const links = row.links[field.id ?? ""];
                const value = row.data[field.key];
                return (
                  <td className="max-w-32 truncate py-1 pr-2" key={field.key}>
                    {field.type === "link"
                      ? (links ?? []).map((link) => link.label ?? "").join(", ")
                      : value === undefined || value === null
                        ? ""
                        : formatValue(field, value)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.data !== undefined && rows.data.total > rows.data.rows.length ? (
        <p className="text-xs text-muted-foreground">
          First {rows.data.rows.length} of {rows.data.total} rows.
        </p>
      ) : null}
    </div>
  );
}

/** What changed since a version (the change_log between its mark and now). */
function Diff({ version }: { version: BaseVersionRow }) {
  const { base, tables } = useBaseShell();
  const fieldName = useFieldNames(tables);
  const diff = useQuery({
    queryFn: async () =>
      await basesStore.baseVersionDiff({
        baseId: base.id,
        fromVersionId: version.id,
        toVersionId: null,
      }),
    queryKey: ["bases", "versionDiff", version.id],
  });
  if (diff.data === undefined) {
    return <p className="text-xs text-muted-foreground">Comparing…</p>;
  }
  if (diff.data.total === 0) {
    return <p className="text-xs text-muted-foreground">Nothing changed since {version.label}.</p>;
  }
  const title = (id: string) => {
    const match = tables.find((t) => t.id === id);
    return match === undefined ? "Base" : match.title;
  };
  return (
    <div className="flex flex-col gap-1.5 text-xs" data-testid="version-diff">
      <p className="font-medium">
        {diff.data.total} {diff.data.total === 1 ? "change" : "changes"} since {version.label}:
      </p>
      <p className="text-muted-foreground">
        {Object.entries(diff.data.by_table)
          .map(
            ([table, ops]) =>
              `${title(table)} (${Object.entries(ops)
                .map(([op, n]) => `${String(n)} ${op}`)
                .join(", ")})`,
          )
          .join(" · ")}
      </p>
      <ul className="max-h-48 overflow-y-auto">
        {diff.data.rows.slice(-50).map((row) => (
          <li className="truncate" key={row.id}>
            {title(row.dataset_id ?? "")}: {describeRow(row, fieldName)}
          </li>
        ))}
      </ul>
    </div>
  );
}

function VersionItem({ version }: { version: BaseVersionRow }) {
  const { base } = useBaseShell();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState<"rows" | "diff" | null>(null);
  return (
    <li className="flex flex-col gap-2 rounded-md border p-3" data-testid="base-version">
      <div className="flex items-center gap-2">
        <Badge variant="outline">v{version.number}</Badge>
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{version.label}</span>
        <span className="text-xs text-muted-foreground">
          {new Date(version.createdAt).toLocaleString()}
        </span>
      </div>
      <div className="flex flex-wrap gap-1">
        <Button
          className="h-7 px-2 text-xs"
          onClick={() => {
            setOpen(open === "rows" ? null : "rows");
          }}
          size="sm"
          type="button"
          variant={open === "rows" ? "secondary" : "ghost"}
        >
          View
        </Button>
        <Button
          className="h-7 px-2 text-xs"
          onClick={() => {
            setOpen(open === "diff" ? null : "diff");
          }}
          size="sm"
          type="button"
          variant={open === "diff" ? "secondary" : "ghost"}
        >
          <GitCompare className="size-3.5" />
          Changes since
        </Button>
        <Button
          className="h-7 px-2 text-xs"
          onClick={() => {
            void queryClient
              .fetchQuery(basesStore.baseVersionTablesQueryOptions({ versionId: version.id }))
              .then(async (tables) => await exportVersion(base.name, version, tables))
              .catch((error: unknown) => {
                toast.error(messageOf(error, "The export failed."));
              });
          }}
          size="sm"
          type="button"
          variant="ghost"
        >
          <Download className="size-3.5" />
          Export
        </Button>
      </div>
      {open === "rows" ? <FrozenTable version={version} /> : null}
      {open === "diff" ? <Diff version={version} /> : null}
    </li>
  );
}

/**
 * Base versions (design §8): publish the whole base as one snapshot (every
 * table's rows, fields and links at one change_log mark), browse a version,
 * see what changed since it, export it. Each table's frozen rows are an
 * ordinary dataset version tagged `base:<n>`, so maps, apps and view inputs
 * pin a base version through the version pickers they already have.
 */
export function VersionsSheet({
  onOpenChange,
  open,
}: {
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  const { access, base, refresh } = useBaseShell();
  const queryClient = useQueryClient();
  const versions = useQuery({
    ...basesStore.listBaseVersionsQueryOptions({ baseId: base.id }),
    enabled: open,
  });
  const [label, setLabel] = useState("");
  const latest = versions.data === undefined ? undefined : versions.data[0];
  const nextNumber = (latest === undefined ? 0 : latest.number) + 1;
  const [busy, setBusy] = useState(false);
  const publish = async () => {
    setBusy(true);
    try {
      await basesStore.publishBase({ baseId: base.id, label });
      setLabel("");
      await queryClient.invalidateQueries({ queryKey: ["bases", "versions"] });
      refresh();
      toast.success("Published a new version.");
    } catch (error) {
      toast.error(messageOf(error, "The base wasn't published."));
    } finally {
      setBusy(false);
    }
  };
  const unpublish = async () => {
    try {
      await basesStore.unpublishBase({ baseId: base.id });
      refresh();
      toast.success("Back to draft. Versions are kept.");
    } catch (error) {
      toast.error(messageOf(error, "The base wasn't unpublished."));
    }
  };
  return (
    <Sheet onOpenChange={onOpenChange} open={open}>
      <SheetContent
        className="w-full overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-lg"
        data-testid="versions-sheet"
        side="right"
      >
        <SheetHeader>
          <SheetTitle>
            Versions{" "}
            {base.lifecycle === "published" ? (
              <Badge className="ml-1">Published</Badge>
            ) : (
              <Badge className="ml-1" variant="outline">
                Draft
              </Badge>
            )}
          </SheetTitle>
          <SheetDescription>
            A version freezes every table, field and link of {base.name} at once. Published maps,
            apps and exports pin a version; the draft stays live.
          </SheetDescription>
        </SheetHeader>
        <div className="flex flex-col gap-3 px-4 pb-6">
          {access.canEditSchema ? (
            <div className="flex items-center gap-2">
              <Input
                aria-label="Version label"
                className="h-8"
                onChange={(event) => {
                  setLabel(event.target.value);
                }}
                placeholder={`v${String(nextNumber)}`}
                value={label}
              />
              <Button disabled={busy} onClick={() => void publish()} size="sm" type="button">
                <Rocket className="size-3.5" />
                {busy ? "Publishing…" : "Publish version"}
              </Button>
              {base.lifecycle === "published" ? (
                <Button onClick={() => void unpublish()} size="sm" type="button" variant="ghost">
                  Unpublish
                </Button>
              ) : null}
            </div>
          ) : null}
          {versions.data !== undefined && versions.data.length === 0 ? (
            <p className="text-sm text-muted-foreground">No versions yet.</p>
          ) : null}
          <ul className="flex flex-col gap-2">
            {(versions.data ?? []).map((version) => (
              <VersionItem key={version.id} version={version} />
            ))}
          </ul>
        </div>
      </SheetContent>
    </Sheet>
  );
}
