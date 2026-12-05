import { describe, expect, it } from "vitest";

import { markdownPlainText } from "./markdown-text";
import { rangeOf, toggleYear, yearsLabel, yearsOf } from "./year-list";

describe("year list", () => {
  it("splits stored years into a range and its exceptions", () => {
    expect(rangeOf([2027, 2023, 2024, 2025])).toStrictEqual({
      exceptions: [2026],
      from: 2023,
      to: 2027,
    });
    expect(rangeOf([])).toBeNull();
  });

  it("rebuilds the years from a range minus exceptions", () => {
    expect(yearsOf({ exceptions: [2026], from: 2023, to: 2027 })).toStrictEqual([
      2023, 2024, 2025, 2027,
    ]);
    expect(yearsOf({ exceptions: [], from: 2025, to: 2023 })).toBeNull();
    expect(yearsOf({ exceptions: [], from: 1700, to: 2000 })).toBeNull();
  });

  it("toggles single years and shows the compressed label", () => {
    expect(toggleYear([2023, 2025], 2024)).toStrictEqual([2023, 2024, 2025]);
    expect(toggleYear([2023, 2024], 2024)).toStrictEqual([2023]);
    expect(yearsLabel([2025, 2023, 2024, 2027])).toBe("2023–2025, 2027");
  });
});

describe("markdownPlainText", () => {
  it("strips Markdown markers to one line", () => {
    expect(
      markdownPlainText("# Hands free\n\n- **Divided** highways only\n- see [docs](https://x.y)"),
    ).toBe("Hands free Divided highways only see docs");
    expect(markdownPlainText("`code` and _emphasis_")).toBe("code and emphasis");
  });
});
