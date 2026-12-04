import type { UseDataGrid } from "@caden/ui/niko-table/grid/hooks/use-data-grid";
import type { GridRow } from "@caden/ui/niko-table/grid/types/grid-cell";
import { describe, expect, it, vi } from "vitest";

import { readOnlyGrid } from "./grid-readonly";

describe("readOnlyGrid (viewers)", () => {
  it("drops every data mutation but lets page loads settle", () => {
    const updateRows = vi.fn<UseDataGrid<GridRow>["updateRows"]>();
    const setCell = vi.fn<UseDataGrid<GridRow>["setCell"]>();
    const engine = { canUndo: true, setCell, updateRows } as unknown as UseDataGrid<GridRow>;
    const grid = readOnlyGrid(engine);
    grid.setCell("r1", "name", { raw: "x", status: "valid", value: "x" });
    grid.updateRows((rows) => rows);
    expect(grid.addRows(3)).toStrictEqual([]);
    expect(grid.canUndo).toBe(false);
    expect(setCell).not.toHaveBeenCalled();
    expect(updateRows).not.toHaveBeenCalled();
    grid.updateRows((rows) => rows, { history: false });
    expect(updateRows).toHaveBeenCalledTimes(1);
  });
});
