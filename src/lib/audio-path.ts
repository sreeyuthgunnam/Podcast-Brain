/**
 * Audio storage path helpers (shared by client and server, no Supabase imports)
 *
 * Audio lives in the PRIVATE 'podcast-audio' bucket at {user_id}/{file}.
 * The app never trusts a client-supplied URL for audio: it stores the storage
 * path and creates short-lived signed URLs on the server when needed.
 */

/** Storage bucket name */
export const AUDIO_BUCKET = 'podcast-audio';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/** Matches the public URLs stored for podcasts uploaded before the bucket went private */
const LEGACY_URL_PATTERN = new RegExp(
  `/storage/v1/object/(?:public|sign|authenticated)/${AUDIO_BUCKET}/([^?#]+)`
);

/**
 * True if `path` is a single file directly inside `userId`'s folder.
 * Rejects other users' folders, nested folders and traversal like "..".
 */
export function isOwnedAudioPath(path: unknown, userId: string): path is string {
  if (typeof path !== 'string' || path.length > 300) return false;
  const pattern = new RegExp(`^${UUID}/[A-Za-z0-9][A-Za-z0-9._-]*$`, 'i');
  if (!pattern.test(path)) return false;
  const [folder, file] = path.split('/');
  return folder.toLowerCase() === userId.toLowerCase() && !file.includes('..');
}

/**
 * Resolve the storage path for a podcast: `audio_path` when present,
 * otherwise derived from a legacy public URL.
 */
export function getAudioPath(podcast: {
  audio_path?: string | null;
  audio_url?: string | null;
}): string | null {
  if (podcast.audio_path) return podcast.audio_path;
  if (!podcast.audio_url) return null;
  const match = podcast.audio_url.match(LEGACY_URL_PATTERN);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}
