import { describe, expect, it } from 'vitest';
import { getAudioPath, isOwnedAudioPath } from '@/lib/audio-path';

const U = '11111111-1111-4111-8111-111111111111';
const V = '22222222-2222-4222-8222-222222222222';

describe('isOwnedAudioPath', () => {
  it('accepts a file directly in the user folder', () => {
    expect(isOwnedAudioPath(`${U}/1733200000000_episode-1.mp3`, U)).toBe(true);
  });

  it.each([
    [`${V}/1_a.mp3`, 'another user'],
    [`${U}/nested/1_a.mp3`, 'nested folder'],
    [`${U}/../${V}/a.mp3`, 'traversal'],
    [`${U}/1_a..mp3`, 'double dot'],
    ['https://evil.com/a.mp3', 'url'],
    [42, 'not a string'],
  ])('rejects %j (%s)', (value, _reason) => {
    expect(isOwnedAudioPath(value, U)).toBe(false);
  });
});

describe('getAudioPath', () => {
  it('prefers audio_path', () => {
    expect(getAudioPath({ audio_path: `${U}/2.mp3`, audio_url: 'x' })).toBe(`${U}/2.mp3`);
  });

  it('derives the path from a legacy public URL', () => {
    const url = `https://x.supabase.co/storage/v1/object/public/podcast-audio/${U}/1_a.mp3`;
    expect(getAudioPath({ audio_url: url })).toBe(`${U}/1_a.mp3`);
  });

  it('ignores external URLs', () => {
    expect(getAudioPath({ audio_url: 'https://evil.com/long.mp3' })).toBeNull();
  });
});
