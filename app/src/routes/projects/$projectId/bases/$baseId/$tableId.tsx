import { Button } from "@caden/ui/components/button";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Maximize2 } from "lucide-react";
import { useCallback } from "react";
import { z } from "zod";

import { RecordPeekSheet, TableGrid, type OpenRecord } from "#/features/bases";

// `layout` = the saved table layout to open (a table_layouts id; absent =
// the default grid, whose view state is local until saved as a layout).
// `peek` = the record open in the side sheet; `peekTable` = its table when it
// isn't this one (a linked record opened from a chip).
const searchSchema = z.object({
  layout: z.string().optional(),
  peek: z.string().optional(),
  peekTable: z.string().optional(),
});

/** One base table: `/projects/$projectId/bases/$baseId/$tableId?layout=&peek=` (design §5). */
export const Route = createFileRoute("/projects/$projectId/bases/$baseId/$tableId")({
  component: TablePage,
  validateSearch: searchSchema,
});

function TablePage() {
  const { baseId, projectId, tableId } = Route.useParams();
  const { layout, peek, peekTable } = Route.useSearch();
  const navigate = Route.useNavigate();
  const openRecord = useCallback<OpenRecord>(
    (target) => {
      void navigate({
        search: (prev) => ({
          ...prev,
          peek: target.recordId,
          peekTable: target.tableId === tableId ? undefined : target.tableId,
        }),
      });
    },
    [navigate, tableId],
  );
  const peekTableId = peekTable ?? tableId;
  return (
    <>
      <TableGrid
        key={tableId}
        layoutId={layout}
        onLayoutChange={(next) => {
          void navigate({ search: (prev) => ({ ...prev, layout: next }) });
        }}
        onOpenRecord={openRecord}
        tableId={tableId}
      />
      <RecordPeekSheet
        fullPageLink={
          peek === undefined ? null : (
            <Button
              className="mt-1"
              nativeButton={false}
              render={
                <Link
                  params={{ baseId, projectId, recordId: peek, tableId: peekTableId }}
                  to="/projects/$projectId/bases/$baseId/$tableId/$recordId"
                />
              }
              size="sm"
              variant="outline"
            >
              <Maximize2 className="size-3.5" />
              Open page
            </Button>
          )
        }
        onClose={() => {
          void navigate({ search: (prev) => ({ ...prev, peek: undefined, peekTable: undefined }) });
        }}
        onOpenRecord={openRecord}
        recordId={peek}
        tableId={peekTableId}
      />
    </>
  );
}
