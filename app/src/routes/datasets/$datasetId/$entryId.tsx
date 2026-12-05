import { createFileRoute } from "@tanstack/react-router";

import { BaseTableGate } from "#/features/bases";
import { EntryDetailsPage } from "#/features/datasets";

export const Route = createFileRoute("/datasets/$datasetId/$entryId")({
  component: EntryDetailPage,
});

/** The entry-details page. */
function EntryDetailPage() {
  const { entryId, datasetId } = Route.useParams();
  return (
    <BaseTableGate datasetId={datasetId} recordId={entryId}>
      <EntryDetailsPage entryId={entryId} datasetId={datasetId} />
    </BaseTableGate>
  );
}
