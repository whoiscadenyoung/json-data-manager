import { formatValue } from "@caden/data-core/fields";
import { Badge } from "@caden/ui/components/badge";
import { Button } from "@caden/ui/components/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@caden/ui/components/command";
import { Popover, PopoverContent, PopoverTrigger } from "@caden/ui/components/popover";
import { Textarea } from "@caden/ui/components/textarea";
import type { CellEditorProps } from "@caden/ui/niko-table/grid/cells/cell-props";
import { cellTriggerClass } from "@caden/ui/niko-table/grid/cells/cell-styles";
import { GridCellDisplay } from "@caden/ui/niko-table/grid/cells/grid-cell-display";
import { GridCheckboxCell } from "@caden/ui/niko-table/grid/cells/grid-checkbox-cell";
import { GridComboboxCell } from "@caden/ui/niko-table/grid/cells/grid-combobox-cell";
import { GridDateCell } from "@caden/ui/niko-table/grid/cells/grid-date-cell";
import { GridNumberCell, GridTextCell } from "@caden/ui/niko-table/grid/cells/grid-text-cell";
import type { CellState } from "@caden/ui/niko-table/grid/types/grid-cell";
import { Check } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type JSX } from "react";

import {
  jsonOf,
  resolveRaw,
  selectOptions,
  type EditorKind,
  type GridColumn,
} from "../lib/grid-model";

/** What every Bases cell editor gets on top of the grid's editor props. */
export interface BaseCellProps extends CellEditorProps {
  column: GridColumn;
  /** May pasted/typed select values add new options (managers). */
  canAddOptions: boolean;
}

function chipsOf(raw: string): string[] {
  return raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");
}

function Chips({ values }: { values: readonly string[] }) {
  return (
    <span className="flex min-w-0 flex-1 gap-1 overflow-hidden">
      {values.map((value) => (
        <Badge className="shrink-0 font-normal" key={value} variant="secondary">
          {value}
        </Badge>
      ))}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Long text: an expanding textarea over the cell
// ---------------------------------------------------------------------------

function LongTextEditor({
  cell,
  column,
  canAddOptions,
  onCommit,
  onEditingChange,
  editSeed,
}: BaseCellProps) {
  const draft = useRef<string | null>(editSeed ?? null);
  const commitRef = useRef<(value: string) => void>(() => undefined);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    commitRef.current = (value: string) => {
      if (value !== cell.raw) {
        onCommit(resolveRaw(column, value, canAddOptions));
      }
    };
  });
  useEffect(() => {
    const area = areaRef.current;
    if (area !== null) {
      area.focus();
      area.setSelectionRange(area.value.length, area.value.length);
    }
  }, []);
  // Commit a pending draft when the editor is torn down by a click elsewhere.
  useEffect(
    () => () => {
      if (draft.current !== null) {
        commitRef.current(draft.current);
      }
    },
    [],
  );
  const finish = (value: string | null) => {
    draft.current = null;
    if (value !== null) {
      commitRef.current(value);
    }
    onEditingChange(false);
  };
  return (
    <div className="relative h-9">
      <Textarea
        className="absolute top-0 left-0 z-30 h-40 w-[max(100%,20rem)] resize rounded-sm bg-popover text-sm shadow-lg"
        data-grid-cell-editor=""
        defaultValue={editSeed ?? cell.raw}
        onBlur={(event) => {
          finish(event.currentTarget.value);
        }}
        onChange={(event) => {
          draft.current = event.currentTarget.value;
        }}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Escape") {
            event.preventDefault();
            finish(null);
          } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            finish(event.currentTarget.value);
          }
        }}
        ref={areaRef}
      />
    </div>
  );
}

function LongTextCell(props: BaseCellProps) {
  if (props.isEditing) {
    return <LongTextEditor {...props} />;
  }
  return (
    <GridCellDisplay
      error={props.cell.error}
      isFocused={props.isFocused}
      isSelected={props.isSelected}
      status={props.cell.status}
    >
      {props.cell.raw.replaceAll("\n", " ⏎ ")}
    </GridCellDisplay>
  );
}

// ---------------------------------------------------------------------------
// Multiple select: chips; a checkable option list while editing
// ---------------------------------------------------------------------------

function MultiSelectEditor({ cell, column, isSelected, onCommit, onEditingChange }: BaseCellProps) {
  const [picked, setPicked] = useState<string[]>(() => chipsOf(cell.raw));
  const options = selectOptions(column.field);
  const close = () => {
    const raw = picked.join(", ");
    if (raw !== cell.raw) {
      onCommit(
        raw === ""
          ? { raw: "", status: "empty", value: null }
          : { raw, status: "valid", value: raw },
      );
    }
    onEditingChange(false);
  };
  return (
    <Popover
      onOpenChange={(open) => {
        if (!open) {
          close();
        }
      }}
      open
    >
      <PopoverTrigger
        render={
          <Button
            className={cellTriggerClass({
              isEmpty: picked.length === 0,
              isFocused: true,
              isSelected,
              status: cell.status,
            })}
            type="button"
            variant="ghost"
          />
        }
      >
        <Chips values={picked} />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-60 p-0" data-grid-cell-editor="">
        <Command>
          <CommandInput placeholder="Find an option…" />
          <CommandList>
            <CommandEmpty>No options. Managers add options by typing or pasting.</CommandEmpty>
            <CommandGroup>
              {options.map((option) => (
                <CommandItem
                  key={option}
                  onSelect={() => {
                    setPicked((current) =>
                      current.includes(option)
                        ? current.filter((value) => value !== option)
                        : [...current, option],
                    );
                  }}
                  value={option}
                >
                  <Check className={picked.includes(option) ? "size-4" : "size-4 opacity-0"} />
                  <span className="truncate">{option}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

function MultiSelectCell(props: BaseCellProps) {
  if (props.isEditing) {
    return <MultiSelectEditor {...props} />;
  }
  return (
    <GridCellDisplay
      error={props.cell.error}
      isFocused={props.isFocused}
      isSelected={props.isSelected}
      status={props.cell.status}
    >
      {props.cell.status === "valid" ? <Chips values={chipsOf(props.cell.raw)} /> : props.cell.raw}
    </GridCellDisplay>
  );
}

// ---------------------------------------------------------------------------
// The dispatcher: one editor per field type (data-core registry → EditorKind)
// ---------------------------------------------------------------------------

function formatNumber(column: GridColumn) {
  return (raw: string) => {
    const value = jsonOf(column, raw);
    return typeof value === "number" ? formatValue(column.field, value) : raw;
  };
}

type Renderer = (props: BaseCellProps) => JSX.Element;

function resolverOf(props: BaseCellProps): (raw: string) => CellState<string> {
  return (raw) => resolveRaw(props.column, raw, props.canAddOptions);
}

const RENDERERS: Record<Exclude<EditorKind, "readonly">, Renderer> = {
  checkbox: (props) => <GridCheckboxCell {...props} aria-label={props.column.label} />,
  date: (props) => <GridDateCell {...props} placeholder="" />,
  datetime: (props) => <GridTextCell {...props} placeholder="" resolve={resolverOf(props)} />,
  long_text: (props) => <LongTextCell {...props} />,
  multi_select: (props) => <MultiSelectCell {...props} />,
  number: (props) => (
    <GridNumberCell
      {...props}
      format={formatNumber(props.column)}
      placeholder=""
      resolve={resolverOf(props)}
    />
  ),
  single_select: (props) => (
    <GridComboboxCell
      {...props}
      options={selectOptions(props.column.field).map((value) => ({ label: value, value }))}
      placeholder=""
      searchPlaceholder="Find an option…"
    />
  ),
  text: (props) => <GridTextCell {...props} placeholder="" resolve={resolverOf(props)} />,
  year_list: (props) => <GridTextCell {...props} placeholder="" resolve={resolverOf(props)} />,
};

/** An editable Bases cell: the column's editor, chosen from its field type. */
export function BaseGridCell(props: BaseCellProps): JSX.Element | null {
  const kind = props.column.kind;
  if (kind === "readonly") {
    return null;
  }
  return RENDERERS[kind](props);
}

// ---------------------------------------------------------------------------
// Read-only cells: links (chips), objects (summary), computed and system values
// ---------------------------------------------------------------------------

function linkLabels(cell: CellState<string>): string[] {
  if (cell.value === null) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(cell.value);
    return Array.isArray(parsed)
      ? parsed.map((link: unknown) =>
          typeof link === "object" &&
          link !== null &&
          "label" in link &&
          typeof link.label === "string"
            ? link.label
            : "Untitled",
        )
      : [];
  } catch {
    return [];
  }
}

/** A read-only cell (not navigable): link chips, an Object summary, computed or system values. */
export function BaseReadonlyCell({
  cell,
  column,
  onExpand,
}: {
  cell: CellState<string>;
  column: GridColumn;
  /** Set for collapsed Objects: "expand into columns". */
  onExpand?: () => void;
}) {
  const content = column.field.type === "link" ? <Chips values={linkLabels(cell)} /> : cell.raw;
  return (
    <div className="flex h-9 items-center gap-1 px-2 text-sm text-muted-foreground">
      <span className="flex min-w-0 flex-1 truncate">{content}</span>
      {onExpand === undefined ? null : (
        <Button className="h-6 px-1.5 text-xs" onClick={onExpand} type="button" variant="ghost">
          Expand
        </Button>
      )}
    </div>
  );
}
