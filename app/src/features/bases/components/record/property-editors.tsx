import { formatValue, type FieldDef, type JsonValue } from "@caden/data-core/fields";
import { Badge } from "@caden/ui/components/badge";
import { Button } from "@caden/ui/components/button";
import { Checkbox } from "@caden/ui/components/checkbox";
import { Input } from "@caden/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@caden/ui/components/select";
import { Textarea } from "@caden/ui/components/textarea";
import { cn } from "@caden/ui/lib/utils";
import { useState } from "react";

import { columnForField, jsonOf, resolveRaw, selectOptions, valueAt } from "../../lib/grid-model";
import { rangeOf, toggleYear, yearsLabel, yearsOf } from "../../lib/year-list";
import { MarkdownView } from "../rich-text/markdown-view";
import { RichTextEditor } from "../rich-text/rich-text-editor";

/** What every property editor gets. */
export interface PropertyProps {
  field: FieldDef;
  /** Key path from the record root (`["specs", "range_km"]`). */
  path: string[];
  value: JsonValue | undefined;
  canEdit: boolean;
  /** canEditSchema: typed select values may add options. */
  canAddOptions: boolean;
  onSave: (value: JsonValue) => Promise<boolean>;
}

function isBlank(value: JsonValue | undefined): boolean {
  return (
    value === undefined ||
    value === null ||
    value === "" ||
    (Array.isArray(value) && value.length === 0)
  );
}

/** The read-only text of a value ("—" when empty). */
export function displayText(field: FieldDef, value: JsonValue | undefined): string {
  return isBlank(value) || value === undefined ? "—" : formatValue(field, value);
}

function ReadOnly({ field, value }: { field: FieldDef; value: JsonValue | undefined }) {
  if (field.type === "rich_text" && typeof value === "string" && value !== "") {
    return <MarkdownView markdown={value} />;
  }
  return (
    <p
      className={cn(
        "py-1.5 text-sm whitespace-pre-wrap",
        isBlank(value) && "text-muted-foreground",
      )}
    >
      {displayText(field, value)}
    </p>
  );
}

/** Text-like scalars: typed, coerced and validated by the field registry on blur. */
function TextProperty({ canAddOptions, field, path, onSave, value }: PropertyProps) {
  const column = columnForField(field, path);
  const initial = column.kind === "readonly" ? "" : resolveRaw(column, rawText(value), true).raw;
  const [text, setText] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const commit = () => {
    if (text === initial) {
      return;
    }
    const cell = resolveRaw(column, text, canAddOptions);
    if (cell.status === "invalid") {
      setError(cell.error ?? "That value doesn't fit this field.");
      return;
    }
    setError(null);
    void onSave(cell.status === "empty" ? null : jsonOf(column, cell.raw));
  };
  return (
    <div className="flex flex-col gap-1">
      <Input
        aria-invalid={error !== null}
        aria-label={field.name}
        onBlur={commit}
        onChange={(event) => {
          setText(event.target.value);
          setError(null);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.currentTarget.blur();
          }
        }}
        value={text}
      />
      {error === null ? null : <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}

function rawText(value: JsonValue | undefined): string {
  if (value === undefined || value === null) {
    return "";
  }
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => (typeof item === "string" ? item : JSON.stringify(item))).join(", ");
  }
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

function LongTextProperty({ field, onSave, value }: PropertyProps) {
  const initial = typeof value === "string" ? value : "";
  const [text, setText] = useState(initial);
  return (
    <Textarea
      aria-label={field.name}
      className="min-h-20"
      onBlur={() => {
        if (text !== initial) {
          void onSave(text === "" ? null : text);
        }
      }}
      onChange={(event) => {
        setText(event.target.value);
      }}
      value={text}
    />
  );
}

function RichTextProperty({ onSave, value }: PropertyProps) {
  const initial = typeof value === "string" ? value : "";
  const [saved, setSaved] = useState(initial);
  return (
    <RichTextEditor
      minHeight="10rem"
      onBlur={(markdown) => {
        const next = markdown.trim() === "" ? "" : markdown;
        if (next !== saved) {
          setSaved(next);
          void onSave(next === "" ? null : next);
        }
      }}
      onChange={() => undefined}
      value={initial}
    />
  );
}

function CheckboxProperty({ field, onSave, value }: PropertyProps) {
  return (
    <div className="py-1.5">
      <Checkbox
        aria-label={field.name}
        checked={value === true}
        onCheckedChange={(next) => {
          void onSave(next === true);
        }}
      />
    </div>
  );
}

const NONE = "__none";

function SingleSelectProperty({ field, onSave, value }: PropertyProps) {
  const options = selectOptions(field);
  const current = typeof value === "string" ? value : NONE;
  const items = Object.fromEntries([[NONE, "None"], ...options.map((option) => [option, option])]);
  return (
    <Select
      items={items}
      onValueChange={(next) => {
        if (typeof next === "string" && next !== current) {
          void onSave(next === NONE ? null : next);
        }
      }}
      value={current}
    >
      <SelectTrigger aria-label={field.name} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NONE}>None</SelectItem>
        {options.map((option) => (
          <SelectItem key={option} value={option}>
            {option}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function MultiSelectProperty({ field, onSave, value }: PropertyProps) {
  const picked = Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
  const options = selectOptions(field);
  return (
    <div className="flex flex-wrap gap-1.5 py-1">
      {options.length === 0 ? (
        <span className="text-xs text-muted-foreground">
          No options yet. Add them from the grid.
        </span>
      ) : null}
      {options.map((option) => {
        const on = picked.includes(option);
        return (
          <Button
            aria-pressed={on}
            className="h-7 rounded-full px-2.5 text-xs"
            key={option}
            onClick={() => {
              const next = on ? picked.filter((item) => item !== option) : [...picked, option];
              void onSave(next.length === 0 ? null : next);
            }}
            size="sm"
            type="button"
            variant={on ? "secondary" : "outline"}
          >
            {option}
          </Button>
        );
      })}
    </div>
  );
}

function DateProperty({ field, onSave, value }: PropertyProps) {
  const initial = typeof value === "string" ? value.slice(0, 10) : "";
  return (
    <Input
      aria-label={field.name}
      defaultValue={initial}
      onBlur={(event) => {
        const next = event.target.value;
        if (next !== initial) {
          void onSave(next === "" ? null : next);
        }
      }}
      type="date"
    />
  );
}

function years(value: JsonValue | undefined): number[] {
  return Array.isArray(value)
    ? value.filter((item): item is number => typeof item === "number")
    : [];
}

/**
 * The year-list editor (design §2): a From–To range plus exceptions — every
 * year in the range is a chip, click one to leave it out (or back in). Shown
 * compressed ("2023–2025, 2027").
 */
export function YearListEditor({
  label,
  onChange,
  value,
}: {
  label: string;
  onChange: (years: number[]) => void;
  value: readonly number[];
}) {
  const range = rangeOf(value);
  const [from, setFrom] = useState(range === null ? "" : String(range.from));
  const [to, setTo] = useState(range === null ? "" : String(range.to));
  const [error, setError] = useState<string | null>(null);
  const applyRange = () => {
    if (from.trim() === "" && to.trim() === "") {
      setError(null);
      onChange([]);
      return;
    }
    const start = Number(from.trim() === "" ? to : from);
    const end = Number(to.trim() === "" ? from : to);
    const exceptions = range === null ? [] : range.exceptions;
    const next = yearsOf({ exceptions, from: start, to: end });
    if (next === null) {
      setError("Enter a range like 2023 to 2027 (at most 200 years).");
      return;
    }
    setError(null);
    if (yearsLabel(next) !== yearsLabel(value)) {
      onChange(next);
    }
  };
  const span =
    range === null
      ? []
      : Array.from({ length: range.to - range.from + 1 }, (_, i) => range.from + i);
  return (
    <div className="flex flex-col gap-2" data-testid="year-list-editor">
      <div className="flex items-center gap-2">
        <Input
          aria-label={`${label} from`}
          className="w-24"
          inputMode="numeric"
          onBlur={applyRange}
          onChange={(event) => {
            setFrom(event.target.value);
          }}
          placeholder="From"
          value={from}
        />
        <span className="text-muted-foreground">to</span>
        <Input
          aria-label={`${label} to`}
          className="w-24"
          inputMode="numeric"
          onBlur={applyRange}
          onChange={(event) => {
            setTo(event.target.value);
          }}
          placeholder="To"
          value={to}
        />
        <Badge className="ml-auto" variant="outline">
          {value.length === 0 ? "No years" : yearsLabel(value)}
        </Badge>
      </div>
      {error === null ? null : <p className="text-xs text-destructive">{error}</p>}
      {span.length > 1 ? (
        <div className="flex flex-wrap gap-1">
          {span.map((year) => {
            const on = value.includes(year);
            return (
              <button
                aria-label={on ? `Leave out ${String(year)}` : `Include ${String(year)}`}
                aria-pressed={on}
                className={cn(
                  "rounded px-1.5 py-0.5 text-xs tabular-nums",
                  on
                    ? "bg-secondary text-secondary-foreground"
                    : "text-muted-foreground line-through",
                )}
                key={year}
                onClick={() => {
                  onChange(toggleYear(value, year));
                }}
                type="button"
              >
                {year}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function YearListProperty({ field, onSave, value }: PropertyProps) {
  const [current, setCurrent] = useState(() => years(value));
  return (
    <YearListEditor
      label={field.name}
      onChange={(next) => {
        setCurrent(next);
        void onSave(next.length === 0 ? null : next);
      }}
      value={current}
    />
  );
}

function JsonProperty({ field, onSave, value }: PropertyProps) {
  const initial = value === undefined || value === null ? "" : JSON.stringify(value, null, 2);
  const [text, setText] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-1">
      <Textarea
        aria-invalid={error !== null}
        aria-label={field.name}
        className="min-h-20 font-mono text-xs"
        onBlur={() => {
          if (text === initial) {
            return;
          }
          try {
            const parsed: JsonValue = text.trim() === "" ? null : (JSON.parse(text) as JsonValue);
            setError(null);
            void onSave(parsed);
          } catch {
            setError("That isn't valid JSON.");
          }
        }}
        onChange={(event) => {
          setText(event.target.value);
        }}
        value={text}
      />
      {error === null ? null : <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}

type Editor = (props: PropertyProps) => React.JSX.Element;

const EDITORS: Partial<Record<FieldDef["type"], Editor>> = {
  checkbox: CheckboxProperty,
  date: DateProperty,
  json: JsonProperty,
  long_text: LongTextProperty,
  multi_select: MultiSelectProperty,
  rich_text: RichTextProperty,
  single_select: SingleSelectProperty,
  year_list: YearListProperty,
};

const TEXT_TYPES = new Set<FieldDef["type"]>([
  "text",
  "url",
  "email",
  "phone",
  "number",
  "currency",
  "percent",
  "integer",
  "year",
  "datetime",
]);

/** One stored scalar property: its editor (or read-only text for viewers). */
export function PropertyEditor(props: PropertyProps) {
  if (!props.canEdit) {
    return <ReadOnly field={props.field} value={props.value} />;
  }
  const Editor =
    EDITORS[props.field.type] ?? (TEXT_TYPES.has(props.field.type) ? TextProperty : null);
  if (Editor === null) {
    return <ReadOnly field={props.field} value={props.value} />;
  }
  return <Editor {...props} />;
}

/** A value inside a record by key path (re-exported for the peek). */
export { valueAt };
