'use client';

import { useEffect } from 'react';
import { AlertCircle, Loader2, RefreshCw, Trash2 } from 'lucide-react';
import { useChatStore } from '@/stores/chat-store';
import { ChatMessages } from './chat-messages';
import { ChatInput } from './chat-input';
import { cn } from '@/lib/utils';

interface ChatContainerProps {
  /** Omit to chat across all podcasts */
  podcastId?: string;
  className?: string;
}

export function ChatContainer({ podcastId, className }: ChatContainerProps) {
  const messages = useChatStore((state) => state.messages);
  const isLoading = useChatStore((state) => state.isLoading);
  const isLoadingHistory = useChatStore((state) => state.isLoadingHistory);
  const error = useChatStore((state) => state.error);
  const openConversation = useChatStore((state) => state.openConversation);
  const sendMessage = useChatStore((state) => state.sendMessage);
  const clearHistory = useChatStore((state) => state.clearHistory);
  const setError = useChatStore((state) => state.setError);

  // Load this conversation's saved history
  useEffect(() => {
    openConversation(podcastId ?? null);
  }, [podcastId, openConversation]);

  const handleRetry = () => {
    setError(null);
    openConversation(podcastId ?? null);
  };

  const handleClear = () => {
    if (window.confirm('Clear this conversation? This cannot be undone.')) {
      clearHistory();
    }
  };

  return (
    <div className={cn('flex flex-col h-full bg-background max-w-4xl mx-auto', className)}>
      {messages.length > 0 && (
        <div className="flex justify-end px-3 pt-2">
          <button
            type="button"
            onClick={handleClear}
            disabled={isLoading}
            className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50 min-h-[32px] px-2"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Clear chat
          </button>
        </div>
      )}

      {error && (
        <div className="flex items-center gap-3 px-4 py-3 bg-destructive/10 border-b border-destructive/20">
          <AlertCircle className="h-5 w-5 text-destructive shrink-0" />
          <p className="text-sm text-destructive flex-1">{error}</p>
          <button
            onClick={handleRetry}
            className="text-sm text-destructive hover:text-destructive/80 font-medium flex items-center gap-1 min-h-[44px] px-2"
          >
            <RefreshCw className="h-4 w-4" />
            Retry
          </button>
        </div>
      )}

      {isLoadingHistory ? (
        <div className="flex-1 flex items-center justify-center text-sm text-muted-foreground gap-2">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading conversation...
        </div>
      ) : (
        <ChatMessages messages={messages} isLoading={isLoading} className="flex-1" />
      )}

      <ChatInput
        onSend={sendMessage}
        isLoading={isLoading}
        placeholder={podcastId ? 'Ask about this podcast...' : 'Ask anything about your podcasts...'}
      />
    </div>
  );
}
