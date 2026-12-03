/**
 * Episode Page Client Component
 * - Audio player (private file via signed URL)
 * - Overview, Transcript and Chat (tabs on mobile, chat sidebar on desktop)
 * - Live processing status while transcription/indexing runs server-side
 */

'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowLeft,
  Clock,
  Calendar,
  Database,
  Trash2,
  RefreshCw,
  Loader2,
  AlertCircle,
  MessageSquare,
  FileText,
  LayoutList,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { ChatContainer } from '@/components/chat';
import { AudioPlayer, type AudioPlayerHandle } from '@/components/podcast/audio-player';
import { PlaybackProvider } from '@/components/podcast/playback-context';
import { ProcessingStatus } from '@/components/podcast/processing-status';
import { TranscriptViewer } from '@/components/podcast/transcript-viewer';
import { showSuccess, showError, showInfo } from '@/lib/toast';
import { cn, formatRelativeTime } from '@/lib/utils';
import type { Podcast, PodcastStatus } from '@/types';

// ============================================================================
// Types & helpers
// ============================================================================

interface EpisodePageClientProps {
  podcast: Podcast;
  chunkCount: number;
  initialTime: number | null;
}

type TabType = 'overview' | 'transcript' | 'chat';

/** How often to check progress while a podcast is processing */
const POLL_INTERVAL_MS = 4000;

const IN_FLIGHT: PodcastStatus[] = ['uploading', 'transcribing', 'processing'];

function formatDurationLong(seconds: number | null): string {
  if (!seconds) return 'Unknown duration';
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  if (hours > 0) return `${hours}h ${minutes}m ${secs}s`;
  if (minutes > 0) return `${minutes}m ${secs}s`;
  return `${secs}s`;
}

function getStatusConfig(status: PodcastStatus): {
  label: string;
  variant: 'default' | 'secondary' | 'destructive' | 'outline' | 'success' | 'warning' | 'info';
} {
  switch (status) {
    case 'uploading':
      return { label: 'Uploading', variant: 'warning' };
    case 'transcribing':
      return { label: 'Transcribing', variant: 'info' };
    case 'processing':
      return { label: 'Processing', variant: 'info' };
    case 'ready':
      return { label: 'Ready', variant: 'success' };
    case 'error':
      return { label: 'Error', variant: 'destructive' };
    default:
      return { label: status, variant: 'secondary' };
  }
}

async function postJson(url: string, podcastId: string) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ podcastId }),
  });
  const data = await response.json().catch(() => ({}));
  return { ok: response.ok, data };
}

// ============================================================================
// Component
// ============================================================================

export function EpisodePageClient({
  podcast: initialPodcast,
  chunkCount: initialChunkCount,
  initialTime,
}: EpisodePageClientProps) {
  const router = useRouter();
  const playerRef = useRef<AudioPlayerHandle>(null);
  const playerContainerRef = useRef<HTMLDivElement>(null);

  const [podcast, setPodcast] = useState<Podcast>(initialPodcast);
  const [chunkCount, setChunkCount] = useState(initialChunkCount);
  const [activeTab, setActiveTab] = useState<TabType>('overview');
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isReprocessing, setIsReprocessing] = useState(false);

  const isReady = podcast.status === 'ready';
  const isProcessing = IN_FLIGHT.includes(podcast.status);
  const isError = podcast.status === 'error';
  const statusConfig = getStatusConfig(podcast.status);

  // --------------------------------------------------------------------------
  // Live status (also advances the pipeline server-side)
  // --------------------------------------------------------------------------

  const refreshStatus = useCallback(async () => {
    try {
      const response = await fetch(`/api/podcasts/${podcast.id}/status`, { cache: 'no-store' });
      if (!response.ok) return;
      const result = await response.json();
      if (result.data) {
        setPodcast(result.data);
        setChunkCount(result.data.chunks_count ?? 0);
      }
    } catch {
      // Transient network error: the next poll will retry
    }
  }, [podcast.id]);

  useEffect(() => {
    if (!isProcessing) return;
    const interval = setInterval(refreshStatus, POLL_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [isProcessing, refreshStatus]);

  const previousStatus = useRef(podcast.status);
  useEffect(() => {
    if (previousStatus.current !== 'ready' && podcast.status === 'ready') {
      showSuccess('Ready!', 'Your podcast has been transcribed and indexed.');
    }
    previousStatus.current = podcast.status;
  }, [podcast.status]);

  // --------------------------------------------------------------------------
  // Audio
  // --------------------------------------------------------------------------

  const seekAudio = useCallback((seconds: number) => {
    playerRef.current?.seek(seconds);
    playerContainerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, []);

  // --------------------------------------------------------------------------
  // Actions
  // --------------------------------------------------------------------------

  const handleDelete = async () => {
    setIsDeleting(true);
    try {
      const response = await fetch(`/api/podcasts/${podcast.id}`, { method: 'DELETE' });
      if (!response.ok) throw new Error('Failed to delete');
      showSuccess('Podcast deleted', 'The podcast and its audio have been removed.');
      router.push('/library');
      router.refresh();
    } catch {
      showError('Failed to delete podcast', 'Please try again.');
    } finally {
      setIsDeleting(false);
      setShowDeleteDialog(false);
    }
  };

  /**
   * Retry a failed or stuck podcast.
   * - Already transcribed: only rebuild the index (no transcription cost)
   * - Otherwise: start transcription again; progress shows via polling
   */
  const handleReprocess = async () => {
    setIsReprocessing(true);
    try {
      if (!podcast.transcript) {
        const transcribe = await postJson('/api/transcribe', podcast.id);
        if (transcribe.ok) {
          showInfo('Processing restarted', 'This can take a few minutes. You can leave this page.');
          return;
        }
        if (transcribe.data.code !== 'ALREADY_TRANSCRIBED') {
          throw new Error(transcribe.data.error || 'Failed to restart processing');
        }
      }

      setPodcast((p) => ({ ...p, status: 'processing', updated_at: new Date().toISOString() }));
      const reindex = await postJson('/api/reindex', podcast.id);
      if (!reindex.ok) throw new Error(reindex.data.error || 'Indexing failed');
      showSuccess('Processing complete', 'Your podcast is ready.');
    } catch (error) {
      showError('Failed to reprocess', error instanceof Error ? error.message : 'Please try again.');
    } finally {
      await refreshStatus();
      setIsReprocessing(false);
    }
  };

  // --------------------------------------------------------------------------
  // Render
  // --------------------------------------------------------------------------

  const tabs: { id: TabType; label: string; icon: React.ElementType; readyOnly?: boolean }[] = [
    { id: 'overview', label: 'Overview', icon: LayoutList },
    { id: 'transcript', label: 'Transcript', icon: FileText, readyOnly: true },
    { id: 'chat', label: 'Chat', icon: MessageSquare, readyOnly: true },
  ];
  const visibleTabs = tabs.filter((tab) => !tab.readyOnly || isReady);
  const hasAudio = Boolean(podcast.audio_path || podcast.audio_url);

  return (
    <PlaybackProvider podcastId={podcast.id} onSeek={seekAudio}>
      <div className="min-h-screen">
        <Link
          href="/library"
          className="inline-flex items-center gap-2 text-muted-foreground hover:text-foreground mb-4 sm:mb-6 transition-colors py-2 -my-2 min-h-[44px]"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Library
        </Link>

        {/* Header */}
        <div className="mb-4 sm:mb-6">
          <div className="flex flex-wrap items-start gap-2 sm:gap-3 mb-2 sm:mb-3">
            <h1 className="text-xl sm:text-2xl md:text-3xl font-bold flex-1 leading-tight break-words">
              {podcast.title}
            </h1>
            <Badge variant={statusConfig.variant}>{statusConfig.label}</Badge>
          </div>

          <div className="flex flex-wrap items-center gap-3 sm:gap-4 text-xs sm:text-sm text-muted-foreground">
            {podcast.duration ? (
              <div className="flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                <span>{formatDurationLong(podcast.duration)}</span>
              </div>
            ) : null}
            <div className="flex items-center gap-1.5">
              <Calendar className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
              <span>Uploaded {formatRelativeTime(podcast.created_at)}</span>
            </div>
            {chunkCount > 0 && (
              <div className="flex items-center gap-1.5">
                <Database className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                <span>{chunkCount} chunks indexed</span>
              </div>
            )}
          </div>

          {podcast.topics && podcast.topics.length > 0 && (
            <div className="flex flex-wrap gap-2 mt-4">
              {podcast.topics.map((topic, index) => (
                <Badge key={index} variant="secondary">
                  {topic}
                </Badge>
              ))}
            </div>
          )}
        </div>

        {/* Audio */}
        {hasAudio && (
          <div ref={playerContainerRef} className="mb-6 scroll-mt-4">
            <AudioPlayer ref={playerRef} podcastId={podcast.id} initialTime={initialTime} />
          </div>
        )}

        {/* Processing State */}
        {isProcessing && (
          <Card className="mb-6">
            <CardContent className="pt-6">
              <ProcessingStatus
                status={podcast.status}
                errorMessage={podcast.error_message ?? undefined}
                onRetry={handleReprocess}
                podcastId={podcast.id}
                updatedAt={podcast.updated_at}
                hasJob={Boolean(podcast.transcription_job_id)}
              />
            </CardContent>
          </Card>
        )}

        {/* Error State */}
        {isError && (
          <Card className="mb-6 border-destructive">
            <CardContent className="pt-6">
              <div className="flex items-start gap-4">
                <div className="p-2 rounded-full bg-destructive/10">
                  <AlertCircle className="w-6 h-6 text-destructive" />
                </div>
                <div className="flex-1">
                  <h3 className="font-semibold text-destructive mb-1">Processing Failed</h3>
                  <p className="text-sm text-muted-foreground mb-4">
                    {podcast.error_message || 'An error occurred while processing this podcast.'}
                  </p>
                  <Button onClick={handleReprocess} disabled={isReprocessing} variant="outline">
                    {isReprocessing ? (
                      <>
                        <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                        Retrying...
                      </>
                    ) : (
                      <>
                        <RefreshCw className="w-4 h-4 mr-2" />
                        Try Again
                      </>
                    )}
                  </Button>
                </div>
              </div>
            </CardContent>
          </Card>
        )}

        <div className="flex flex-col lg:flex-row gap-6">
          <div className="flex-1 lg:w-[65%] min-w-0">
            {/* Mobile Tabs */}
            <div className="flex gap-1 mb-4 lg:hidden overflow-x-auto pb-2 -mx-1 px-1" role="tablist">
              {visibleTabs.map((tab) => (
                <button
                  key={tab.id}
                  role="tab"
                  aria-selected={activeTab === tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  className={cn(
                    'flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-medium whitespace-nowrap transition-colors min-h-[44px]',
                    activeTab === tab.id ? 'bg-primary text-primary-foreground' : 'bg-muted hover:bg-muted/80'
                  )}
                >
                  <tab.icon className="w-4 h-4" />
                  {tab.label}
                </button>
              ))}
            </div>

            {/* Desktop Tabs */}
            <div className="hidden lg:flex gap-1 mb-4 border-b" role="tablist">
              {visibleTabs
                .filter((tab) => tab.id !== 'chat')
                .map((tab) => (
                  <button
                    key={tab.id}
                    role="tab"
                    aria-selected={activeTab === tab.id}
                    onClick={() => setActiveTab(tab.id)}
                    className={cn(
                      'flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 -mb-px transition-colors min-h-[44px]',
                      activeTab === tab.id
                        ? 'border-primary text-primary'
                        : 'border-transparent text-muted-foreground hover:text-foreground'
                    )}
                  >
                    <tab.icon className="w-4 h-4" />
                    {tab.label}
                  </button>
                ))}
            </div>

            {activeTab === 'overview' && (
              <OverviewTab podcast={podcast} onDelete={() => setShowDeleteDialog(true)} />
            )}

            {activeTab === 'transcript' && isReady && (
              <TranscriptViewer transcript={podcast.transcript} onSeek={hasAudio ? seekAudio : undefined} />
            )}

            {activeTab === 'chat' && isReady && (
              <div className="lg:hidden h-[60vh] sm:h-[500px] border rounded-xl overflow-hidden">
                <ChatContainer podcastId={podcast.id} />
              </div>
            )}
          </div>

          {/* Desktop chat sidebar */}
          {isReady && (
            <div className="hidden lg:block lg:w-[35%]">
              <Card className="sticky top-4 h-[calc(100vh-200px)] overflow-hidden">
                <CardHeader className="pb-2">
                  <CardTitle className="text-lg flex items-center gap-2">
                    <MessageSquare className="w-5 h-5" />
                    Chat with this episode
                  </CardTitle>
                </CardHeader>
                <CardContent className="p-0 h-[calc(100%-60px)]">
                  <ChatContainer podcastId={podcast.id} />
                </CardContent>
              </Card>
            </div>
          )}
        </div>

        <AlertDialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete Podcast</AlertDialogTitle>
              <AlertDialogDescription>
                Are you sure you want to delete &ldquo;{podcast.title}&rdquo;? This removes the audio,
                transcript and chat history, and cannot be undone.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={isDeleting}>Cancel</AlertDialogCancel>
              <AlertDialogAction
                onClick={handleDelete}
                disabled={isDeleting}
                className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              >
                {isDeleting ? (
                  <>
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                    Deleting...
                  </>
                ) : (
                  'Delete'
                )}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </PlaybackProvider>
  );
}

// ============================================================================
// Overview
// ============================================================================

function OverviewTab({ podcast, onDelete }: { podcast: Podcast; onDelete: () => void }) {
  const isReady = podcast.status === 'ready';

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Summary</CardTitle>
        </CardHeader>
        <CardContent>
          {podcast.summary ? (
            <p className="text-muted-foreground leading-relaxed whitespace-pre-wrap">{podcast.summary}</p>
          ) : (
            <p className="text-muted-foreground italic">
              {isReady
                ? 'No summary available for this podcast.'
                : 'Summary will appear when processing completes...'}
            </p>
          )}
        </CardContent>
      </Card>

      {podcast.description && (
        <Card>
          <CardHeader>
            <CardTitle>Description</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-muted-foreground leading-relaxed whitespace-pre-wrap">{podcast.description}</p>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Actions</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-3">
          <Button onClick={onDelete} variant="destructive">
            <Trash2 className="w-4 h-4 mr-2" />
            Delete Podcast
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
