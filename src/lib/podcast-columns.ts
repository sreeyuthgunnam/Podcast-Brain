/**
 * Columns returned by list endpoints. Excludes the transcript, which can be
 * megabytes long and is only needed on the episode page.
 */
export const PODCAST_LIST_COLUMNS =
  'id, user_id, title, description, duration, summary, topics, status, error_message, audio_path, transcription_job_id, created_at, updated_at';
