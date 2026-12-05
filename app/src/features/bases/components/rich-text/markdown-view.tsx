import { cn } from "@caden/ui/lib/utils";
import type { ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

/** Typography for rendered Markdown (also the Tiptap editor's content). */
export const MARKDOWN_TYPOGRAPHY =
  "max-w-none text-sm leading-relaxed [&_a]:text-primary [&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:text-base [&_h2]:font-semibold [&_h3]:font-semibold [&_li]:my-0.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-1.5 [&_pre]:overflow-x-auto [&_pre]:rounded [&_pre]:bg-muted [&_pre]:p-2 [&_table]:text-xs [&_td]:border [&_td]:px-1.5 [&_th]:border [&_th]:px-1.5 [&_ul]:list-disc [&_ul]:pl-5";

/** Links in rendered Markdown open in a new tab, without an opener. */
function MarkdownLink({ children, href }: { children?: ReactNode; href?: string }) {
  return (
    <a href={href} rel="noreferrer noopener" target="_blank">
      {children}
    </a>
  );
}

const COMPONENTS = { a: MarkdownLink };

/**
 * Read-only Markdown (CommonMark + GFM) for rich text fields: grid tooltips,
 * the record peek, map popups and app widgets (design §6). Raw HTML in the
 * source is NOT rendered (react-markdown's default), so stored text can't
 * inject markup; links open in a new tab.
 */
export function MarkdownView({ className, markdown }: { className?: string; markdown: string }) {
  return (
    <div className={cn(MARKDOWN_TYPOGRAPHY, className)} data-testid="markdown-view">
      <Markdown components={COMPONENTS} remarkPlugins={[remarkGfm]}>
        {markdown}
      </Markdown>
    </div>
  );
}
