import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@caden/ui/components/empty";
import { Navigate } from "@tanstack/react-router";
import { Table2 } from "lucide-react";

import { landingTableId } from "../lib/base-access";
import { useBaseShell } from "./base-context";

/** `/projects/$projectId/bases/$baseId`: opens the first table; a base with no tables says so. */
export function BaseLanding() {
  const { access, base, projectId, tables } = useBaseShell(),
    tableId = landingTableId(tables);
  if (tableId !== undefined) {
    return (
      <Navigate
        params={{ baseId: base.id, projectId, tableId }}
        replace
        to="/projects/$projectId/bases/$baseId/$tableId"
      />
    );
  }
  return (
    <Empty className="m-6 border">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Table2 />
        </EmptyMedia>
        <EmptyTitle>No tables yet</EmptyTitle>
        <EmptyDescription>
          {access.canEditSchema
            ? "Use “Add table” above to create this base's first table."
            : "A base manager or owner can add tables to this base."}
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
