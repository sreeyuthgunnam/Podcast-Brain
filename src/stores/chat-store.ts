/**
 * Chat Store (Zustand)
 * - Messages for the current conversation (one per podcast, or "all podcasts")
 * - History is loaded from / saved to the server, so it survives reloads
 * - Guards against responses arriving after the user switched conversation
 */

import { create } from 'zustand';
import { type ChatMessage } from '@/types';
import { showError } from '@/lib/toast';

interface ChatState {
  messages: ChatMessage[];
  isLoading: boolean;
  isLoadingHistory: boolean;
  error: string | null;
  /** null = chat across all podcasts */
  currentPodcastId: string | null;

  setError: (error: string | null) => void;
  /** Switch conversation and load its history */
  openConversation: (podcastId: string | null) => Promise<void>;
  sendMessage: (content: string) => Promise<void>;
  clearHistory: () => Promise<void>;
}

function historyUrl(podcastId: string | null): string {
  return podcastId
    ? `/api/chat/history?podcastId=${encodeURIComponent(podcastId)}`
    : '/api/chat/history';
}

async function readError(response: Response, fallback: string): Promise<string> {
  try {
    const data = await response.json();
    return data.error || fallback;
  } catch {
    return fallback;
  }
}

export const useChatStore = create<ChatState>((set, get) => ({
  messages: [],
  isLoading: false,
  isLoadingHistory: false,
  error: null,
  currentPodcastId: null,

  setError: (error) => set({ error }),

  openConversation: async (podcastId) => {
    set({ currentPodcastId: podcastId, messages: [], error: null, isLoadingHistory: true });

    try {
      const response = await fetch(historyUrl(podcastId), { cache: 'no-store' });
      if (!response.ok) throw new Error(await readError(response, 'Failed to load chat history'));
      const data = (await response.json()) as { messages: ChatMessage[] };

      // Ignore if the user switched conversation meanwhile
      if (get().currentPodcastId !== podcastId) return;
      set({ messages: data.messages ?? [] });
    } catch (error) {
      if (get().currentPodcastId !== podcastId) return;
      set({ error: error instanceof Error ? error.message : 'Failed to load chat history' });
    } finally {
      if (get().currentPodcastId === podcastId) set({ isLoadingHistory: false });
    }
  },

  sendMessage: async (content) => {
    const text = content.trim();
    if (!text || get().isLoading) return;

    const podcastId = get().currentPodcastId;
    const optimistic: ChatMessage = {
      id: `temp-${Date.now()}`,
      user_id: '',
      podcast_id: podcastId,
      role: 'user',
      content: text,
      sources: null,
      created_at: new Date().toISOString(),
    };

    set((state) => ({ messages: [...state.messages, optimistic], isLoading: true, error: null }));

    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: text,
          // Omit for the "all podcasts" conversation
          ...(podcastId ? { podcastId } : {}),
        }),
      });

      if (!response.ok) {
        throw new Error(await readError(response, 'Failed to send message'));
      }

      const data = await response.json();
      if (get().currentPodcastId !== podcastId) return;

      const reply: ChatMessage = {
        id: data.id || `assistant-${Date.now()}`,
        user_id: '',
        podcast_id: podcastId,
        role: 'assistant',
        content: data.response || 'No response received',
        sources: data.sources || null,
        created_at: new Date().toISOString(),
      };

      set((state) => ({ messages: [...state.messages, reply] }));
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to send message';
      if (get().currentPodcastId === podcastId) {
        set((state) => ({
          error: message,
          messages: state.messages.filter((m) => m.id !== optimistic.id),
        }));
      }
      showError('Failed to send message', message);
    } finally {
      if (get().currentPodcastId === podcastId) set({ isLoading: false });
    }
  },

  clearHistory: async () => {
    const podcastId = get().currentPodcastId;
    const previous = get().messages;
    set({ messages: [], error: null });

    try {
      const response = await fetch(historyUrl(podcastId), { method: 'DELETE' });
      if (!response.ok) throw new Error(await readError(response, 'Failed to clear chat'));
    } catch (error) {
      if (get().currentPodcastId === podcastId) set({ messages: previous });
      showError('Failed to clear chat', error instanceof Error ? error.message : 'Please try again.');
    }
  },
}));
