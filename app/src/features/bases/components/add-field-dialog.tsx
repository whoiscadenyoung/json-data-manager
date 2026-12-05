import type { FieldDef, FieldType, JsonObject, RollupFn } from "@caden/data-core/fields";
import { Checkbox } from "@caden/ui/components/checkbox";
import { Input } from "@caden/ui/components/input";
import { Label } from "@caden/ui/components/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@caden/ui/components/select";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import * as basesStore from "@/lib/store/bases";
import type { BaseTableRow } from "@/lib/store/bases";

import {
  computedConfig,
  defaultInverseName,
  isComputedType,
  linkConfig,
  linkFieldsOf,
  lookupTargetsOf,
  ROLLUP_LABELS,
  ROLLUP_OPTIONS,
} from "../lib/field-config";
import { ADDABLE_TYPES, linkTargetOf } from "../lib/grid-model";
import { FormDialog, TypeSelect } from "./grid-dialogs";

/** A plain id → label select (base-ui Select needs `items` to show labels). */
function PickSelect({
  id,
  label,
  onChange,
  options,
  placeholder,
  value,
}: {
  id: string;
  label: string;
  onChange: (value: string) => void;
  options: ReadonlyArray<{ value: string; label: string }>;
  placeholder: string;
  value: string | null;
}) {
  const items = Object.fromEntries(options.map((option) => [option.value, option.label]));
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Select
        items={items}
        onValueChange={(next) => {
          if (typeof next === "string") {
            onChange(next);
          }
        }}
        value={value}
      >
        <SelectTrigger className="w-full" id={id}>
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function CheckRow({
  checked,
  id,
  label,
  onChange,
}: {
  checked: boolean;
  id: string;
  label: string;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-center gap-2">
      <Checkbox
        checked={checked}
        id={id}
        onCheckedChange={(next) => {
          onChange(next === true);
        }}
      />
      <Label className="font-normal" htmlFor={id}>
        {label}
      </Label>
    </div>
  );
}

interface LinkDraft {
  targetId: string | null;
  many: boolean;
  inverseMany: boolean;
  /** null = still the suggested name. */
  inverseName: string | null;
}

function LinkSection({
  draft,
  fieldName,
  onChange,
  table,
  tables,
}: {
  draft: LinkDraft;
  fieldName: string;
  onChange: (draft: LinkDraft) => void;
  table: BaseTableRow;
  tables: readonly BaseTableRow[];
}) {
  const target = tables.find((candidate) => candidate.id === draft.targetId);
  const targetTitle = target === undefined ? "linked" : target.title;
  const suggested =
    draft.targetId === null
      ? ""
      : defaultInverseName({
          fieldName,
          sourceId: table.id,
          sourceTitle: table.title,
          targetId: draft.targetId,
        });
  return (
    <div className="flex flex-col gap-3">
      <PickSelect
        id="link-target"
        label="Links to"
        onChange={(targetId) => {
          onChange({ ...draft, targetId });
        }}
        options={tables.map((candidate) => ({
          label: candidate.id === table.id ? `${candidate.title} (this table)` : candidate.title,
          value: candidate.id,
        }))}
        placeholder="Choose a table"
        value={draft.targetId}
      />
      <CheckRow
        checked={draft.many}
        id="link-many"
        label={`Each ${table.title} row can link to several ${targetTitle} records`}
        onChange={(many) => {
          onChange({ ...draft, many });
        }}
      />
      <CheckRow
        checked={draft.inverseMany}
        id="link-inverse-many"
        label={`Each ${targetTitle} record can be linked from several ${table.title} rows`}
        onChange={(inverseMany) => {
          onChange({ ...draft, inverseMany });
        }}
      />
      {draft.targetId === null ? null : (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="link-inverse-name">Field added to {targetTitle}</Label>
          <Input
            id="link-inverse-name"
            maxLength={120}
            onChange={(event) => {
              onChange({ ...draft, inverseName: event.target.value });
            }}
            value={draft.inverseName ?? suggested}
          />
          <p className="text-xs text-muted-foreground">
            The other side of the link: it lists the rows that link to each record.
          </p>
        </div>
      )}
    </div>
  );
}

function titleOf(tables: readonly BaseTableRow[], id: string | null): string {
  const match = tables.find((table) => table.id === id);
  return match === undefined ? "the linked table" : match.title;
}

interface ComputedDraft {
  linkFieldId: string | null;
  targetFieldId: string | null;
  fn: RollupFn;
}

function ComputedSection({
  draft,
  fields,
  onChange,
  tables,
  type,
}: {
  draft: ComputedDraft;
  fields: readonly FieldDef[];
  onChange: (draft: ComputedDraft) => void;
  tables: readonly BaseTableRow[];
  type: "lookup" | "rollup" | "count";
}) {
  const links = linkFieldsOf(fields);
  const link = links.find((field) => field.id === draft.linkFieldId);
  const targetId = link === undefined ? null : linkTargetOf(link);
  const targetFields = useQuery({
    ...basesStore.listFieldsQueryOptions({ datasetId: targetId ?? "" }),
    enabled: targetId !== null && type !== "count",
  });
  const targetTitle = titleOf(tables, targetId);
  if (links.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        Add a link field first: lookups, rollups and counts read records through a link.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <PickSelect
        id="computed-link"
        label="Through link"
        onChange={(linkFieldId) => {
          onChange({ ...draft, linkFieldId, targetFieldId: null });
        }}
        options={links.map((field) => ({ label: field.name, value: field.id ?? "" }))}
        placeholder="Choose a link field"
        value={draft.linkFieldId}
      />
      {type === "count" || link === undefined ? null : (
        <PickSelect
          id="computed-target"
          label={`Field of ${targetTitle}`}
          onChange={(targetFieldId) => {
            onChange({ ...draft, targetFieldId });
          }}
          options={lookupTargetsOf(targetFields.data ?? []).map((field) => ({
            label: field.name,
            value: field.id ?? "",
          }))}
          placeholder={targetFields.isLoading ? "Loading fields…" : "Choose a field"}
          value={draft.targetFieldId}
        />
      )}
      {type === "rollup" ? (
        <PickSelect
          id="computed-fn"
          label="Summary"
          onChange={(fn) => {
            const match = ROLLUP_OPTIONS.find((option) => option === fn);
            if (match !== undefined) {
              onChange({ ...draft, fn: match });
            }
          }}
          options={ROLLUP_OPTIONS.map((fn) => ({ label: ROLLUP_LABELS[fn], value: fn }))}
          placeholder="Choose a summary"
          value={draft.fn}
        />
      ) : null}
    </div>
  );
}

/** Item types a List field may hold (an Object item gets its fields in the record peek). */
const LIST_ITEM_TYPES: readonly FieldType[] = [
  "object",
  "text",
  "long_text",
  "number",
  "integer",
  "date",
  "url",
  "email",
  "checkbox",
];

/** The add-field submission: name, type and the type's config. */
export interface NewField {
  name: string;
  type: FieldType;
  config: JsonObject;
}

function configOf(args: {
  itemType: FieldType;
  type: FieldType;
  link: LinkDraft;
  computed: ComputedDraft;
  name: string;
  table: BaseTableRow;
}): JsonObject | string {
  const { computed, link, name, table, type } = args;
  if (type === "link") {
    if (link.targetId === null) {
      return "Choose the table to link to.";
    }
    return linkConfig({
      inverseMany: link.inverseMany,
      inverseName:
        link.inverseName ??
        defaultInverseName({
          fieldName: name,
          sourceId: table.id,
          sourceTitle: table.title,
          targetId: link.targetId,
        }),
      many: link.many,
      targetId: link.targetId,
    });
  }
  if (isComputedType(type)) {
    const config = computedConfig({ ...computed, type });
    return config ?? "Choose the link and the field to read.";
  }
  if (type === "list") {
    return { item_type: args.itemType };
  }
  return {};
}

/** Insert a field (left/right of a column, or at the end), with link and computed settings. */
export function AddFieldDialog({
  busy,
  fields,
  onOpenChange,
  onSubmit,
  table,
  tables,
  where,
}: {
  busy: boolean;
  /** This table's fields (lookups pick a link among them). */
  fields: readonly FieldDef[];
  onOpenChange: (open: boolean) => void;
  onSubmit: (field: NewField) => void;
  table: BaseTableRow;
  tables: readonly BaseTableRow[];
  /** Where it goes, for the description ("left of Price"). */
  where: string;
}) {
  const [name, setName] = useState("");
  const [type, setType] = useState<FieldType>("text");
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState<LinkDraft>({
    inverseMany: true,
    inverseName: null,
    many: true,
    targetId: null,
  });
  const [itemType, setItemType] = useState<FieldType>("object");
  const [computed, setComputed] = useState<ComputedDraft>({
    fn: "sum",
    linkFieldId: null,
    targetFieldId: null,
  });
  return (
    <FormDialog
      busy={busy}
      description={`The new field goes ${where}.`}
      onOpenChange={onOpenChange}
      onSubmit={() => {
        if (name.trim() === "") {
          setError("Give the field a name.");
          return;
        }
        const config = configOf({ computed, itemType, link, name, table, type });
        if (typeof config === "string") {
          setError(config);
          return;
        }
        onSubmit({ config, name: name.trim(), type });
      }}
      submitLabel="Add field"
      title="Add a field"
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="grid-field-name">Name</Label>
        <Input
          aria-invalid={error !== null && name.trim() === ""}
          id="grid-field-name"
          maxLength={120}
          onChange={(event) => {
            setName(event.target.value);
            setError(null);
          }}
          value={name}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="grid-field-type">Type</Label>
        <TypeSelect
          id="grid-field-type"
          onChange={(next) => {
            setType(next);
            setError(null);
          }}
          types={ADDABLE_TYPES}
          value={type}
        />
      </div>
      {type === "link" ? (
        <LinkSection
          draft={link}
          fieldName={name}
          onChange={(next) => {
            setLink(next);
            setError(null);
          }}
          table={table}
          tables={tables}
        />
      ) : null}
      {type === "list" ? (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="grid-field-item-type">Each item is</Label>
          <TypeSelect
            id="grid-field-item-type"
            onChange={setItemType}
            types={LIST_ITEM_TYPES}
            value={itemType}
          />
          <p className="text-xs text-muted-foreground">
            Lists edit as a small grid inside the record. Add an Object item's fields from the
            record.
          </p>
        </div>
      ) : null}
      {isComputedType(type) ? (
        <ComputedSection
          draft={computed}
          fields={fields}
          onChange={(next) => {
            setComputed(next);
            setError(null);
          }}
          tables={tables}
          type={type}
        />
      ) : null}
      {error === null ? null : <p className="text-xs text-destructive">{error}</p>}
    </FormDialog>
  );
}
