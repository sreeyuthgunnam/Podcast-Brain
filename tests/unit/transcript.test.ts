import { describe, expect, it } from 'vitest';
import {
  formatTimestamp,
  formatTranscript,
  parseTimestamp,
  parseTranscript,
  transcriptToPlainText,
} from '@/lib/transcript';

const words = (text: string, startMs: number, stepMs = 400) =>
  text.split(' ').map((word, i) => ({ text: word, start: startMs + i * stepMs, end: startMs + i * stepMs + 300 }));

describe('timestamps', () => {
  it('formats and parses', () => {
    expect(formatTimestamp(75)).toBe('01:15');
    expect(formatTimestamp(3725)).toBe('1:02:05');
    expect(parseTimestamp('01:15')).toBe(75);
    expect(parseTimestamp('1:02:05')).toBe(3725);
    expect(parseTimestamp('nope')).toBeNull();
  });
});

describe('formatTranscript', () => {
  it('writes one timestamped line per paragraph with speakers', () => {
    const transcript = formatTranscript({
      text: 'ignored',
      utterances: [
        { speaker: 'A', start: 0, text: 'Hello there. Welcome.', words: words('Hello there. Welcome.', 0) },
        { speaker: 'B', start: 61_000, text: 'Thanks for having me.', words: words('Thanks for having me.', 61_000) },
      ],
    });

    expect(transcript.split('\n')).toEqual([
      '[00:00] Speaker A: Hello there. Welcome.',
      '[01:01] Speaker B: Thanks for having me.',
    ]);
  });

  it('splits long utterances into paragraphs at sentence ends', () => {
    const sentence = Array.from({ length: 9 }, (_, i) => `word${i}`).join(' ') + '.';
    const text = Array.from({ length: 12 }, () => sentence).join(' '); // 120 words
    const transcript = formatTranscript({
      text,
      utterances: [{ speaker: 'A', start: 0, text, words: words(text, 0) }],
    });
    const lines = transcript.split('\n');
    expect(lines.length).toBe(2);
    expect(lines[0]).toMatch(/^\[00:00\] Speaker A: /);
    expect(lines[1]).toMatch(/^\[\d{2}:\d{2}\] word0/); // continuation: no repeated label
  });

  it('falls back to plain text on one line', () => {
    expect(formatTranscript({ text: 'Line one.\nLine two.' })).toBe('Line one. Line two.');
  });
});

describe('parseTranscript', () => {
  it('round-trips and carries the speaker forward', () => {
    const segments = parseTranscript('[00:00] Speaker A: Hi.\n[00:30] Still me.\n[01:00] Speaker B: Hello.');
    expect(segments).toEqual([
      { start: 0, speaker: 'Speaker A', text: 'Hi.' },
      { start: 30, speaker: 'Speaker A', text: 'Still me.' },
      { start: 60, speaker: 'Speaker B', text: 'Hello.' },
    ]);
  });

  it('returns nothing for legacy transcripts', () => {
    expect(parseTranscript('Just a long blob of text without timestamps.')).toEqual([]);
  });

  it('extracts plain text for summaries', () => {
    expect(transcriptToPlainText('[00:00] Speaker A: Hi.\n[00:30] Bye.')).toBe('Hi. Bye.');
    expect(transcriptToPlainText('legacy text')).toBe('legacy text');
  });
});
