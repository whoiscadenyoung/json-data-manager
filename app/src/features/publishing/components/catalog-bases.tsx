import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";

import { BaseCards } from "#/features/bases";
import * as basesStore from "@/lib/store/bases";

/**
 * The catalog's Bases strip (Bases phase 2, #373; design §12): a base opens
 * into the base page. Its tables are still the project's datasets (owned
 * project_artifacts memberships, so maps and views find them) but are listed
 * here under their base rather than as loose datasets. Shown at the catalog
 * root only, and only when the project has bases.
 */
export function CatalogBases({ projectId }: { projectId: string }) {
  const bases = useQuery(basesStore.listForProjectQueryOptions({ projectId })).data ?? [];
  if (bases.length === 0) {
    return null;
  }
  return (
    <section aria-label="Bases" className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between">
        <h2 className="text-sm font-medium">Bases</h2>
        <Link
          className="text-xs text-muted-foreground hover:underline"
          params={{ projectId }}
          to="/projects/$projectId/bases"
        >
          All bases
        </Link>
      </div>
      <BaseCards bases={bases} />
    </section>
  );
}
