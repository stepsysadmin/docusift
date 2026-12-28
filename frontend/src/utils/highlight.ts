function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Build a case-insensitive regex covering:
 * 1) Full multi-word phrase (allowing flexible whitespace across PDF text spans)
 * 2) Exact fuzzy-matched surface terms returned by Meilisearch
 * 3) Individual query tokens as fallback
 */
export function buildHighlightRegex(
  query: string,
  matchedTerms: string[]
): RegExp | null {
  const patterns: string[] = [];
  const seen = new Set<string>();

  const addPattern = (pat: string) => {
    const key = pat.toLowerCase();
    if (pat && !seen.has(key)) {
      seen.add(key);
      patterns.push(pat);
    }
  };

  const trimmed = query.trim();
  if (trimmed) {
    const words = trimmed.split(/\s+/).filter((w) => w.length >= 2);
    if (words.length >= 2) {
      addPattern(words.map(escapeRegExp).join("\\s*"));
    }
  }

  // Prefer Meilisearch's exact matched surface terms (crucial for fuzzy/typo matches!)
  const sortedTerms = [...matchedTerms]
    .map((t) => t.trim())
    .filter((t) => t.length >= 2)
    .sort((a, b) => b.length - a.length);

  for (const term of sortedTerms) {
    const subWords = term.split(/\s+/).filter(Boolean);
    if (subWords.length > 1) {
      addPattern(subWords.map(escapeRegExp).join("\\s*"));
    } else {
      addPattern(escapeRegExp(term));
    }
  }

  // Fallback individual query tokens
  if (trimmed) {
    const tokens = trimmed
      .split(/\s+/)
      .map((t) => t.replace(/^["']|["']$/g, ""))
      .filter((t) => t.length >= 2)
      .sort((a, b) => b.length - a.length);
    for (const token of tokens) {
      addPattern(escapeRegExp(token));
    }
  }

  if (patterns.length === 0) return null;
  try {
    return new RegExp(patterns.join("|"), "giu");
  } catch {
    return null;
  }
}

interface TextSegment {
  node: Text;
  start: number;
  end: number;
}

interface Slice {
  start: number;
  end: number;
  matchIdx: number;
}

/**
 * Highlights matches directly inside a PDF.js TextLayer container,
 * handling words or phrases split across multiple PDF text spans.
 * Returns the number of distinct matches highlighted.
 */
export function highlightTextLayer(
  container: HTMLElement,
  query: string,
  matchedTerms: string[]
): number {
  const regex = buildHighlightRegex(query, matchedTerms);
  if (!regex) return 0;

  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const segments: TextSegment[] = [];
  let combined = "";
  let current = walker.nextNode();

  while (current) {
    const textNode = current as Text;
    const value = textNode.nodeValue ?? "";
    if (value.length > 0) {
      const start = combined.length;
      combined += value;
      segments.push({ node: textNode, start, end: combined.length });
    }
    current = walker.nextNode();
  }

  if (!combined || segments.length === 0) return 0;

  const ranges: Array<{ start: number; end: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = regex.exec(combined)) !== null) {
    if (m[0].length === 0) {
      regex.lastIndex += 1;
      continue;
    }
    ranges.push({ start: m.index, end: m.index + m[0].length });
    if (ranges.length >= 500) break;
  }

  if (ranges.length === 0) return 0;

  // Merge overlapping/adjacent ranges
  const merged: Array<{ start: number; end: number }> = [];
  for (const r of ranges) {
    const prev = merged[merged.length - 1];
    if (prev && r.start <= prev.end) {
      prev.end = Math.max(prev.end, r.end);
    } else {
      merged.push({ ...r });
    }
  }

  // Map match ranges onto individual text nodes
  const nodeSlices = new Map<Text, Slice[]>();
  merged.forEach((range, matchIdx) => {
    for (const seg of segments) {
      if (seg.end <= range.start) continue;
      if (seg.start >= range.end) break;
      const localStart = Math.max(0, range.start - seg.start);
      const localEnd = Math.min(seg.end - seg.start, range.end - seg.start);
      if (localEnd > localStart) {
        const list = nodeSlices.get(seg.node) ?? [];
        list.push({ start: localStart, end: localEnd, matchIdx });
        nodeSlices.set(seg.node, list);
      }
    }
  });

  // Apply DOM splits from back to front per text node so earlier offsets stay valid
  nodeSlices.forEach((slices, textNode) => {
    const parent = textNode.parentNode;
    if (!parent) return;
    slices.sort((a, b) => b.start - a.start);

    for (const slice of slices) {
      const totalLen = textNode.nodeValue?.length ?? 0;
      if (slice.end < totalLen) {
        textNode.splitText(slice.end);
      }
      const targetNode =
        slice.start > 0 ? textNode.splitText(slice.start) : textNode;
      const mark = document.createElement("mark");
      mark.className = "docusift-pdf-mark";
      mark.dataset.matchIdx = String(slice.matchIdx);
      parent.replaceChild(mark, targetNode);
      mark.appendChild(targetNode);
    }
  });

  return merged.length;
}

/**
 * Safely renders plain text with highlighted terms (used in the Extracted Text view).
 */
export function buildHighlightedTextParts(
  text: string,
  query: string,
  matchedTerms: string[]
): Array<{ text: string; highlighted: boolean }> {
  const regex = buildHighlightRegex(query, matchedTerms);
  if (!regex || !text) return [{ text, highlighted: false }];

  const parts: Array<{ text: string; highlighted: boolean }> = [];
  let lastIndex = 0;
  let m: RegExpExecArray | null;
  let count = 0;

  while ((m = regex.exec(text)) !== null && count < 500) {
    if (m[0].length === 0) {
      regex.lastIndex += 1;
      continue;
    }
    if (m.index > lastIndex) {
      parts.push({ text: text.slice(lastIndex, m.index), highlighted: false });
    }
    parts.push({ text: m[0], highlighted: true });
    lastIndex = m.index + m[0].length;
    count += 1;
  }

  if (lastIndex < text.length) {
    parts.push({ text: text.slice(lastIndex), highlighted: false });
  }
  return parts;
}
