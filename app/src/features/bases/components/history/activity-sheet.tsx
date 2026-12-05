import { Button } from "@caden/ui/components/button";
import { Input } from "@caden/ui/components/input";
import { Label } from "@caden/ui/components/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@caden/ui/components/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@caden/ui/components/sheet";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { ChevronRight, Undo2 } from "lucide-react";
import { useState } from "react";

import * as basesStore from "@/lib/store/bases";
import type { ActivityBatch, ActivityFilter } from "@/lib/store/bases";

import { canRevert, describeRow, summarizeBatch } from "../../lib/change-text";
import { useBaseShell } from "../base-context";
import { personNamer } from "./people";
import { useFieldNames } from "./use-field-names";
import { useRevert } from "./use-revert";

const ANY = "__any";

/** The next page starts before the oldest batch of this one. */
function lastAt(page: readonly ActivityBatch[]): string | undefined {
  const last = page.at(-1);
  return last === undefined ? undefined : last.at;
}
const PAGE = 30;

/** "2026-12-05" (a date input) → the start of that local day as ISO, or null. */
function dayStart(day: string, plusDays = 0): string | null {
  if (day === "") {
    return null;
  }
  const date = new Date(`${day}T00:00:00`);
  date.setDate(date.getDate() + plusDays);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function FilterSelect({
  label,
  onChange,
  options,
  value,
}: {
  label: string;
  onChange: (value: string) => void;
  options: ReadonlyArray<{ value: string; label: string }>;
  value: string;
}) {
  const items = Object.fromEntries(options.map((option) => [option.value, option.label]));
  return (
    <Select
      items={items}
      onValueChange={(next) => {
        if (typeof next === "string") {
          onChange(next);
        }
      }}
      value={value}
    >
      <SelectTrigger aria-label={label} className="h-8 w-40">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function BatchItem({
  batch,
  fieldName,
  onRevert,
  personName,
  revertable,
  tableTitle,
}: {
  batch: ActivityBatch;
  fieldName: (id: string | null) => string | null;
  onRevert: () => void;
  personName: (id: string | null) => string;
  revertable: boolean;
  tableTitle: (id: string) => string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <li className="rounded-md border px-3 py-2" data-testid="activity-batch">
      <div className="flex items-start gap-2">
        <button
          aria-expanded={open}
          aria-label={open ? "Hide the changes" : "Show the changes"}
          className="mt-0.5"
          onClick={() => {
            setOpen(!open);
          }}
          type="button"
        >
          <ChevronRight className={open ? "size-4 rotate-90 transition" : "size-4 transition"} />
        </button>
        <div className="min-w-0 flex-1 text-sm">
          <p>
            <span className="font-medium">{personName(batch.actor)}</span>{" "}
            {summarizeBatch(batch, tableTitle)}
          </p>
          <p className="text-xs text-muted-foreground">{new Date(batch.at).toLocaleString()}</p>
        </div>
        {revertable ? (
          <Button
            className="h-7 px-2 text-xs"
            onClick={onRevert}
            size="sm"
            type="button"
            variant="ghost"
          >
            <Undo2 className="size-3.5" />
            Revert
          </Button>
        ) : null}
      </div>
      {open ? (
        <ul className="mt-2 flex flex-col gap-1 border-t pt-2 text-xs text-muted-foreground">
          {batch.rows.map((row) => (
            <li className="truncate" key={row.id}>
              {describeRow(row, fieldName)}
            </li>
          ))}
          {batch.count > batch.rows.length ? (
            <li>and {batch.count - batch.rows.length} more</li>
          ) : null}
        </ul>
      ) : null}
    </li>
  );
}

/**
 * The base activity feed (design §8): one entry per batch (a paste, an
 * import, a revert), newest first, filterable by table, person and date.
 * Everyone with access reads it; Revert follows §14.2.
 */
export function ActivitySheet({
  onOpenChange,
  open,
}: {
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  const { access, base, tables, userId } = useBaseShell();
  const [table, setTable] = useState(ANY);
  const [person, setPerson] = useState(ANY);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const filter: ActivityFilter = {
    actor: person === ANY ? null : person,
    datasetId: table === ANY ? null : table,
    since: dayStart(from),
    until: dayStart(to, 1),
  };
  const feed = useInfiniteQuery({
    enabled: open,
    getNextPageParam: (last: ActivityBatch[]) => (last.length < PAGE ? undefined : lastAt(last)),
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) =>
      await basesStore.baseActivity({ baseId: base.id, before: pageParam, limit: PAGE, ...filter }),
    queryKey: ["bases", "activity", base.id, filter],
  });
  const batches = feed.data === undefined ? [] : feed.data.pages.flat();
  const membersQuery = useQuery({
    ...basesStore.listMembersQueryOptions({ baseId: base.id }),
    enabled: open,
  });
  const actorIds = [
    ...new Set(batches.flatMap((batch) => (batch.actor === null ? [] : [batch.actor]))),
  ];
  const profiles = useQuery({
    ...basesStore.profilesQueryOptions({ ids: actorIds }),
    enabled: open,
  });
  const fieldName = useFieldNames(open ? tables : []);
  const { dialog, revert } = useRevert();

  const personName = personNamer(profiles.data, userId);
  const tableTitle = (id: string) => {
    const match = tables.find((candidate) => candidate.id === id);
    return match === undefined ? "" : match.title;
  };
  const people = [
    { label: "Anyone", value: ANY },
    { label: "You", value: userId },
    ...(membersQuery.data ?? [])
      .filter((member) => member.userId !== userId)
      .map((member) => ({ label: member.profile.name ?? "A member", value: member.userId })),
  ];

  return (
    <Sheet onOpenChange={onOpenChange} open={open}>
      <SheetContent
        className="w-full overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-lg"
        data-testid="activity-sheet"
        side="right"
      >
        <SheetHeader>
          <SheetTitle>Activity</SheetTitle>
          <SheetDescription>Every change to {base.name}, grouped by action.</SheetDescription>
        </SheetHeader>
        <div className="flex flex-col gap-3 px-4 pb-6">
          <div className="flex flex-wrap items-end gap-2">
            <FilterSelect
              label="Table"
              onChange={setTable}
              options={[
                { label: "All tables", value: ANY },
                ...tables.map((t) => ({ label: t.title, value: t.id })),
              ]}
              value={table}
            />
            <FilterSelect label="Person" onChange={setPerson} options={people} value={person} />
            <div className="flex items-center gap-1">
              <Label className="sr-only" htmlFor="activity-from">
                From
              </Label>
              <Input
                className="h-8 w-36"
                id="activity-from"
                onChange={(e) => {
                  setFrom(e.target.value);
                }}
                type="date"
                value={from}
              />
              <span className="text-xs text-muted-foreground">–</span>
              <Label className="sr-only" htmlFor="activity-to">
                To
              </Label>
              <Input
                className="h-8 w-36"
                id="activity-to"
                onChange={(e) => {
                  setTo(e.target.value);
                }}
                type="date"
                value={to}
              />
            </div>
          </div>
          {feed.isPending ? (
            <p className="text-sm text-muted-foreground">Loading activity…</p>
          ) : null}
          {feed.isError ? (
            <p className="text-sm text-destructive">The activity couldn't be loaded.</p>
          ) : null}
          {!feed.isPending && batches.length === 0 ? (
            <p className="text-sm text-muted-foreground">No changes match.</p>
          ) : null}
          <ul className="flex flex-col gap-2">
            {batches.map((batch) => (
              <BatchItem
                batch={batch}
                fieldName={fieldName}
                key={batch.batch_id}
                onRevert={() => {
                  void revert(batch.batch_id);
                }}
                personName={personName}
                revertable={canRevert(batch, userId, access)}
                tableTitle={tableTitle}
              />
            ))}
          </ul>
          {feed.hasNextPage ? (
            <Button
              disabled={feed.isFetchingNextPage}
              onClick={() => {
                void feed.fetchNextPage();
              }}
              type="button"
              variant="outline"
            >
              {feed.isFetchingNextPage ? "Loading…" : "Load older changes"}
            </Button>
          ) : null}
        </div>
        {dialog}
      </SheetContent>
    </Sheet>
  );
}
