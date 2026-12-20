import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, ImagePlus, Link2, Paintbrush, Square, X } from 'lucide-react';
import type { ChatAttachment, ImageAspectRatio } from '../types';
import { processImageFile } from '../utils/image';

interface ComposerProps {
  value: string;
  onChange: (value: string) => void;
  attachments: ChatAttachment[];
  onAddAttachments: (items: ChatAttachment[]) => void;
  onRemoveAttachment: (id: string) => void;
  isImageMode: boolean;
  onToggleImageMode: () => void;
  aspectRatio: ImageAspectRatio;
  onAspectRatioChange: (ratio: ImageAspectRatio) => void;
  onSubmit: () => void;
  onStop: () => void;
  isStreaming: boolean;
  placeholder?: string;
  autoFocus?: boolean;
}

const IMAGE_QUICK_ACTIONS = [
  'Search & identify this image',
  'Describe what you see',
  'Read all text in this photo',
];

const ASPECT_RATIOS: ImageAspectRatio[] = ['1:1', '16:9', '9:16', '4:3', '3:4'];

export function Composer({
  value,
  onChange,
  attachments,
  onAddAttachments,
  onRemoveAttachment,
  isImageMode,
  onToggleImageMode,
  aspectRatio,
  onAspectRatioChange,
  onSubmit,
  onStop,
  isStreaming,
  placeholder = 'Ask Kestrel anything...',
  autoFocus = false,
}: ComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const detectedUrls = useMemo(() => {
    const matches = value.match(/https?:\/\/[^\s<>()]+/gi);
    return matches ? Array.from(new Set(matches)) : [];
  }, [value]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [value]);

  const handleFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList).filter((f) => f.type.startsWith('image/'));
    if (files.length === 0) return;

    const remaining = Math.max(0, 4 - attachments.length);
    if (remaining === 0) {
      setUploadError('You can attach up to 4 photos per message.');
      return;
    }

    setUploadError(null);
    const chosen = files.slice(0, remaining);
    try {
      const processed = await Promise.all(chosen.map(processImageFile));
      onAddAttachments(processed);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Could not load that image.');
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!isStreaming && (value.trim() || attachments.length > 0)) {
        onSubmit();
      }
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData.items ?? []);
    const imageFiles = items
      .filter((item) => item.type.startsWith('image/'))
      .map((item) => item.getAsFile())
      .filter((f): f is File => f !== null);
    if (imageFiles.length > 0) {
      e.preventDefault();
      void handleFiles(imageFiles);
    }
  };

  const canSend = Boolean(value.trim() || attachments.length > 0);

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragging(true);
      }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragging(false);
        if (e.dataTransfer.files?.length) {
          void handleFiles(e.dataTransfer.files);
        }
      }}
      className={`rounded-3xl border px-3.5 py-2.5 transition-colors ${
        isDragging
          ? 'border-blue-500 bg-blue-50/70 dark:border-blue-400 dark:bg-blue-950/30'
          : isImageMode
            ? 'border-blue-400 bg-white dark:border-blue-500/70 dark:bg-slate-900'
            : 'border-slate-200 bg-slate-100/80 focus-within:border-slate-300 focus-within:bg-white dark:border-slate-800 dark:bg-slate-900 dark:focus-within:border-slate-700'
      }`}
    >
      {/* Image generation bar when active */}
      {isImageMode && (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-1 pb-2 dark:border-slate-800">
          <div className="flex items-center gap-2 text-xs font-medium text-blue-700 dark:text-sky-300">
            <Paintbrush className="h-3.5 w-3.5 shrink-0" />
            <span>
              {attachments.length > 0
                ? 'Create image using attached reference photo'
                : 'Create image mode'}
            </span>
          </div>

          <div className="flex items-center gap-1" role="group" aria-label="Aspect ratio">
            {ASPECT_RATIOS.map((ratio) => (
              <button
                key={ratio}
                type="button"
                onClick={() => onAspectRatioChange(ratio)}
                className={`rounded-lg px-2 py-1 text-[11px] font-medium tabular-nums transition-colors ${
                  aspectRatio === ratio
                    ? 'bg-blue-700 text-white dark:bg-blue-600'
                    : 'text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white'
                }`}
              >
                {ratio}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Attached image previews */}
      {attachments.length > 0 && (
        <div className="mb-2.5 space-y-2 px-1 pt-0.5">
          <div className="flex flex-wrap gap-2">
            {attachments.map((att) => (
              <div
                key={att.id}
                className="group relative h-16 w-16 overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800"
              >
                <img
                  src={att.previewUrl}
                  alt={att.name}
                  className="h-full w-full object-cover"
                />
                <button
                  type="button"
                  onClick={() => onRemoveAttachment(att.id)}
                  aria-label={`Remove ${att.name}`}
                  className="absolute right-1 top-1 inline-flex h-5 w-5 items-center justify-center rounded-full bg-slate-900/80 text-white hover:bg-slate-900"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>

          {!value.trim() && !isImageMode && (
            <div className="flex flex-wrap gap-1.5">
              {IMAGE_QUICK_ACTIONS.map((label) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => onChange(label)}
                  className="rounded-xl border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 transition-colors hover:border-slate-300 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:text-white"
                >
                  {label}
                </button>
              ))}
              <button
                type="button"
                onClick={onToggleImageMode}
                className="rounded-xl border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700 transition-colors hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/60 dark:text-sky-300"
              >
                Use as reference to generate
              </button>
            </div>
          )}
        </div>
      )}

      <div className="flex items-end gap-1.5">
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(e) => {
            if (e.target.files?.length) {
              void handleFiles(e.target.files);
            }
            e.target.value = '';
          }}
        />

        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={isStreaming}
          aria-label="Add photo from gallery"
          title="Add photo from gallery (or use as reference)"
          className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-slate-600 transition-colors hover:bg-slate-200/80 hover:text-slate-900 disabled:opacity-40 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
        >
          <ImagePlus className="h-5 w-5" />
        </button>

        <button
          type="button"
          onClick={onToggleImageMode}
          disabled={isStreaming}
          aria-label={isImageMode ? 'Switch back to chat mode' : 'Create an image'}
          aria-pressed={isImageMode}
          title={isImageMode ? 'Switch back to chat mode' : 'Create an image'}
          className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition-colors disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
            isImageMode
              ? 'bg-blue-700 text-white hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500'
              : 'text-slate-600 hover:bg-slate-200/80 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white'
          }`}
        >
          <Paintbrush className="h-4 w-4" />
        </button>

        <textarea
          ref={textareaRef}
          rows={1}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          placeholder={
            isImageMode
              ? attachments.length > 0
                ? 'Describe how to remix or reimagine your reference photo...'
                : 'Describe the image you want Kestrel to create...'
              : attachments.length > 0
                ? 'Ask what to do with this photo (or send to search it)...'
                : placeholder
          }
          autoFocus={autoFocus}
          aria-label="Message Kestrel"
          className="max-h-[180px] flex-1 resize-none bg-transparent py-2 text-[15px] font-medium leading-relaxed text-blue-700 caret-blue-600 placeholder:font-normal placeholder:text-slate-400 focus:outline-none dark:text-sky-300 dark:caret-sky-400 dark:placeholder:text-slate-500"
        />

        {isStreaming ? (
          <button
            type="button"
            onClick={onStop}
            aria-label="Stop generating"
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-slate-900 text-white transition-colors hover:bg-slate-700 dark:bg-white dark:text-slate-900 dark:hover:bg-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            <Square className="h-3.5 w-3.5 fill-current" />
          </button>
        ) : (
          <button
            type="button"
            onClick={onSubmit}
            disabled={!canSend}
            aria-label={isImageMode ? 'Generate image' : 'Send message'}
            className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white transition-colors disabled:cursor-not-allowed disabled:opacity-30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
              isImageMode
                ? 'bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500'
                : 'bg-slate-900 hover:bg-slate-700 dark:bg-white dark:text-slate-900 dark:hover:bg-slate-200'
            }`}
          >
            <ArrowUp className="h-4 w-4" />
          </button>
        )}
      </div>

      {uploadError && (
        <p className="mt-1.5 px-2 text-xs text-red-600 dark:text-red-400">
          {uploadError}
        </p>
      )}

      {!isImageMode && detectedUrls.length > 0 && (
        <div className="mt-1.5 flex items-center gap-1.5 px-2 text-xs text-blue-700 dark:text-blue-400">
          <Link2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">
            {detectedUrls.length === 1
              ? `Reading URL: ${detectedUrls[0]}`
              : `Reading ${detectedUrls.length} URLs directly`}
          </span>
        </div>
      )}
    </div>
  );
}
