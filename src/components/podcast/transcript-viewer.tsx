'use client';

/**
 * Transcript viewer
 *
 * Renders the stored transcript one paragraph per line, with speaker labels
 * and clickable timestamps that jump the audio player. Includes search.
 * Legacy transcripts (no timestamps) are shown as plain paragraphs.
 */

import { useMemo, useState } from 'react';
import { Search, X } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { formatTimestamp, parseTranscript, type TranscriptSegment } from '@/lib/transcript';
import { cn } from '@/lib/utils';

interface TranscriptViewerProps {
  transcript: string | null;
  onSeek?: (seconds: number) => void;
}

/** Split a legacy single-blob transcript into readable paragraphs */
function legacyParagraphs(transcript: string): TranscriptSegment[] {
  const sentences = transcript.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) ?? [transcript];
  const paragraphs: TranscriptSegment[] = [];
  for (let i = 0; i < sentences.length; i += 5) {
    paragraphs.push({ start: null, speaker: null, text: sentences.slice(i, i + 5).join('').trim() });
  }
  return paragraphs.filter((p) => p.text);
}

function highlight(text: string, query: string): React.ReactNode {
  if (!query) return text;
  const lower = text.toLowerCase();
  const needle = query.toLowerCase();
  const parts: React.ReactNode[] = [];
  let index = 0;
  let match = lower.indexOf(needle);
  while (match !== -1) {
    if (match > index) parts.push(text.slice(index, match));
    parts.push(
      <mark key={match} className="bg-primary/20 text-foreground rounded px-0.5">
        {text.slice(match, match + needle.length)}
      </mark>
    );
    index = match + needle.length;
    match = lower.indexOf(needle, index);
  }
  parts.push(text.slice(index));
  return parts;
}

export function TranscriptViewer({ transcript, onSeek }: TranscriptViewerProps) {
  const [query, setQuery] = useState('');

  const segments = useMemo(() => {
    if (!transcript) return [];
    const parsed = parseTranscript(transcript);
    return parsed.length > 0 ? parsed : legacyParagraphs(transcript);
  }, [transcript]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return segments;
    return segments.filter(
      (segment) =>
        segment.text.toLowerCase().includes(needle) ||
        segment.speaker?.toLowerCase().includes(needle)
    );
  }, [segments, query]);

  if (!transcript) {
    return (
      <Card>
        <CardContent className="py-8 text-center">
          <p className="text-muted-foreground">No transcript available.</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardContent className="pt-6 space-y-4">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search transcript..."
            className="pl-9 pr-9"
            aria-label="Search transcript"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              aria-label="Clear search"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {query && (
          <p className="text-xs text-muted-foreground">
            {visible.length} matching paragraph{visible.length === 1 ? '' : 's'}
          </p>
        )}

        <div className="space-y-3 max-h-[60vh] overflow-y-auto pr-1 text-sm leading-relaxed">
          {visible.map((segment, index) => {
            const showSpeaker =
              segment.speaker && (index === 0 || visible[index - 1].speaker !== segment.speaker);
            return (
              <div key={`${segment.start ?? 'p'}-${index}`} className="flex gap-3">
                {segment.start !== null && (
                  <button
                    type="button"
                    onClick={() => onSeek?.(segment.start!)}
                    disabled={!onSeek}
                    className={cn(
                      'shrink-0 h-6 px-1.5 rounded text-xs font-mono',
                      'bg-primary/10 text-primary hover:bg-primary/20 transition-colors',
                      'disabled:opacity-60 disabled:cursor-default'
                    )}
                    title={onSeek ? 'Play from here' : undefined}
                  >
                    {formatTimestamp(segment.start)}
                  </button>
                )}
                <p className="text-muted-foreground">
                  {showSpeaker && (
                    <span className="font-medium text-foreground">{segment.speaker}: </span>
                  )}
                  {highlight(segment.text, query.trim())}
                </p>
              </div>
            );
          })}
          {visible.length === 0 && (
            <p className="text-muted-foreground text-center py-6">No matches.</p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
