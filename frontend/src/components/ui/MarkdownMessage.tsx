'use client';

import { memo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

// Renders AI chat responses as Markdown with styling tuned to match the
// existing chat bubbles. We keep the styling tight — tailwind typography
// isn't installed, so we hand-tune each element instead of using `prose`.

const components: Components = {
  p: ({ children }) => (
    <p className="mb-2 last:mb-0 leading-relaxed">{children}</p>
  ),
  strong: ({ children }) => (
    <strong className="font-semibold text-foreground">{children}</strong>
  ),
  em: ({ children }) => <em className="italic">{children}</em>,
  ul: ({ children }) => (
    <ul className="list-disc pl-5 space-y-1 mb-2 last:mb-0 marker:text-muted-foreground">
      {children}
    </ul>
  ),
  ol: ({ children }) => (
    <ol className="list-decimal pl-5 space-y-1 mb-2 last:mb-0 marker:text-muted-foreground">
      {children}
    </ol>
  ),
  li: ({ children }) => <li className="leading-relaxed">{children}</li>,
  h1: ({ children }) => (
    <h3 className="text-sm font-semibold text-foreground mb-1 mt-2 first:mt-0">
      {children}
    </h3>
  ),
  h2: ({ children }) => (
    <h3 className="text-sm font-semibold text-foreground mb-1 mt-2 first:mt-0">
      {children}
    </h3>
  ),
  h3: ({ children }) => (
    <h3 className="text-sm font-semibold text-foreground mb-1 mt-2 first:mt-0">
      {children}
    </h3>
  ),
  h4: ({ children }) => (
    <h4 className="text-sm font-semibold text-foreground mb-1 mt-2 first:mt-0">
      {children}
    </h4>
  ),
  blockquote: ({ children }) => (
    <blockquote className="border-l-2 border-border pl-3 italic text-muted-foreground my-2">
      {children}
    </blockquote>
  ),
  code: ({ inline, className, children, ...props }: any) => {
    if (inline) {
      return (
        <code
          className="rounded bg-muted/60 px-1 py-0.5 text-[0.85em] font-mono"
          {...props}
        >
          {children}
        </code>
      );
    }
    return (
      <code
        className={`block rounded bg-muted/60 p-2 text-[0.85em] font-mono overflow-x-auto overflow-y-hidden my-2 ${className ?? ''}`}
        {...props}
      >
        {children}
      </code>
    );
  },
  pre: ({ children }) => (
    <pre className="rounded bg-muted/60 p-2 my-2 overflow-x-auto overflow-y-hidden text-[0.85em]">
      {children}
    </pre>
  ),
  a: ({ href, children }) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-primary underline underline-offset-2 hover:opacity-80"
    >
      {children}
    </a>
  ),
  hr: () => <hr className="my-3 border-border" />,
  table: ({ children }) => (
    <div className="my-2 overflow-x-auto overflow-y-hidden">
      <table className="border-collapse text-xs">{children}</table>
    </div>
  ),
  th: ({ children }) => (
    <th className="border border-border px-2 py-1 text-left font-semibold">
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td className="border border-border px-2 py-1 align-top">{children}</td>
  ),
};

export interface MarkdownMessageProps {
  content: string;
  /** Show a blinking caret at the end — used while a response is streaming. */
  streaming?: boolean;
  className?: string;
}

function MarkdownMessageImpl({
  content,
  streaming = false,
  className,
}: MarkdownMessageProps) {
  const trimmed = content.trim();
  if (!trimmed) {
    if (streaming) {
      return (
        <div className={['text-sm text-muted-foreground', className ?? ''].join(' ')}>
          <span className="inline-block w-1.5 h-3.5 bg-muted-foreground/60 animate-pulse rounded-sm align-middle mr-2" />
          Drafting narration…
        </div>
      );
    }
    return null;
  }

  return (
    <div
      className={[
        'text-sm text-foreground leading-relaxed break-words',
        className ?? '',
      ].join(' ')}
    >
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {trimmed}
      </ReactMarkdown>
      {streaming && (
        <span
          aria-hidden="true"
          className="inline-block w-1.5 h-4 -mb-0.5 ml-0.5 bg-muted-foreground/70 animate-pulse align-middle"
        />
      )}
    </div>
  );
}

export const MarkdownMessage = memo(MarkdownMessageImpl);
