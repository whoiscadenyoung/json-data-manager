import {
  FIELD_TYPE_INFO,
  jsonSchemaToFields,
  type FieldDef,
  type FieldType,
  type JsonObject,
} from "@caden/data-core/fields";
import { findImportParser, enabledAcceptString } from "@caden/json-cms/react";
import { Button } from "@caden/ui/components/button";
import { Checkbox } from "@caden/ui/components/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@caden/ui/components/dialog";
import { Input } from "@caden/ui/components/input";
import { Label } from "@caden/ui/components/label";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";

import * as basesStore from "@/lib/store/bases";

import type { FieldSpec, ImportPayload } from "../../lib/base-export";
import {
  buildImport,
  defaultPlan,
  jsonRecordsImport,
  previewImport,
  type ColumnAction,
  type SheetPlan,
  type SheetRow,
} from "../../lib/normalizer";
import { useBaseShell } from "../base-context";

const KEEP_TYPES: readonly FieldType[] = [
  "text",
  "long_text",
  "rich_text",
  "number",
  "integer",
  "currency",
  "percent",
  "checkbox",
  "single_select",
  "multi_select",
  "date",
  "datetime",
  "url",
  "email",
  "year_list",
];

const TYPE_LABEL: Record<string, string> = Object.fromEntries(
  Object.values(FIELD_TYPE_INFO).map((info) => [info.type, info.label]),
);

const SELECT =
  "h-8 rounded-md border border-input bg-background px-2 text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

/** A parsed source: sheets of rows for the normalizer, or a ready payload (base export, JSON Schema, JSON records). */
type Source =
  | { kind: "sheets"; sheets: Array<{ name: string; rows: SheetRow[] }> }
  | { kind: "payload"; payload: ImportPayload; note: string };

function specOf(field: FieldDef): FieldSpec {
  const spec: FieldSpec = { key: field.key, name: field.name, type: field.type };
  if (Object.keys(field.config).length > 0) {
    spec.config = field.config;
  }
  if (field.children.length > 0) {
    spec.children = field.children.map(specOf);
  }
  return spec;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A JSON document → what it imports as. */
export function jsonSource(name: string, value: unknown): Source {
  if (isObject(value) && value.format === "bases/1" && Array.isArray(value.tables)) {
    return {
      kind: "payload",
      note: "A base export: its tables, rows and links.",
      payload: value as unknown as ImportPayload,
    };
  }
  if (isObject(value) && (isObject(value.$defs) || isObject(value.properties))) {
    const defs = isObject(value.$defs) ? Object.entries(value.$defs) : [[name, value] as const];
    return {
      kind: "payload",
      note: "A JSON Schema: one empty table per definition (links import as id lists).",
      payload: {
        links: [],
        tables: defs.flatMap(([title, schema], index) =>
          isObject(schema)
            ? [
                {
                  fields: jsonSchemaToFields(schema).fields.map(specOf),
                  ref: `t${String(index)}`,
                  rows: [],
                  title,
                },
              ]
            : [],
        ),
      },
    };
  }
  if (Array.isArray(value) && value.every(isObject)) {
    return {
      kind: "payload",
      note: "JSON records: Objects and Lists stay nested.",
      payload: jsonRecordsImport(name, value),
    };
  }
  throw new Error("That JSON isn't a base export, a JSON Schema or an array of records.");
}

async function readSource(file: File): Promise<Source> {
  const base = file.name.replace(/\.[^.]+$/, "");
  if (file.name.toLowerCase().endsWith(".json")) {
    return jsonSource(base, JSON.parse(await file.text()) as unknown);
  }
  const parser = findImportParser(file);
  if (parser === undefined) {
    throw new Error("That file type can't be imported.");
  }
  const result = await parser.parse(file);
  if (result.sheets.length === 0) {
    const first = result.errors[0];
    throw new Error(first === undefined ? "The file has no rows." : first.message);
  }
  return {
    kind: "sheets",
    sheets: result.sheets.map((sheet) => ({
      name: sheet.name,
      rows: sheet.rows.filter(isObject) as SheetRow[],
    })),
  };
}

function ActionEditor({
  action,
  column,
  onChange,
}: {
  action: ColumnAction;
  column: string;
  onChange: (action: ColumnAction) => void;
}) {
  const kind = action.kind;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <select
        aria-label={`What to do with ${column}`}
        className={SELECT}
        onChange={(event) => {
          const next = event.target.value;
          if (next === "keep") onChange({ kind: "keep", type: "text" });
          else if (next === "link")
            onChange({
              delimiters: ",;\n",
              kind: "link",
              linkTo: "parent",
              parentPattern: false,
              table: column,
            });
          else if (next === "list" || next === "object") onChange({ group: column, kind: next });
          else onChange({ kind: "skip" });
        }}
        value={kind}
      >
        <option value="keep">Keep as field</option>
        <option value="link">Split into linked table</option>
        <option value="list">Group into list</option>
        <option value="object">Group into object</option>
        <option value="skip">Skip</option>
      </select>
      {action.kind === "keep" ? (
        <select
          aria-label={`${column} type`}
          className={SELECT}
          onChange={(event) => {
            const type = KEEP_TYPES.find((candidate) => candidate === event.target.value);
            if (type !== undefined) onChange({ kind: "keep", type });
          }}
          value={action.type}
        >
          {KEEP_TYPES.map((type) => (
            <option key={type} value={type}>
              {TYPE_LABEL[type] ?? type}
            </option>
          ))}
        </select>
      ) : null}
      {action.kind === "link" ? (
        <LinkOptions action={action} column={column} onChange={onChange} />
      ) : null}
      {action.kind === "list" || action.kind === "object" ? (
        <Input
          aria-label={`${column} group`}
          className="h-8 w-40"
          onChange={(event) => {
            onChange({ ...action, group: event.target.value });
          }}
          placeholder="Group name"
          value={action.group}
        />
      ) : null}
    </div>
  );
}

function LinkOptions({
  action,
  column,
  onChange,
}: {
  action: Extract<ColumnAction, { kind: "link" }>;
  column: string;
  onChange: (action: ColumnAction) => void;
}) {
  return (
    <>
      <Input
        aria-label={`${column} linked table`}
        className="h-8 w-36"
        onChange={(event) => {
          onChange({ ...action, table: event.target.value });
        }}
        placeholder="Table"
        value={action.table}
      />
      <Input
        aria-label={`${column} delimiters`}
        className="h-8 w-16 font-mono"
        onChange={(event) => {
          onChange({ ...action, delimiters: event.target.value.replaceAll("\\n", "\n") });
        }}
        title="Split on these characters (\n = new line)"
        value={action.delimiters.replaceAll("\n", "\\n")}
      />
      <label className="flex items-center gap-1 text-xs" htmlFor={`parent-${column}`}>
        <Checkbox
          checked={action.parentPattern}
          id={`parent-${column}`}
          onCheckedChange={(next) => {
            onChange({ ...action, parentPattern: next === true });
          }}
        />
        Parent (children)
      </label>
      <Input
        aria-label={`${column} tag field`}
        className="h-8 w-24"
        onChange={(event) => {
          const field = event.target.value;
          onChange({
            ...action,
            tag:
              field === ""
                ? undefined
                : { field, value: action.tag === undefined ? column : action.tag.value },
          });
        }}
        placeholder="Tag field"
        value={action.tag === undefined ? "" : action.tag.field}
      />
      {action.tag === undefined ? null : (
        <Input
          aria-label={`${column} tag value`}
          className="h-8 w-28"
          onChange={(event) => {
            onChange({
              ...action,
              tag: {
                field: action.tag === undefined ? "" : action.tag.field,
                value: event.target.value,
              },
            });
          }}
          placeholder="Tag value"
          value={action.tag.value}
        />
      )}
    </>
  );
}

/** The column's first non-empty value, shortened. */
function exampleOf(rows: readonly SheetRow[], column: string): string {
  const row = rows.find((candidate) => candidate[column] !== undefined && candidate[column] !== "");
  const value = row === undefined ? "—" : row[column];
  return (typeof value === "string" ? value : JSON.stringify(value)).slice(0, 60);
}

function PlanEditor({
  onChange,
  plan,
  rows,
}: {
  onChange: (plan: SheetPlan) => void;
  plan: SheetPlan;
  rows: readonly SheetRow[];
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-[1fr_2fr] items-center gap-2">
        <Label htmlFor="import-title">Table name</Label>
        <Input
          id="import-title"
          onChange={(event) => {
            onChange({ ...plan, title: event.target.value });
          }}
          value={plan.title}
        />
        <Label htmlFor="import-primary">Each row is named by</Label>
        <select
          className={SELECT}
          id="import-primary"
          onChange={(event) => {
            onChange({ ...plan, primary: event.target.value });
          }}
          value={plan.primary}
        >
          {Object.keys(plan.columns).map((column) => (
            <option key={column} value={column}>
              {column}
            </option>
          ))}
        </select>
      </div>
      <div className="max-h-72 overflow-y-auto rounded-md border" data-testid="import-plan">
        {Object.entries(plan.columns).map(([column, action]) => (
          <div className="flex flex-col gap-1 border-b p-2 last:border-b-0" key={column}>
            <div className="flex items-baseline gap-2">
              <span className="text-sm font-medium">{column}</span>
              <span className="truncate text-xs text-muted-foreground">
                e.g. {exampleOf(rows, column)}
              </span>
            </div>
            {column === plan.primary ? (
              <p className="text-xs text-muted-foreground">The primary field (text).</p>
            ) : (
              <ActionEditor
                action={action}
                column={column}
                onChange={(next) => {
                  onChange({ ...plan, columns: { ...plan.columns, [column]: next } });
                }}
              />
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function Preview({ payload }: { payload: ImportPayload }) {
  const preview = previewImport(payload);
  return (
    <div
      className="flex flex-col gap-2 rounded-md bg-muted/50 p-3 text-sm"
      data-testid="import-preview"
    >
      <p className="font-medium">
        Creates {preview.tables.length} {preview.tables.length === 1 ? "table" : "tables"} and{" "}
        {preview.links} {preview.links === 1 ? "link" : "links"}:
      </p>
      <ul className="flex flex-col gap-1.5">
        {preview.tables.map((table) => (
          <li key={table.ref}>
            <span className="font-medium">{table.title}</span>{" "}
            <span className="text-muted-foreground">
              · {table.rows} rows · {table.fields.join(", ")}
            </span>
            {table.sample.length > 0 ? (
              <p className="truncate text-xs text-muted-foreground">{table.sample.join(" · ")}</p>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Import into this base (design §4/§7): CSV/XLSX through the normalizer
 * (per column keep / split into a linked table / group into a list or
 * object), JSON records (nested fields inferred), a JSON Schema, or a whole
 * base export. Preview first; the import is one change_log batch.
 */
export function ImportDialog({ onOpenChange }: { onOpenChange: (open: boolean) => void }) {
  const { base, refresh } = useBaseShell();
  const queryClient = useQueryClient();
  const [source, setSource] = useState<Source | null>(null);
  const [sheetIndex, setSheetIndex] = useState(0);
  const [plan, setPlan] = useState<SheetPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const sheet = source !== null && source.kind === "sheets" ? source.sheets[sheetIndex] : undefined;
  let payload: ImportPayload | null = null;
  if (source !== null && source.kind === "payload") {
    payload = source.payload;
  } else if (sheet !== undefined && plan !== null) {
    payload = buildImport(sheet.rows, plan);
  }

  const onFile = async (file: File | undefined) => {
    if (file === undefined) {
      return;
    }
    setError(null);
    try {
      const next = await readSource(file);
      setSource(next);
      setSheetIndex(0);
      if (next.kind === "sheets") {
        const first = next.sheets[0];
        setPlan(
          first === undefined ? null : defaultPlan(file.name.replace(/\.[^.]+$/, ""), first.rows),
        );
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The file couldn't be read.");
    }
  };

  const run = async () => {
    if (payload === null) {
      return;
    }
    setBusy(true);
    try {
      const result = await basesStore.importBaseTables({ baseId: base.id, payload });
      await queryClient.invalidateQueries({ queryKey: ["bases"] });
      refresh();
      toast.success(
        `Imported ${String(result.rows)} rows into ${String(Object.keys(result.tables).length)} tables.`,
      );
      onOpenChange(false);
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : "The import failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog onOpenChange={onOpenChange} open>
      <DialogContent className="sm:max-w-3xl" data-testid="import-dialog">
        <DialogHeader>
          <DialogTitle>Import into {base.name}</DialogTitle>
          <DialogDescription>
            CSV or Excel (choose what each column becomes), JSON records, a JSON Schema, or a base
            export. Everything lands as one change you can revert.
          </DialogDescription>
        </DialogHeader>
        <Input
          accept={`${enabledAcceptString()},.json`}
          aria-label="File to import"
          onChange={(event) => {
            const files = event.target.files;
            void onFile(files === null ? undefined : files[0]);
          }}
          type="file"
        />
        {error === null ? null : <p className="text-sm text-destructive">{error}</p>}
        {source !== null && source.kind === "sheets" && source.sheets.length > 1 ? (
          <select
            aria-label="Sheet"
            className={SELECT}
            onChange={(event) => {
              const index = Number(event.target.value);
              setSheetIndex(index);
              const next = source.sheets[index];
              if (next !== undefined) setPlan(defaultPlan(next.name, next.rows));
            }}
            value={sheetIndex}
          >
            {source.sheets.map((entry, index) => (
              <option key={entry.name} value={index}>
                {entry.name} ({entry.rows.length} rows)
              </option>
            ))}
          </select>
        ) : null}
        {source !== null && source.kind === "payload" ? (
          <p className="text-sm text-muted-foreground">{source.note}</p>
        ) : null}
        {sheet !== undefined && plan !== null ? (
          <PlanEditor onChange={setPlan} plan={plan} rows={sheet.rows} />
        ) : null}
        {payload === null ? null : <Preview payload={payload} />}
        <DialogFooter>
          <Button
            onClick={() => {
              onOpenChange(false);
            }}
            type="button"
            variant="outline"
          >
            Cancel
          </Button>
          <Button disabled={payload === null || busy} onClick={() => void run()} type="button">
            {busy ? "Importing…" : "Import"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
