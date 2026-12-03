/**
 * TypeScript Type Definitions for Podcast Brain
 * 
 * This file contains all TypeScript types used throughout the application.
 * Types are organized into sections:
 * - Core Database Models (matching Supabase schema)
 * - Chat Types
 * - Supabase Database Type
 */

// ============================================
// CORE DATABASE MODELS
// These types match the Supabase database schema
// ============================================

/**
 * User Profile
 * Extends Supabase auth.users with additional profile data
 * Stored in: public.profiles table
 */
export interface User {
  /** UUID from Supabase Auth */
  id: string;
  /** User's email address */
  email: string;
  /** User's display name (optional) */
  full_name: string | null;
  /** URL to user's avatar image (optional) */
  avatar_url: string | null;
  /** ISO timestamp of account creation */
  created_at: string;
}

/**
 * Podcast Status
 * Represents the current processing state of a podcast
 */
export type PodcastStatus = 
  | 'uploading'     // File is being uploaded to storage
  | 'transcribing'  // Audio is being transcribed by AssemblyAI
  | 'processing'    // Generating embeddings and summary
  | 'ready'         // Fully processed and ready for chat
  | 'error';        // Something went wrong

/**
 * Podcast
 * Main podcast/episode entity
 * Stored in: public.podcasts table
 */
export interface Podcast {
  /** UUID primary key */
  id: string;
  /** Foreign key to users.id */
  user_id: string;
  /** Podcast episode title */
  title: string;
  /** Episode description (optional) */
  description: string | null;
  /** Legacy public URL (podcasts uploaded before the bucket went private) */
  audio_url: string | null;
  /** Path in the private 'podcast-audio' bucket: {user_id}/{file} */
  audio_path: string | null;
  /** AssemblyAI job id while/after transcribing */
  transcription_job_id: string | null;
  /** Original source URL if imported from RSS/URL (optional) */
  source_url: string | null;
  /** Duration in seconds (optional, populated after upload) */
  duration: number | null;
  /** Full transcript text (optional, populated after transcription) */
  transcript: string | null;
  /** AI-generated summary (optional, populated after processing) */
  summary: string | null;
  /** AI-extracted topics/tags */
  topics: string[];
  /** Current processing status */
  status: PodcastStatus;
  /** Error message if status is 'error' */
  error_message: string | null;
  /** ISO timestamp of creation */
  created_at: string;
  /** ISO timestamp of last update */
  updated_at: string;
}

/**
 * Podcast as returned by list endpoints (no transcript or legacy URL fields)
 */
export type PodcastListItem = Omit<Podcast, 'transcript' | 'audio_url' | 'source_url'>;

/**
 * Podcast Chunk
 * A segment of transcript text with its embedding vector
 * Used for RAG (Retrieval Augmented Generation)
 * Stored in: public.podcast_chunks table (with pgvector)
 */
export interface PodcastChunk {
  /** UUID primary key */
  id: string;
  /** Foreign key to podcasts.id */
  podcast_id: string;
  /** The text content of this chunk */
  content: string;
  /** Start time in seconds (optional, for timestamp linking) */
  start_time: number | null;
  /** End time in seconds (optional) */
  end_time: number | null;
  /** Sequential index of this chunk within the podcast */
  chunk_index: number;
  /** OpenAI embedding vector (1536 dimensions for text-embedding-3-small) */
  embedding: number[] | null;
}

// ============================================
// CHAT TYPES
// Types for the RAG chat functionality
// ============================================

/**
 * Chat Message Role
 * Who sent the message
 */
export type ChatRole = 'user' | 'assistant';

/**
 * Chat Source
 * A reference to a podcast chunk used to generate a response
 * Provides citations for AI responses
 */
export interface ChatSource {
  /** The podcast this source came from */
  podcast_id: string;
  /** Title of the podcast (for display) */
  podcast_title: string;
  /** The actual text content from the chunk */
  chunk_content: string;
  /** Start time in seconds for linking to audio (optional) */
  start_time: number | null;
  /** Cosine similarity score (0-1, higher = more relevant) */
  similarity: number;
}

/**
 * Chat Message
 * A single message in a chat conversation
 * Stored in: public.chat_messages table
 */
export interface ChatMessage {
  /** UUID primary key */
  id: string;
  /** Foreign key to users.id */
  user_id: string;
  /** Foreign key to podcasts.id (null = chat across all podcasts) */
  podcast_id: string | null;
  /** Who sent this message */
  role: ChatRole;
  /** The message content */
  content: string;
  /** Source citations for assistant messages (null for user messages) */
  sources: ChatSource[] | null;
  /** ISO timestamp of when message was sent */
  created_at: string;
}

// ============================================
// SUPABASE DATABASE TYPE
// Type-safe database schema for Supabase client
// ============================================

/**
 * Database schema type for Supabase
 * Used with createClient<Database>() for type-safe queries
 */
export interface Database {
  public: {
    Tables: {
      profiles: {
        Row: User;
        Insert: Partial<User> & { id: string; email: string };
        Update: Partial<User>;
        Relationships: [];
      };
      podcasts: {
        Row: Podcast;
        Insert: Partial<Podcast> & { user_id: string; title: string };
        Update: Partial<Podcast>;
        Relationships: [
          {
            foreignKeyName: "podcasts_user_id_fkey";
            columns: ["user_id"];
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          }
        ];
      };
      podcast_chunks: {
        Row: PodcastChunk;
        Insert: Partial<PodcastChunk> & { podcast_id: string; content: string; chunk_index: number };
        Update: Partial<PodcastChunk>;
        Relationships: [
          {
            foreignKeyName: "podcast_chunks_podcast_id_fkey";
            columns: ["podcast_id"];
            referencedRelation: "podcasts";
            referencedColumns: ["id"];
          }
        ];
      };
      chat_messages: {
        Row: ChatMessage;
        Insert: Partial<ChatMessage> & { user_id: string; role: ChatRole; content: string };
        Update: Partial<ChatMessage>;
        Relationships: [
          {
            foreignKeyName: "chat_messages_user_id_fkey";
            columns: ["user_id"];
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          }
        ];
      };
    };
    Views: {
      [_ in never]: never;
    };
    Functions: {
      match_chunks: {
        Args: {
          query_embedding: string;
          match_threshold?: number;
          match_count?: number;
          filter_podcast_id?: string | null;
        };
        Returns: {
          chunk_id: string;
          podcast_id: string;
          podcast_title: string;
          content: string;
          start_time: number | null;
          end_time: number | null;
          similarity: number;
        }[];
      };
      consume_rate_limit: {
        Args: { p_action: 'transcribe' | 'index' | 'chat' };
        Returns: boolean;
      };
    };
    Enums: {
      podcast_status: PodcastStatus;
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
}
