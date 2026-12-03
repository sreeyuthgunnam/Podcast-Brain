'use client';

/**
 * Playback context
 *
 * Lets any timestamp (transcript paragraph, chat citation) jump the audio.
 * On an episode page, seeking within the same podcast moves the player;
 * anywhere else (or for another podcast) it opens that episode at the time.
 */

import { createContext, useCallback, useContext, useMemo } from 'react';
import { useRouter } from 'next/navigation';

interface PlaybackContextValue {
  /** Podcast whose player is on screen, if any */
  podcastId: string | null;
  seek: (podcastId: string, seconds: number) => void;
}

const PlaybackContext = createContext<PlaybackContextValue | null>(null);

export function PlaybackProvider({
  podcastId,
  onSeek,
  children,
}: {
  podcastId: string;
  onSeek: (seconds: number) => void;
  children: React.ReactNode;
}) {
  const router = useRouter();

  const seek = useCallback(
    (targetPodcastId: string, seconds: number) => {
      if (targetPodcastId === podcastId) {
        onSeek(seconds);
      } else {
        router.push(`/episode/${targetPodcastId}?t=${Math.floor(seconds)}`);
      }
    },
    [podcastId, onSeek, router]
  );

  const value = useMemo(() => ({ podcastId, seek }), [podcastId, seek]);
  return <PlaybackContext.Provider value={value}>{children}</PlaybackContext.Provider>;
}

export function usePlayback(): PlaybackContextValue {
  const context = useContext(PlaybackContext);
  const router = useRouter();

  const fallbackSeek = useCallback(
    (podcastId: string, seconds: number) => {
      router.push(`/episode/${podcastId}?t=${Math.floor(seconds)}`);
    },
    [router]
  );

  return context ?? { podcastId: null, seek: fallbackSeek };
}
