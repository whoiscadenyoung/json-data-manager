import { Suspense, lazy, useSyncExternalStore } from "react";

export interface RichTextEditorProps {
  /** Markdown in (initial value; the editor is uncontrolled after mount). */
  value: string;
  /** Every change, as Markdown. */
  onChange: (markdown: string) => void;
  /** Focus left the editor (the natural commit point), as Markdown. */
  onBlur?: (markdown: string) => void;
  /** Put the caret at the end once the editor mounts (the grid's popover editor). */
  focusOnMount?: boolean;
  className?: string;
  minHeight?: string;
}

const RichTextEditorImpl = lazy(async () => {
  const mod = await import("./rich-text-editor-impl");
  return { default: mod.RichTextEditorImpl };
});

const subscribe = () => () => {};

// SSR-safe "are we on the client yet?" (the CodeMirror rule: editor code
// must never be evaluated during SSR — see packages/ui code-editor.tsx).
function useIsClient() {
  return useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
}

function Fallback({ minHeight = "8rem" }: { minHeight?: string }) {
  return <div className="rounded-md border" style={{ minHeight: `calc(${minHeight} + 2.5rem)` }} />;
}

/**
 * The rich text (Markdown) editor: Tiptap v3 WYSIWYG + a Markdown source
 * toggle, client-only and lazily loaded (design §6).
 */
export function RichTextEditor(props: RichTextEditorProps) {
  const isClient = useIsClient();
  if (!isClient) {
    return <Fallback minHeight={props.minHeight} />;
  }
  return (
    <Suspense fallback={<Fallback minHeight={props.minHeight} />}>
      <RichTextEditorImpl {...props} />
    </Suspense>
  );
}
