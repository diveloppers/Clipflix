// Single source of truth for every project, job and clip status written to
// Supabase. Code and tests import these instead of writing raw strings.
// pipeline/statuses.py mirrors this file (a test keeps them in sync).

export const PROJECT_STATUSES = [
  'queued',
  'fetching',
  'fetched',
  'downloading',
  'transcribing',
  'analyzing',
  'rendering',
  'scripting',
  'imaging',
  'voicing',
  'storyboard_ready',
  'voiced',
  'done',
  'failed',
];

export const JOB_STATUSES = ['queued', 'running', 'done', 'failed'];

export const CLIP_STATUSES = ['pending', 'queued', 'rendering', 'ready', 'failed', 'upload_failed'];

// Non-terminal project statuses (a running job is expected to move them on).
export const PROJECT_ACTIVE_STATUSES = [
  'queued',
  'fetching',
  'downloading',
  'transcribing',
  'analyzing',
  'rendering',
  'scripting',
  'imaging',
  'voicing',
];

export const PROJECT_TERMINAL_STATUSES = ['done', 'failed', 'fetched', 'storyboard_ready', 'voiced'];

export const SOURCE_TYPES = ['youtube', 'upload', 'url', 'idea'];

export const PROJECT = Object.freeze({
  QUEUED: 'queued',
  FETCHING: 'fetching',
  FETCHED: 'fetched',
  DOWNLOADING: 'downloading',
  TRANSCRIBING: 'transcribing',
  ANALYZING: 'analyzing',
  RENDERING: 'rendering',
  SCRIPTING: 'scripting',
  IMAGING: 'imaging',
  VOICING: 'voicing',
  STORYBOARD_READY: 'storyboard_ready',
  VOICED: 'voiced',
  DONE: 'done',
  FAILED: 'failed',
});

export const JOB = Object.freeze({
  QUEUED: 'queued',
  RUNNING: 'running',
  DONE: 'done',
  FAILED: 'failed',
});

export const CLIP = Object.freeze({
  PENDING: 'pending',
  QUEUED: 'queued',
  RENDERING: 'rendering',
  READY: 'ready',
  FAILED: 'failed',
  UPLOAD_FAILED: 'upload_failed',
});

export function isProjectStatus(value) {
  return PROJECT_STATUSES.includes(String(value || ''));
}

export function isJobStatus(value) {
  return JOB_STATUSES.includes(String(value || ''));
}

export function isClipStatus(value) {
  return CLIP_STATUSES.includes(String(value || ''));
}

// Throws before an unknown status can be written to the database.
export function assertProjectStatus(value) {
  if (!isProjectStatus(value)) throw new Error('Unknown project status: ' + String(value));
  return value;
}

export function assertJobStatus(value) {
  if (!isJobStatus(value)) throw new Error('Unknown job status: ' + String(value));
  return value;
}

export function assertClipStatus(value) {
  if (!isClipStatus(value)) throw new Error('Unknown clip status: ' + String(value));
  return value;
}
