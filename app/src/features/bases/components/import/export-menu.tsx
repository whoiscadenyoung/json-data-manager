import { Button } from "@caden/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@caden/ui/components/dropdown-menu";
import { useQueryClient } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import * as basesStore from "@/lib/store/bases";

import {
  baseJsonSchema,
  baseSheets,
  buildBaseExport,
  recordsJson,
  type Sheet,
  type TableMaterial,
} from "../../lib/base-export";
import { useBaseShell } from "../base-context";

function slug(title: string): string {
  return (
    title
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/g, "-")
      .replaceAll(/^-+|-+$/g, "") || "base"
  );
}

function download(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function downloadJson(value: unknown, filename: string): void {
  download(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }), filename);
}

async function downloadWorkbook(sheets: readonly Sheet[], filename: string): Promise<void> {
  const ExcelJS = await import("exceljs");
  const workbook = new ExcelJS.Workbook();
  const used = new Set<string>();
  for (const sheet of sheets) {
    let name = sheet.name.replaceAll(/[\\/?*[\]:]/g, " ").slice(0, 31) || "Sheet";
    for (let n = 2; used.has(name.toLowerCase()); n += 1) {
      name = `${name.slice(0, 28)} ${String(n)}`;
    }
    used.add(name.toLowerCase());
    const worksheet = workbook.addWorksheet(name);
    const columns = [...new Set(sheet.rows.flatMap((row) => Object.keys(row)))];
    worksheet.columns = columns.map((column) => ({ header: column, key: column }));
    worksheet.addRows(sheet.rows);
  }
  const buffer = await workbook.xlsx.writeBuffer();
  download(
    new Blob([buffer], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }),
    filename,
  );
}

/**
 * Base exports (design §4): the whole base as re-importable JSON, its JSON
 * Schema 2020-12, an Excel workbook (one sheet per table and per list of
 * objects), or the current table's records with links expanded.
 */
export function ExportMenu({ tableId }: { tableId?: string }) {
  const { base, tables } = useBaseShell();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);

  const materials = async (withRows: boolean): Promise<TableMaterial[]> =>
    await Promise.all(
      tables.map(async (table) => ({
        fields: await queryClient.fetchQuery(
          basesStore.listFieldsQueryOptions({ datasetId: table.id }),
        ),
        rows: withRows ? await basesStore.fetchAllRows({ datasetId: table.id }) : [],
        table,
      })),
    );

  const run = async (kind: "base" | "schema" | "xlsx" | "records") => {
    setBusy(true);
    try {
      const name = slug(base.name);
      if (kind === "schema") {
        downloadJson(baseJsonSchema(base.name, await materials(false)), `${name}.schema.json`);
      } else if (kind === "base") {
        downloadJson(buildBaseExport(base.name, await materials(true)), `${name}.base.json`);
      } else if (kind === "xlsx") {
        await downloadWorkbook(baseSheets(await materials(true)), `${name}.xlsx`);
      } else if (tableId !== undefined) {
        const table = tables.find((candidate) => candidate.id === tableId);
        downloadJson(
          recordsJson(tableId, await materials(true), 2),
          `${slug(table === undefined ? name : table.title)}.json`,
        );
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "The export failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button disabled={busy} size="sm" type="button" variant="ghost">
            <Download className="mr-1 size-3.5" />
            {busy ? "Exporting…" : "Export"}
          </Button>
        }
      />
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Whole base</DropdownMenuLabel>
          <DropdownMenuItem onClick={() => void run("base")}>JSON (re-importable)</DropdownMenuItem>
          <DropdownMenuItem onClick={() => void run("xlsx")}>Excel workbook</DropdownMenuItem>
          <DropdownMenuItem onClick={() => void run("schema")}>JSON Schema</DropdownMenuItem>
        </DropdownMenuGroup>
        {tableId === undefined ? null : (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel>This table</DropdownMenuLabel>
              <DropdownMenuItem onClick={() => void run("records")}>
                Records, links expanded 2 levels
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
