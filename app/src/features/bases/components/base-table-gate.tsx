import { useQuery } from "@tanstack/react-query";
import { Navigate } from "@tanstack/react-router";
import type { JSX, ReactNode } from "react";

import * as basesStore from "@/lib/store/bases";

/**
 * Base tables are edited in the base (grid + record peek), not on the legacy
 * dataset pages (rjsf `entry-form-panel` / `entry-details`): a dataset or
 * entry URL that names a base table redirects to the base table, or to the
 * record's full page (Bases phase 5, #376). Loose datasets render `children`.
 */
export function BaseTableGate({
  children,
  datasetId,
  recordId,
}: {
  children: ReactNode;
  datasetId: string;
  recordId?: string;
}): JSX.Element {
  const location = useQuery(basesStore.tableLocationQueryOptions({ datasetId }));
  if (location.isPending) {
    return (
      <div className="flex min-h-100 items-center justify-center">
        <div className="size-8 animate-spin rounded-full border-b-2 border-primary" />
      </div>
    );
  }
  const where = location.data;
  if (where === null || where === undefined) {
    return <>{children}</>;
  }
  if (recordId !== undefined) {
    return (
      <Navigate
        params={{ baseId: where.baseId, projectId: where.projectId, recordId, tableId: datasetId }}
        replace
        to="/projects/$projectId/bases/$baseId/$tableId/$recordId"
      />
    );
  }
  return (
    <Navigate
      params={{ baseId: where.baseId, projectId: where.projectId, tableId: datasetId }}
      replace
      to="/projects/$projectId/bases/$baseId/$tableId"
    />
  );
}
