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
import { cn } from "@caden/ui/lib/utils";
import { cellTriggerClass } from "@caden/ui/niko-table/grid/cells/cell-styles";
import { useQuery } from "@tanstack/react-query";
import { Check, Plus, X } from "lucide-react";
import { createContext, use, useDeferredValue, useState, type MouseEvent } from "react";

import * as basesStore from "@/lib/store/bases";

import {
  linkAllowsMany,
  linkCell,
  linkItemsOf,
  linkTargetOf,
  type LinkItem,
} from "../lib/grid-model";
import type { BaseCellProps } from "./grid-cells";

/** Opens a linked record (phase 5 wires this to the record peek). */
export type OpenRecord = (target: { tableId: string; recordId: string }) => void;

/** The link-chip click hook: null = chips are plain labels. */
export const OpenRecordContext = createContext<OpenRecord | null>(null);

/** Keeps a chip click from starting a grid cell selection/drag. */
function stopPointer(event: MouseEvent) {
  event.stopPropagation();
}

/** Link chips; with an `OpenRecordContext` handler (and a known target), each chip opens its record. */
export function LinkChips({
  items,
  tableId,
}: {
  items: readonly LinkItem[];
  /** The linked table (null = unknown: chips stay plain). */
  tableId: string | null;
}) {
  const open = use(OpenRecordContext);
  return (
    <span className="flex min-w-0 flex-1 gap-1 overflow-hidden">
      {items.map((item, index) => {
        const label = item.label === "" ? "Untitled" : item.label;
        const key = `${item.id ?? item.label}-${String(index)}`;
        if (open === null || tableId === null || item.id === null) {
          return (
            <Badge className="shrink-0 font-normal" key={key} variant="secondary">
              {label}
            </Badge>
          );
        }
        const recordId = item.id;
        return (
          <button
            className="shrink-0 rounded-md bg-secondary px-2 py-0.5 text-xs text-secondary-foreground hover:underline"
            data-testid="link-chip"
            key={key}
            onClick={(event) => {
              event.stopPropagation();
              open({ recordId, tableId });
            }}
            onMouseDown={stopPointer}
            onPointerDown={stopPointer}
            type="button"
          >
            {label}
          </button>
        );
      })}
    </span>
  );
}

/** Focus the picker's search box when it opens (instead of autoFocus). */
function focusOnMount(input: HTMLInputElement | null) {
  if (input !== null) {
    requestAnimationFrame(() => {
      input.focus();
    });
  }
}

/** The candidates not already picked, and whether one is named exactly `search`. */
function candidateView(
  data: readonly basesStore.LinkedRecord[] | undefined,
  picked: readonly LinkItem[],
  search: string,
) {
  const all = data ?? [];
  return {
    exact: all.some(
      (candidate) => (candidate.label ?? "").trim().toLowerCase() === search.toLowerCase(),
    ),
    found: all.filter((candidate) => !isPicked(picked, candidate)),
  };
}

function sameItems(left: readonly LinkItem[], right: readonly LinkItem[]): boolean {
  return (
    left.length === right.length &&
    left.every((item, index) => {
      const other = right[index];
      return other !== undefined && other.id === item.id && other.label === item.label;
    })
  );
}

function isPicked(picked: readonly LinkItem[], candidate: basesStore.LinkedRecord): boolean {
  return picked.some((item) => item.id === candidate.id);
}

/** The record picker: search the target's primary field, pick one/many, or create a record inline. */
export function LinkPicker({
  cell,
  column,
  editSeed,
  isSelected,
  onCommit,
  onEditingChange,
}: BaseCellProps) {
  const fieldId = column.field.id ?? "";
  const many = linkAllowsMany(column.field);
  const [picked, setPicked] = useState<LinkItem[]>(() => linkItemsOf(cell));
  const [query, setQuery] = useState(editSeed ?? "");
  const search = useDeferredValue(query.trim());
  const candidates = useQuery({
    queryFn: async () => await basesStore.linkCandidates({ fieldId, limit: 30, query: search }),
    queryKey: ["bases", "linkCandidates", fieldId, search],
    staleTime: 10_000,
  });
  const { exact, found } = candidateView(candidates.data, picked, search);

  const finish = (next: readonly LinkItem[]) => {
    if (!sameItems(next, linkItemsOf(cell))) {
      onCommit(linkCell(next));
    }
    onEditingChange(false);
  };
  const choose = (item: LinkItem) => {
    if (!many) {
      finish([item]);
      return;
    }
    setPicked((current) => [...current, item]);
    setQuery("");
  };
  const remove = (index: number) => {
    setPicked((current) => current.filter((_, at) => at !== index));
  };

  return (
    <Popover
      onOpenChange={(open) => {
        if (!open) {
          finish(picked);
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
        <LinkChips items={picked} tableId={null} />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-0" data-grid-cell-editor="">
        <Command shouldFilter={false}>
          <CommandInput
            ref={focusOnMount}
            onValueChange={setQuery}
            placeholder={`Find a record by ${column.field.name}…`}
            value={query}
          />
          <CommandList>
            {picked.length > 0 ? (
              <CommandGroup heading="Linked">
                {picked.map((item, index) => (
                  <CommandItem
                    key={`${item.id ?? item.label}-${String(index)}`}
                    onSelect={() => {
                      if (many) {
                        remove(index);
                      } else {
                        finish([]);
                      }
                    }}
                    value={`picked-${String(index)}`}
                  >
                    <Check className="size-4" />
                    <span className="min-w-0 flex-1 truncate">{item.label || "Untitled"}</span>
                    {item.id === null ? (
                      <span className="text-xs text-muted-foreground">new</span>
                    ) : null}
                    <X aria-hidden className="size-3.5 text-muted-foreground" />
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : null}
            <CommandEmpty>
              {candidates.isLoading ? "Searching…" : "No matching records."}
            </CommandEmpty>
            {found.length > 0 ? (
              <CommandGroup heading={many ? "Add a record" : "Pick a record"}>
                {found.map((candidate) => (
                  <CommandItem
                    key={candidate.id}
                    onSelect={() => {
                      choose({ id: candidate.id, label: candidate.label ?? "" });
                    }}
                    value={candidate.id}
                  >
                    <Check className="size-4 opacity-0" />
                    <span className="truncate">{candidate.label || "Untitled"}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : null}
            {search !== "" && !exact ? (
              <CommandGroup>
                <CommandItem
                  onSelect={() => {
                    choose({ create: true, id: null, label: search });
                  }}
                  value="__create"
                >
                  <Plus className="size-4" />
                  <span className="truncate">Create “{search}”</span>
                </CommandItem>
              </CommandGroup>
            ) : null}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/** A link cell: chips (clickable through `OpenRecordContext`); the record picker while editing. */
export function LinkCell(props: BaseCellProps) {
  if (props.isEditing) {
    return <LinkPicker {...props} />;
  }
  const items = linkItemsOf(props.cell);
  return (
    <div
      className={cn(
        cellTriggerClass({
          isEmpty: items.length === 0,
          isFocused: props.isFocused,
          isSelected: props.isSelected,
          status: props.cell.status,
        }),
      )}
      data-testid="link-cell"
    >
      <LinkChips items={items} tableId={linkTargetOf(props.column.field)} />
    </div>
  );
}
