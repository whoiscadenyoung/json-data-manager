import type { FieldDef, FieldRow } from "./types.js";

/** Flat `public.fields` rows → the field tree (top-level fields returned). */
export function fieldTreeFromRows(rows: readonly FieldRow[]): FieldDef[] {
  const byParent = new Map<string | null, FieldRow[]>();
  for (const row of rows) {
    const siblings = byParent.get(row.parent_field_id) ?? [];
    siblings.push(row);
    byParent.set(row.parent_field_id, siblings);
  }
  const build = (row: FieldRow): FieldDef => ({
    children: (byParent.get(row.id) ?? []).map(build),
    config: row.config,
    description: row.description,
    id: row.id,
    key: row.key,
    name: row.name,
    position: row.position,
    required: row.required,
    schemaExtras: row.schema_extras,
    type: row.type,
  });
  return (byParent.get(null) ?? []).map(build);
}

/**
 * Depth-first walk over a field tree (parents before children).
 *
 * @yields Each field with its key path from the top.
 */
export function* walkFields(
  fields: readonly FieldDef[],
  path: readonly string[] = [],
): Generator<{ field: FieldDef; path: string[] }> {
  for (const field of fields) {
    const here = [...path, field.key];
    yield { field, path: here };
    yield* walkFields(field.children, here);
  }
}
