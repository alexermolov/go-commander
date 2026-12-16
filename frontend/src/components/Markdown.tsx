import React, { useEffect, useRef, useState } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

// Mermaid diagrams are rendered lazily: the (heavy) library is only imported
// when a document actually contains a ```mermaid block.
let mermaidSeq = 0;

function Mermaid({ chart }: { chart: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setError('');
    (async () => {
      try {
        const mermaid = (await import('mermaid')).default;
        mermaid.initialize({
          startOnLoad: false,
          theme: 'dark',
          securityLevel: 'strict',
        });
        const id = `mermaid-${++mermaidSeq}`;
        const { svg } = await mermaid.render(id, chart);
        if (!cancelled && ref.current) {
          ref.current.innerHTML = svg;
        }
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : String(e));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [chart]);

  if (error) {
    return <pre className="md-mermaid-error">{error}</pre>;
  }
  return <div className="md-mermaid" ref={ref} />;
}

// Raw HTML is intentionally not enabled (no rehype-raw), so inline HTML in the
// document is escaped rather than executed — this keeps rendering XSS-safe.
const components: Components = {
  code({ node: _node, className, children, ...props }) {
    const lang = /language-(\w+)/.exec(className ?? '')?.[1];
    if (lang === 'mermaid') {
      return <Mermaid chart={String(children).replace(/\n$/, '')} />;
    }
    return (
      <code className={className} {...props}>
        {children}
      </code>
    );
  },
  // A fenced ```mermaid block arrives as <pre><code class="language-mermaid">.
  // Return the child directly so Mermaid is not wrapped in a <pre>.
  pre({ node: _node, children }) {
    const first = React.Children.toArray(children)[0];
    if (
      React.isValidElement(first) &&
      typeof (first.props as { className?: string }).className === 'string' &&
      (first.props as { className: string }).className.includes('language-mermaid')
    ) {
      return <>{children}</>;
    }
    return <pre>{children}</pre>;
  },
  a({ node: _node, href, children, ...props }) {
    return (
      <a href={href} target="_blank" rel="noreferrer noopener" {...props}>
        {children}
      </a>
    );
  },
};

export default function MarkdownView({ content }: { content: string }) {
  return (
    <div className="viewer-markdown">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {content}
      </ReactMarkdown>
    </div>
  );
}
