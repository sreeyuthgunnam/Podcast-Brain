'use client';

/**
 * Audio player for a podcast's private audio file.
 *
 * Fetches a short-lived signed URL from the API and refreshes it once if it
 * expires mid-session. Parent components control it through the ref
 * (seek), e.g. when a transcript timestamp is clicked.
 */

import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { AlertCircle, Loader2 } from 'lucide-react';

export interface AudioPlayerHandle {
  /** Jump to `seconds` and start playing */
  seek: (seconds: number) => void;
}

interface AudioPlayerProps {
  podcastId: string;
  /** Start position, e.g. from a ?t= link */
  initialTime?: number | null;
}

type LoadState = 'loading' | 'ready' | 'error';

export const AudioPlayer = forwardRef<AudioPlayerHandle, AudioPlayerProps>(function AudioPlayer(
  { podcastId, initialTime },
  ref
) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [state, setState] = useState<LoadState>('loading');
  const refreshedRef = useRef(false);
  const pendingSeekRef = useRef<number | null>(initialTime ?? null);

  const loadUrl = useCallback(async () => {
    try {
      const response = await fetch(`/api/podcasts/${podcastId}/audio`, { cache: 'no-store' });
      if (!response.ok) throw new Error('unavailable');
      const data = (await response.json()) as { url: string };
      setSrc(data.url);
      setState('ready');
    } catch {
      setState('error');
    }
  }, [podcastId]);

  useEffect(() => {
    refreshedRef.current = false;
    setState('loading');
    loadUrl();
  }, [loadUrl]);

  const applyPendingSeek = () => {
    const audio = audioRef.current;
    if (audio && pendingSeekRef.current !== null) {
      audio.currentTime = pendingSeekRef.current;
      pendingSeekRef.current = null;
    }
  };

  useImperativeHandle(ref, () => ({
    seek(seconds: number) {
      const audio = audioRef.current;
      if (!audio || audio.readyState < 1) {
        pendingSeekRef.current = seconds;
        return;
      }
      audio.currentTime = seconds;
      audio.play().catch(() => {
        // Autoplay can be blocked; the position is still set
      });
    },
  }));

  const handleError = () => {
    // Signed URLs expire after an hour: fetch a fresh one once
    if (!refreshedRef.current) {
      refreshedRef.current = true;
      pendingSeekRef.current = audioRef.current?.currentTime || pendingSeekRef.current;
      loadUrl();
      return;
    }
    setState('error');
  };

  if (state === 'error') {
    return (
      <div className="flex items-center gap-2 h-12 px-3 rounded-lg bg-muted text-sm text-muted-foreground">
        <AlertCircle className="w-4 h-4 shrink-0" />
        Audio is not available for this podcast.
      </div>
    );
  }

  if (state === 'loading' || !src) {
    return (
      <div className="flex items-center gap-2 h-12 px-3 rounded-lg bg-muted text-sm text-muted-foreground">
        <Loader2 className="w-4 h-4 animate-spin" />
        Loading audio...
      </div>
    );
  }

  return (
    <audio
      ref={audioRef}
      src={src}
      controls
      preload="metadata"
      className="w-full h-12"
      onLoadedMetadata={applyPendingSeek}
      onError={handleError}
    >
      Your browser does not support audio playback.
    </audio>
  );
});
