export type SearchDepth = 'quick' | 'balanced' | 'deep';

export type ResearchFocus = 'general' | 'news' | 'academic' | 'technical';

export interface GroundingSource {
  index: number;
  title: string;
  uri: string;
  domain: string;
}

export interface GroundingSupport {
  startIndex: number;
  endIndex: number;
  text: string;
  chunkIndices: number[];
}

export interface InspectedUrl {
  url: string;
  status: string;
}

export interface GroundingData {
  webSearchQueries: string[];
  sources: GroundingSource[];
  supports: GroundingSupport[];
  inspectedUrls: InspectedUrl[];
}

export interface ChatAttachment {
  id: string;
  name: string;
  mimeType: string;
  data: string; // base64 string without data: prefix
  previewUrl: string; // data URL for rendering in chat
}

export type ImageAspectRatio = '1:1' | '16:9' | '9:16' | '4:3' | '3:4';

export interface GeneratedImage {
  url: string; // data URL (or fallback remote URL)
  mimeType: string;
  prompt: string;
  aspectRatio: ImageAspectRatio;
  usedReference: boolean;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt: number;
  attachments?: ChatAttachment[];
  generatedImage?: GeneratedImage;
  grounding?: GroundingData;
  followups?: string[];
  error?: string;
  seq?: number;
  hasImage?: boolean;
}

export interface ResearchThread {
  id: string;
  title: string;
  isSpecial?: boolean;
  createdAt: number;
  updatedAt: number;
  messageCount?: number;
  messagesLoaded?: boolean;
  messages: ChatMessage[];
}
