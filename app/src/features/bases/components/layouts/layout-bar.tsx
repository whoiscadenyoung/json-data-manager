import { sortedChildren, type FieldDef } from "@caden/data-core/fields";
import { Badge } from "@caden/ui/components/badge";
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
import { cn } from "@caden/ui/lib/utils";
import { useQueryClient } from "@tanstack/react-query";
import { Columns3, LayoutGrid, Plus, Save, Table2, Trash2, Undo2 } from "lucide-react";
import { useState, type ComponentType } from "react";
import { toast } from "sonner";

import * as basesStore from "@/lib/store/bases";
import type { TableLayoutRow } from "@/lib/store/bases";

import { layoutChanged, serializeLayoutConfig, type LayoutConfig } from "../../lib/layout-config";
import { useBaseShell } from "../base-context";

const KIND_ICON: Record<TableLayoutRow["kind"], ComponentType<{ className?: string }>> = {
  gallery: LayoutGrid,
  grid: Table2,
  kanban: Columns3,
  map: Table2,
};

const SELECT =
  "h-7 rounded-md border border-input bg-background px-2 text-xs focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

function FieldPicker({
  fields,
  label,
  onChange,
  types,
  value,
}: {
  fields: readonly FieldDef[];
  label: string;
  onChange: (key: string | null) => void;
  types: readonly FieldDef["type"][];
  value: string | null;
}) {
  const options = sortedChildren(fields).filter((field) => types.includes(field.type));
  return (
    <label className="flex items-center gap-1 text-xs text-muted-foreground">
      {label}
      <select
        aria-label={label}
        className={SELECT}
        onChange={(event) => {
          onChange(event.target.value === "" ? null : event.target.value);
        }}
        value={value ?? ""}
      >
        <option value="">None</option>
        {options.map((field) => (
          <option key={field.key} value={field.key}>
            {field.name}
          </option>
        ))}
      </select>
    </label>
  );
}

const GROUPABLE: FieldDef["type"][] = [
  "single_select",
  "checkbox",
  "text",
  "link",
  "year",
  "integer",
  "date",
];

function SaveDialog({
  canShare,
  onOpenChange,
  onSaved,
  tableId,
  view,
}: {
  canShare: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: (layout: TableLayoutRow) => void;
  tableId: string;
  view: LayoutConfig;
}) {
  const { userId } = useBaseShell();
  const [name, setName] = useState("");
  const [kind, setKind] = useState<TableLayoutRow["kind"]>("grid");
  const [shared, setShared] = useState(canShare);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      const layout = await basesStore.createLayout({
        config: serializeLayoutConfig(view),
        datasetId: tableId,
        kind,
        name,
        ownerId: shared ? null : userId,
      });
      if (layout !== null) {
        onSaved(layout);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "The layout wasn't saved.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog onOpenChange={onOpenChange} open>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Save layout</DialogTitle>
          <DialogDescription>
            Keeps the current fields, widths, sort, filters and grouping under a name with its own
            URL.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="layout-name">Name</Label>
            <Input
              id="layout-name"
              maxLength={80}
              onChange={(event) => {
                setName(event.target.value);
              }}
              value={name}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="layout-kind">Show as</Label>
            <select
              className={cn(SELECT, "h-9 text-sm")}
              id="layout-kind"
              onChange={(event) => {
                const next = (["grid", "gallery", "kanban"] as const).find(
                  (k) => k === event.target.value,
                );
                if (next !== undefined) setKind(next);
              }}
              value={kind}
            >
              <option value="grid">Grid</option>
              <option value="gallery">Gallery</option>
              <option value="kanban">Kanban (by a single select)</option>
            </select>
          </div>
          <div className="flex items-center gap-2">
            <Checkbox
              checked={shared}
              disabled={!canShare}
              id="layout-shared"
              onCheckedChange={(next) => {
                setShared(next === true);
              }}
            />
            <Label className="font-normal" htmlFor="layout-shared">
              Share with everyone in the base{canShare ? "" : " (managers only)"}
            </Label>
          </div>
        </div>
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
          <Button disabled={busy || name.trim() === ""} onClick={() => void save()} type="button">
            {busy ? "Saving…" : "Save layout"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The layout switcher above a table (design §5): the default grid, then the
 * saved layouts (shared ones for everyone, personal ones for their owner),
 * each with its own `?layout=` URL. Unsaved changes to a layout can be saved
 * back (shared: managers; personal: the owner) or discarded.
 */
export function LayoutBar({
  active,
  canSave,
  canShare,
  fields,
  layouts,
  onSelect,
  onSetView,
  saved,
  tableId,
  view,
}: {
  active: TableLayoutRow | null;
  canSave: boolean;
  canShare: boolean;
  fields: readonly FieldDef[] | undefined;
  layouts: readonly TableLayoutRow[];
  onSelect: (layoutId: string | undefined) => void;
  onSetView: (update: (view: LayoutConfig) => LayoutConfig) => void;
  saved: LayoutConfig;
  tableId: string;
  view: LayoutConfig;
}) {
  const queryClient = useQueryClient();
  const [saving, setSaving] = useState(false);
  const canEditActive = active !== null && (active.ownerId === null ? canShare : canSave);
  const dirty = layoutChanged(view, saved);
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ["bases", "layouts", { datasetId: tableId }] });
  };
  const saveChanges = async () => {
    if (active === null) {
      return;
    }
    const count = await basesStore.updateLayout({
      config: serializeLayoutConfig(view),
      layoutId: active.id,
    });
    if (count === 0) {
      toast.error("The layout wasn't saved. You may not have access.");
      return;
    }
    await refresh();
    toast.success("Layout saved.");
  };
  const remove = async () => {
    if (active === null) {
      return;
    }
    const count = await basesStore.deleteLayout({ layoutId: active.id });
    if (count === 0) {
      toast.error("The layout wasn't deleted. You may not have access.");
      return;
    }
    onSelect(undefined);
    await refresh();
  };
  const kind = active === null ? "grid" : active.kind;
  const entries: Array<{
    id: string | undefined;
    name: string;
    kind: TableLayoutRow["kind"];
    mine: boolean;
  }> = [
    { id: undefined, kind: "grid", mine: false, name: "Grid" },
    ...layouts.map((layout) => ({
      id: layout.id,
      kind: layout.kind,
      mine: layout.ownerId !== null,
      name: layout.name,
    })),
  ];
  return (
    <div className="flex flex-wrap items-center gap-1.5" data-testid="layout-bar">
      {entries.map((entry) => {
        const Icon = KIND_ICON[entry.kind];
        const on = (active === null ? undefined : active.id) === entry.id;
        return (
          <Button
            aria-pressed={on}
            className="h-7 gap-1 px-2 text-xs"
            key={entry.id ?? "default"}
            onClick={() => {
              onSelect(entry.id);
            }}
            size="sm"
            type="button"
            variant={on ? "secondary" : "ghost"}
          >
            <Icon className="size-3.5" />
            {entry.name}
            {entry.mine ? (
              <Badge className="h-4 px-1 text-[10px]" variant="outline">
                mine
              </Badge>
            ) : null}
          </Button>
        );
      })}
      {canSave ? (
        <Button
          className="h-7 px-2 text-xs"
          onClick={() => {
            setSaving(true);
          }}
          size="sm"
          type="button"
          variant="ghost"
        >
          <Plus className="size-3.5" />
          Save layout
        </Button>
      ) : null}
      <div className="ml-auto flex flex-wrap items-center gap-2">
        {fields === undefined ? null : kind === "kanban" ? (
          <FieldPicker
            fields={fields}
            label="Stack by"
            onChange={(stackBy) => {
              onSetView((current) => ({ ...current, stackBy }));
            }}
            types={["single_select"]}
            value={view.stackBy}
          />
        ) : kind === "gallery" ? (
          <FieldPicker
            fields={fields}
            label="Cover"
            onChange={(cover) => {
              onSetView((current) => ({ ...current, cover }));
            }}
            types={["url"]}
            value={view.cover}
          />
        ) : (
          <FieldPicker
            fields={fields}
            label="Group by"
            onChange={(group) => {
              onSetView((current) => ({ ...current, group }));
            }}
            types={GROUPABLE}
            value={view.group}
          />
        )}
        {active !== null && dirty && canEditActive ? (
          <>
            <Button
              className="h-7 px-2 text-xs"
              onClick={() => void saveChanges()}
              size="sm"
              type="button"
            >
              <Save className="size-3.5" />
              Save changes
            </Button>
            <Button
              className="h-7 px-2 text-xs"
              onClick={() => {
                onSetView(() => saved);
              }}
              size="sm"
              type="button"
              variant="ghost"
            >
              <Undo2 className="size-3.5" />
              Discard
            </Button>
          </>
        ) : null}
        {active !== null && canEditActive ? (
          <Button
            aria-label={`Delete the ${active.name} layout`}
            className="size-7"
            onClick={() => void remove()}
            size="icon"
            type="button"
            variant="ghost"
          >
            <Trash2 className="size-3.5" />
          </Button>
        ) : null}
      </div>
      {saving ? (
        <SaveDialog
          canShare={canShare}
          onOpenChange={setSaving}
          onSaved={(layout) => {
            setSaving(false);
            void refresh().then(() => {
              onSelect(layout.id);
              return undefined;
            });
          }}
          tableId={tableId}
          view={view}
        />
      ) : null}
    </div>
  );
}
