'use client';

/**
 * While any podcast is transcribing/processing, periodically ask the server
 * to advance them (POST /api/podcasts/sync) and report the fresh rows.
 * Without AssemblyAI webhooks this is what moves jobs forward while the
 * user has the dashboard or library open.
 */

import { useEffect, useRef } from 'react';
import type { PodcastListItem, PodcastStatus } from '@/types';

const IN_FLIGHT: PodcastStatus[] = ['uploading', 'transcribing', 'processing'];
const SYNC_INTERVAL_MS = 8000;

export function useInFlightSync(
  podcasts: Pick<PodcastListItem, 'id' | 'status'>[],
  onUpdate: (updated: PodcastListItem[]) => void
) {
  const hasInFlight = podcasts.some((podcast) => IN_FLIGHT.includes(podcast.status));
  const onUpdateRef = useRef(onUpdate);
  onUpdateRef.current = onUpdate;

  useEffect(() => {
    if (!hasInFlight) return;

    let cancelled = false;
    const sync = async () => {
      try {
        const response = await fetch('/api/podcasts/sync', { method: 'POST' });
        if (!response.ok || cancelled) return;
        const data = (await response.json()) as { podcasts: PodcastListItem[] };
        if (!cancelled && data.podcasts?.length) onUpdateRef.current(data.podcasts);
      } catch {
        // Try again on the next tick
      }
    };

    const interval = setInterval(sync, SYNC_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [hasInFlight]);
}
