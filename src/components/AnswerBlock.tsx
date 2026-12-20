import { useMemo, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  Globe,
  ImagePlus,
  Loader2,
  RotateCcw,
} from 'lucide-react';
import type { ChatMessage, GeneratedImage } from '../types';
import { injectInlineCitations } from '../utils/citations';

interface AnswerBlockProps {
  message: ChatMessage;
  isStreaming: boolean;
  isLastAssistant: boolean;
  onRetry: () => void;
  onSelectFollowup: (question: string) => void;
  onPreviewImage: (image: { url: string; name: string }) => void;
  onUseAsReference: (image: GeneratedImage) => void;
}

export function AnswerBlock({
  message,
  isStreaming,
  isLastAssistant,
  onRetry,
  onSelectFollowup,
  onPreviewImage,
  onUseAsReference,
}: AnswerBlockProps) {
  const [copied, setCopied] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState(false);

  const grounding = message.grounding;
  const sources = grounding?.sources ?? [];
  const queries = grounding?.webSearchQueries ?? [];
  const genImg = message.generatedImage;

  const renderedMarkdown = useMemo(() => {
    return injectInlineCitations(message.text, grounding);
  }, [message.text, grounding]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(message.text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  const handleDownload = () => {
    if (!genImg) return;
    const ext = genImg.mimeType.includes('png') ? 'png' : 'jpg';
    const link = document.createElement('a');
    link.href = genImg.url;
    link.download = `kestrel-image-${Date.now()}.${ext}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  return (
    <div className="flex items-start gap-3.5 py-4">
      <div
        className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-blue-700 font-display text-xs font-bold text-white dark:bg-blue-600"
        aria-hidden="true"
      >
        K
      </div>

      <div className="min-w-0 flex-1">
        {isStreaming && !message.text && !genImg && !message.error && (
          <div className="flex items-center gap-2 py-1.5 text-sm text-slate-500 dark:text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin text-blue-700 dark:text-blue-400" />
            <span>Working on it...</span>
          </div>
        )}

        {message.error && (
          <div className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-900 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200">
            <div className="flex items-start gap-2.5">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" />
              <div className="space-y-2">
                <p>{message.error}</p>
                <button
                  type="button"
                  onClick={onRetry}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-red-300 bg-white px-3 py-1.5 text-xs font-medium text-red-800 hover:bg-red-50 dark:border-red-800 dark:bg-slate-900 dark:text-red-200 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Try again</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {message.text && (
          <div className="prose-kestrel max-w-[68ch] text-slate-800 dark:text-slate-200">
            <Markdown
              remarkPlugins={[remarkGfm]}
              components={{
                a: ({ href, title, children }) => {
                  const label = String(children ?? '');
                  const isCitation = /^\[\d+\]$/.test(label);
                  if (isCitation) {
                    return (
                      <a
                        href={href}
                        title={title}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mx-0.5 inline-block font-mono text-[11px] font-medium text-blue-700 no-underline hover:underline dark:text-blue-400"
                      >
                        {children}
                      </a>
                    );
                  }
                  return (
                    <a href={href} title={title} target="_blank" rel="noopener noreferrer">
                      {children}
                    </a>
                  );
                },
              }}
            >
              {renderedMarkdown}
            </Markdown>
          </div>
        )}

        {/* Generated Image Output */}
        {genImg && (
          <div className="mt-3 max-w-md space-y-2.5">
            <button
              type="button"
              onClick={() => onPreviewImage({ url: genImg.url, name: genImg.prompt })}
              className="block w-full overflow-hidden rounded-2xl border border-slate-200 bg-slate-100 transition-opacity hover:opacity-95 dark:border-slate-800 dark:bg-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            >
              <img
                src={genImg.url}
                alt={genImg.prompt}
                className="w-full h-auto object-contain"
              />
            </button>

            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <span>{genImg.aspectRatio}</span>
              {genImg.usedReference && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>Made from reference</span>
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleDownload}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Download</span>
              </button>

              <button
                type="button"
                onClick={() => onUseAsReference(genImg)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
              >
                <ImagePlus className="h-3.5 w-3.5" />
                <span>Use as reference</span>
              </button>
            </div>
          </div>
        )}

        {/* Action & compact Sources bar */}
        {!isStreaming && (message.text || genImg) && !message.error && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {message.text && (
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100 whitespace-nowrap shrink-0"
              >
                {copied ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    <span>Copy</span>
                  </>
                )}
              </button>
            )}

            {isLastAssistant && (
              <button
                type="button"
                onClick={onRetry}
                className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100 whitespace-nowrap shrink-0"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Regenerate</span>
              </button>
            )}

            {(sources.length > 0 || queries.length > 0) && (
              <button
                type="button"
                onClick={() => setSourcesOpen((prev) => !prev)}
                className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white whitespace-nowrap shrink-0"
              >
                <Globe className="h-3.5 w-3.5 text-blue-700 dark:text-blue-400" />
                <span>
                  Sources{sources.length > 0 ? ` (${sources.length})` : ''}
                </span>
                {sourcesOpen ? (
                  <ChevronUp className="h-3.5 w-3.5" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" />
                )}
              </button>
            )}
          </div>
        )}

        {/* Expandable Sources Drawer */}
        {sourcesOpen && (sources.length > 0 || queries.length > 0) && (
          <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 text-xs dark:border-slate-800 dark:bg-slate-900/70">
            {queries.length > 0 && (
              <p className="mb-2.5 text-slate-500 dark:text-slate-400 font-mono text-[11px]">
                Searched: {queries.map((q) => `"${q}"`).join(' · ')}
              </p>
            )}
            <ul className="space-y-1.5" role="list">
              {sources.map((src) => (
                <li key={`${src.index}-${src.uri}`}>
                  <a
                    href={src.uri}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-slate-700 hover:bg-white hover:text-blue-700 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-blue-400"
                  >
                    <span className="truncate">
                      <span className="font-mono text-[11px] text-blue-700 dark:text-blue-400 mr-1.5">
                        [{src.index}]
                      </span>
                      <span>{src.title}</span>
                      <span className="text-slate-400 dark:text-slate-500 ml-1.5">
                        · {src.domain}
                      </span>
                    </span>
                    <ExternalLink className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                  </a>
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* Simple Follow-ups */}
        {!isStreaming &&
          isLastAssistant &&
          message.followups &&
          message.followups.length > 0 && (
            <div className="mt-4 flex flex-wrap gap-2">
              {message.followups.map((q, idx) => (
                <button
                  key={`${q}-${idx}`}
                  type="button"
                  onClick={() => onSelectFollowup(q)}
                  className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-left text-xs text-slate-700 transition-colors hover:border-blue-400 hover:text-blue-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:border-blue-500 dark:hover:text-blue-400"
                >
                  {q}
                </button>
              ))}
            </div>
          )}
      </div>
    </div>
  );
}
