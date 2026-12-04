import { Outlet, createFileRoute } from "@tanstack/react-router";

import { BaseShell } from "#/features/bases";

/**
 * The base LAYOUT (Bases phase 2, #373; design §5): base header + table tabs
 * around the table page. A directory with child routes gets route.tsx (the
 * layout, with <Outlet/>) + index.tsx (the 0021 lesson).
 */
export const Route = createFileRoute("/projects/$projectId/bases/$baseId")({
  component: BaseLayout,
});

function BaseLayout() {
  const { baseId, projectId } = Route.useParams();
  return (
    <BaseShell baseId={baseId} projectId={projectId}>
      <Outlet />
    </BaseShell>
  );
}
