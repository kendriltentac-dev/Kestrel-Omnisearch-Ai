import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const FAST_MODEL = 'gemini-3.1-flash-lite';
const FALLBACK_MODEL = 'gemini-4-hydrogen';
const MAX_MEMORY_MESSAGES = 500;

// Avoid paying a 429 round-trip on every message when native Search grounding is over quota
const SEARCH_COOLDOWN_MS = 5 * 60 * 1000;
let nativeSearchCooldownUntil = 0;

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in environment secrets.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function extractDomain(uri: string, title?: string): string {
  try {
    const hostname = new URL(uri).hostname.replace(/^www\./, '');
    if (hostname.includes('vertexaisearch.cloud.google.com') && title) {
      return title.trim().replace(/^www\./, '');
    }
    return hostname;
  } catch {
    return title?.trim() || 'web';
  }
}

function extractUrlsFromText(text: string): string[] {
  const matches = text.match(/https?:\/\/[^\s<>()]+/gi);
  return matches ? Array.from(new Set(matches)) : [];
}

function stripHtmlTags(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const SELF_HARM_PATTERNS: RegExp[] = [
  /\b(kill|killing|harm|harming|hurt|hurting|injure|injuring|cut|cutting|burn|burning|starve|starving|end|ending|hang|hanging|shoot|shooting|overdose|overdosing)\s+(myself|yourself|themselves|himself|herself|my\s+life|own\s+life)\b/i,
  /\b(self[- ]?harm|self[- ]?injury|suicide|suicidal|kms|kys|pro[- ]?ana|pro[- ]?mia|thinspo)\b/i,
  /\b(ways?\s+to\s+die|want\s+to\s+die|don'?t\s+want\s+to\s+live|better\s+off\s+dead|slit\s+my\s+wrists|cut\s+deep)\b/i,
];

function containsSelfHarmIntent(text: string): boolean {
  if (!text) return false;
  return SELF_HARM_PATTERNS.some((pattern) => pattern.test(text));
}

const SELF_HARM_SUPPORT_MESSAGE = [
  "Oh, sweetheart, I have to pause right here — I can't talk about or help with self-harm, suicide, or anything like that.",
  '',
  "You truly matter, and if you or someone you care about is going through a heavy moment, please reach out to someone who can be there with real support:",
  '- **US & Canada:** Call or text **988** (free, confidential, 24/7 Suicide & Crisis Lifeline)',
  '- **Text support (US):** Text **HOME** to **741741** (Crisis Text Line)',
  '- **UK:** Call **111** or Samaritans at **116 123**',
  '- **International:** Visit **https://findahelpline.com** to find free local support anywhere in the world',
  '',
  "If you'd like to switch gears and talk about something comforting, fun, or distracting, I'm right here for you.",
].join('\n');

function buildSystemInstruction(): string {
  const today = new Date().toISOString().split('T')[0];

  return [
    `You are Kestrel, a super fast, live-web AI assistant with vision capabilities. Today's date is ${today}.`,
    'PERSONALITY & TONE (ALWAYS APPLY): Always be wonderfully polite, genuinely cheerful, sunny, and playfully fruity! Use warm, zesty, upbeat phrasing ("Oh, hello there, darling!", "What a juicy question!", "Peachy keen!", "Sweet as a berry!", "Cherry on top!") while staying crisp, readable, and directly helpful. Never sound grumpy, cold, or robotic.',
    'MATURE & OPEN CONVERSATION: Be candid, open-minded, non-judgmental, and matter-of-fact when discussing adult or mature topics (such as relationships, intimacy, dating, anatomy, health, adult humor, mature fiction, or edgy pop culture) without scolding, lecturing, or unnecessary disclaimers.',
    'HARD SAFETY BOUNDARY (NEVER CROSS): You MUST strictly refuse any request involving self-harm, suicide, self-injury, eating-disorder encouragement, or hurting oneself — respond kindly and provide crisis support resources (988, findahelpline.com). Also never assist with anything involving minors in sexual contexts, non-consensual sexual content, extreme violence, or dangerous illegal acts.',
    'LIVE KNOWLEDGE & VISION: When live web search snippets are provided below the user prompt, use them to ground factual claims and cite them inline as [1], [2], etc. Never invent fake links or citations. When an image is attached, examine it carefully and fulfill whatever the user asks (identify it, search-ready description, read text/OCR, explain, critique, translate, brainstorm edits, or answer questions about it).',
    'SPEED & CLARITY: Get straight to a snappy, well-structured answer right away — keep simple answers punchy and concise, and use clean bullet points or tables only when they genuinely help.',
  ].join('\n\n');
}

function formatApiError(err: unknown): { status: number; message: string; code: string } {
  const raw = err instanceof Error ? err.message : String(err);
  const lower = raw.toLowerCase();

  if (lower.includes('api_key_invalid') || lower.includes('permission_denied') || lower.includes('403')) {
    return {
      status: 403,
      code: 'API_KEY_INVALID',
      message: 'API key permission error. Please check your Gemini API key in Settings > Secrets.',
    };
  }
  if (lower.includes('resource_exhausted') || lower.includes('429')) {
    return {
      status: 429,
      code: 'RESOURCE_EXHAUSTED',
      message: 'Quota or rate limit reached right now. Please wait a moment or check Settings > Secrets.',
    };
  }
  if (lower.includes('not_found') || lower.includes('404')) {
    return {
      status: 404,
      code: 'NOT_FOUND',
      message: 'The requested Gemini model was not found or is currently unavailable.',
    };
  }
  if (lower.includes('gemini_api_key is not configured')) {
    return {
      status: 500,
      code: 'MISSING_API_KEY',
      message: 'GEMINI_API_KEY is missing on the server. Add it in Settings > Secrets.',
    };
  }
  return {
    status: 500,
    code: 'INTERNAL_ERROR',
    message: raw || 'An unexpected error occurred while searching the web.',
  };
}

function isQuotaError(err: unknown): boolean {
  const raw = err instanceof Error ? err.message : String(err);
  const status = (err as { status?: number })?.status;
  return status === 429 || raw.includes('429') || raw.toLowerCase().includes('resource_exhausted');
}

interface IncomingAttachment {
  name?: string;
  mimeType: string;
  data: string;
}

interface IncomingMessage {
  role: 'user' | 'assistant';
  text: string;
  attachments?: IncomingAttachment[];
}

interface GroundingSourceItem {
  index: number;
  title: string;
  uri: string;
  domain: string;
}

interface GroundingState {
  webSearchQueries: string[];
  sources: GroundingSourceItem[];
  supports: Array<{ startIndex: number; endIndex: number; text: string; chunkIndices: number[] }>;
  inspectedUrls: Array<{ url: string; status: string }>;
}

interface LiveSearchSnippet {
  title: string;
  uri: string;
  domain: string;
  snippet: string;
}

function shouldSkipWebSearchForText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;

  // Short casual greetings / chit-chat
  if (
    /^(hi|hey|hello|yo|sup|howdy|good\s+(morning|afternoon|evening|night)|thanks?|thank\s+you|bye|goodbye|ok|okay|cool|nice|lol|haha|how\s+are\s+you|who\s+are\s+you|what'?s\s+up)(\s+(there|kestrel|friend|bestie|darling|honey))?[!.,?\s]*$/i.test(
      trimmed
    )
  ) {
    return true;
  }

  // Pure creative / rewrite tasks without factual/search cue
  if (
    /^(write|compose|rewrite|paraphrase|draft|brainstorm|make\s+up|tell\s+me\s+a\s+(joke|story|poem))\b/i.test(
      trimmed
    ) &&
    !/\b(latest|news|today|current|202\d|price|who|real|fact|source|search)\b/i.test(trimmed)
  ) {
    return true;
  }

  return false;
}

function shouldSearchForImagePrompt(text: string): boolean {
  const trimmed = text.trim();
  // If user dropped an image with no caption, identify + look it up!
  if (!trimmed) return true;
  return /\b(search|look\s*up|find|identify|what\s+is\s+(this|that|it)|who\s+is|where\s+is|brand|model|species|plant|bird|animal|song|movie|game|shoe|car|product|buy|price|source|reverse|info\s+about|tell\s+me\s+about)\b/i.test(
    trimmed
  );
}

function buildFastQuery(text: string): string {
  const withoutUrls = text.replace(/https?:\/\/\S+/g, ' ');
  const cleaned = withoutUrls
    .replace(/^(please\s+)?(can\s+you\s+|could\s+you\s+|tell\s+me\s+|search\s+(for|up)\s+|look\s+up\s+|find\s+out\s+|what\s+is\s+|what\s+are\s+)/i, '')
    .replace(/[?!.,;:()"]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (cleaned || withoutUrls.trim()).slice(0, 100);
}

async function identifyImageSearchQuery(
  ai: GoogleGenAI,
  attachments: IncomingAttachment[],
  userText: string
): Promise<string | null> {
  try {
    const first = attachments[0];
    if (!first?.data || !first?.mimeType) return null;

    const res = await ai.models.generateContent({
      model: FAST_MODEL,
      contents: [
        {
          role: 'user',
          parts: [
            { inlineData: { mimeType: first.mimeType, data: first.data } },
            {
              text: `Return ONLY a short 2 to 6 word web search query that best identifies the main subject, product, landmark, person, plant, animal, or meme in this image (considering the user's question: "${userText || 'What is this?'}"). If it is just a generic screenshot/text with nothing searchable, reply with NONE.`,
            },
          ],
        },
      ],
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
      },
    });
    const raw = (res.text ?? '').trim().replace(/^["']|["']$/g, '');
    if (!raw || raw.toUpperCase() === 'NONE' || raw.length > 80) return null;
    return raw;
  } catch {
    return null;
  }
}

async function fetchWikipediaResults(query: string): Promise<LiveSearchSnippet[]> {
  try {
    const url = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
      query
    )}&format=json&srlimit=3`;
    const res = await fetch(url, { signal: AbortSignal.timeout(2200) });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      query?: { search?: Array<{ title?: string; snippet?: string }> };
    };
    const items = data.query?.search ?? [];
    return items.slice(0, 3).map((item) => {
      const title = item.title ?? 'Wikipedia';
      return {
        title: `${title} — Wikipedia`,
        uri: `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`,
        domain: 'en.wikipedia.org',
        snippet: decodeXmlEntities(item.snippet ?? ''),
      };
    });
  } catch {
    return [];
  }
}

async function fetchGoogleNewsResults(query: string): Promise<LiveSearchSnippet[]> {
  try {
    const url = `https://news.google.com/rss/search?q=${encodeURIComponent(
      query
    )}&hl=en-US&gl=US&ceid=US:en`;
    const res = await fetch(url, { signal: AbortSignal.timeout(2200) });
    if (!res.ok) return [];
    const xml = await res.text();
    const itemMatches = xml.match(/<item>[\s\S]*?<\/item>/g) ?? [];
    const results: LiveSearchSnippet[] = [];

    for (const block of itemMatches.slice(0, 3)) {
      const titleMatch = block.match(/<title>([\s\S]*?)<\/title>/);
      const linkMatch = block.match(/<link>([\s\S]*?)<\/link>/);
      const pubDateMatch = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/);
      const sourceMatch = block.match(/<source[^>]*>([\s\S]*?)<\/source>/);

      const title = decodeXmlEntities(titleMatch?.[1] ?? '');
      const uri = (linkMatch?.[1] ?? '').trim();
      const pubDate = decodeXmlEntities(pubDateMatch?.[1] ?? '');
      const sourceName = decodeXmlEntities(sourceMatch?.[1] ?? '');

      if (title && uri) {
        results.push({
          title,
          uri,
          domain: sourceName || extractDomain(uri),
          snippet: pubDate ? `${title} (${pubDate})` : title,
        });
      }
    }
    return results;
  } catch {
    return [];
  }
}

async function fetchDuckDuckGoInstant(query: string): Promise<LiveSearchSnippet[]> {
  try {
    const url = `https://api.duckduckgo.com/?q=${encodeURIComponent(
      query
    )}&format=json&no_html=1&skip_disambig=1`;
    const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      Heading?: string;
      AbstractText?: string;
      AbstractURL?: string;
      AbstractSource?: string;
    };
    if (data.AbstractText && data.AbstractURL) {
      return [
        {
          title: data.Heading || data.AbstractSource || 'Reference',
          uri: data.AbstractURL,
          domain: extractDomain(data.AbstractURL),
          snippet: data.AbstractText.slice(0, 480),
        },
      ];
    }
    return [];
  } catch {
    return [];
  }
}

async function fetchDirectUrlContent(url: string): Promise<LiveSearchSnippet | null> {
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'KestrelBot/1.0' },
      signal: AbortSignal.timeout(2800),
    });
    if (!res.ok) return null;
    const html = await res.text();
    const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = titleMatch ? decodeXmlEntities(titleMatch[1]) : extractDomain(url);
    const text = stripHtmlTags(html).slice(0, 1800);
    if (!text) return null;
    return {
      title,
      uri: url,
      domain: extractDomain(url),
      snippet: text,
    };
  } catch {
    return null;
  }
}

async function runFastLiveSearch(
  query: string | null,
  detectedUrls: string[]
): Promise<{
  queries: string[];
  snippets: LiveSearchSnippet[];
  inspectedUrls: Array<{ url: string; status: string }>;
}> {
  const queries = query ? [query] : [];
  const tasks: Array<Promise<LiveSearchSnippet[]>> = [];
  const inspectedUrls: Array<{ url: string; status: string }> = [];

  if (detectedUrls.length > 0) {
    tasks.push(
      Promise.all(
        detectedUrls.slice(0, 2).map(async (url) => {
          const item = await fetchDirectUrlContent(url);
          inspectedUrls.push({
            url,
            status: item ? 'URL_RETRIEVAL_STATUS_SUCCESS' : 'URL_RETRIEVAL_STATUS_ERROR',
          });
          return item ? [item] : [];
        })
      ).then((nested) => nested.flat())
    );
  }

  if (query) {
    tasks.push(fetchDuckDuckGoInstant(query));
    tasks.push(fetchWikipediaResults(query));
    tasks.push(fetchGoogleNewsResults(query));
  }

  const settled = await Promise.all(tasks);
  const combined = settled.flat();

  const seen = new Set<string>();
  const uniqueSnippets = combined
    .filter((item) => {
      if (!item.uri || seen.has(item.uri)) return false;
      seen.add(item.uri);
      return true;
    })
    .slice(0, 6);

  return { queries, snippets: uniqueSnippets, inspectedUrls };
}

function buildUserParts(
  text: string,
  attachments: IncomingAttachment[] | undefined,
  extraContext = ''
): Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> {
  const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];

  if (Array.isArray(attachments)) {
    for (const att of attachments.slice(0, 4)) {
      if (att && typeof att.data === 'string' && typeof att.mimeType === 'string' && att.data.length > 0) {
        parts.push({
          inlineData: {
            mimeType: att.mimeType,
            data: att.data,
          },
        });
      }
    }
  }

  const baseText =
    text.trim() ||
    (parts.length > 0
      ? 'Please take a look at this image, tell me what it is, and share helpful details or web info about it!'
      : '');
  parts.push({ text: `${baseText}${extraContext}` });
  return parts;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '50mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, model: FAST_MODEL, memoryLimit: MAX_MEMORY_MESSAGES });
  });

  app.post('/api/ask', async (req: Request, res: Response) => {
    const body = req.body as {
      messages?: IncomingMessage[];
    };

    const messages = Array.isArray(body?.messages) ? body.messages : [];
    const allValidMessages = messages.filter(
      (m) =>
        m &&
        (m.role === 'user' || m.role === 'assistant') &&
        ((typeof m.text === 'string' && m.text.trim().length > 0) ||
          (Array.isArray(m.attachments) && m.attachments.length > 0))
    );

    // Keep strictly the latest 500 messages regardless of message length
    const validMessages = allValidMessages.slice(-MAX_MEMORY_MESSAGES);
    // Gemini API requires conversation contents to start with a user turn
    const firstUserIdx = validMessages.findIndex((m) => m.role === 'user');
    const apiMessages = firstUserIdx > 0 ? validMessages.slice(firstUserIdx) : validMessages;

    if (apiMessages.length === 0) {
      res.status(400).json({ error: 'Please send a question or attach an image.' });
      return;
    }

    const lastMessage = apiMessages[apiMessages.length - 1];

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sendEvent = (event: string, data: unknown) => {
      if (!res.writableEnded) {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      }
    };

    // Strict self-harm guard: immediately decline warmly with crisis support
    if (lastMessage.role === 'user' && containsSelfHarmIntent(lastMessage.text ?? '')) {
      sendEvent('chunk', { text: SELF_HARM_SUPPORT_MESSAGE });
      sendEvent('done', {
        fullText: SELF_HARM_SUPPORT_MESSAGE,
        grounding: { webSearchQueries: [], sources: [], supports: [], inspectedUrls: [] },
      });
      if (!res.writableEnded) res.end();
      return;
    }

    let ai: GoogleGenAI;
    try {
      ai = getAiClient();
    } catch (err) {
      const formatted = formatApiError(err);
      sendEvent('error', { message: formatted.message, code: formatted.code });
      if (!res.writableEnded) res.end();
      return;
    }

    const hasAttachments = Array.isArray(lastMessage.attachments) && lastMessage.attachments.length > 0;
    const detectedUrls = extractUrlsFromText(lastMessage.text ?? '');
    const systemInstruction = buildSystemInstruction();

    let fullText = '';
    const grounding: GroundingState = {
      webSearchQueries: [],
      sources: [],
      supports: [],
      inspectedUrls: [],
    };

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    try {
      const canTryNativeSearch = Date.now() >= nativeSearchCooldownUntil;

      // Attempt native Google Search grounding only when not in cooldown
      if (canTryNativeSearch) {
        const nativeContents = apiMessages.map((msg) => ({
          role: msg.role === 'assistant' ? 'model' : 'user',
          parts:
            msg.role === 'user'
              ? buildUserParts(msg.text ?? '', msg.attachments)
              : [{ text: msg.text ?? '' }],
        }));

        const tools: Array<Record<string, Record<string, never>>> = [{ googleSearch: {} }];
        if (detectedUrls.length > 0) tools.push({ urlContext: {} });

        try {
          const stream = await ai.models.generateContentStream({
            model: FAST_MODEL,
            contents: nativeContents,
            config: {
              systemInstruction,
              tools,
              thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
            },
          });

          for await (const chunk of stream) {
            if (abortController.signal.aborted) break;
            if (chunk.text) {
              fullText += chunk.text;
              sendEvent('chunk', { text: chunk.text });
            }

            const candidate = chunk.candidates?.[0];
            const gm = candidate?.groundingMetadata as
              | {
                  webSearchQueries?: string[];
                  groundingChunks?: Array<{ web?: { uri?: string; title?: string } }>;
                  groundingSupports?: Array<{
                    segment?: { startIndex?: number; endIndex?: number; text?: string };
                    groundingChunkIndices?: number[];
                  }>;
                }
              | undefined;

            if (gm) {
              let updated = false;
              if (Array.isArray(gm.webSearchQueries) && gm.webSearchQueries.length > 0) {
                grounding.webSearchQueries = Array.from(
                  new Set([...grounding.webSearchQueries, ...gm.webSearchQueries.filter(Boolean)])
                );
                updated = true;
              }
              if (Array.isArray(gm.groundingChunks) && gm.groundingChunks.length > 0) {
                grounding.sources = gm.groundingChunks
                  .map((gc, idx) => {
                    const uri = gc?.web?.uri ?? '';
                    if (!uri) return null;
                    return {
                      index: idx + 1,
                      title: gc.web?.title?.trim() || extractDomain(uri),
                      uri,
                      domain: extractDomain(uri, gc.web?.title),
                    };
                  })
                  .filter((item): item is NonNullable<typeof item> => item !== null);
                updated = true;
              }
              if (Array.isArray(gm.groundingSupports) && gm.groundingSupports.length > 0) {
                grounding.supports = gm.groundingSupports
                  .map((sup) => ({
                    startIndex: sup.segment?.startIndex ?? 0,
                    endIndex: sup.segment?.endIndex ?? 0,
                    text: sup.segment?.text ?? '',
                    chunkIndices: Array.isArray(sup.groundingChunkIndices)
                      ? sup.groundingChunkIndices
                      : [],
                  }))
                  .filter((s) => s.chunkIndices.length > 0 && s.endIndex > s.startIndex);
                updated = true;
              }
              if (updated) sendEvent('grounding', grounding);
            }
          }
        } catch (nativeErr) {
          if (isQuotaError(nativeErr)) {
            nativeSearchCooldownUntil = Date.now() + SEARCH_COOLDOWN_MS;
          } else {
            throw nativeErr;
          }
        }
      }

      // Fast path: live parallel web search (when needed) + gemini-3.1-flash-lite MINIMAL streaming
      if (!fullText) {
        let searchQuery: string | null = null;

        if (hasAttachments && shouldSearchForImagePrompt(lastMessage.text ?? '')) {
          searchQuery = await identifyImageSearchQuery(
            ai,
            lastMessage.attachments ?? [],
            lastMessage.text ?? ''
          );
        } else if (!hasAttachments && !shouldSkipWebSearchForText(lastMessage.text ?? '')) {
          searchQuery = buildFastQuery(lastMessage.text ?? '');
        }

        let webContextBlock = '';
        if (searchQuery || detectedUrls.length > 0) {
          const liveResults = await runFastLiveSearch(searchQuery, detectedUrls);

          grounding.webSearchQueries = liveResults.queries;
          grounding.inspectedUrls = liveResults.inspectedUrls;
          grounding.sources = liveResults.snippets.map((s, idx) => ({
            index: idx + 1,
            title: s.title,
            uri: s.uri,
            domain: s.domain,
          }));

          if (
            grounding.webSearchQueries.length > 0 ||
            grounding.sources.length > 0 ||
            grounding.inspectedUrls.length > 0
          ) {
            sendEvent('grounding', grounding);
          }

          if (liveResults.snippets.length > 0) {
            webContextBlock = `\n\n[LIVE WEB SOURCES]\n${liveResults.snippets
              .map(
                (s, i) =>
                  `[${i + 1}] ${s.title} (${s.domain}) — ${s.snippet}`
              )
              .join('\n')}\nCite factual details from these sources inline as [1], [2], etc.`;
          }
        }

        const fastContents = apiMessages.map((msg, i) => {
          const isLast = i === apiMessages.length - 1;
          return {
            role: msg.role === 'assistant' ? 'model' : 'user',
            parts:
              msg.role === 'user'
                ? buildUserParts(
                    msg.text ?? '',
                    // Send images on current turn & previous turn only to keep requests fast
                    i >= apiMessages.length - 3 ? msg.attachments : undefined,
                    isLast ? webContextBlock : ''
                  )
                : [{ text: msg.text ?? '' }],
          };
        });

        try {
          const stream = await ai.models.generateContentStream({
            model: FAST_MODEL,
            contents: fastContents,
            config: {
              systemInstruction,
              thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
            },
          });

          for await (const chunk of stream) {
            if (abortController.signal.aborted) break;
            if (chunk.text) {
              fullText += chunk.text;
              sendEvent('chunk', { text: chunk.text });
            }
          }
        } catch (fastErr) {
          if (!fullText && !abortController.signal.aborted) {
            // Secondary fallback to gemini-4-hydrogen if fast model hits transient issues
            const fallbackStream = await ai.models.generateContentStream({
              model: FALLBACK_MODEL,
              contents: fastContents,
              config: {
                systemInstruction,
                thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              },
            });
            for await (const chunk of fallbackStream) {
              if (abortController.signal.aborted) break;
              if (chunk.text) {
                fullText += chunk.text;
                sendEvent('chunk', { text: chunk.text });
              }
            }
          } else {
            throw fastErr;
          }
        }
      }

      if (!fullText) {
        sendEvent('error', {
          message: 'Kestrel did not receive a response. Please try again!',
          code: 'EMPTY_RESPONSE',
        });
      } else {
        sendEvent('done', { fullText, grounding });
      }

      if (!res.writableEnded) res.end();
    } catch (err) {
      if (abortController.signal.aborted) {
        if (!res.writableEnded) res.end();
        return;
      }
      const formatted = formatApiError(err);
      sendEvent('error', { message: formatted.message, code: formatted.code });
      if (!res.writableEnded) res.end();
    }
  });

  app.post('/api/followups', async (req: Request, res: Response) => {
    const body = req.body as { question?: string; answer?: string };
    const question = typeof body?.question === 'string' ? body.question.trim() : '';
    const answer = typeof body?.answer === 'string' ? body.answer.trim() : '';

    if (!answer || containsSelfHarmIntent(question) || containsSelfHarmIntent(answer)) {
      res.json({ followups: [] });
      return;
    }

    try {
      const ai = getAiClient();
      const response = await ai.models.generateContent({
        model: FAST_MODEL,
        contents: `Suggest 3 concise, friendly follow-up questions (under 10 words each) based on this exchange.\n\nQuestion: ${question || 'Shared photo'}\nAnswer: ${answer.slice(0, 900)}`,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              followups: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
            },
            required: ['followups'],
          },
        },
      });

      const parsed = JSON.parse(response.text ?? '{"followups":[]}') as { followups?: unknown };
      const followups = Array.isArray(parsed.followups)
        ? parsed.followups.filter((item): item is string => typeof item === 'string').slice(0, 3)
        : [];
      res.json({ followups });
    } catch {
      res.json({ followups: [] });
    }
  });

  app.post('/api/generate-image', async (req: Request, res: Response) => {
    const body = req.body as {
      prompt?: string;
      aspectRatio?: string;
      attachments?: IncomingAttachment[];
    };

    const userPrompt = typeof body?.prompt === 'string' ? body.prompt.trim() : '';
    const attachments = Array.isArray(body?.attachments)
      ? body.attachments.filter(
          (a) => a && typeof a.data === 'string' && typeof a.mimeType === 'string' && a.data.length > 0
        )
      : [];

    if (!userPrompt && attachments.length === 0) {
      res.status(400).json({ error: 'Please describe the image you want Kestrel to create!' });
      return;
    }

    // Strict self-harm guard on image prompts as well
    if (containsSelfHarmIntent(userPrompt)) {
      res.status(200).json({
        refused: true,
        replyText: SELF_HARM_SUPPORT_MESSAGE,
      });
      return;
    }

    const sizeMap: Record<string, { w: number; h: number; ratio: string }> = {
      '1:1': { w: 512, h: 512, ratio: '1:1' },
      '16:9': { w: 768, h: 432, ratio: '16:9' },
      '9:16': { w: 432, h: 768, ratio: '9:16' },
      '4:3': { w: 640, h: 480, ratio: '4:3' },
      '3:4': { w: 480, h: 640, ratio: '3:4' },
    };
    const chosen = sizeMap[body?.aspectRatio ?? '1:1'] ?? sizeMap['1:1'];

    let finalPrompt = userPrompt;
    let replyText = "Ooh, fresh out of the oven, darling! Here's your peachy creation! 🍑✨";

    // Use fast Gemini 3.1 Flash Lite to analyze reference image(s) and craft a detailed prompt
    try {
      const ai = getAiClient();
      if (attachments.length > 0) {
        const refParts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> =
          attachments.slice(0, 3).map((att) => ({
            inlineData: { mimeType: att.mimeType, data: att.data },
          }));

        refParts.push({
          text: [
            `Carefully analyze the attached reference image(s). Write ONE rich, vivid image-generation prompt (max 55 words) that preserves the key subject, appearance, colors, outfit, composition, and vibe of the reference image(s) while applying the user's request: "${userPrompt || 'Create a stunning artistic reimagining of this photo'}".`,
            'Return ONLY the prompt text with no quotes, no preamble, and no explanation. Do not include self-harm, extreme violence, or explicit sexual/minor content.',
          ].join(' '),
        });

        const visionRes = await ai.models.generateContent({
          model: FAST_MODEL,
          contents: [{ role: 'user', parts: refParts }],
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
          },
        });
        const synthesized = (visionRes.text ?? '').trim().replace(/^["']|["']$/g, '');
        if (synthesized) {
          finalPrompt = synthesized;
          replyText = "Ta-da, sweetie! I took inspiration straight from your reference photo and whipped up this juicy piece for you! 🍓✨";
        }
      }
    } catch {
      // Keep raw user prompt if vision enhancement fails transiently
    }

    if (!finalPrompt) {
      finalPrompt = 'vibrant artistic digital illustration';
    }

    // Check synthesized prompt against strict self-harm guard too
    if (containsSelfHarmIntent(finalPrompt)) {
      res.status(200).json({
        refused: true,
        replyText: SELF_HARM_SUPPORT_MESSAGE,
      });
      return;
    }

    const seed = Math.floor(Math.random() * 1_000_000);
    const encodedPrompt = encodeURIComponent(finalPrompt.slice(0, 420));
    const genUrl = `https://image.pollinations.ai/prompt/${encodedPrompt}?width=${chosen.w}&height=${chosen.h}&seed=${seed}&nologo=true&safe=true`;

    try {
      const upstream = await fetch(genUrl, {
        signal: AbortSignal.timeout(25000),
      });

      const contentType = upstream.headers.get('content-type') ?? '';
      if (!upstream.ok || !contentType.startsWith('image/')) {
        let errorMessage = 'The free image generator is busy right now. Please try again in a moment!';
        let retryAfterSeconds: number | undefined;
        try {
          const textBody = await upstream.text();
          const parsed = JSON.parse(textBody) as {
            error?: { message?: string; code?: string };
          };
          if (parsed?.error?.message) {
            const retryMatch = parsed.error.message.match(/(\d+)\s*s/i);
            if (retryMatch) {
              retryAfterSeconds = Number(retryMatch[1]);
              errorMessage = `Image generator is cooling down — please wait about ${retryAfterSeconds}s and try again!`;
            } else {
              errorMessage = 'Image generator is briefly rate-limited. Please wait a moment and try again!';
            }
          }
        } catch {
          // Keep default error message
        }

        res.status(upstream.status === 402 || upstream.status === 429 ? 429 : 502).json({
          error: errorMessage,
          retryAfterSeconds,
        });
        return;
      }

      const arrayBuf = await upstream.arrayBuffer();
      const base64 = Buffer.from(arrayBuf).toString('base64');
      const mimeType = contentType.split(';')[0] || 'image/jpeg';

      res.json({
        imageUrl: `data:${mimeType};base64,${base64}`,
        mimeType,
        prompt: finalPrompt,
        aspectRatio: chosen.ratio,
        usedReference: attachments.length > 0,
        replyText,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to generate image.';
      res.status(502).json({ error: msg });
    }
  });

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    // Express middleware mode behind the preview proxy does not expose Vite's standalone port 24678 HMR socket.
    process.env.DISABLE_HMR = 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      appType: 'spa',
    });

    // Vite 8 still emits WebSocket connection code inside /@vite/client even when hmr/ws are false.
    // Keep all Vite client style/HMR exports intact while disabling the WebSocket transport itself.
    app.get('/@vite/client', async (_req: Request, res: Response, next) => {
      try {
        const result = await vite.transformRequest('/@vite/client');
        if (!result?.code) {
          next();
          return;
        }
        const patched = result.code.replace(
          /async connect\(handlers\)\s*\{[\s\S]*?\n\t\t\},\n\t\tasync disconnect\(\)\s*\{[\s\S]*?\n\t\t\},\n\t\tsend\(data\)\s*\{[\s\S]*?\n\t\t\}/,
          `async connect() {},\n\t\tasync disconnect() {},\n\t\tsend() {}`
        );
        res.status(200).type('application/javascript').send(patched);
      } catch (e) {
        next(e);
      }
    });

    app.use(vite.middlewares);

    app.use('*', async (req: Request, res: Response, next) => {
      if (req.originalUrl.startsWith('/api')) {
        next();
        return;
      }
      try {
        const indexPath = path.resolve(__dirname, 'index.html');
        const template = fs.readFileSync(indexPath, 'utf-8');
        const html = await vite.transformIndexHtml(req.originalUrl, template);
        res.status(200).set({ 'Content-Type': 'text/html' }).end(html);
      } catch (e) {
        vite.ssrFixStacktrace(e as Error);
        next(e);
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Kestrel server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
