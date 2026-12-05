import {
  fieldStorage,
  formatValue,
  FIELD_TYPE_INFO,
  sortedChildren,
  type FieldDef,
  type JsonValue,
} from "@caden/data-core/fields";
import { Button } from "@caden/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@caden/ui/components/collapsible";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Pencil, Plus } from "lucide-react";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";

import * as basesStore from "@/lib/store/bases";
import type { BaseTableRow, TableRow } from "@/lib/store/bases";

import {
  columnForField,
  linkCell,
  linkItemsOf,
  linkTargetOf,
  orderedTopFields,
  valueAt,
  type LinkItem,
} from "../../lib/grid-model";
import { listItemOf } from "../../lib/list-items";
import { AddFieldDialog } from "../add-field-dialog";
import { LinkChips, LinkPicker } from "../link-cell";
import type { ConfirmCreate } from "../use-grid-sync";
import { JunctionGrid } from "./junction-grid";
import { ListSubGrid } from "./list-sub-grid";
import { displayText, PropertyEditor } from "./property-editors";
import type { RecordWriter } from "./use-record";

const TYPE_LABEL: Record<string, string> = Object.fromEntries(
  Object.values(FIELD_TYPE_INFO).map((info) => [info.type, info.label]),
);

/** What the property list needs from the page around it. */
export interface RecordContext {
  table: BaseTableRow;
  tables: readonly BaseTableRow[];
  record: TableRow;
  fields: readonly FieldDef[];
  canEditData: boolean;
  canEditSchema: boolean;
  writer: RecordWriter;
  confirmCreate: ConfirmCreate;
  /** Adds a field under an Object or a List's Object item (managers). */
  onAddChild: (parent: FieldDef) => void;
  /** "Who changed this": the last change per field path, as hover text. */
  changedBy?: (path: string) => string | null;
}

function Row({
  changedBy,
  children,
  field,
  wide,
}: {
  changedBy?: string | null;
  children: ReactNode;
  field: FieldDef;
  wide?: boolean;
}) {
  const hover = [TYPE_LABEL[field.type], changedBy].filter(Boolean).join(" · ");
  const label = (
    <div className="pt-1.5 text-xs text-muted-foreground" title={hover}>
      {field.name}
    </div>
  );
  if (wide === true) {
    return (
      <div className="flex flex-col gap-1.5 py-1.5" data-testid={`property-${field.key}`}>
        {label}
        {children}
      </div>
    );
  }
  return (
    <div
      className="grid grid-cols-[minmax(7rem,10rem)_1fr] items-start gap-3 py-1"
      data-testid={`property-${field.key}`}
    >
      {label}
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** A link field: chips (each opens its record) and the record picker. */
function LinkProperty({ ctx, field }: { ctx: RecordContext; field: FieldDef }) {
  const [editing, setEditing] = useState(false);
  const fieldId = field.id ?? "";
  const target = linkTargetOf(field);
  const items: LinkItem[] = (ctx.record.links[fieldId] ?? []).map((link) => ({
    id: link.id,
    label: link.label ?? "Untitled",
  }));
  if (editing && target !== null) {
    return (
      <div className="h-9 rounded-md border">
        <LinkPicker
          canAddOptions={false}
          cell={linkCell(items)}
          column={columnForField(field, [field.key])}
          isEditing
          isFocused
          isSelected={false}
          onCommit={(next) => {
            void ctx.writer.writeLinks({ fieldId, items: linkItemsOf(next), targetId: target });
          }}
          onEditingChange={(open) => {
            if (!open) {
              setEditing(false);
            }
          }}
        />
      </div>
    );
  }
  return (
    <div className="flex min-h-9 items-center gap-2">
      {items.length === 0 ? (
        <span className="text-sm text-muted-foreground">—</span>
      ) : (
        <span className="flex min-w-0 flex-1 flex-wrap gap-1">
          <LinkChips items={items} tableId={target} />
        </span>
      )}
      {ctx.canEditData ? (
        <Button
          aria-label={`Edit ${field.name}`}
          className="ml-auto size-7"
          onClick={() => {
            setEditing(true);
          }}
          size="icon"
          type="button"
          variant="ghost"
        >
          <Pencil className="size-3.5" />
        </Button>
      ) : null}
    </div>
  );
}

const SYSTEM: Partial<Record<FieldDef["type"], keyof TableRow>> = {
  created_by: "created_by",
  created_time: "created_at",
  updated_by: "updated_by",
  updated_time: "updated_at",
};

function computedValue(field: FieldDef, record: TableRow): JsonValue | undefined {
  const system = SYSTEM[field.type];
  if (system !== undefined) {
    const value = record[system];
    return typeof value === "string" ? value : null;
  }
  return record.computed[field.id ?? ""];
}

function AddChildButton({ ctx, parent }: { ctx: RecordContext; parent: FieldDef }) {
  if (!ctx.canEditSchema) {
    return null;
  }
  return (
    <Button
      className="h-7 px-2 text-xs"
      onClick={() => {
        ctx.onAddChild(parent);
      }}
      size="sm"
      type="button"
      variant="ghost"
    >
      <Plus className="size-3.5" />
      Add field
    </Button>
  );
}

/** An Object field: a collapsible section of its child properties. */
function ObjectSection({
  ctx,
  field,
  path,
}: {
  ctx: RecordContext;
  field: FieldDef;
  path: string[];
}) {
  const [open, setOpen] = useState(true);
  return (
    <Collapsible
      className="rounded-md border px-3 py-1"
      data-testid={`section-${field.key}`}
      onOpenChange={setOpen}
      open={open}
    >
      <div className="flex items-center">
        <CollapsibleTrigger
          render={
            <button
              aria-label={field.name}
              className="flex flex-1 items-center gap-1.5 py-1.5 text-left text-sm font-medium"
              type="button"
            />
          }
        >
          <ChevronRight className={open ? "size-4 rotate-90 transition" : "size-4 transition"} />
          {field.name}
        </CollapsibleTrigger>
        <AddChildButton ctx={ctx} parent={field} />
      </div>
      <CollapsibleContent className="pb-2">
        {field.children.length === 0 ? (
          <p className="py-1 text-xs text-muted-foreground">No fields in this section yet.</p>
        ) : (
          <Properties ctx={ctx} fields={sortedChildren(field.children)} path={path} />
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}

/** The junction this link points into, if it is one (rendered as a sub-grid). */
function junctionOf(ctx: RecordContext, field: FieldDef): BaseTableRow | undefined {
  const target = linkTargetOf(field);
  const table = ctx.tables.find((candidate) => candidate.id === target);
  return table !== undefined && table.isJunction && table.id !== ctx.table.id ? table : undefined;
}

function JunctionSection({
  ctx,
  field,
  junction,
}: {
  ctx: RecordContext;
  field: FieldDef;
  junction: BaseTableRow;
}) {
  const backId = field.config.inverse_field_id;
  const fieldsQuery = useQuery(basesStore.listFieldsQueryOptions({ datasetId: junction.id }));
  const backLink = (fieldsQuery.data ?? []).find((candidate) => candidate.id === backId);
  const primary = ctx.fields.find((candidate) => candidate.id === ctx.table.primaryFieldId);
  const label =
    primary === undefined ? "" : displayText(primary, valueAt(ctx.record.data, [primary.key]));
  return (
    <Row field={field} wide>
      {backLink === undefined ? (
        <p className="text-sm text-muted-foreground">Loading {junction.title}…</p>
      ) : (
        <JunctionGrid
          backLink={backLink}
          canEditData={ctx.canEditData}
          confirmCreate={ctx.confirmCreate}
          parentLabel={label}
          recordId={ctx.record.id}
          table={junction}
        />
      )}
    </Row>
  );
}

function LinkRow({ ctx, field }: { ctx: RecordContext; field: FieldDef }) {
  const junction = junctionOf(ctx, field);
  if (junction !== undefined) {
    return <JunctionSection ctx={ctx} field={field} junction={junction} />;
  }
  return (
    <Row field={field}>
      <LinkProperty ctx={ctx} field={field} />
    </Row>
  );
}

function Property({ ctx, field, path }: { ctx: RecordContext; field: FieldDef; path: string[] }) {
  const here = [...path, field.key];
  const storage = fieldStorage(field.type);
  if (field.type === "object") {
    return <ObjectSection ctx={ctx} field={field} path={here} />;
  }
  if (field.type === "link") {
    return <LinkRow ctx={ctx} field={field} />;
  }
  if (field.type === "list") {
    const item = listItemOf(field);
    return (
      <Row field={field} wide>
        {item !== undefined && item.type === "object" ? (
          <div className="-mt-1 flex justify-end">
            <AddChildButton ctx={ctx} parent={item} />
          </div>
        ) : null}
        <ListSubGrid
          canAddOptions={ctx.canEditSchema}
          canEdit={ctx.canEditData}
          field={field}
          key={JSON.stringify(field)}
          onSave={async (items) => await ctx.writer.writeValue(here, items)}
          value={valueAt(ctx.record.data, here)}
        />
      </Row>
    );
  }
  if (storage !== "data") {
    const value = computedValue(field, ctx.record);
    return (
      <Row field={field}>
        <p className="py-1.5 text-sm text-muted-foreground">
          {value === undefined || value === null ? "—" : formatValue(field, value)}
        </p>
      </Row>
    );
  }
  const changedBy = ctx.changedBy === undefined ? null : ctx.changedBy(here.join("."));
  return (
    <Row changedBy={changedBy} field={field} wide={field.type === "rich_text"}>
      <PropertyEditor
        canAddOptions={ctx.canEditSchema}
        canEdit={ctx.canEditData}
        field={field}
        key={`${ctx.record.id}-${here.join(".")}-${JSON.stringify(valueAt(ctx.record.data, here) ?? null)}`}
        onSave={async (value) => await ctx.writer.writeValue(here, value)}
        path={here}
        value={valueAt(ctx.record.data, here)}
      />
    </Row>
  );
}

function Properties({
  ctx,
  fields,
  path,
}: {
  ctx: RecordContext;
  fields: readonly FieldDef[];
  path: string[];
}) {
  return (
    <div className="flex flex-col">
      {fields.map((field) => (
        <Property ctx={ctx} field={field} key={field.id ?? field.key} path={path} />
      ))}
    </div>
  );
}

/** Whether a top-level field renders full width below the compact properties. */
function isWide(ctx: RecordContext, field: FieldDef): boolean {
  return (
    field.type === "rich_text" ||
    field.type === "list" ||
    field.type === "object" ||
    (field.type === "link" && junctionOf(ctx, field) !== undefined)
  );
}

/** The record's title: its primary field's value. */
export function recordTitle(ctx: Pick<RecordContext, "fields" | "record" | "table">): string {
  const primary = ctx.fields.find((field) => field.id === ctx.table.primaryFieldId);
  if (primary === undefined) {
    return "Untitled";
  }
  const value = valueAt(ctx.record.data, [primary.key]);
  return value === undefined || value === null || value === ""
    ? "Untitled"
    : formatValue(primary, value);
}

/**
 * The record peek's body (design §5): a Notion-style property list — compact
 * scalar, link and computed properties first, then rich text, Objects
 * (collapsible sections), Lists and junctions (inline sub-grids).
 */
export function RecordProperties({ ctx }: { ctx: RecordContext }) {
  const ordered = orderedTopFields(ctx.fields, ctx.table.primaryFieldId);
  const compact = ordered.filter((field) => !isWide(ctx, field));
  const wide = ordered.filter((field) => isWide(ctx, field));
  return (
    <div className="flex flex-col gap-3" data-testid="record-properties">
      <Properties ctx={ctx} fields={compact} path={[]} />
      {wide.length > 0 ? (
        <div className="flex flex-col gap-3 border-t pt-3">
          <Properties ctx={ctx} fields={wide} path={[]} />
        </div>
      ) : null}
    </div>
  );
}

/** The add-child-field dialog for an Object section / List item (managers). */
export function AddChildFieldDialog({
  onDone,
  parent,
  table,
  tables,
}: {
  onDone: (saved: boolean) => void;
  parent: FieldDef;
  table: BaseTableRow;
  tables: readonly BaseTableRow[];
}) {
  const [busy, setBusy] = useState(false);
  return (
    <AddFieldDialog
      busy={busy}
      fields={[]}
      onOpenChange={(open) => {
        if (!open) {
          onDone(false);
        }
      }}
      onSubmit={({ config, name, type }) => {
        setBusy(true);
        void basesStore
          .addField({ config, datasetId: table.id, name, parentId: parent.id ?? null, type })
          .then(() => {
            onDone(true);
            return undefined;
          })
          .catch((error: unknown) => {
            setBusy(false);
            toast.error(error instanceof Error ? error.message : "The field wasn't added.");
          });
      }}
      table={table}
      tables={tables}
      where={`inside ${parent.key === "[]" ? "each item" : parent.name}`}
    />
  );
}
