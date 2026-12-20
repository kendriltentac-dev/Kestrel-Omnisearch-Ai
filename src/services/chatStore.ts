import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import type { ChatMessage, GroundingSource, ResearchThread } from '../types';

const MAX_TITLE_LEN = 120;
const MAX_TEXT_LEN = 500000;
const MAX_SOURCES = 10;
const MAX_QUERIES = 5;
const MAX_THREADS_FETCH = 100;
const MAX_MESSAGES_FETCH = 500;
const DELETE_CHUNK_SIZE = 400;

function toMillis(value: unknown): number {
  if (value instanceof Timestamp) return value.toMillis();
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return Date.now();
}

function clampTitle(raw: string): string {
  const trimmed = raw.trim() || 'New chat';
  return trimmed.slice(0, MAX_TITLE_LEN);
}

function clampText(raw: string): string {
  return raw.slice(0, MAX_TEXT_LEN);
}

function sanitizeSources(sources?: GroundingSource[]): Array<{
  index: number;
  title: string;
  uri: string;
  domain: string;
}> | undefined {
  if (!Array.isArray(sources) || sources.length === 0) return undefined;
  return sources.slice(0, MAX_SOURCES).map((s, idx) => ({
    index: typeof s.index === 'number' ? s.index : idx + 1,
    title: String(s.title ?? '').slice(0, 200),
    uri: String(s.uri ?? '').slice(0, 1000),
    domain: String(s.domain ?? '').slice(0, 200),
  }));
}

function sanitizeQueries(queries?: string[]): string[] | undefined {
  if (!Array.isArray(queries) || queries.length === 0) return undefined;
  return queries
    .slice(0, MAX_QUERIES)
    .map((q) => String(q).slice(0, 200))
    .filter((q) => q.length > 0);
}

function buildMessagePayload(
  uid: string,
  threadId: string,
  msg: ChatMessage,
  seq: number
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    id: msg.id,
    ownerId: uid,
    threadId,
    role: msg.role,
    text: clampText(msg.text ?? ''),
    seq,
    hasImage: Boolean(
      msg.hasImage ||
        (msg.attachments && msg.attachments.length > 0) ||
        msg.generatedImage
    ),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  const sources = sanitizeSources(msg.grounding?.sources);
  if (sources) payload.sources = sources;

  const queries = sanitizeQueries(msg.grounding?.webSearchQueries);
  if (queries) payload.queries = queries;

  return payload;
}

export async function ensureUserProfile(user: User): Promise<void> {
  const email = (user.email ?? '').trim();
  if (!email) return;

  const path = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  const fallbackName = email.split('@')[0] || 'Kestrel user';
  const displayName = (user.displayName?.trim() || fallbackName).slice(0, 120);
  const photoURL =
    user.photoURL && user.photoURL.length <= 1000 ? user.photoURL : undefined;

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      const payload: Record<string, unknown> = {
        uid: user.uid,
        email,
        displayName,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (photoURL) payload.photoURL = photoURL;
      await setDoc(ref, payload);
      return;
    }

    const existing = snap.data() as {
      displayName?: string;
      photoURL?: string;
    };
    const updates: Record<string, unknown> = { updatedAt: serverTimestamp() };
    let changed = false;

    if (displayName && displayName !== existing.displayName) {
      updates.displayName = displayName;
      changed = true;
    }
    if (photoURL && photoURL !== existing.photoURL) {
      updates.photoURL = photoURL;
      changed = true;
    }

    if (changed) {
      await updateDoc(ref, updates);
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function scanUserThreads(uid: string): Promise<ResearchThread[]> {
  const path = `users/${uid}/threads`;
  try {
    const q = query(
      collection(db, 'users', uid, 'threads'),
      where('ownerId', '==', uid),
      limit(MAX_THREADS_FETCH)
    );
    const snap = await getDocs(q);
    const list: ResearchThread[] = snap.docs.map((d) => {
      const data = d.data() as {
        id: string;
        title?: string;
        isSpecial?: boolean;
        messageCount?: number;
        createdAt?: unknown;
        updatedAt?: unknown;
      };
      return {
        id: data.id || d.id,
        title: data.title || 'New chat',
        isSpecial: Boolean(data.isSpecial),
        createdAt: toMillis(data.createdAt),
        updatedAt: toMillis(data.updatedAt),
        messageCount: typeof data.messageCount === 'number' ? data.messageCount : 0,
        messagesLoaded: false,
        messages: [],
      };
    });

    list.sort((a, b) => b.updatedAt - a.updatedAt);
    return list;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function loadThreadMessages(
  uid: string,
  threadId: string
): Promise<ChatMessage[]> {
  const path = `users/${uid}/threads/${threadId}/messages`;
  try {
    const q = query(
      collection(db, 'users', uid, 'threads', threadId, 'messages'),
      where('ownerId', '==', uid),
      limit(MAX_MESSAGES_FETCH)
    );
    const snap = await getDocs(q);
    const messages: ChatMessage[] = snap.docs.map((d) => {
      const data = d.data() as {
        id: string;
        role: 'user' | 'assistant';
        text?: string;
        seq?: number;
        hasImage?: boolean;
        sources?: GroundingSource[];
        queries?: string[];
        createdAt?: unknown;
      };
      const hasSources = Array.isArray(data.sources) && data.sources.length > 0;
      const hasQueries = Array.isArray(data.queries) && data.queries.length > 0;
      return {
        id: data.id || d.id,
        role: data.role === 'assistant' ? 'assistant' : 'user',
        text: data.text ?? '',
        createdAt: toMillis(data.createdAt),
        seq: typeof data.seq === 'number' ? data.seq : toMillis(data.createdAt),
        hasImage: Boolean(data.hasImage),
        grounding:
          hasSources || hasQueries
            ? {
                sources: data.sources ?? [],
                webSearchQueries: data.queries ?? [],
                supports: [],
                inspectedUrls: [],
              }
            : undefined,
      };
    });

    messages.sort((a, b) => (a.seq ?? a.createdAt) - (b.seq ?? b.createdAt));
    return messages;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function createThreadWithMessages(
  uid: string,
  thread: ResearchThread,
  initialMessages: Array<{ msg: ChatMessage; seq: number }>
): Promise<void> {
  const path = `users/${uid}/threads/${thread.id}`;
  try {
    const batch = writeBatch(db);
    const threadRef = doc(db, 'users', uid, 'threads', thread.id);
    batch.set(threadRef, {
      id: thread.id,
      ownerId: uid,
      title: clampTitle(thread.title),
      isSpecial: Boolean(thread.isSpecial),
      messageCount: initialMessages.length,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    for (const item of initialMessages) {
      const msgRef = doc(
        db,
        'users',
        uid,
        'threads',
        thread.id,
        'messages',
        item.msg.id
      );
      batch.set(msgRef, buildMessagePayload(uid, thread.id, item.msg, item.seq));
    }

    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function appendMessagesToThread(
  uid: string,
  threadId: string,
  newMessages: Array<{ msg: ChatMessage; seq: number }>,
  nextMessageCount: number,
  oldestIdsToDelete: string[]
): Promise<void> {
  const path = `users/${uid}/threads/${threadId}/messages`;
  try {
    const batch = writeBatch(db);

    for (const oldId of oldestIdsToDelete) {
      const oldRef = doc(db, 'users', uid, 'threads', threadId, 'messages', oldId);
      batch.delete(oldRef);
    }

    for (const item of newMessages) {
      const msgRef = doc(
        db,
        'users',
        uid,
        'threads',
        threadId,
        'messages',
        item.msg.id
      );
      batch.set(msgRef, buildMessagePayload(uid, threadId, item.msg, item.seq));
    }

    const threadRef = doc(db, 'users', uid, 'threads', threadId);
    batch.update(threadRef, {
      messageCount: Math.max(0, Math.min(10000, Math.round(nextMessageCount))),
      updatedAt: serverTimestamp(),
    });

    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function updateMessageInStore(
  uid: string,
  threadId: string,
  messageId: string,
  updates: {
    text: string;
    hasImage?: boolean;
    sources?: GroundingSource[];
    queries?: string[];
  }
): Promise<void> {
  const path = `users/${uid}/threads/${threadId}/messages/${messageId}`;
  try {
    const payload: Record<string, unknown> = {
      text: clampText(updates.text ?? ''),
      updatedAt: serverTimestamp(),
    };
    if (typeof updates.hasImage === 'boolean') {
      payload.hasImage = updates.hasImage;
    }
    const sources = sanitizeSources(updates.sources);
    if (sources) {
      payload.sources = sources;
    }
    const queries = sanitizeQueries(updates.queries);
    if (queries) {
      payload.queries = queries;
    }

    await updateDoc(
      doc(db, 'users', uid, 'threads', threadId, 'messages', messageId),
      payload
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function renameThreadInStore(
  uid: string,
  threadId: string,
  title: string
): Promise<void> {
  const path = `users/${uid}/threads/${threadId}`;
  try {
    await updateDoc(doc(db, 'users', uid, 'threads', threadId), {
      title: clampTitle(title),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function toggleThreadSpecialInStore(
  uid: string,
  threadId: string,
  isSpecial: boolean
): Promise<void> {
  const path = `users/${uid}/threads/${threadId}`;
  try {
    await updateDoc(doc(db, 'users', uid, 'threads', threadId), {
      isSpecial,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteThreadInStore(
  uid: string,
  threadId: string
): Promise<void> {
  const threadPath = `users/${uid}/threads/${threadId}`;
  try {
    const msgQuery = query(
      collection(db, 'users', uid, 'threads', threadId, 'messages'),
      where('ownerId', '==', uid),
      limit(MAX_MESSAGES_FETCH)
    );
    const snap = await getDocs(msgQuery);
    for (let i = 0; i < snap.docs.length; i += DELETE_CHUNK_SIZE) {
      const batch = writeBatch(db);
      for (const d of snap.docs.slice(i, i + DELETE_CHUNK_SIZE)) {
        batch.delete(d.ref);
      }
      await batch.commit();
    }

    await deleteDoc(doc(db, 'users', uid, 'threads', threadId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, threadPath);
  }
}
