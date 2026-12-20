import { useEffect, useState } from 'react';
import { Pencil, Star, Trash2, X } from 'lucide-react';
import type { ResearchThread } from '../types';

interface ChatActionModalProps {
  thread: ResearchThread | null;
  onClose: () => void;
  onRename: (id: string, newTitle: string) => void;
  onToggleSpecial: (id: string) => void;
  onDelete: (id: string) => void;
}

export function ChatActionModal({
  thread,
  onClose,
  onRename,
  onToggleSpecial,
  onDelete,
}: ChatActionModalProps) {
  const [isRenaming, setIsRenaming] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');

  useEffect(() => {
    if (thread) {
      setIsRenaming(false);
      setDraftTitle(thread.title);
    }
  }, [thread]);

  useEffect(() => {
    if (!thread) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [thread, onClose]);

  if (!thread) return null;

  const handleRenameSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = draftTitle.trim();
    if (!trimmed) return;
    onRename(thread.id, trimmed);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="chat-action-title"
    >
      <div
        className="fixed inset-0 bg-slate-950/50 backdrop-blur-[2px]"
        onClick={onClose}
        aria-hidden="true"
      />

      <div className="relative z-10 w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-start justify-between gap-3 mb-4">
          <div className="min-w-0">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Chat options
            </p>
            <h2
              id="chat-action-title"
              className="mt-0.5 truncate font-display text-base font-semibold text-slate-900 dark:text-white"
            >
              {thread.title}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close chat options"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200 shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {isRenaming ? (
          <form onSubmit={handleRenameSubmit} className="space-y-3">
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
              New chat name
              <input
                type="text"
                value={draftTitle}
                onChange={(e) => setDraftTitle(e.target.value)}
                autoFocus
                maxLength={100}
                className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white dark:focus:border-blue-500"
              />
            </label>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setIsRenaming(false)}
                className="rounded-xl px-4 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                Back
              </button>
              <button
                type="submit"
                disabled={!draftTitle.trim()}
                className="rounded-xl bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-40 dark:bg-blue-600 dark:hover:bg-blue-500"
              >
                Save name
              </button>
            </div>
          </form>
        ) : (
          <div className="space-y-1.5">
            <button
              type="button"
              onClick={() => setIsRenaming(true)}
              className="w-full flex items-center gap-3 rounded-xl px-3.5 py-3 text-left text-sm font-medium text-slate-800 transition-colors hover:bg-slate-100 dark:text-slate-100 dark:hover:bg-slate-800"
            >
              <Pencil className="h-4 w-4 text-slate-500 dark:text-slate-400 shrink-0" />
              <span>Rename chat</span>
            </button>

            <button
              type="button"
              onClick={() => {
                onToggleSpecial(thread.id);
                onClose();
              }}
              className="w-full flex items-center gap-3 rounded-xl px-3.5 py-3 text-left text-sm font-medium text-slate-800 transition-colors hover:bg-slate-100 dark:text-slate-100 dark:hover:bg-slate-800"
            >
              <Star
                className={`h-4 w-4 shrink-0 ${
                  thread.isSpecial
                    ? 'fill-amber-400 text-amber-500'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              />
              <span>
                {thread.isSpecial ? 'Remove from Special Chats' : 'Save to Special Chats'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                onDelete(thread.id);
                onClose();
              }}
              className="w-full flex items-center gap-3 rounded-xl px-3.5 py-3 text-left text-sm font-medium text-red-600 transition-colors hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40"
            >
              <Trash2 className="h-4 w-4 shrink-0" />
              <span>Delete chat</span>
            </button>

            <div className="pt-2">
              <button
                type="button"
                onClick={onClose}
                className="w-full rounded-xl border border-slate-200 py-2.5 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-800 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
