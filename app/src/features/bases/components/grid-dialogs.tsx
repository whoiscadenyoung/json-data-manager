import { FIELD_TYPE_INFO, type FieldType, type JsonValue } from "@caden/data-core/fields";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@caden/ui/components/alert-dialog";
import { Button } from "@caden/ui/components/button";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@caden/ui/components/select";
import { useMemo, useState, type ReactNode } from "react";

import type { RowFilter } from "@/lib/store/bases";

import {
  ADDABLE_TYPES,
  changeTypeTargets,
  coercionPreview,
  type GridColumn,
} from "../lib/grid-model";

const TYPE_LABELS: Record<string, string> = Object.fromEntries(
  Object.values(FIELD_TYPE_INFO).map((info) => [info.type, info.label]),
);

function TypeSelect({
  id,
  onChange,
  types,
  value,
}: {
  id: string;
  onChange: (type: FieldType) => void;
  types: readonly FieldType[];
  value: FieldType;
}) {
  return (
    <Select
      items={TYPE_LABELS}
      onValueChange={(next) => {
        const match = types.find((type) => type === next);
        if (match !== undefined) {
          onChange(match);
        }
      }}
      value={value}
    >
      <SelectTrigger className="w-full" id={id}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {types.map((type) => (
          <SelectItem key={type} value={type}>
            {TYPE_LABELS[type]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function FormDialog({
  busy,
  children,
  description,
  onOpenChange,
  onSubmit,
  submitLabel,
  title,
}: {
  busy: boolean;
  children: ReactNode;
  description: string;
  onOpenChange: (open: boolean) => void;
  onSubmit: () => void;
  submitLabel: string;
  title: string;
}) {
  return (
    <Dialog onOpenChange={onOpenChange} open>
      <DialogContent className="sm:max-w-md">
        <form
          className="flex flex-col gap-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            onSubmit();
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          {children}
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
            <Button disabled={busy} type="submit">
              {busy ? "Saving…" : submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Insert a field (left/right of a column, or at the end). */
export function AddFieldDialog({
  busy,
  onOpenChange,
  onSubmit,
  where,
}: {
  busy: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (name: string, type: FieldType) => void;
  /** Where it goes, for the description ("left of Price"). */
  where: string;
}) {
  const [name, setName] = useState("");
  const [type, setType] = useState<FieldType>("text");
  const [missing, setMissing] = useState(false);
  return (
    <FormDialog
      busy={busy}
      description={`The new field goes ${where}.`}
      onOpenChange={onOpenChange}
      onSubmit={() => {
        if (name.trim() === "") {
          setMissing(true);
          return;
        }
        onSubmit(name.trim(), type);
      }}
      submitLabel="Add field"
      title="Add a field"
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="grid-field-name">Name</Label>
        <Input
          aria-invalid={missing}
          id="grid-field-name"
          maxLength={120}
          onChange={(event) => {
            setName(event.target.value);
            setMissing(false);
          }}
          value={name}
        />
        {missing ? <p className="text-xs text-destructive">Give the field a name.</p> : null}
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="grid-field-type">Type</Label>
        <TypeSelect id="grid-field-type" onChange={setType} types={ADDABLE_TYPES} value={type} />
      </div>
    </FormDialog>
  );
}

function PreviewTable({ preview }: { preview: ReturnType<typeof coercionPreview> }) {
  if (preview.total === 0) {
    return <p className="text-sm text-muted-foreground">No loaded row has a value yet.</p>;
  }
  return (
    <div className="flex flex-col gap-2">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-muted-foreground">
            <th className="pb-1 font-normal">Now</th>
            <th className="pb-1 font-normal">After</th>
          </tr>
        </thead>
        <tbody>
          {preview.samples.map((sample, index) => (
            <tr className="border-t" key={`${String(index)}-${sample.before}`}>
              <td className="max-w-40 truncate py-1 pr-2">{sample.before}</td>
              <td className="max-w-40 truncate py-1">
                {sample.after === "" ? (
                  <span className="text-destructive">cleared</span>
                ) : (
                  sample.after
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p
        className={
          preview.cleared > 0 ? "text-xs text-destructive" : "text-xs text-muted-foreground"
        }
      >
        {preview.cleared} of {preview.total} loaded values would be cleared.
      </p>
    </div>
  );
}

/** Change a field's type with a coercion preview over the loaded rows. */
export function ChangeTypeDialog({
  busy,
  column,
  onOpenChange,
  onSubmit,
  values,
}: {
  busy: boolean;
  column: GridColumn;
  onOpenChange: (open: boolean) => void;
  onSubmit: (type: FieldType) => void;
  /** The column's loaded values. */
  values: readonly (JsonValue | undefined)[];
}) {
  const targets = changeTypeTargets(column.field.type);
  const [type, setType] = useState<FieldType>(targets[0] ?? "text");
  const preview = useMemo(
    () => coercionPreview(column.field, type, values),
    [column.field, type, values],
  );
  return (
    <FormDialog
      busy={busy}
      description={`Every row's ${column.label} value converts to the new type; values that don't convert are cleared.`}
      onOpenChange={onOpenChange}
      onSubmit={() => {
        onSubmit(type);
      }}
      submitLabel="Change type"
      title={`Change ${column.label}'s type`}
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="grid-field-retype">From {TYPE_LABELS[column.field.type]} to</Label>
        <TypeSelect id="grid-field-retype" onChange={setType} types={targets} value={type} />
      </div>
      <PreviewTable preview={preview} />
    </FormDialog>
  );
}

/** Confirm deleting a field and its values. */
export function DeleteFieldDialog({
  busy,
  column,
  onConfirm,
  onOpenChange,
}: {
  busy: boolean;
  column: GridColumn;
  onConfirm: () => void;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <AlertDialog onOpenChange={onOpenChange} open>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {column.label}?</AlertDialogTitle>
          <AlertDialogDescription>
            The field and its value in every row are removed. The change log keeps the old values.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction disabled={busy} onClick={onConfirm} variant="destructive">
            Delete field
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

const FILTER_OPS: Record<string, string> = {
  contains: "contains",
  eq: "is",
  gt: "is greater than",
  is_empty: "is empty",
  is_not_empty: "is not empty",
  lt: "is less than",
  neq: "is not",
  not_contains: "does not contain",
};
type FilterOp = RowFilter["op"];
const NO_VALUE = new Set<FilterOp>(["is_empty", "is_not_empty"]);

function opsFor(column: GridColumn): FilterOp[] {
  switch (column.kind) {
    case "number": {
      return ["eq", "neq", "gt", "lt", "is_empty", "is_not_empty"];
    }
    case "checkbox":
    case "date":
    case "datetime":
    case "single_select": {
      return ["eq", "neq", "is_empty", "is_not_empty"];
    }
    default: {
      return ["contains", "not_contains", "eq", "neq", "is_empty", "is_not_empty"];
    }
  }
}

/** A filter leaf's value for a column ("12" → 12 on number columns, "yes" → true on checkboxes). */
export function filterValue(column: GridColumn, text: string): JsonValue {
  if (column.kind === "number") {
    const number = Number(text);
    return Number.isNaN(number) ? text : number;
  }
  if (column.kind === "checkbox") {
    return ["true", "yes", "1", "y"].includes(text.trim().toLowerCase());
  }
  return text;
}

/** Add a filter on one column. */
export function FilterDialog({
  column,
  onOpenChange,
  onSubmit,
}: {
  column: GridColumn;
  onOpenChange: (open: boolean) => void;
  onSubmit: (filter: RowFilter) => void;
}) {
  const ops = opsFor(column);
  const [op, setOp] = useState<FilterOp>(ops[0] ?? "eq");
  const [text, setText] = useState("");
  return (
    <FormDialog
      busy={false}
      description="Rows that don't match are hidden until the filter is removed."
      onOpenChange={onOpenChange}
      onSubmit={() => {
        onSubmit(
          NO_VALUE.has(op)
            ? { op, path: column.id }
            : { op, path: column.id, value: filterValue(column, text) },
        );
      }}
      submitLabel="Filter"
      title={`Filter by ${column.label}`}
    >
      <Select
        items={FILTER_OPS}
        onValueChange={(next) => {
          const match = ops.find((candidate) => candidate === next);
          if (match !== undefined) {
            setOp(match);
          }
        }}
        value={op}
      >
        <SelectTrigger aria-label="Condition" className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {ops.map((candidate) => (
            <SelectItem key={candidate} value={candidate}>
              {FILTER_OPS[candidate]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {NO_VALUE.has(op) ? null : (
        <Input
          aria-label="Value"
          onChange={(event) => {
            setText(event.target.value);
          }}
          value={text}
        />
      )}
    </FormDialog>
  );
}

/** A filter as chip text ("Price is greater than 10"). */
export function describeFilter(filter: RowFilter, label: string): string {
  const op = FILTER_OPS[filter.op] ?? filter.op;
  if (filter.value === undefined) {
    return `${label} ${op}`;
  }
  return `${label} ${op} ${typeof filter.value === "string" ? filter.value : JSON.stringify(filter.value)}`;
}
