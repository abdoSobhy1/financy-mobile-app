export interface InlineSegment {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
}

export interface ParsedMarkdownBlock {
  type: "paragraph" | "heading" | "bullet" | "numbered";
  marker?: string;
  segments: InlineSegment[];
}

/**
 * Parses inline markdown (`**bold**`, `__bold__`, `*italic*`, `` `code` ``) into styled segments.
 * Any stray markdown asterisks left over from partial formatting are stripped cleanly.
 */
export function parseInlineMarkdown(input: string): InlineSegment[] {
  const segments: InlineSegment[] = [];
  const tokenRegex = /(\*\*[^*\n]+?\*\*|__[^_\n]+?__|`[^`\n]+?`|\*[^*\n]+?\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(input)) !== null) {
    if (match.index > lastIndex) {
      const plain = input.slice(lastIndex, match.index).replace(/\*\*/g, "");
      if (plain) segments.push({ text: plain });
    }

    const token = match[0];
    if (
      (token.startsWith("**") && token.endsWith("**")) ||
      (token.startsWith("__") && token.endsWith("__"))
    ) {
      const inner = token.slice(2, -2).trim();
      if (inner) segments.push({ text: inner, bold: true });
    } else if (token.startsWith("`") && token.endsWith("`")) {
      const inner = token.slice(1, -1).trim();
      if (inner) segments.push({ text: inner, code: true });
    } else if (token.startsWith("*") && token.endsWith("*")) {
      const inner = token.slice(1, -1).trim();
      if (inner) segments.push({ text: inner, italic: true });
    }

    lastIndex = match.index + token.length;
  }

  if (lastIndex < input.length) {
    const tail = input.slice(lastIndex).replace(/\*\*/g, "");
    if (tail) segments.push({ text: tail });
  }

  return segments.length > 0 ? segments : [{ text: input.replace(/\*\*/g, "") }];
}

/**
 * Splits AI text into headings, bullet items, numbered items, and paragraphs.
 */
export function parseMarkdownBlocks(rawText: string): ParsedMarkdownBlock[] {
  const lines = rawText.replace(/\r\n/g, "\n").split("\n");
  const blocks: ParsedMarkdownBlock[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const headingMatch = line.match(/^#{1,3}\s+(.+)$/);
    if (headingMatch) {
      blocks.push({
        type: "heading",
        segments: parseInlineMarkdown(headingMatch[1].trim()),
      });
      continue;
    }

    const bulletMatch = line.match(/^(?:[-*•])\s+(.+)$/);
    if (bulletMatch) {
      blocks.push({
        type: "bullet",
        marker: "•",
        segments: parseInlineMarkdown(bulletMatch[1].trim()),
      });
      continue;
    }

    const numberedMatch = line.match(/^(\d+[.)])\s+(.+)$/);
    if (numberedMatch) {
      blocks.push({
        type: "numbered",
        marker: numberedMatch[1],
        segments: parseInlineMarkdown(numberedMatch[2].trim()),
      });
      continue;
    }

    blocks.push({
      type: "paragraph",
      segments: parseInlineMarkdown(line),
    });
  }

  return blocks;
}

/**
 * Strips markdown symbols to produce clean plain text suitable for TTS speech synthesis.
 */
export function stripMarkdownForSpeech(rawText: string): string {
  return rawText
    .replace(/\r\n/g, "\n")
    .replace(/^#{1,3}\s+/gm, "")
    .replace(/^(?:[-*•])\s+/gm, "")
    .replace(/\*\*([^*]+?)\*\*/g, "$1")
    .replace(/__([^_]+?)__/g, "$1")
    .replace(/`([^`]+?)`/g, "$1")
    .replace(/\*([^*]+?)\*/g, "$1")
    .replace(/\n{2,}/g, ". ")
    .replace(/\n/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}
