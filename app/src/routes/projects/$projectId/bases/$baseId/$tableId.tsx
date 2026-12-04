import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

import { TableBodyPreview } from "#/features/bases";

// `layout` = the table layout to open (a table_layouts id; phase 4 adds the
// layout switcher — until then the table renders its read-only preview).
const searchSchema = z.object({
  layout: z.string().optional(),
});

/** One base table: `/projects/$projectId/bases/$baseId/$tableId?layout=` (design §5). */
export const Route = createFileRoute("/projects/$projectId/bases/$baseId/$tableId")({
  component: TablePage,
  validateSearch: searchSchema,
});

function TablePage() {
  const { tableId } = Route.useParams();
  return <TableBodyPreview key={tableId} tableId={tableId} />;
}
