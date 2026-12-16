import React, { useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { api } from '../api';
import { parentOf } from '../utils';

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

// --- local path resolution ------------------------------------------------

// isExternalUrl reports whether a link/image target addresses a remote or
// inline resource rather than a file next to the document. Windows drive
// paths ("C:\...") are treated as local despite containing a colon.
function isExternalUrl(src: string): boolean {
  if (/^[A-Za-z]:[\\/]/.test(src)) {
    return false;
  }
  return /^(?:[a-z][\w+.-]*:|\/\/)/i.test(src);
}

function isAbsolutePath(p: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(p) || /^[\\/]/.test(p);
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

// resolveRelative joins a relative reference onto the document's directory,
// honouring "." and ".." segments while preserving the archive marker.
function resolveRelative(baseDir: string, rel: string): string {
  const isWin = /^[A-Za-z]:/.test(baseDir) || baseDir.includes('\\');
  const sep = isWin ? '\\' : '/';
  const relParts = rel.split(/[\\/]+/);
  const parts = isAbsolutePath(rel) ? relParts : baseDir.split(/[\\/]+/).concat(relParts);
  const out: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') {
      continue;
    }
    if (part === '..') {
      if (out.length > 1) {
        out.pop();
      }
      continue;
    }
    out.push(part);
  }
  let joined = out.join(sep);
  if (isWin && /^[A-Za-z]:$/.test(joined)) {
    joined += sep;
  }
  return joined;
}

// stripFragment removes "#anchor" and "?query" suffixes from a reference.
function stripFragment(src: string): string {
  return src.split(/[?#]/)[0];
}

// MarkdownImage resolves a document-relative image reference and loads it
// through the Go viewer (which returns a data URL, so images inside archives
// work too). Remote/data URLs are passed straight through.
function MarkdownImage({
  src,
  alt,
  baseDir,
  ...rest
}: { src?: string; alt?: string; baseDir: string } & React.ImgHTMLAttributes<HTMLImageElement>) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setUrl(null);
    setFailed(false);
    if (!src) {
      setFailed(true);
      return;
    }
    if (isExternalUrl(src)) {
      setUrl(src);
      return;
    }
    let cancelled = false;
    const target = resolveRelative(baseDir, safeDecode(stripFragment(src)));
    api
      .read(target)
      .then((res) => {
        if (cancelled) {
          return;
        }
        if (res.kind === 'image' && res.content) {
          setUrl(res.content);
        } else {
          setFailed(true);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFailed(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [src, baseDir]);

  if (failed) {
    return (
      <span className="md-image-missing" title={src}>
        {alt || src}
      </span>
    );
  }
  if (url === null) {
    return <span className="md-image-loading" />;
  }
  return <img src={url} alt={alt ?? ''} {...rest} />;
}

// buildComponents closes over the document directory so relative links and
// images resolve against the file being viewed. Raw HTML is intentionally not
// enabled (no rehype-raw), so inline HTML is escaped — rendering stays XSS-safe.
function buildComponents(baseDir: string): Components {
  return {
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
    // A fenced ```mermaid block arrives as <pre><code class="language-mermaid">,
    // but the `code` override already replaced the child with <Mermaid>, so
    // detect it by component type and skip the <pre> wrapper.
    pre({ node: _node, children }) {
      const first = React.Children.toArray(children)[0];
      if (React.isValidElement(first) && first.type === Mermaid) {
        return <>{children}</>;
      }
      return <pre>{children}</pre>;
    },
    a({ node: _node, href, children, ...props }) {
      const isLocal = Boolean(href) && !isExternalUrl(href!) && !href!.startsWith('#');
      const onClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
        if (!isLocal) {
          return;
        }
        e.preventDefault();
        const target = resolveRelative(baseDir, safeDecode(stripFragment(href!)));
        if (target) {
          void api.openWith(target);
        }
      };
      return (
        <a href={href} target="_blank" rel="noreferrer noopener" onClick={onClick} {...props}>
          {children}
        </a>
      );
    },
    img({ node: _node, src, alt, ...props }) {
      return <MarkdownImage src={src} alt={alt} baseDir={baseDir} {...props} />;
    },
  };
}

export default function MarkdownView({ content, path }: { content: string; path: string }) {
  const baseDir = useMemo(() => parentOf(path) ?? path, [path]);
  const components = useMemo(() => buildComponents(baseDir), [baseDir]);
  return (
    <div className="viewer-markdown">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {content}
      </ReactMarkdown>
    </div>
  );
}
