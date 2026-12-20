import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  onAuthStateChanged,
  sendEmailVerification,
  signOut,
  type User,
} from 'firebase/auth';
import { Loader2, Menu, Plus, X } from 'lucide-react';
import { AnswerBlock } from './components/AnswerBlock';
import { AuthScreen } from './components/AuthScreen';
import { ChatActionModal } from './components/ChatActionModal';
import { Composer } from './components/Composer';
import { OfflineIndicator } from './components/OfflineIndicator';
import { Sidebar } from './components/Sidebar';
import { auth } from './firebase';
import {
  appendMessagesToThread,
  createThreadWithMessages,
  deleteThreadInStore,
  ensureUserProfile,
  loadThreadMessages,
  renameThreadInStore,
  scanUserThreads,
  toggleThreadSpecialInStore,
  updateMessageInStore,
} from './services/chatStore';
import type {
  ChatAttachment,
  ChatMessage,
  GeneratedImage,
  GroundingData,
  ImageAspectRatio,
  ResearchThread,
} from './types';

const THEME_STORAGE_KEY = 'kestrel_theme';
const MAX_MEMORY_MESSAGES = 500;

function trimToMemoryLimit(messages: ChatMessage[]): {
  kept: ChatMessage[];
  removedIds: string[];
} {
  if (messages.length <= MAX_MEMORY_MESSAGES) {
    return { kept: messages, removedIds: [] };
  }
  const cut = messages.length - MAX_MEMORY_MESSAGES;
  return {
    kept: messages.slice(cut),
    removedIds: messages.slice(0, cut).map((m) => m.id),
  };
}

const QUICK_PROMPTS = [
  "What's the biggest news in tech today?",
  'Generate an image of a glowing neon peach garden at night',
  'Summarize recent CRISPR medical breakthroughs',
  'Tell me a fun science fact from recent research',
];

function looksLikeImageGenRequest(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return /^(please\s+)?(generate|create|make|draw|paint|sketch|render|design)\s+(me\s+)?(an?\s+|some\s+)?(image|picture|photo|pic|art|artwork|illustration|drawing|painting|portrait|wallpaper|poster|icon|logo)\b/i.test(
    trimmed
  );
}

function createId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function buildThreadTitle(question: string, hasImage: boolean): string {
  const cleaned = question.replace(/https?:\/\/\S+/g, '').trim() || question.trim();
  if (!cleaned && hasImage) return 'Photo lookup';
  if (cleaned.length <= 54) return cleaned;
  return `${cleaned.slice(0, 51).trimEnd()}...`;
}

function loadInitialTheme(): boolean {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'dark') return true;
    if (saved === 'light') return false;
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
  } catch {
    return false;
  }
}

function extractFriendlySyncError(err: unknown): string {
  if (err instanceof Error) {
    try {
      const parsed = JSON.parse(err.message) as { error?: string };
      if (parsed?.error) {
        if (parsed.error.includes('Missing or insufficient permissions')) {
          return 'Unable to sync with your account right now. Please sign out and sign back in.';
        }
        return parsed.error;
      }
    } catch {
      return err.message;
    }
  }
  return 'Could not sync your chats right now.';
}

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [isScanningChats, setIsScanningChats] = useState(false);
  const [loadingThreadId, setLoadingThreadId] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);

  const [threads, setThreads] = useState<ResearchThread[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [actionThread, setActionThread] = useState<ResearchThread | null>(null);
  const [lightboxImage, setLightboxImage] = useState<{ url: string; name: string } | null>(null);
  const [input, setInput] = useState('');
  const [pendingAttachments, setPendingAttachments] = useState<ChatAttachment[]>([]);
  const [isImageMode, setIsImageMode] = useState(false);
  const [aspectRatio, setAspectRatio] = useState<ImageAspectRatio>('1:1');
  const [isStreaming, setIsStreaming] = useState(false);
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
  const [isDark, setIsDark] = useState<boolean>(loadInitialTheme);

  const abortControllerRef = useRef<AbortController | null>(null);
  const feedEndRef = useRef<HTMLDivElement | null>(null);
  const scanRequestIdRef = useRef(0);
  const activeThreadIdRef = useRef<string | null>(null);
  const userRef = useRef<User | null>(null);
  const threadWriteChainRef = useRef<Map<string, Promise<void>>>(new Map());

  const enqueueThreadWrite = useCallback(
    (threadId: string, task: () => Promise<void>): Promise<void> => {
      const prev = threadWriteChainRef.current.get(threadId) ?? Promise.resolve();
      const next = prev
        .catch(() => {
          // Keep queue moving even if a prior write errored
        })
        .then(task);
      threadWriteChainRef.current.set(threadId, next);
      void next.finally(() => {
        if (threadWriteChainRef.current.get(threadId) === next) {
          threadWriteChainRef.current.delete(threadId);
        }
      });
      return next;
    },
    []
  );

  useEffect(() => {
    activeThreadIdRef.current = activeThreadId;
  }, [activeThreadId]);

  useEffect(() => {
    userRef.current = user;
  }, [user]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, isDark ? 'dark' : 'light');
    } catch {
      // Ignore storage errors
    }
  }, [isDark]);

  // Listen to Firebase Auth state and strictly isolate chats per account
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      const reqId = ++scanRequestIdRef.current;

      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      threadWriteChainRef.current.clear();
      setIsStreaming(false);
      setSyncError(null);
      setActionThread(null);
      setLightboxImage(null);
      setInput('');
      setPendingAttachments([]);
      setIsImageMode(false);
      setActiveThreadId(null);
      setLoadingThreadId(null);
      setThreads([]);

      setUser(nextUser);
      setAuthReady(true);

      if (!nextUser) {
        setIsScanningChats(false);
        return;
      }

      setIsScanningChats(true);
      void (async () => {
        try {
          await ensureUserProfile(nextUser);
          const savedThreads = await scanUserThreads(nextUser.uid);
          if (scanRequestIdRef.current !== reqId) return;
          setThreads(savedThreads);
        } catch (err) {
          if (scanRequestIdRef.current !== reqId) return;
          setSyncError(extractFriendlySyncError(err));
        } finally {
          if (scanRequestIdRef.current === reqId) {
            setIsScanningChats(false);
          }
        }
      })();
    });

    return () => unsubscribe();
  }, []);

  useEffect(() => {
    if (!lightboxImage) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxImage(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightboxImage]);

  const activeThread = useMemo(
    () => threads.find((t) => t.id === activeThreadId) ?? null,
    [threads, activeThreadId]
  );

  const updateThreadMessage = useCallback(
    (
      threadId: string,
      messageId: string,
      updater: (msg: ChatMessage) => ChatMessage
    ) => {
      setThreads((prev) =>
        prev.map((thread) => {
          if (thread.id !== threadId) return thread;
          return {
            ...thread,
            updatedAt: Date.now(),
            messages: thread.messages.map((m) =>
              m.id === messageId ? updater(m) : m
            ),
          };
        })
      );
    },
    []
  );

  const fetchFollowups = useCallback(
    async (threadId: string, messageId: string, question: string, answer: string) => {
      try {
        const res = await fetch('/api/followups', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ question, answer }),
        });
        if (!res.ok) return;
        const data = (await res.json()) as { followups?: string[] };
        if (Array.isArray(data.followups) && data.followups.length > 0) {
          updateThreadMessage(threadId, messageId, (msg) => ({
            ...msg,
            followups: data.followups,
          }));
        }
      } catch {
        // Optional enhancement
      }
    },
    [updateThreadMessage]
  );

  const runImageGeneration = useCallback(
    async (
      uid: string,
      threadId: string,
      assistantMsgId: string,
      prompt: string,
      chosenRatio: ImageAspectRatio,
      attachments?: Array<{ name: string; mimeType: string; data: string }>
    ) => {
      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;
      setIsStreaming(true);

      try {
        const res = await fetch('/api/generate-image', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            prompt,
            aspectRatio: chosenRatio,
            attachments: attachments ?? [],
          }),
          signal: controller.signal,
        });

        const data = (await res.json()) as {
          refused?: boolean;
          replyText?: string;
          imageUrl?: string;
          mimeType?: string;
          prompt?: string;
          aspectRatio?: ImageAspectRatio;
          usedReference?: boolean;
          error?: string;
        };

        if (data.refused && data.replyText) {
          updateThreadMessage(threadId, assistantMsgId, (msg) => ({
            ...msg,
            text: data.replyText ?? '',
          }));
          if (userRef.current?.uid === uid) {
            void enqueueThreadWrite(threadId, () =>
              updateMessageInStore(uid, threadId, assistantMsgId, {
                text: data.replyText ?? '',
                hasImage: false,
              })
            ).catch((err) => setSyncError(extractFriendlySyncError(err)));
          }
          return;
        }

        if (!res.ok || !data.imageUrl) {
          throw new Error(data.error || 'Could not generate that image right now.');
        }

        const replyText =
          data.replyText ||
          "Ooh, fresh out of the oven, darling! Here's your image!";

        updateThreadMessage(threadId, assistantMsgId, (msg) => ({
          ...msg,
          text: replyText,
          hasImage: true,
          generatedImage: {
            url: data.imageUrl!,
            mimeType: data.mimeType || 'image/jpeg',
            prompt: data.prompt || prompt,
            aspectRatio: data.aspectRatio || chosenRatio,
            usedReference: Boolean(data.usedReference),
          },
        }));

        if (userRef.current?.uid === uid) {
          void enqueueThreadWrite(threadId, () =>
            updateMessageInStore(uid, threadId, assistantMsgId, {
              text: replyText,
              hasImage: true,
            })
          ).catch((err) => setSyncError(extractFriendlySyncError(err)));
        }
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
        const message =
          err instanceof Error
            ? err.message
            : 'Unable to generate an image right now.';
        updateThreadMessage(threadId, assistantMsgId, (msg) => ({
          ...msg,
          error: message,
        }));
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
        setIsStreaming(false);
      }
    },
    [enqueueThreadWrite, updateThreadMessage]
  );

  const runSearchStream = useCallback(
    async (
      uid: string,
      threadId: string,
      assistantMsgId: string,
      historyForApi: Array<{
        role: 'user' | 'assistant';
        text: string;
        attachments?: Array<{ name: string; mimeType: string; data: string }>;
      }>
    ) => {
      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;
      setIsStreaming(true);

      let latestText = '';
      let latestGrounding: GroundingData | undefined;
      let receivedError = false;

      try {
        const response = await fetch('/api/ask', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ messages: historyForApi }),
          signal: controller.signal,
        });

        if (!response.ok) {
          let errMsg = `Request failed with status ${response.status}`;
          try {
            const errJson = (await response.json()) as { error?: string };
            if (errJson?.error) errMsg = errJson.error;
          } catch {
            // Keep generic message
          }
          throw new Error(errMsg);
        }

        const reader = response.body?.getReader();
        if (!reader) {
          throw new Error('Streaming response body unavailable.');
        }

        const decoder = new TextDecoder();
        let buffer = '';

        const processEventBlock = (block: string) => {
          const lines = block.split('\n');
          let eventName = 'message';
          const dataLines: string[] = [];

          for (const line of lines) {
            if (line.startsWith('event:')) {
              eventName = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              dataLines.push(line.slice(5).trim());
            }
          }

          if (dataLines.length === 0) return;
          const payloadRaw = dataLines.join('\n');

          let payload: Record<string, unknown>;
          try {
            payload = JSON.parse(payloadRaw) as Record<string, unknown>;
          } catch {
            return;
          }

          if (eventName === 'chunk' && typeof payload.text === 'string') {
            latestText += payload.text;
            updateThreadMessage(threadId, assistantMsgId, (msg) => ({
              ...msg,
              text: latestText,
            }));
          } else if (eventName === 'grounding') {
            latestGrounding = payload as unknown as GroundingData;
            updateThreadMessage(threadId, assistantMsgId, (msg) => ({
              ...msg,
              grounding: latestGrounding,
            }));
          } else if (eventName === 'done') {
            if (typeof payload.fullText === 'string' && payload.fullText) {
              latestText = payload.fullText;
            }
            if (payload.grounding) {
              latestGrounding = payload.grounding as GroundingData;
            }
            updateThreadMessage(threadId, assistantMsgId, (msg) => ({
              ...msg,
              text: latestText,
              grounding: latestGrounding,
            }));
          } else if (eventName === 'error') {
            receivedError = true;
            const errText =
              typeof payload.message === 'string'
                ? payload.message
                : 'Live search encountered an error.';
            updateThreadMessage(threadId, assistantMsgId, (msg) => ({
              ...msg,
              error: errText,
            }));
          }
        };

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          let separatorIdx = buffer.indexOf('\n\n');
          while (separatorIdx !== -1) {
            const block = buffer.slice(0, separatorIdx).trim();
            buffer = buffer.slice(separatorIdx + 2);
            if (block) processEventBlock(block);
            separatorIdx = buffer.indexOf('\n\n');
          }
        }

        if (buffer.trim()) {
          processEventBlock(buffer.trim());
        }

        if (!receivedError && !latestText.trim()) {
          updateThreadMessage(threadId, assistantMsgId, (msg) => ({
            ...msg,
            error: 'No answer was returned. Please try asking again!',
          }));
        } else if (!receivedError && latestText.trim()) {
          if (userRef.current?.uid === uid) {
            void enqueueThreadWrite(threadId, () =>
              updateMessageInStore(uid, threadId, assistantMsgId, {
                text: latestText,
                sources: latestGrounding?.sources,
                queries: latestGrounding?.webSearchQueries,
              })
            ).catch((err) => setSyncError(extractFriendlySyncError(err)));
          }
          const lastUserQuestion =
            historyForApi[historyForApi.length - 1]?.text ?? '';
          void fetchFollowups(threadId, assistantMsgId, lastUserQuestion, latestText);
        }
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') {
          return;
        }
        const message =
          err instanceof Error
            ? err.message
            : 'Unable to reach the search backend.';
        updateThreadMessage(threadId, assistantMsgId, (msg) => ({
          ...msg,
          error: message,
        }));
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
        setIsStreaming(false);
      }
    },
    [enqueueThreadWrite, fetchFollowups, updateThreadMessage]
  );

  const handleSubmitQuestion = useCallback(
    async (overrideQuestion?: string) => {
      if (!user || isScanningChats || loadingThreadId) return;

      const text = (overrideQuestion ?? input).trim();
      const attachmentsToSend = overrideQuestion ? [] : pendingAttachments;

      if ((!text && attachmentsToSend.length === 0) || isStreaming) return;

      const shouldGenerateImage =
        (isImageMode && !overrideQuestion) || looksLikeImageGenRequest(text);

      if (!overrideQuestion) {
        setInput('');
        setPendingAttachments([]);
      }

      setSyncError(null);

      const now = Date.now();
      const existingThread =
        activeThreadId ? threads.find((t) => t.id === activeThreadId) ?? null : null;

      const lastSeq = existingThread?.messages.length
        ? Math.max(
            ...existingThread.messages.map((m) => m.seq ?? m.createdAt)
          )
        : 0;
      const userSeq = lastSeq > 0 ? lastSeq + 1 : now;
      const assistantSeq = userSeq + 1;

      const userMsg: ChatMessage = {
        id: createId(),
        role: 'user',
        text,
        createdAt: now,
        seq: userSeq,
        hasImage: attachmentsToSend.length > 0,
        attachments: attachmentsToSend.length > 0 ? attachmentsToSend : undefined,
      };
      const assistantMsg: ChatMessage = {
        id: createId(),
        role: 'assistant',
        text: '',
        createdAt: now + 1,
        seq: assistantSeq,
        hasImage: false,
      };

      const serializeAttachments = (atts?: ChatAttachment[]) =>
        atts?.map((a) => ({ name: a.name, mimeType: a.mimeType, data: a.data }));

      let targetThreadId = existingThread?.id ?? null;
      let historyForApi: Array<{
        role: 'user' | 'assistant';
        text: string;
        attachments?: Array<{ name: string; mimeType: string; data: string }>;
      }> = [];

      if (!existingThread) {
        const newThreadId = createId();
        const newThread: ResearchThread = {
          id: newThreadId,
          title: buildThreadTitle(text, attachmentsToSend.length > 0),
          createdAt: now,
          updatedAt: now,
          messageCount: 2,
          messagesLoaded: true,
          messages: [userMsg, assistantMsg],
        };
        targetThreadId = newThreadId;
        historyForApi = [
          {
            role: 'user' as const,
            text,
            attachments: serializeAttachments(userMsg.attachments),
          },
        ];
        setThreads((prev) => [newThread, ...prev]);
        setActiveThreadId(newThreadId);

        void enqueueThreadWrite(newThreadId, () =>
          createThreadWithMessages(user.uid, newThread, [
            { msg: userMsg, seq: userSeq },
            { msg: assistantMsg, seq: assistantSeq },
          ])
        ).catch((err) => setSyncError(extractFriendlySyncError(err)));
      } else {
        targetThreadId = existingThread.id;
        const { kept: nextMessages, removedIds } = trimToMemoryLimit([
          ...existingThread.messages,
          userMsg,
          assistantMsg,
        ]);
        historyForApi = [
          ...existingThread.messages
            .filter(
              (m) =>
                !m.error &&
                (m.text.trim().length > 0 || (m.attachments?.length ?? 0) > 0)
            )
            .map((m) => ({
              role: m.role,
              text: m.text,
              attachments: serializeAttachments(m.attachments),
            })),
          {
            role: 'user' as const,
            text,
            attachments: serializeAttachments(userMsg.attachments),
          },
        ].slice(-MAX_MEMORY_MESSAGES);

        setThreads((prev) => {
          const updated = prev.map((t) =>
            t.id === existingThread.id
              ? {
                  ...t,
                  updatedAt: now,
                  messageCount: nextMessages.length,
                  messagesLoaded: true,
                  messages: nextMessages,
                }
              : t
          );
          updated.sort((a, b) => b.updatedAt - a.updatedAt);
          return updated;
        });

        void enqueueThreadWrite(existingThread.id, () =>
          appendMessagesToThread(
            user.uid,
            existingThread.id,
            [
              { msg: userMsg, seq: userSeq },
              { msg: assistantMsg, seq: assistantSeq },
            ],
            nextMessages.length,
            removedIds
          )
        ).catch((err) => setSyncError(extractFriendlySyncError(err)));
      }

      requestAnimationFrame(() => {
        feedEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
      });

      if (shouldGenerateImage) {
        await runImageGeneration(
          user.uid,
          targetThreadId,
          assistantMsg.id,
          text,
          aspectRatio,
          serializeAttachments(userMsg.attachments)
        );
      } else {
        await runSearchStream(
          user.uid,
          targetThreadId,
          assistantMsg.id,
          historyForApi
        );
      }
    },
    [
      activeThreadId,
      aspectRatio,
      enqueueThreadWrite,
      input,
      isImageMode,
      isScanningChats,
      isStreaming,
      loadingThreadId,
      pendingAttachments,
      runImageGeneration,
      runSearchStream,
      threads,
      user,
    ]
  );

  const handleRetryLast = useCallback(async () => {
    if (!user || !activeThread || isStreaming) return;
    const msgs = activeThread.messages;
    if (msgs.length < 2) return;

    const lastMsg = msgs[msgs.length - 1];
    if (lastMsg.role !== 'assistant') return;

    const precedingMessages = msgs.slice(0, -1);
    const lastUserMsg = [...precedingMessages].reverse().find((m) => m.role === 'user');
    const wasImageTurn =
      Boolean(lastMsg.generatedImage) ||
      (lastUserMsg ? looksLikeImageGenRequest(lastUserMsg.text) : false);

    updateThreadMessage(activeThread.id, lastMsg.id, (msg) => ({
      ...msg,
      text: '',
      error: undefined,
      generatedImage: undefined,
      grounding: undefined,
      followups: undefined,
      createdAt: Date.now(),
    }));

    if (wasImageTurn && lastUserMsg) {
      await runImageGeneration(
        user.uid,
        activeThread.id,
        lastMsg.id,
        lastUserMsg.text,
        lastMsg.generatedImage?.aspectRatio ?? aspectRatio,
        lastUserMsg.attachments?.map((a) => ({
          name: a.name,
          mimeType: a.mimeType,
          data: a.data,
        }))
      );
      return;
    }

    const historyForApi = precedingMessages
      .filter(
        (m) =>
          !m.error &&
          (m.text.trim().length > 0 || (m.attachments?.length ?? 0) > 0)
      )
      .map((m) => ({
        role: m.role,
        text: m.text,
        attachments: m.attachments?.map((a) => ({
          name: a.name,
          mimeType: a.mimeType,
          data: a.data,
        })),
      }))
      .slice(-MAX_MEMORY_MESSAGES);

    if (historyForApi.length === 0) return;

    await runSearchStream(user.uid, activeThread.id, lastMsg.id, historyForApi);
  }, [
    activeThread,
    aspectRatio,
    isStreaming,
    runImageGeneration,
    runSearchStream,
    updateThreadMessage,
    user,
  ]);

  const handleUseAsReference = useCallback((image: GeneratedImage) => {
    const base64 = image.url.includes(',') ? image.url.split(',')[1] ?? '' : '';
    if (!base64) return;
    const attachment: ChatAttachment = {
      id: createId(),
      name: 'reference.jpg',
      mimeType: image.mimeType || 'image/jpeg',
      data: base64,
      previewUrl: image.url,
    };
    setPendingAttachments((prev) => [...prev, attachment].slice(0, 4));
    setIsImageMode(true);
  }, []);

  const handleStop = useCallback(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setIsStreaming(false);
  }, []);

  const handleNewThread = useCallback(() => {
    if (isStreaming) {
      handleStop();
    }
    setActiveThreadId(null);
    setLoadingThreadId(null);
    setInput('');
    setPendingAttachments([]);
    setIsImageMode(false);
  }, [handleStop, isStreaming]);

  const handleSelectThread = useCallback(
    async (id: string) => {
      if (!user) return;
      if (isStreaming) {
        handleStop();
      }
      setActiveThreadId(id);
      setPendingAttachments([]);
      setSyncError(null);

      const target = threads.find((t) => t.id === id);
      if (!target || target.messagesLoaded) {
        setLoadingThreadId(null);
        return;
      }

      setLoadingThreadId(id);
      try {
        const loaded = await loadThreadMessages(user.uid, id);
        if (userRef.current?.uid !== user.uid) return;
        setThreads((prev) =>
          prev.map((t) =>
            t.id === id
              ? {
                  ...t,
                  messages: loaded,
                  messageCount: loaded.length,
                  messagesLoaded: true,
                }
              : t
          )
        );
      } catch (err) {
        if (userRef.current?.uid !== user.uid) return;
        setSyncError(extractFriendlySyncError(err));
      } finally {
        if (activeThreadIdRef.current === id) {
          setLoadingThreadId(null);
        }
      }
    },
    [handleStop, isStreaming, threads, user]
  );

  const handleRenameThread = useCallback(
    (id: string, newTitle: string) => {
      if (!user) return;
      setThreads((prev) =>
        prev.map((t) =>
          t.id === id ? { ...t, title: newTitle, updatedAt: Date.now() } : t
        )
      );
      void renameThreadInStore(user.uid, id, newTitle).catch((err) =>
        setSyncError(extractFriendlySyncError(err))
      );
    },
    [user]
  );

  const handleToggleSpecialThread = useCallback(
    (id: string) => {
      if (!user) return;
      const existing = threads.find((t) => t.id === id);
      if (!existing) return;
      const nextSpecial = !existing.isSpecial;
      setThreads((prev) =>
        prev.map((t) =>
          t.id === id ? { ...t, isSpecial: nextSpecial, updatedAt: Date.now() } : t
        )
      );
      void toggleThreadSpecialInStore(user.uid, id, nextSpecial).catch((err) =>
        setSyncError(extractFriendlySyncError(err))
      );
    },
    [threads, user]
  );

  const handleDeleteThread = useCallback(
    (id: string) => {
      if (!user) return;
      if (id === activeThreadId && isStreaming) {
        handleStop();
      }
      setThreads((prev) => prev.filter((t) => t.id !== id));
      if (activeThreadId === id) {
        setActiveThreadId(null);
        setLoadingThreadId(null);
      }
      void deleteThreadInStore(user.uid, id).catch((err) =>
        setSyncError(extractFriendlySyncError(err))
      );
    },
    [activeThreadId, handleStop, isStreaming, user]
  );

  const handleSignOut = useCallback(async () => {
    handleStop();
    try {
      await signOut(auth);
    } catch (err) {
      setSyncError(extractFriendlySyncError(err));
    }
  }, [handleStop]);

  const handleResendVerification = useCallback(async (): Promise<boolean> => {
    if (!user) return false;
    try {
      await sendEmailVerification(user);
      return true;
    } catch {
      return false;
    }
  }, [user]);

  const lastAssistantId = useMemo(() => {
    if (!activeThread) return null;
    for (let i = activeThread.messages.length - 1; i >= 0; i--) {
      if (activeThread.messages[i].role === 'assistant') {
        return activeThread.messages[i].id;
      }
    }
    return null;
  }, [activeThread]);

  if (!authReady) {
    return (
      <div className="flex h-dvh w-full items-center justify-center bg-white text-slate-600 dark:bg-slate-950 dark:text-slate-300">
        <div className="flex items-center gap-2.5 text-sm font-medium">
          <Loader2 className="h-4 w-4 animate-spin" />
          <span>Loading Kestrel...</span>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <AuthScreen
        isDark={isDark}
        onToggleTheme={() => setIsDark((prev) => !prev)}
      />
    );
  }

  const displayedCount = activeThread
    ? activeThread.messagesLoaded
      ? activeThread.messages.length
      : activeThread.messageCount ?? 0
    : 0;

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-white text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <Sidebar
        threads={threads}
        activeThreadId={activeThreadId}
        user={user}
        isScanningChats={isScanningChats}
        isDark={isDark}
        isOpenMobile={isMobileSidebarOpen}
        onCloseMobile={() => setIsMobileSidebarOpen(false)}
        onSelectThread={(id) => void handleSelectThread(id)}
        onNewThread={handleNewThread}
        onOpenChatActions={setActionThread}
        onToggleTheme={() => setIsDark((prev) => !prev)}
        onSignOut={() => void handleSignOut()}
        onResendVerification={handleResendVerification}
      />

      <div className="flex min-w-0 flex-1 flex-col h-full">
        <header className="flex items-center justify-between gap-4 px-4 sm:px-6 py-3 shrink-0">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => setIsMobileSidebarOpen(true)}
              aria-label="Open chat history and menu"
              className="lg:hidden inline-flex h-10 w-10 items-center justify-center rounded-xl text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800 shrink-0"
            >
              <Menu className="h-5 w-5" />
            </button>
            <h1 className="truncate font-display text-base font-semibold text-slate-800 dark:text-slate-100">
              {activeThread ? activeThread.title : 'Kestrel'}
            </h1>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {activeThread && (
              <span
                className="text-xs text-slate-400 dark:text-slate-500 tabular-nums whitespace-nowrap shrink-0"
                title="Kestrel remembers up to 500 messages in this chat regardless of length"
              >
                {displayedCount} / {MAX_MEMORY_MESSAGES} msgs
              </span>
            )}
            <button
              type="button"
              onClick={handleNewThread}
              className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white whitespace-nowrap shrink-0"
            >
              <Plus className="h-4 w-4" />
              <span>New chat</span>
            </button>
          </div>
        </header>

        {syncError && (
          <div className="mx-4 sm:mx-6 mb-2 flex items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200 shrink-0">
            <span>{syncError}</span>
            <button
              type="button"
              onClick={() => setSyncError(null)}
              aria-label="Dismiss notice"
              className="rounded p-0.5 hover:bg-amber-100 dark:hover:bg-amber-900/50"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {!activeThread ? (
          <main className="flex-1 overflow-y-auto px-4 sm:px-6 flex flex-col justify-center">
            <div className="mx-auto w-full max-w-2xl py-8">
              <div className="mb-7 text-center">
                <h2 className="font-display text-3xl sm:text-4xl font-semibold tracking-tight text-slate-900 dark:text-white text-balance">
                  Hi there! How can I help today?
                </h2>
                {isScanningChats ? (
                  <p className="mt-2.5 inline-flex items-center gap-2 text-sm text-slate-500 dark:text-slate-400">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Scanning saved chats for {user.email}...</span>
                  </p>
                ) : (
                  <p className="mt-2.5 text-sm text-slate-500 dark:text-slate-400">
                    {threads.length > 0
                      ? `Loaded ${threads.length} saved chat${threads.length === 1 ? '' : 's'} for ${user.email}.`
                      : `Signed in as ${user.email} — ask anything, share a photo, or create an image!`}
                  </p>
                )}
              </div>

              <Composer
                value={input}
                onChange={setInput}
                attachments={pendingAttachments}
                onAddAttachments={(items) =>
                  setPendingAttachments((prev) => [...prev, ...items].slice(0, 4))
                }
                onRemoveAttachment={(id) =>
                  setPendingAttachments((prev) => prev.filter((item) => item.id !== id))
                }
                isImageMode={isImageMode}
                onToggleImageMode={() => setIsImageMode((prev) => !prev)}
                aspectRatio={aspectRatio}
                onAspectRatioChange={setAspectRatio}
                onSubmit={() => void handleSubmitQuestion()}
                onStop={handleStop}
                isStreaming={isStreaming || isScanningChats}
                autoFocus
              />

              <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
                {QUICK_PROMPTS.map((q) => (
                  <button
                    key={q}
                    type="button"
                    disabled={isScanningChats}
                    onClick={() => void handleSubmitQuestion(q)}
                    className="rounded-2xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:border-slate-700 dark:hover:bg-slate-800"
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>
          </main>
        ) : (
          <>
            <main className="flex-1 overflow-y-auto px-4 sm:px-6">
              <div className="mx-auto max-w-3xl py-4 space-y-2">
                {loadingThreadId === activeThread.id && !activeThread.messagesLoaded ? (
                  <div className="flex items-center justify-center gap-2 py-16 text-sm text-slate-500 dark:text-slate-400">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Loading messages...</span>
                  </div>
                ) : (
                  activeThread.messages.map((msg) => {
                    if (msg.role === 'user') {
                      return (
                        <div key={msg.id} className="flex flex-col items-end gap-2 py-2">
                          {msg.attachments && msg.attachments.length > 0 && (
                            <div className="flex flex-wrap justify-end gap-2 max-w-[82%]">
                              {msg.attachments.map((att) => (
                                <button
                                  key={att.id}
                                  type="button"
                                  onClick={() =>
                                    setLightboxImage({ url: att.previewUrl, name: att.name })
                                  }
                                  className="overflow-hidden rounded-2xl border border-slate-200 bg-slate-100 transition-opacity hover:opacity-90 dark:border-slate-700 dark:bg-slate-800"
                                >
                                  <img
                                    src={att.previewUrl}
                                    alt={att.name}
                                    className="max-h-56 max-w-[260px] object-cover"
                                  />
                                </button>
                              ))}
                            </div>
                          )}
                          {msg.hasImage && (!msg.attachments || msg.attachments.length === 0) && (
                            <span className="text-[11px] text-slate-400 dark:text-slate-500">
                              Image attached in an earlier session
                            </span>
                          )}
                          {msg.text && (
                            <div className="max-w-[82%] rounded-2xl bg-slate-100 px-4 py-2.5 text-[15px] leading-relaxed text-slate-900 dark:bg-slate-800 dark:text-slate-100">
                              {msg.text}
                            </div>
                          )}
                        </div>
                      );
                    }

                    const isLast = msg.id === lastAssistantId;
                    return (
                      <div key={msg.id}>
                        <AnswerBlock
                          message={msg}
                          isStreaming={isStreaming && isLast}
                          isLastAssistant={isLast}
                          onRetry={() => void handleRetryLast()}
                          onSelectFollowup={(q) => void handleSubmitQuestion(q)}
                          onPreviewImage={setLightboxImage}
                          onUseAsReference={handleUseAsReference}
                        />
                        {msg.hasImage && !msg.generatedImage && !msg.error && !isStreaming && (
                          <p className="mt-1 pl-1 text-[11px] text-slate-400 dark:text-slate-500">
                            Generated image from an earlier session is not stored in cloud history.
                          </p>
                        )}
                      </div>
                    );
                  })
                )}
                <div ref={feedEndRef} className="h-4" />
              </div>
            </main>

            <div className="bg-white/90 px-4 sm:px-6 pb-4 pt-2 backdrop-blur-sm dark:bg-slate-950/90 shrink-0">
              <div className="mx-auto max-w-3xl">
                <Composer
                  value={input}
                  onChange={setInput}
                  attachments={pendingAttachments}
                  onAddAttachments={(items) =>
                    setPendingAttachments((prev) => [...prev, ...items].slice(0, 4))
                  }
                  onRemoveAttachment={(id) =>
                    setPendingAttachments((prev) => prev.filter((item) => item.id !== id))
                  }
                  isImageMode={isImageMode}
                  onToggleImageMode={() => setIsImageMode((prev) => !prev)}
                  aspectRatio={aspectRatio}
                  onAspectRatioChange={setAspectRatio}
                  onSubmit={() => void handleSubmitQuestion()}
                  onStop={handleStop}
                  isStreaming={isStreaming || loadingThreadId === activeThread.id}
                  placeholder="Ask a follow-up, attach a photo, or create an image..."
                />
              </div>
            </div>
          </>
        )}
      </div>

      <ChatActionModal
        thread={actionThread}
        onClose={() => setActionThread(null)}
        onRename={handleRenameThread}
        onToggleSpecial={handleToggleSpecialThread}
        onDelete={handleDeleteThread}
      />

      {lightboxImage && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/85 p-4 backdrop-blur-xs"
          onClick={() => setLightboxImage(null)}
          role="dialog"
          aria-modal="true"
          aria-label="Image preview"
        >
          <button
            type="button"
            onClick={() => setLightboxImage(null)}
            aria-label="Close image preview"
            className="absolute right-4 top-4 inline-flex h-10 w-10 items-center justify-center rounded-full bg-white/15 text-white hover:bg-white/25"
          >
            <X className="h-5 w-5" />
          </button>
          <img
            src={lightboxImage.url}
            alt={lightboxImage.name}
            onClick={(e) => e.stopPropagation()}
            className="max-h-[88vh] max-w-[92vw] rounded-xl object-contain shadow-2xl"
          />
        </div>
      )}
      <OfflineIndicator />
    </div>
  );
}
