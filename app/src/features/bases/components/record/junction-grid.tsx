import type { FieldDef } from "@caden/data-core/fields";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import * as basesStore from "@/lib/store/bases";
import type { BaseTableRow, RowFilter } from "@/lib/store/bases";

import { allColumnsOf, gridColumnsOf, linkCell } from "../../lib/grid-model";
import { BaseGrid } from "../base-grid";
import type { ColumnActions } from "../grid-header";
import type { ConfirmCreate } from "../use-grid-sync";

const NOOP_ACTIONS: ColumnActions = {
  onChangeType: () => undefined,
  onDelete: () => undefined,
  onFilter: () => undefined,
  onHide: () => undefined,
  onInsert: () => undefined,
  onRename: () => undefined,
  onSort: () => undefined,
  onToggleExpand: () => undefined,
};

/**
 * A junction table's rows that link to one record, as an inline grid in the
 * record peek (design §2: Fitments under a Feature). The back-link column is
 * hidden and pre-filled on new rows, so users never edit the junction by
 * hand. Writes go through the same `apply_row_changes` batch path.
 */
export function JunctionGrid({
  backLink,
  canEditData,
  confirmCreate,
  parentLabel,
  recordId,
  table,
}: {
  /** The junction's link field pointing back at the record's table. */
  backLink: FieldDef;
  canEditData: boolean;
  confirmCreate: ConfirmCreate;
  parentLabel: string;
  recordId: string;
  table: BaseTableRow;
}) {
  const fieldsQuery = useQuery(basesStore.listFieldsQueryOptions({ datasetId: table.id }));
  const filters = useMemo<RowFilter[]>(
    () => [{ op: "linked_to", path: backLink.key, value: [recordId] }],
    [backLink.key, recordId],
  );
  const fields = fieldsQuery.data;
  const pageQuery = useQuery({
    enabled: fields !== undefined,
    gcTime: 0,
    queryFn: async () => await basesStore.fetchRowsPage({ datasetId: table.id, filters }),
    queryKey: [
      "bases",
      "junctionPage",
      table.id,
      recordId,
      fields === undefined ? "" : JSON.stringify(fields),
    ],
  });
  const hidden = useMemo(() => new Set([backLink.key]), [backLink.key]);
  const allColumns = useMemo(
    () => (fields === undefined ? [] : allColumnsOf(fields, table.primaryFieldId)),
    [fields, table.primaryFieldId],
  );
  const columns = useMemo(
    () =>
      fields === undefined
        ? []
        : gridColumnsOf({ fields, hidden, primaryFieldId: table.primaryFieldId }),
    [fields, hidden, table.primaryFieldId],
  );
  const newRowCells = useMemo(
    () => ({ [backLink.key]: linkCell([{ id: recordId, label: parentLabel }]) }),
    [backLink.key, parentLabel, recordId],
  );
  if (fieldsQuery.isError || pageQuery.isError) {
    return <p className="text-sm text-destructive">The {table.title} rows couldn't be loaded.</p>;
  }
  if (fields === undefined || pageQuery.data === undefined) {
    return <p className="text-sm text-muted-foreground">Loading {table.title}…</p>;
  }
  return (
    <div className="flex h-72 flex-col" data-testid="junction-grid">
      <BaseGrid
        actions={NOOP_ACTIONS}
        allColumns={allColumns}
        canEditData={canEditData}
        canEditSchema={false}
        columns={columns}
        confirmCreate={confirmCreate}
        datasetId={table.id}
        filters={filters}
        firstPage={pageQuery.data}
        key={pageQuery.dataUpdatedAt}
        maxHeight="14rem"
        newRowCells={newRowCells}
        onAddField={() => undefined}
        onError={() => {
          void pageQuery.refetch();
        }}
        onExpand={() => undefined}
        sort={[]}
        toolbar={null}
      />
    </div>
  );
}
