import { useRef, useState } from 'react';
import { Loader2, LogOut, MailCheck, Moon, Plus, Star, Sun, X } from 'lucide-react';
import type { User } from 'firebase/auth';
import type { ResearchThread } from '../types';
import { PWAInstallButton } from './PWAInstallButton';

interface SidebarProps {
  threads: ResearchThread[];
  activeThreadId: string | null;
  user: User;
  isScanningChats: boolean;
  isDark: boolean;
  isOpenMobile: boolean;
  onCloseMobile: () => void;
  onSelectThread: (id: string) => void;
  onNewThread: () => void;
  onOpenChatActions: (thread: ResearchThread) => void;
  onToggleTheme: () => void;
  onSignOut: () => void;
  onResendVerification?: () => Promise<boolean>;
}

const LONG_PRESS_MS = 450;

export function Sidebar({
  threads,
  activeThreadId,
  user,
  isScanningChats,
  isDark,
  isOpenMobile,
  onCloseMobile,
  onSelectThread,
  onNewThread,
  onOpenChatActions,
  onToggleTheme,
  onSignOut,
  onResendVerification,
}: SidebarProps) {
  const [holdingId, setHoldingId] = useState<string | null>(null);
  const [verificationSent, setVerificationSent] = useState(false);
  const [sendingVerification, setSendingVerification] = useState(false);
  const holdTimerRef = useRef<number | null>(null);
  const startPosRef = useRef<{ x: number; y: number } | null>(null);
  const suppressClickRef = useRef(false);

  const specialThreads = threads.filter((t) => t.isSpecial);
  const regularThreads = threads.filter((t) => !t.isSpecial);

  const clearHold = () => {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    setHoldingId(null);
    startPosRef.current = null;
  };

  const handlePointerDown = (
    e: React.PointerEvent<HTMLButtonElement>,
    thread: ResearchThread
  ) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    clearHold();
    suppressClickRef.current = false;
    startPosRef.current = { x: e.clientX, y: e.clientY };
    setHoldingId(thread.id);

    holdTimerRef.current = window.setTimeout(() => {
      suppressClickRef.current = true;
      setHoldingId(null);
      holdTimerRef.current = null;
      onOpenChatActions(thread);
    }, LONG_PRESS_MS);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!startPosRef.current || holdTimerRef.current === null) return;
    const dx = Math.abs(e.clientX - startPosRef.current.x);
    const dy = Math.abs(e.clientY - startPosRef.current.y);
    if (dx > 8 || dy > 8) {
      clearHold();
    }
  };

  const renderThreadItem = (thread: ResearchThread) => {
    const isActive = thread.id === activeThreadId;
    const isHolding = thread.id === holdingId;

    return (
      <li key={thread.id}>
        <button
          type="button"
          onPointerDown={(e) => handlePointerDown(e, thread)}
          onPointerMove={handlePointerMove}
          onPointerUp={clearHold}
          onPointerLeave={clearHold}
          onPointerCancel={clearHold}
          onContextMenu={(e) => {
            e.preventDefault();
            clearHold();
            onOpenChatActions(thread);
          }}
          onClick={() => {
            if (suppressClickRef.current) {
              suppressClickRef.current = false;
              return;
            }
            onSelectThread(thread.id);
            onCloseMobile();
          }}
          className={`w-full select-none flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-sm transition-transform duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
            isHolding ? 'scale-[0.98] bg-slate-200/80 dark:bg-slate-700/80' : ''
          } ${
            isActive
              ? 'bg-slate-200/75 font-medium text-slate-950 dark:bg-slate-800 dark:text-white'
              : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800/60'
          }`}
        >
          {thread.isSpecial && (
            <Star
              className="h-3.5 w-3.5 shrink-0 fill-amber-400 text-amber-500"
              aria-hidden="true"
            />
          )}
          <span className="truncate flex-1">{thread.title}</span>
        </button>
      </li>
    );
  };

  const content = (
    <div className="flex h-full flex-col bg-slate-50 text-slate-900 dark:bg-slate-900 dark:text-slate-100">
      <div className="flex items-center justify-between px-4 py-3.5">
        <button
          type="button"
          onClick={() => {
            onNewThread();
            onCloseMobile();
          }}
          className="font-display text-lg font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 rounded px-1"
        >
          Kestrel
        </button>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Close sidebar"
          className="lg:hidden inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-200/60 dark:text-slate-400 dark:hover:bg-slate-800"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <div className="px-3 pb-3 space-y-2">
        <button
          type="button"
          onClick={() => {
            onNewThread();
            onCloseMobile();
          }}
          className="w-full flex items-center gap-2.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm font-medium text-slate-800 transition-colors hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
        >
          <Plus className="h-4 w-4 shrink-0" />
          <span>New chat</span>
        </button>

        <PWAInstallButton />
      </div>

      <div className="flex-1 overflow-y-auto px-3 py-1 space-y-5">
        {isScanningChats ? (
          <div className="flex items-center gap-2 px-2 py-6 text-xs text-slate-500 dark:text-slate-400">
            <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
            <span>Scanning saved chats...</span>
          </div>
        ) : threads.length === 0 ? (
          <p className="px-2 py-6 text-xs text-slate-500 dark:text-slate-400">
            No saved chats for this email yet.
          </p>
        ) : (
          <>
            {specialThreads.length > 0 && (
              <div>
                <h2 className="px-3 mb-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">
                  Special Chats
                </h2>
                <ul className="space-y-0.5" role="list">
                  {specialThreads.map(renderThreadItem)}
                </ul>
              </div>
            )}

            {regularThreads.length > 0 && (
              <div>
                <h2 className="px-3 mb-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">
                  Recent
                </h2>
                <ul className="space-y-0.5" role="list">
                  {regularThreads.map(renderThreadItem)}
                </ul>
              </div>
            )}

            <p className="px-3 pt-1 text-[11px] text-slate-400 dark:text-slate-500">
              Hold down on any chat to rename, save, or delete.
            </p>
          </>
        )}
      </div>

      <div className="border-t border-slate-200/80 p-3 space-y-1.5 dark:border-slate-800">
        {!user.emailVerified && onResendVerification && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-300">
            <p className="font-medium">Verify your email address</p>
            <button
              type="button"
              disabled={sendingVerification || verificationSent}
              onClick={async () => {
                setSendingVerification(true);
                const ok = await onResendVerification();
                setSendingVerification(false);
                if (ok) setVerificationSent(true);
              }}
              className="mt-1 inline-flex items-center gap-1 font-semibold underline underline-offset-2 disabled:opacity-60"
            >
              <MailCheck className="h-3 w-3" />
              <span>
                {verificationSent
                  ? 'Verification link sent'
                  : sendingVerification
                    ? 'Sending...'
                    : 'Resend verification link'}
              </span>
            </button>
          </div>
        )}

        <button
          type="button"
          onClick={onToggleTheme}
          className="w-full flex items-center justify-between rounded-xl px-3 py-2 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-200/60 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white whitespace-nowrap shrink-0"
        >
          <span>{isDark ? 'Light mode' : 'Dark mode'}</span>
          {isDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </button>

        <div className="flex items-center gap-2.5 rounded-xl bg-slate-100/90 px-2.5 py-2 dark:bg-slate-800/70">
          {user.photoURL ? (
            <img
              src={user.photoURL}
              alt={user.displayName || user.email || 'Account'}
              className="h-8 w-8 rounded-full object-cover shrink-0"
              referrerPolicy="no-referrer"
            />
          ) : (
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-900 text-xs font-semibold text-white dark:bg-sky-500 dark:text-slate-950">
              {(user.displayName?.[0] || user.email?.[0] || 'K').toUpperCase()}
            </div>
          )}
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-semibold text-slate-900 dark:text-white">
              {user.displayName || user.email?.split('@')[0] || 'Account'}
            </p>
            <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
              {user.email}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              onCloseMobile();
              onSignOut();
            }}
            aria-label="Sign out"
            title="Sign out"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-200 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-700 dark:hover:text-white"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:block w-[260px] shrink-0 border-r border-slate-200 dark:border-slate-800 h-full">
        {content}
      </aside>

      {isOpenMobile && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/40 backdrop-blur-[1px]"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-[272px] max-w-[85vw] h-full border-r border-slate-200 dark:border-slate-800 shadow-xl">
            {content}
          </aside>
        </div>
      )}
    </>
  );
}
