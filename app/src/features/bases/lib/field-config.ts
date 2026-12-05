import {
  fieldStorage,
  ROLLUP_FNS,
  sortedChildren,
  type FieldDef,
  type FieldType,
  type JsonObject,
  type RollupFn,
} from "@caden/data-core/fields";

/**
 * The add-field dialog's config for link and computed fields (Bases phase 4,
 * #375; design §3.1/§3.2): what `add_field` (0043 `field_config_check`)
 * accepts for `link`, `lookup`, `rollup` and `count`.
 */

/** Rollup functions as the dialog names them. */
export const ROLLUP_LABELS: Record<RollupFn, string> = {
  array_unique: "Unique values",
  avg: "Average",
  concat: "Join as text",
  count_unique: "Count unique values",
  count_values: "Count values",
  earliest: "Earliest",
  latest: "Latest",
  max: "Maximum",
  min: "Minimum",
  sum: "Sum",
};

export const ROLLUP_OPTIONS: readonly RollupFn[] = ROLLUP_FNS;

/** Link field settings, as the dialog collects them. */
export interface LinkSettings {
  targetId: string;
  /** Each row links to many records (else one). */
  many: boolean;
  /** Each target record links back to many rows (else one). */
  inverseMany: boolean;
  /** The inverse field's name on the target table. */
  inverseName: string;
}

/** `add_field` config for a link: the inverse field is created on the target by the RPC. */
export function linkConfig(settings: LinkSettings): JsonObject {
  const config: JsonObject = {
    allow_multiple: settings.many,
    inverse_allow_multiple: settings.inverseMany,
    target_dataset_id: settings.targetId,
  };
  if (settings.inverseName.trim() !== "") {
    config.inverse_name = settings.inverseName.trim();
  }
  return config;
}

/**
 * The inverse field's suggested name: the source table's title for a link to
 * another table ("Models" on Manufacturers), "<field> (linked from)" for a
 * self-link (Manufacturers → Parent group gets "Parent group (linked from)",
 * which the user renames to e.g. "Brands").
 */
export function defaultInverseName(args: {
  sourceTitle: string;
  targetId: string;
  sourceId: string;
  fieldName: string;
}): string {
  if (args.targetId === args.sourceId) {
    const name = args.fieldName.trim() === "" ? "Link" : args.fieldName.trim();
    return `${name} (linked from)`;
  }
  return args.sourceTitle;
}

/** A table's link fields (what lookup/rollup/count fields go through). */
export function linkFieldsOf(fields: readonly FieldDef[]): FieldDef[] {
  return sortedChildren(fields).filter((field) => field.type === "link" && field.id !== undefined);
}

/** Fields of the linked table a lookup/rollup may read: stored top-level fields. */
export function lookupTargetsOf(fields: readonly FieldDef[]): FieldDef[] {
  return sortedChildren(fields).filter(
    (field) => fieldStorage(field.type) === "data" && field.id !== undefined,
  );
}

/** Computed fields need a link field to go through. */
export function isComputedType(type: FieldType): type is "lookup" | "rollup" | "count" {
  return type === "lookup" || type === "rollup" || type === "count";
}

/** `add_field` config for a lookup/rollup/count (null = incomplete). */
export function computedConfig(args: {
  type: "lookup" | "rollup" | "count";
  linkFieldId: string | null;
  targetFieldId: string | null;
  fn: RollupFn;
}): JsonObject | null {
  if (args.linkFieldId === null) {
    return null;
  }
  if (args.type === "count") {
    return { link_field_id: args.linkFieldId };
  }
  if (args.targetFieldId === null) {
    return null;
  }
  const config: JsonObject = {
    link_field_id: args.linkFieldId,
    target_field_id: args.targetFieldId,
  };
  if (args.type === "rollup") {
    config.fn = args.fn;
  }
  return config;
}
