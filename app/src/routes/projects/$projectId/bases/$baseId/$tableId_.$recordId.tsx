import { Button } from "@caden/ui/components/button";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { useCallback } from "react";

import { RecordPanel, type OpenRecord } from "#/features/bases";

/**
 * One record as a full page with its own URL (design §5: "side sheet → full
 * page"): `/projects/$projectId/bases/$baseId/$tableId/$recordId`. Inside the
 * base shell (header + tabs), not inside the table grid — `$tableId_`
 * un-nests it from the table route.
 */
export const Route = createFileRoute("/projects/$projectId/bases/$baseId/$tableId_/$recordId")({
  component: RecordPage,
});

function RecordPage() {
  const { baseId, projectId, recordId, tableId } = Route.useParams();
  const navigate = Route.useNavigate();
  const openRecord = useCallback<OpenRecord>(
    (target) => {
      void navigate({
        params: { baseId, projectId, recordId: target.recordId, tableId: target.tableId },
        to: "/projects/$projectId/bases/$baseId/$tableId/$recordId",
      });
    },
    [baseId, navigate, projectId],
  );
  return (
    <div className="mx-auto w-full max-w-3xl p-6" data-testid="record-page">
      <RecordPanel
        actions={
          <Button
            nativeButton={false}
            render={
              <Link
                params={{ baseId, projectId, tableId }}
                search={{ peek: recordId }}
                to="/projects/$projectId/bases/$baseId/$tableId"
              />
            }
            size="sm"
            variant="outline"
          >
            <ArrowLeft className="size-3.5" />
            Back to table
          </Button>
        }
        key={`${tableId}-${recordId}`}
        onOpenRecord={openRecord}
        recordId={recordId}
        tableId={tableId}
      />
    </div>
  );
}
