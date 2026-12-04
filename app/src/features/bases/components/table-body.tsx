import { formatValue, type FieldDef } from "@caden/data-core/fields";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@caden/ui/components/table";
import { useQuery } from "@tanstack/react-query";

import * as basesStore from "@/lib/store/bases";
import type { TableRow as BaseRecord } from "@/lib/store/bases";

import { useBaseShell } from "./base-context";

/** How many rows the read-only preview reads (the editable grid pages properly — phase 3). */
const PREVIEW_LIMIT = 100;

const COMPUTED = new Set(["lookup", "rollup", "count"]);

/** One cell's text: link labels, computed values, or the stored value formatted by the field registry. */
function cellText(field: FieldDef, record: BaseRecord): string {
  const id = field.id ?? "";
  if (field.type === "link") {
    const links = record.links[id] ?? [];
    return links.map((link) => link.label ?? "Untitled").join(", ");
  }
  const value = COMPUTED.has(field.type) ? record.computed[id] : record.data[field.key];
  if (value === undefined || value === null) {
    return "";
  }
  try {
    return formatValue(field, value);
  } catch {
    return typeof value === "string" ? value : JSON.stringify(value);
  }
}

/** Top-level fields, the primary field first. */
function columnsOf(top: readonly FieldDef[], primaryFieldId: string | null): FieldDef[] {
  return [
    ...top.filter((field) => field.id === primaryFieldId),
    ...top.filter((field) => field.id !== primaryFieldId),
  ];
}

/**
 * The table body for phase 2: a read-only list of the table's rows from
 * `table_rows`, one column per top-level field. The editable grid replaces
 * it in phase 3.
 */
export function TableBodyPreview({ tableId }: { tableId: string }) {
  const { tables } = useBaseShell(),
    table = tables.find((candidate) => candidate.id === tableId),
    fieldsQuery = useQuery(basesStore.listFieldsQueryOptions({ datasetId: tableId })),
    rowsQuery = useQuery(
      basesStore.tableRowsQueryOptions({ datasetId: tableId, limit: PREVIEW_LIMIT }),
    );
  if (table === undefined) {
    return (
      <p className="p-6 text-sm text-muted-foreground">
        This table isn't in this base. It may have been deleted.
      </p>
    );
  }
  if (fieldsQuery.isPending || rowsQuery.isPending) {
    return <p className="p-6 text-sm text-muted-foreground">Loading rows…</p>;
  }
  if (rowsQuery.isError || fieldsQuery.isError) {
    return <p className="p-6 text-sm text-destructive">The rows couldn't be loaded.</p>;
  }
  const columns = columnsOf(fieldsQuery.data, table.primaryFieldId),
    page = rowsQuery.data,
    total = page.total ?? page.rows.length;
  return (
    <div className="flex flex-col gap-2 p-4" data-testid="table-body-preview">
      <p className="text-xs text-muted-foreground">
        {total === 1 ? "1 row" : `${total} rows`}
        {page.has_more ? ` · showing the first ${page.rows.length}` : ""} · read-only preview
      </p>
      <div className="overflow-x-auto rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              {columns.map((field) => (
                <TableHead className="whitespace-nowrap" key={field.key}>
                  {field.name}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {page.rows.length === 0 ? (
              <TableRow>
                <TableCell
                  className="py-8 text-center text-muted-foreground"
                  colSpan={Math.max(columns.length, 1)}
                >
                  No rows yet.
                </TableCell>
              </TableRow>
            ) : (
              page.rows.map((record) => (
                <TableRow key={record.id}>
                  {columns.map((field) => (
                    <TableCell className="max-w-72 truncate" key={field.key}>
                      {cellText(field, record)}
                    </TableCell>
                  ))}
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
