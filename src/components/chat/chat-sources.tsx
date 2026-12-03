'use client';

import { useState } from 'react';
import { ChevronDown, ChevronRight, BookOpen, Clock } from 'lucide-react';
import { type ChatSource } from '@/types';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import { usePlayback } from '@/components/podcast/playback-context';
import { cn, formatSecondsToTimestamp, truncateText } from '@/lib/utils';

interface ChatSourcesProps {
  sources: ChatSource[];
}

export function ChatSources({ sources }: ChatSourcesProps) {
  const [isOpen, setIsOpen] = useState(false);

  if (!sources || sources.length === 0) {
    return null;
  }

  return (
    <Collapsible open={isOpen} onOpenChange={setIsOpen} className="mt-3">
      <CollapsibleTrigger className="flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground transition-colors">
        {isOpen ? (
          <ChevronDown className="h-4 w-4" />
        ) : (
          <ChevronRight className="h-4 w-4" />
        )}
        <BookOpen className="h-4 w-4" />
        <span>{sources.length} source{sources.length > 1 ? 's' : ''}</span>
      </CollapsibleTrigger>

      <CollapsibleContent className="mt-2 space-y-2">
        {sources.map((source, index) => (
          <SourceCard key={index} source={source} />
        ))}
      </CollapsibleContent>
    </Collapsible>
  );
}

interface SourceCardProps {
  source: ChatSource;
}

function SourceCard({ source }: SourceCardProps) {
  const { seek } = usePlayback();
  const similarityPercent = Math.round((source.similarity ?? 0) * 100);
  const hasTimestamp = typeof source.start_time === 'number';

  return (
    <div className="rounded-lg border bg-muted/30 p-3 text-sm">
      {/* Header: Podcast title and match */}
      <div className="flex items-start justify-between gap-2 mb-2">
        <div className="font-medium text-foreground line-clamp-1">
          {source.podcast_title || 'Podcast'}
        </div>
        <SimilarityBadge percent={similarityPercent} />
      </div>

      {/* Timestamp: plays the audio from this point */}
      {hasTimestamp && source.podcast_id && (
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground mb-2">
          <Clock className="h-3 w-3" />
          <button
            type="button"
            className="hover:text-primary hover:underline transition-colors font-mono"
            onClick={() => seek(source.podcast_id, source.start_time as number)}
            title="Play from here"
          >
            {formatSecondsToTimestamp(source.start_time)}
          </button>
        </div>
      )}

      {/* Content snippet */}
      <p className="text-muted-foreground text-xs leading-relaxed whitespace-pre-line">
        {truncateText(source.chunk_content ?? '', 200)}
      </p>
    </div>
  );
}

interface SimilarityBadgeProps {
  percent: number;
}

function SimilarityBadge({ percent }: SimilarityBadgeProps) {
  const getColorClass = () => {
    if (percent >= 85) return 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400';
    if (percent >= 70) return 'bg-amber-500/15 text-amber-600 dark:text-amber-400';
    return 'bg-muted text-muted-foreground';
  };

  return (
    <span
      className={cn(
        'px-1.5 py-0.5 rounded text-xs font-medium shrink-0',
        getColorClass()
      )}
    >
      {percent}%
    </span>
  );
}
