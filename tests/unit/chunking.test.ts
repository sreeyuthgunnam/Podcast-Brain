import { describe, expect, it } from 'vitest';
import { chunkTranscript, countWords } from '@/lib/chunking';

function paragraph(wordCount: number, tag: string) {
  return Array.from({ length: wordCount }, (_, i) => `${tag}${i}`).join(' ') + '.';
}

describe('chunkTranscript (timestamped)', () => {
  const lines = Array.from({ length: 12 }, (_, i) => {
    const time = `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 === 0 ? '00' : '30'}`;
    return `[${time}] Speaker ${i % 2 === 0 ? 'A' : 'B'}: ${paragraph(100, `p${i}w`)}`;
  });
  const chunks = chunkTranscript(lines.join('\n'));

  it('keeps start times and speakers', () => {
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks[0].startTime).toBe(0);
    expect(chunks[0].content.startsWith('Speaker A: p0w0')).toBe(true);
    chunks.forEach((chunk, i) => expect(chunk.chunkIndex).toBe(i));
  });

  it('uses the next paragraph start as end time', () => {
    for (let i = 0; i < chunks.length - 1; i++) {
      expect(chunks[i].endTime).not.toBeNull();
      expect(chunks[i].endTime!).toBeGreaterThan(chunks[i].startTime!);
    }
    expect(chunks[chunks.length - 1].endTime).toBeNull();
  });

  it('overlaps by one paragraph and covers everything', () => {
    const lastOfFirst = chunks[0].content.split('\n').pop()!;
    expect(chunks[1].content.split('\n')[0]).toBe(lastOfFirst);
    const all = chunks.map((c) => c.content).join('\n');
    expect(all).toContain('p11w99');
  });
});

describe('chunkTranscript (legacy plain text)', () => {
  it('chunks sentences without timestamps', () => {
    const text = Array.from({ length: 40 }, (_, i) => paragraph(25, `s${i}w`)).join(' ');
    const chunks = chunkTranscript(text);
    expect(chunks.length).toBeGreaterThan(1);
    chunks.forEach((chunk) => {
      expect(chunk.startTime).toBeNull();
      expect(countWords(chunk.content)).toBeLessThanOrEqual(500);
    });
    expect(chunks.map((c) => c.content).join(' ')).toContain('s39w24');
  });

  it('splits unpunctuated text into bounded chunks', () => {
    const text = Array.from({ length: 3000 }, (_, i) => `w${i}`).join(' ');
    const chunks = chunkTranscript(text);
    expect(chunks.length).toBeGreaterThanOrEqual(6);
    chunks.forEach((chunk) => expect(countWords(chunk.content)).toBeLessThanOrEqual(500));
  });

  it('returns nothing for empty input', () => {
    expect(chunkTranscript('')).toEqual([]);
    expect(chunkTranscript(null)).toEqual([]);
  });
});
