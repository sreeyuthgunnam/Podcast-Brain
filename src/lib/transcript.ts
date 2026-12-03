/**
 * Transcript formatting and parsing (shared by server and client)
 *
 * Transcripts are stored as one paragraph per line:
 *
 *   [00:00] Speaker A: Welcome to the show. Today we are talking about...
 *   [00:41] And that's why it matters.          <- same speaker continues
 *   [01:02] Speaker B: Thanks for having me.
 *
 * Timestamps let the transcript viewer and chat citations jump to the right
 * spot in the audio, and let chunking keep timing without storing every word.
 * Transcripts from before this format (one long line, no timestamps) are
 * still supported everywhere as "legacy" plain text.
 */

/** Minimal shape of an AssemblyAI word (times in milliseconds) */
export interface TimedWord {
  text: string;
  start: number;
  end: number;
}

/** Minimal shape of an AssemblyAI utterance (times in milliseconds) */
export interface TimedUtterance {
  speaker: string;
  start: number;
  words: TimedWord[];
  text: string;
}

export interface TranscriptSegment {
  /** Start time in seconds, or null for legacy transcripts */
  start: number | null;
  /** e.g. "Speaker A", or null if unknown */
  speaker: string | null;
  text: string;
}

/** Paragraphs break at the first sentence end after this many words */
const PARAGRAPH_SOFT_LIMIT = 80;
/** ...and are forced to break here even mid-sentence */
const PARAGRAPH_HARD_LIMIT = 160;

const LINE_PATTERN = /^\[(\d{1,2}:\d{2}(?::\d{2})?)\]\s+(?:(Speaker [A-Za-z0-9]{1,8}):\s+)?(.*)$/;

// ============================================
// TIME HELPERS
// ============================================

/** 75 -> "01:15", 3725 -> "1:02:05" */
export function formatTimestamp(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** "01:15" -> 75, "1:02:05" -> 3725, invalid -> null */
export function parseTimestamp(value: string): number | null {
  const parts = value.split(':').map((part) => Number(part));
  if (parts.length < 2 || parts.length > 3 || parts.some((n) => !Number.isFinite(n) || n < 0)) {
    return null;
  }
  return parts.reduce((total, part) => total * 60 + part, 0);
}

// ============================================
// FORMATTING (server, from AssemblyAI output)
// ============================================

function endsSentence(word: string): boolean {
  return /[.!?]["')\]]?$/.test(word);
}

/** Split a run of words into paragraphs at sentence boundaries */
function toParagraphs(words: TimedWord[]): { start: number; text: string }[] {
  const paragraphs: { start: number; text: string }[] = [];
  let current: TimedWord[] = [];

  const flush = () => {
    if (current.length === 0) return;
    paragraphs.push({
      start: current[0].start / 1000,
      text: current.map((w) => w.text).join(' ').trim(),
    });
    current = [];
  };

  for (const word of words) {
    current.push(word);
    const atSoftLimit = current.length >= PARAGRAPH_SOFT_LIMIT && endsSentence(word.text);
    if (atSoftLimit || current.length >= PARAGRAPH_HARD_LIMIT) flush();
  }
  flush();

  return paragraphs.filter((p) => p.text.length > 0);
}

/** Normalize labels like "A" to "Speaker A" */
function speakerLabel(speaker: string): string {
  const clean = speaker.replace(/[^A-Za-z0-9]/g, '').slice(0, 8) || '?';
  return `Speaker ${clean}`;
}

/**
 * Build the stored transcript from AssemblyAI output.
 * Prefers speaker utterances, then word timings, then plain text.
 */
export function formatTranscript(input: {
  text: string;
  words?: TimedWord[] | null;
  utterances?: TimedUtterance[] | null;
}): string {
  const lines: string[] = [];

  if (input.utterances && input.utterances.length > 0) {
    for (const utterance of input.utterances) {
      const words =
        utterance.words && utterance.words.length > 0
          ? utterance.words
          : [{ text: utterance.text, start: utterance.start, end: utterance.start }];
      toParagraphs(words).forEach((paragraph, index) => {
        const label = index === 0 ? `${speakerLabel(utterance.speaker)}: ` : '';
        lines.push(`[${formatTimestamp(paragraph.start)}] ${label}${paragraph.text}`);
      });
    }
  } else if (input.words && input.words.length > 0) {
    for (const paragraph of toParagraphs(input.words)) {
      lines.push(`[${formatTimestamp(paragraph.start)}] ${paragraph.text}`);
    }
  }

  // Never store a line break inside a paragraph: one line = one paragraph
  return lines.length > 0 ? lines.join('\n') : input.text.replace(/\s*\n+\s*/g, ' ').trim();
}

// ============================================
// PARSING (server and client)
// ============================================

/**
 * Parse a stored transcript into segments.
 * Returns an empty array for legacy transcripts without timestamps.
 */
export function parseTranscript(transcript: string | null | undefined): TranscriptSegment[] {
  if (!transcript) return [];

  const lines = transcript.split('\n').map((line) => line.trim()).filter(Boolean);
  const segments: TranscriptSegment[] = [];
  let speaker: string | null = null;

  for (const line of lines) {
    const match = line.match(LINE_PATTERN);
    if (!match) {
      // Not our format: treat the whole transcript as legacy text
      return [];
    }
    if (match[2]) speaker = match[2];
    segments.push({
      start: parseTimestamp(match[1]),
      speaker,
      text: match[3].trim(),
    });
  }

  return segments;
}

/** Plain text for summaries and topic extraction (no timestamps) */
export function transcriptToPlainText(transcript: string): string {
  const segments = parseTranscript(transcript);
  if (segments.length === 0) return transcript;
  return segments.map((segment) => segment.text).join(' ');
}
