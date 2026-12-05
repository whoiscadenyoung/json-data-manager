import { Button } from "@caden/ui/components/button";
import { Textarea } from "@caden/ui/components/textarea";
import { Toggle } from "@caden/ui/components/toggle";
import { cn } from "@caden/ui/lib/utils";
import { Markdown } from "@tiptap/markdown";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import { StarterKit } from "@tiptap/starter-kit";
import {
  Bold,
  Code,
  Heading2,
  Italic,
  Link2,
  List,
  ListOrdered,
  Quote,
  Redo2,
  Strikethrough,
  Undo2,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { MARKDOWN_TYPOGRAPHY } from "./markdown-view";
import type { RichTextEditorProps } from "./rich-text-editor";

function ToolButton({
  active,
  children,
  disabled,
  label,
  onPress,
}: {
  active?: boolean;
  children: ReactNode;
  disabled?: boolean;
  label: string;
  onPress: () => void;
}) {
  return (
    <Toggle
      aria-label={label}
      disabled={disabled}
      onPressedChange={onPress}
      pressed={active ?? false}
      size="sm"
      title={label}
    >
      {children}
    </Toggle>
  );
}

function promptLink(editor: Editor) {
  const previous = editor.getAttributes("link").href;
  // oxlint-disable-next-line no-alert -- a minimal link prompt; a dialog is phase 11 polish
  const href = window.prompt("Link URL", typeof previous === "string" ? previous : "https://");
  if (href === null) {
    return;
  }
  if (href.trim() === "") {
    editor.chain().focus().extendMarkRange("link").unsetLink().run();
    return;
  }
  editor.chain().focus().extendMarkRange("link").setLink({ href: href.trim() }).run();
}

function Toolbar({ editor }: { editor: Editor }) {
  const state = useEditorState({
    editor,
    selector: ({ editor: current }) => ({
      blockquote: current.isActive("blockquote"),
      bold: current.isActive("bold"),
      bullet: current.isActive("bulletList"),
      canRedo: current.can().redo(),
      canUndo: current.can().undo(),
      code: current.isActive("code"),
      heading: current.isActive("heading", { level: 2 }),
      italic: current.isActive("italic"),
      link: current.isActive("link"),
      ordered: current.isActive("orderedList"),
      strike: current.isActive("strike"),
    }),
  });
  const chain = () => editor.chain().focus();
  return (
    <>
      <ToolButton active={state.bold} label="Bold" onPress={() => chain().toggleBold().run()}>
        <Bold className="size-4" />
      </ToolButton>
      <ToolButton active={state.italic} label="Italic" onPress={() => chain().toggleItalic().run()}>
        <Italic className="size-4" />
      </ToolButton>
      <ToolButton
        active={state.strike}
        label="Strikethrough"
        onPress={() => chain().toggleStrike().run()}
      >
        <Strikethrough className="size-4" />
      </ToolButton>
      <ToolButton active={state.code} label="Code" onPress={() => chain().toggleCode().run()}>
        <Code className="size-4" />
      </ToolButton>
      <ToolButton
        active={state.heading}
        label="Heading"
        onPress={() => chain().toggleHeading({ level: 2 }).run()}
      >
        <Heading2 className="size-4" />
      </ToolButton>
      <ToolButton
        active={state.bullet}
        label="Bulleted list"
        onPress={() => chain().toggleBulletList().run()}
      >
        <List className="size-4" />
      </ToolButton>
      <ToolButton
        active={state.ordered}
        label="Numbered list"
        onPress={() => chain().toggleOrderedList().run()}
      >
        <ListOrdered className="size-4" />
      </ToolButton>
      <ToolButton
        active={state.blockquote}
        label="Quote"
        onPress={() => chain().toggleBlockquote().run()}
      >
        <Quote className="size-4" />
      </ToolButton>
      <ToolButton
        active={state.link}
        label="Link"
        onPress={() => {
          promptLink(editor);
        }}
      >
        <Link2 className="size-4" />
      </ToolButton>
      <ToolButton disabled={!state.canUndo} label="Undo" onPress={() => chain().undo().run()}>
        <Undo2 className="size-4" />
      </ToolButton>
      <ToolButton disabled={!state.canRedo} label="Redo" onPress={() => chain().redo().run()}>
        <Redo2 className="size-4" />
      </ToolButton>
    </>
  );
}

/**
 * Tiptap v3 WYSIWYG over a Markdown string (`@tiptap/markdown`): the value in
 * and out is Markdown; a "Markdown" toggle swaps to the raw source. Loaded
 * lazily on the client only (see `rich-text-editor.tsx`).
 */
export function RichTextEditorImpl({
  className,
  focusOnMount,
  minHeight = "8rem",
  onBlur,
  onChange,
  value,
}: RichTextEditorProps) {
  const [source, setSource] = useState(false);
  const [draft, setDraft] = useState(value);
  const editor = useEditor({
    autofocus: focusOnMount === true ? "end" : false,
    content: value,
    contentType: "markdown",
    editorProps: {
      attributes: {
        "aria-label": "Rich text",
        class: cn(MARKDOWN_TYPOGRAPHY, "min-h-[inherit] px-3 py-2 outline-none"),
      },
    },
    extensions: [StarterKit.configure({ link: { autolink: true, openOnClick: false } }), Markdown],
    immediatelyRender: false,
    onBlur: ({ editor: current }) => {
      if (onBlur !== undefined) {
        onBlur(current.getMarkdown());
      }
    },
    onUpdate: ({ editor: current }) => {
      const markdown = current.getMarkdown();
      setDraft(markdown);
      onChange(markdown);
    },
  });

  const toggleSource = () => {
    if (editor === null) {
      return;
    }
    if (source) {
      editor.commands.setContent(draft, { contentType: "markdown" });
    } else {
      setDraft(editor.getMarkdown());
    }
    setSource(!source);
  };

  return (
    <div
      className={cn("flex flex-col rounded-md border bg-background", className)}
      data-testid="rich-text-editor"
    >
      <div className="flex flex-wrap items-center gap-0.5 border-b p-1">
        {editor !== null && !source ? <Toolbar editor={editor} /> : null}
        <Button
          aria-pressed={source}
          className="ml-auto h-7 px-2 text-xs"
          onClick={toggleSource}
          size="sm"
          type="button"
          variant={source ? "secondary" : "ghost"}
        >
          Markdown
        </Button>
      </div>
      {source ? (
        <Textarea
          aria-label="Markdown source"
          className="rounded-none border-0 font-mono text-xs shadow-none focus-visible:ring-0"
          onBlur={() => {
            if (onBlur !== undefined) {
              onBlur(draft);
            }
          }}
          onChange={(event) => {
            setDraft(event.target.value);
            onChange(event.target.value);
          }}
          style={{ minHeight }}
          value={draft}
        />
      ) : (
        <div style={{ minHeight }}>
          <EditorContent className="min-h-[inherit] text-sm" editor={editor} />
        </div>
      )}
    </div>
  );
}
