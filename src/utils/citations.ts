import type { GroundingData } from '../types';

/**
 * Links bare [1], [2] markers in text (not already inside markdown links/code)
 * to matching GroundingSource URLs, or injects Gemini groundingSupports byte-offset citations.
 */
export function injectInlineCitations(text: string, grounding?: GroundingData): string {
  if (!text || !grounding || grounding.sources.length === 0) {
    return text;
  }

  // If no groundingSupports byte offsets exist (e.g. live fallback search where the model wrote [1], [2]),
  // upgrade bare [N] references that aren't already markdown links [N](url) into clickable links.
  if (grounding.supports.length === 0) {
    return text.replace(/\[(\d+)\](?!\()/g, (match, numStr) => {
      const num = Number(numStr);
      const src = grounding.sources.find((s) => s.index === num);
      if (!src) return match;
      return `[[${num}]](${src.uri} "${src.title.replace(/"/g, "'")}")`;
    });
  }

  const encoder = new TextEncoder();
  const utf8Bytes = encoder.encode(text);

  const byteToChar = new Int32Array(utf8Bytes.length + 1);
  let bytePos = 0;
  for (let charPos = 0; charPos < text.length; ) {
    const codePoint = text.codePointAt(charPos) ?? 0;
    const charLen = codePoint > 0xffff ? 2 : 1;
    const byteLen =
      codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;

    for (let b = 0; b < byteLen && bytePos <= utf8Bytes.length; b++) {
      byteToChar[bytePos] = charPos;
      bytePos++;
    }
    charPos += charLen;
  }
  byteToChar[utf8Bytes.length] = text.length;

  const codeRanges: Array<[number, number]> = [];
  const fenceRegex = /```[\s\S]*?```/g;
  let fenceMatch: RegExpExecArray | null;
  while ((fenceMatch = fenceRegex.exec(text)) !== null) {
    codeRanges.push([fenceMatch.index, fenceMatch.index + fenceMatch[0].length]);
  }

  const isInsideProtectedRange = (idx: number): boolean => {
    for (const [start, end] of codeRanges) {
      if (idx > start && idx < end) return true;
    }
    const before = text.slice(Math.max(0, idx - 80), idx);
    const openBracket = before.lastIndexOf('[');
    const closeBracket = before.lastIndexOf(']');
    if (openBracket > closeBracket) return true;
    const openParen = before.lastIndexOf('](');
    const closeParen = before.lastIndexOf(')');
    if (openParen > closeParen) return true;
    return false;
  };

  const insertions = new Map<number, number[]>();

  for (const support of grounding.supports) {
    const clampedByteEnd = Math.min(Math.max(0, support.endIndex), utf8Bytes.length);
    const charEnd = byteToChar[clampedByteEnd];
    if (charEnd === undefined || charEnd <= 0 || isInsideProtectedRange(charEnd)) {
      continue;
    }

    const validNums = support.chunkIndices
      .map((idx) => idx + 1)
      .filter((num) => grounding.sources.some((s) => s.index === num));

    if (validNums.length === 0) continue;

    const existing = insertions.get(charEnd) ?? [];
    for (const num of validNums) {
      if (!existing.includes(num)) existing.push(num);
    }
    insertions.set(charEnd, existing);
  }

  if (insertions.size === 0) return text;

  const sortedPositions = Array.from(insertions.keys()).sort((a, b) => b - a);
  let result = text;

  for (const pos of sortedPositions) {
    const nums = (insertions.get(pos) ?? []).sort((a, b) => a - b).slice(0, 3);
    const markers = nums
      .map((num) => {
        const src = grounding.sources.find((s) => s.index === num);
        if (!src) return '';
        return `[[${num}]](${src.uri} "${src.title.replace(/"/g, "'")}")`;
      })
      .filter(Boolean)
      .join('');

    if (markers) {
      result = result.slice(0, pos) + ' ' + markers + result.slice(pos);
    }
  }

  return result;
}
