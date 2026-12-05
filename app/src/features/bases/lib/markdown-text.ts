/**
 * Rich text (Markdown) as one line of plain text — what a grid cell shows
 * before the tooltip renders the real Markdown (Bases phase 5, design §6).
 * Deliberately small: strips the common CommonMark/GFM markers, never parses
 * HTML (the read-only renderer does that, safely).
 */
const RULES: ReadonlyArray<[RegExp, string]> = [
  [/```[\s\S]*?```/g, " "],
  [/!\[([^\]]*)\]\([^)]*\)/g, "$1"],
  [/\[([^\]]*)\]\([^)]*\)/g, "$1"],
  [/^\s{0,3}#{1,6}\s+/gm, ""],
  [/^\s{0,3}>\s?/gm, ""],
  [/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/gm, ""],
  [/(\*\*|__|~~|`)/g, ""],
  [/(^|\W)[*_]([^*_\n]+)[*_](?=\W|$)/g, "$1$2"],
  [/\s+/g, " "],
];

export function markdownPlainText(markdown: string): string {
  let text = markdown;
  for (const [pattern, replacement] of RULES) {
    text = text.replace(pattern, replacement);
  }
  return text.trim();
}
