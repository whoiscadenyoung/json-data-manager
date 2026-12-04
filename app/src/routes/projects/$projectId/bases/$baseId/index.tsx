import { createFileRoute } from "@tanstack/react-router";

import { BaseLanding } from "#/features/bases";

/** A base without a table in the URL opens its first table. */
export const Route = createFileRoute("/projects/$projectId/bases/$baseId/")({
  component: BaseLanding,
});
