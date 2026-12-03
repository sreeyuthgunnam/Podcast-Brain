/**
 * Transcript chunking for embeddings
 *
 * - Timestamped transcripts (see lib/transcript.ts) are chunked by paragraph,
 *   so every chunk knows where it starts in the audio.
 * - Legacy plain-text transcripts are chunked by sentence (no timestamps).
 *
 * Chunks overlap slightly so an answer that spans a boundary is still found.
 */

import { parseTranscript, type TranscriptSegment } from '@/lib/transcript';

export interface Chunk {
  /** Text that gets embedded and shown as a citation */
  content: string;
  /** Start time in seconds (null when the transcript has no timestamps) */
  startTime: number | null;
  /** End time in seconds (start of the next paragraph), if known */
  endTime: number | null;
  /** Sequential index of this chunk */
  chunkIndex: number;
}

/** Aim for ~350 words (~450 tokens): small enough to be specific, big enough for context */
const TARGET_WORDS = 350;
/** Hard ceiling for a single chunk built from plain text */
const MAX_WORDS = 500;
/** Words of trailing context repeated at the start of the next plain-text chunk */
const OVERLAP_MAX_WORDS = 80;
/** Unpunctuated "sentences" longer than this are cut into pieces */
const SENTENCE_PIECE_WORDS = 100;

export function countWords(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

/** Collapse whitespace and strip control characters */
export function cleanText(text: string): string {
  if (!text) return '';
  return text
    .normalize('NFKC')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// ============================================
// TIMESTAMPED TRANSCRIPTS
// ============================================

function segmentLine(segment: TranscriptSegment): string {
  const text = cleanText(segment.text);
  return segment.speaker ? `${segment.speaker}: ${text}` : text;
}

function chunkSegments(segments: TranscriptSegment[]): Chunk[] {
  const chunks: Chunk[] = [];
  let current: TranscriptSegment[] = [];
  let words = 0;
  let hasNewContent = false;

  const emit = (nextStart: number | null) => {
    chunks.push({
      content: current.map(segmentLine).join('\n'),
      startTime: current[0].start,
      endTime: nextStart,
      chunkIndex: chunks.length,
    });
  };

  segments.forEach((segment, index) => {
    if (!segment.text.trim()) return;
    current.push(segment);
    words += countWords(segment.text);
    hasNewContent = true;

    if (words >= TARGET_WORDS) {
      emit(segments[index + 1]?.start ?? null);
      // Carry the last paragraph into the next chunk as overlap
      const last = current[current.length - 1];
      current = current.length > 1 ? [last] : [];
      words = current.length ? countWords(last.text) : 0;
      hasNewContent = false;
    }
  });

  if (hasNewContent && current.length > 0) {
    emit(null);
  }

  return chunks;
}

// ============================================
// LEGACY PLAIN TEXT
// ============================================

function splitSentences(text: string): string[] {
  const sentences = text.match(/[^.!?]+[.!?]+["')\]]*|[^.!?]+$/g) ?? [];
  const result: string[] = [];

  for (const raw of sentences) {
    const sentence = raw.trim();
    if (!sentence) continue;
    const words = sentence.split(/\s+/);
    // Unpunctuated transcripts can produce one huge "sentence": split it
    for (let i = 0; i < words.length; i += SENTENCE_PIECE_WORDS) {
      result.push(words.slice(i, i + SENTENCE_PIECE_WORDS).join(' '));
    }
  }

  return result;
}

/** Trailing sentences (at most OVERLAP_MAX_WORDS words) to repeat in the next chunk */
function overlapTail(sentences: string[]): string[] {
  const tail: string[] = [];
  let words = 0;
  for (let i = sentences.length - 1; i >= 0; i--) {
    const count = countWords(sentences[i]);
    if (words + count > OVERLAP_MAX_WORDS) break;
    tail.unshift(sentences[i]);
    words += count;
  }
  return tail;
}

function chunkPlainText(transcript: string): Chunk[] {
  const sentences = splitSentences(cleanText(transcript));
  const chunks: Chunk[] = [];
  let current: string[] = [];
  let words = 0;
  let hasNewContent = false;

  const emit = () => {
    chunks.push({
      content: current.join(' '),
      startTime: null,
      endTime: null,
      chunkIndex: chunks.length,
    });
  };

  for (const sentence of sentences) {
    const sentenceWords = countWords(sentence);
    if (words + sentenceWords > MAX_WORDS && hasNewContent) {
      emit();
      current = overlapTail(current);
      words = countWords(current.join(' '));
      hasNewContent = false;
    }

    current.push(sentence);
    words += sentenceWords;
    hasNewContent = true;

    if (words >= TARGET_WORDS) {
      emit();
      current = overlapTail(current);
      words = countWords(current.join(' '));
      hasNewContent = false;
    }
  }

  if (hasNewContent && current.length > 0) emit();

  return chunks;
}

// ============================================
// PUBLIC API
// ============================================

/**
 * Split a stored transcript into chunks for embedding.
 */
export function chunkTranscript(transcript: string | null | undefined): Chunk[] {
  if (!transcript || !transcript.trim()) return [];

  const segments = parseTranscript(transcript);
  return segments.length > 0 ? chunkSegments(segments) : chunkPlainText(transcript);
}
