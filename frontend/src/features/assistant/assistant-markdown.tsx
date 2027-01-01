import type { Components } from "react-markdown";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

/** Only web links stay links; anything else renders as plain text (AST-07). */
const WEB_LINK = /^https?:\/\//i;

const components: Components = {
  // Block remote Markdown images: the alt text stays, the image never loads.
  img: ({ alt }) => (alt ? <span>{alt}</span> : null),
  a: ({ href, children }) =>
    href && WEB_LINK.test(href) ? (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    ) : (
      <span>{children}</span>
    ),
};

/**
 * A stored or streaming assistant answer, rendered as Markdown (AST-07):
 * GFM tables, lists, emphasis and code are formatted, while raw HTML is
 * never turned into elements (no rehype-raw), remote images are blocked,
 * and only http(s) links stay links. The server has already stripped
 * invisible Unicode from stored content.
 */
export function AssistantMarkdown({ content }: { content: string }) {
  return (
    <div className="assistant-message-body assistant-markdown">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {content}
      </ReactMarkdown>
    </div>
  );
}
