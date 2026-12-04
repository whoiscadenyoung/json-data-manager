import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { z } from "zod";

import { ProjectBases } from "#/features/bases";
import { useProjectShell } from "#/features/publishing";

// `new` = open the "New base" dialog on arrival (the shell's "Add new → Base").
const searchSchema = z.object({
  new: z.boolean().optional(),
});

/** Bases section of the project shell (Bases phase 2, #373). */
export const Route = createFileRoute("/projects/$projectId/bases/")({
  component: BasesSection,
  validateSearch: searchSchema,
});

function BasesSection() {
  const { canEdit, projectId } = useProjectShell(),
    search = Route.useSearch(),
    navigate = useNavigate();
  return (
    <ProjectBases
      canCreate={canEdit}
      key={search.new === true ? "new" : "list"}
      onStartNewHandled={() => {
        void navigate({
          params: { projectId },
          replace: true,
          search: {},
          to: "/projects/$projectId/bases",
        });
      }}
      projectId={projectId}
      startNew={search.new === true}
    />
  );
}
