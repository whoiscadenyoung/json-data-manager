import type { FieldDef } from "@caden/data-core/fields";
import { useQueries } from "@tanstack/react-query";

import * as basesStore from "@/lib/store/bases";
import type { BaseTableRow } from "@/lib/store/bases";

function collect(fields: readonly FieldDef[], into: Map<string, string>, prefix: string) {
  for (const field of fields) {
    const name = prefix === "" ? field.name : `${prefix} › ${field.name}`;
    if (field.id !== undefined) {
      into.set(field.id, field.key === "[]" ? prefix : name);
    }
    collect(field.children, into, field.key === "[]" ? prefix : name);
  }
}

/** Field id → display name across a base's tables (history lines name fields, not ids). */
export function useFieldNames(
  tables: readonly BaseTableRow[],
): (id: string | null) => string | null {
  const queries = useQueries({
    queries: tables.map((table) => basesStore.listFieldsQueryOptions({ datasetId: table.id })),
  });
  const names = new Map<string, string>();
  for (const query of queries) {
    if (query.data !== undefined) {
      collect(query.data, names, "");
    }
  }
  return (id) => (id === null ? null : (names.get(id) ?? null));
}
