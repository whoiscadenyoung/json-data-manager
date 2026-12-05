import { Button } from "@caden/ui/components/button";
import { Popover, PopoverContent, PopoverTrigger } from "@caden/ui/components/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@caden/ui/components/tooltip";
import { cellTriggerClass } from "@caden/ui/niko-table/grid/cells/cell-styles";
import { GridCellDisplay } from "@caden/ui/niko-table/grid/cells/grid-cell-display";
import { useRef } from "react";

import { markdownPlainText } from "../../lib/markdown-text";
import type { BaseCellProps } from "../grid-cells";
import { MarkdownView } from "./markdown-view";
import { RichTextEditor } from "./rich-text-editor";

/** A cell's Markdown (its raw text). */
function markdownOf(props: BaseCellProps): string {
  return props.cell.status === "empty" ? "" : props.cell.raw;
}

/** Editing: the WYSIWYG editor in a popover over the cell; closing commits the Markdown. */
function RichTextCellEditor(props: BaseCellProps) {
  const { cell, isSelected, onCommit, onEditingChange } = props;
  const initial = markdownOf(props);
  const draft = useRef(initial);
  const close = () => {
    const next = draft.current.trim() === "" ? "" : draft.current;
    if (next !== initial) {
      onCommit(
        next === ""
          ? { raw: "", status: "empty", value: null }
          : { raw: next, status: "valid", value: next },
      );
    }
    onEditingChange(false);
  };
  return (
    <Popover
      onOpenChange={(open) => {
        if (!open) {
          close();
        }
      }}
      open
    >
      <PopoverTrigger
        render={
          <Button
            className={cellTriggerClass({
              isEmpty: initial === "",
              isFocused: true,
              isSelected,
              status: cell.status,
            })}
            type="button"
            variant="ghost"
          />
        }
      >
        <span className="flex-1 truncate">{markdownPlainText(initial)}</span>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-[min(36rem,90vw)] p-2"
        data-grid-cell-editor=""
        onKeyDown={(event) => {
          // keep grid shortcuts out of the editor; Escape still closes the popover
          if (event.key !== "Escape") {
            event.stopPropagation();
          }
        }}
      >
        <RichTextEditor
          focusOnMount
          onChange={(markdown) => {
            draft.current = markdown;
          }}
          value={initial}
        />
        <p className="mt-1 text-xs text-muted-foreground">Click outside or press Esc to save.</p>
      </PopoverContent>
    </Popover>
  );
}

/**
 * A rich text grid cell: one line of plain text, the rendered Markdown in a
 * tooltip, and the WYSIWYG editor in a popover while editing (design §3.2/§6).
 */
export function RichTextCell(props: BaseCellProps) {
  if (props.isEditing) {
    return <RichTextCellEditor {...props} />;
  }
  const markdown = markdownOf(props);
  const display = (
    <GridCellDisplay
      error={props.cell.error}
      isFocused={props.isFocused}
      isSelected={props.isSelected}
      status={props.cell.status}
    >
      {markdownPlainText(markdown)}
    </GridCellDisplay>
  );
  if (markdown === "") {
    return display;
  }
  return (
    <Tooltip>
      <TooltipTrigger render={<div className="h-full w-full" />}>{display}</TooltipTrigger>
      <TooltipContent
        align="start"
        className="block max-h-80 max-w-md overflow-auto bg-popover text-popover-foreground shadow-md"
        side="bottom"
      >
        <MarkdownView markdown={markdown} />
      </TooltipContent>
    </Tooltip>
  );
}
