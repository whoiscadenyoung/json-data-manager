import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

import { TableGrid } from "#/features/bases";

// `layout` = the table layout to open (a table_layouts id; saved layouts land
// in phase 8 — until then the grid keeps its view state locally).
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
  return <TableGrid key={tableId} tableId={tableId} />;
}
