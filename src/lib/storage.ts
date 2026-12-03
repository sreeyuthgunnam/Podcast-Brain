/**
 * Supabase Storage Helper Functions
 * 
 * Utilities for managing podcast audio files in Supabase Storage:
 * - Upload/delete audio files
 * - Get audio duration
 * - Validate files
 * - Format utilities
 */

import { createClient } from '@/lib/supabase/client';
import { AUDIO_BUCKET } from '@/lib/audio-path';

// ============================================
// CONSTANTS
// ============================================

/**
 * Maximum file size. Defaults to 50 MB, the Supabase Free plan limit.
 * On the Pro plan, raise NEXT_PUBLIC_MAX_UPLOAD_MB and the bucket's
 * file_size_limit together.
 */
const MAX_UPLOAD_MB = Number(process.env.NEXT_PUBLIC_MAX_UPLOAD_MB) || 50;
const MAX_FILE_SIZE = MAX_UPLOAD_MB * 1024 * 1024;

/** Allowed audio MIME types */
const ALLOWED_MIME_TYPES = [
  'audio/mpeg',      // .mp3
  'audio/mp3',       // .mp3 (alternative)
  'audio/wav',       // .wav
  'audio/wave',      // .wav (alternative)
  'audio/x-wav',     // .wav (alternative)
  'audio/mp4',       // .m4a
  'audio/x-m4a',     // .m4a (alternative)
  'audio/ogg',       // .ogg
  'audio/webm',      // .webm
];

/** Allowed file extensions */
const ALLOWED_EXTENSIONS = ['.mp3', '.wav', '.m4a', '.ogg', '.webm'];

/** Storage bucket name (private bucket) */
const BUCKET_NAME = AUDIO_BUCKET;

/** Content type by extension, for browsers that report an empty/odd MIME type */
const MIME_BY_EXTENSION: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.webm': 'audio/webm',
};

// ============================================
// TYPES
// ============================================

export interface UploadResult {
  /** Storage path in the private bucket: {user_id}/{file} */
  path: string;
}

export interface ValidationResult {
  /** Whether the file is valid */
  valid: boolean;
  /** Error message if invalid */
  error?: string;
}

// ============================================
// UPLOAD FUNCTIONS
// ============================================

/**
 * Upload a podcast audio file to Supabase Storage
 * 
 * @param file - The audio file to upload
 * @param userId - The user's ID (for organizing files)
 * @returns Promise with the storage path (the bucket is private, so there is no public URL)
 * @throws Error if upload fails
 * 
 * @example
 * ```ts
 * const { path } = await uploadPodcastAudio(file, userId);
 * ```
 */
export async function uploadPodcastAudio(
  file: File,
  userId: string,
  options: { onProgress?: (percent: number) => void; signal?: AbortSignal } = {}
): Promise<UploadResult> {
  const supabase = createClient();
  const {
    data: { session },
  } = await supabase.auth.getSession();

  if (!session) {
    throw new Error('Your session has expired. Please sign in again.');
  }

  // Generate unique filename: {userId}/{timestamp}_{filename}
  const timestamp = Date.now();
  const sanitizedFilename = file.name
    .replace(/[^a-zA-Z0-9.-]/g, '_')
    .replace(/\.{2,}/g, '.')
    .slice(-120);
  const path = `${userId}/${timestamp}_${sanitizedFilename}`;

  const extension = '.' + (file.name.split('.').pop() || '').toLowerCase();
  const contentType = ALLOWED_MIME_TYPES.includes(file.type)
    ? file.type
    : MIME_BY_EXTENSION[extension] || 'audio/mpeg';

  // supabase-js cannot report progress or cancel an upload, so this talks to
  // the same Storage REST endpoint it uses, via XMLHttpRequest.
  const url = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/${BUCKET_NAME}/${path
    .split('/')
    .map(encodeURIComponent)
    .join('/')}`;

  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.setRequestHeader('Authorization', `Bearer ${session.access_token}`);
    xhr.setRequestHeader('apikey', process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!);
    xhr.setRequestHeader('Content-Type', contentType);
    xhr.setRequestHeader('Cache-Control', 'max-age=3600');
    xhr.setRequestHeader('x-upsert', 'false');

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        options.onProgress?.(Math.round((event.loaded / event.total) * 100));
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve();
        return;
      }
      reject(new Error(describeUploadError(xhr.status, xhr.responseText)));
    };
    xhr.onerror = () => reject(new Error('Network error while uploading. Please try again.'));
    xhr.onabort = () => reject(new DOMException('Upload cancelled', 'AbortError'));

    if (options.signal) {
      if (options.signal.aborted) {
        reject(new DOMException('Upload cancelled', 'AbortError'));
        return;
      }
      options.signal.addEventListener('abort', () => xhr.abort(), { once: true });
    }

    xhr.send(file);
  });

  return { path };
}

function describeUploadError(status: number, body: string): string {
  // Storage sometimes reports the real status inside the JSON body
  let parsed: { statusCode?: string; message?: string } = {};
  try {
    parsed = JSON.parse(body);
  } catch {
    // not JSON
  }
  const code = Number(parsed.statusCode) || status;
  const message = (parsed.message || '').toLowerCase();

  if (code === 413 || message.includes('maximum allowed size')) {
    return `This file is larger than the ${MAX_UPLOAD_MB} MB limit.`;
  }
  if (code === 415 || message.includes('mime type')) {
    return 'This audio format is not supported.';
  }
  if (code === 401 || message.includes('jwt')) {
    return 'Your session has expired. Please sign in again.';
  }
  if (code === 403 || message.includes('row-level security')) {
    return 'Upload not allowed. You may have reached the limit of 100 files; delete some old podcasts and try again.';
  }
  return 'Upload failed. Please try again.';
}

/**
 * Delete a podcast audio file from Supabase Storage
 * 
 * @param path - The storage path of the file to delete
 * @throws Error if deletion fails
 * 
 * @example
 * ```ts
 * await deletePodcastAudio('user123/1234567890_episode.mp3');
 * ```
 */
export async function deletePodcastAudio(path: string): Promise<void> {
  const supabase = createClient();

  const { error } = await supabase.storage
    .from(BUCKET_NAME)
    .remove([path]);

  if (error) {
    throw new Error(`Failed to delete file: ${error.message}`);
  }
}

// ============================================
// AUDIO ANALYSIS FUNCTIONS
// ============================================

/**
 * Get the duration of an audio file using Web Audio API
 * 
 * @param file - The audio file to analyze
 * @returns Promise with duration in seconds
 * @throws Error if duration cannot be determined
 * 
 * @example
 * ```ts
 * const duration = await getAudioDuration(file);
 * console.log(`Duration: ${duration} seconds`);
 * ```
 */
export async function getAudioDuration(file: File): Promise<number> {
  return new Promise((resolve, reject) => {
    // Create an audio element
    const audio = new Audio();
    const objectUrl = URL.createObjectURL(file);

    audio.addEventListener('loadedmetadata', () => {
      URL.revokeObjectURL(objectUrl);
      
      if (audio.duration === Infinity || isNaN(audio.duration)) {
        reject(new Error('Could not determine audio duration'));
        return;
      }
      
      resolve(Math.round(audio.duration));
    });

    audio.addEventListener('error', () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Failed to load audio file'));
    });

    audio.src = objectUrl;
  });
}

// ============================================
// VALIDATION FUNCTIONS
// ============================================

/**
 * Validate an audio file for upload
 * 
 * Checks:
 * - File type (mp3, wav, m4a, ogg, webm)
 * - File size (max 100MB)
 * 
 * @param file - The file to validate
 * @returns Validation result with valid flag and optional error
 * 
 * @example
 * ```ts
 * const result = validateAudioFile(file);
 * if (!result.valid) {
 *   console.error(result.error);
 * }
 * ```
 */
export function validateAudioFile(file: File): ValidationResult {
  // Check if file exists
  if (!file) {
    return { valid: false, error: 'No file provided' };
  }

  // Check file size
  if (file.size > MAX_FILE_SIZE) {
    return {
      valid: false,
      error: `File size exceeds maximum of ${formatFileSize(MAX_FILE_SIZE)}. Your file is ${formatFileSize(file.size)}.`,
    };
  }

  // Check MIME type
  const isValidMimeType = ALLOWED_MIME_TYPES.includes(file.type);
  
  // Also check extension as fallback (some browsers report incorrect MIME types)
  const extension = '.' + file.name.split('.').pop()?.toLowerCase();
  const isValidExtension = ALLOWED_EXTENSIONS.includes(extension);

  if (!isValidMimeType && !isValidExtension) {
    return {
      valid: false,
      error: `Invalid file type. Allowed formats: ${ALLOWED_EXTENSIONS.join(', ')}`,
    };
  }

  return { valid: true };
}

// ============================================
// FORMATTING FUNCTIONS
// ============================================

/**
 * Format bytes to human-readable string
 * 
 * @param bytes - Number of bytes
 * @returns Formatted string (e.g., "45.2 MB")
 * 
 * @example
 * ```ts
 * formatFileSize(47185920) // "45.0 MB"
 * formatFileSize(1024)     // "1.0 KB"
 * ```
 */
export function formatFileSize(bytes: number): string {
  if (bytes === 0) return '0 Bytes';

  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));

  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

/**
 * Format seconds to human-readable duration
 * 
 * @param seconds - Duration in seconds
 * @param format - 'long' for "1h 23m 45s" or 'short' for "1:23:45"
 * @returns Formatted duration string
 * 
 * @example
 * ```ts
 * formatDuration(5025)           // "1h 23m 45s"
 * formatDuration(5025, 'short')  // "1:23:45"
 * formatDuration(145)            // "2m 25s"
 * formatDuration(145, 'short')   // "2:25"
 * ```
 */
export function formatDuration(
  seconds: number,
  format: 'long' | 'short' = 'long'
): string {
  if (seconds < 0 || !isFinite(seconds)) return '0s';

  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);

  if (format === 'short') {
    if (hours > 0) {
      return `${hours}:${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
    }
    return `${minutes}:${secs.toString().padStart(2, '0')}`;
  }

  // Long format
  const parts: string[] = [];
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0) parts.push(`${minutes}m`);
  if (secs > 0 || parts.length === 0) parts.push(`${secs}s`);

  return parts.join(' ');
}

// ============================================
// UTILITY EXPORTS
// ============================================

export { MAX_FILE_SIZE, MAX_UPLOAD_MB, ALLOWED_EXTENSIONS, ALLOWED_MIME_TYPES, BUCKET_NAME };
