/**
 * Phase A Google Drive integration helpers.
 *
 * Intentionally zero-API, zero-OAuth, zero-secret:
 * Heavy media (images, WAV/MP3 audio, MP4 video, reference sheets) and JSON
 * backups live in the user's Google Drive (15 TB). This module only validates
 * HTTPS Drive links, extracts file IDs, and formats consistent folder paths.
 */

export const DRIVE_ROOT_FOLDER = '/THE_IMPOSSIBLE_ARCHIVE' as const;

export const DRIVE_STANDARD_FOLDERS = [
  { key: 'backups', path: `${DRIVE_ROOT_FOLDER}/00_BACKUPS/`, purpose: 'Exported JSON snapshots & rollback archives' },
  { key: 'bible', path: `${DRIVE_ROOT_FOLDER}/01_UNIVERSE_BIBLE/`, purpose: 'Canon documents, timelines & symbols' },
  { key: 'episodes', path: `${DRIVE_ROOT_FOLDER}/02_EPISODES/`, purpose: 'Per-episode scripts, storyboards, visuals, audio, exports' },
  { key: 'characters', path: `${DRIVE_ROOT_FOLDER}/03_CHARACTERS/`, purpose: 'Reference sheets & visual consistency packs' },
  { key: 'assets', path: `${DRIVE_ROOT_FOLDER}/04_ASSETS/`, purpose: 'Shared textures, music beds, SFX & reusable media' },
] as const;

const ALLOWED_DRIVE_HOSTS = new Set([
  'drive.google.com',
  'docs.google.com',
]);

export interface ParsedDriveLink {
  valid: boolean;
  normalizedUrl: string;
  fileId: string | null;
  error?: string;
}

export function parseGoogleDriveLink(rawUrl: string): ParsedDriveLink {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: false, normalizedUrl: '', fileId: null, error: 'URL is empty.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, normalizedUrl: trimmed, fileId: null, error: 'Enter a valid URL starting with https://.' };
  }

  if (parsed.protocol !== 'https:') {
    return { valid: false, normalizedUrl: trimmed, fileId: null, error: 'Only HTTPS Google Drive links are allowed.' };
  }

  if (!ALLOWED_DRIVE_HOSTS.has(parsed.hostname)) {
    return {
      valid: false,
      normalizedUrl: trimmed,
      fileId: null,
      error: 'Link must point to drive.google.com or docs.google.com.',
    };
  }

  const fileMatch = parsed.pathname.match(/\/d\/([a-zA-Z0-9_-]+)/);
  const folderMatch = parsed.pathname.match(/\/folders\/([a-zA-Z0-9_-]+)/);
  const queryId = parsed.searchParams.get('id');

  const fileId = fileMatch?.[1] ?? folderMatch?.[1] ?? (queryId && /^[a-zA-Z0-9_-]+$/.test(queryId) ? queryId : null);

  return {
    valid: true,
    normalizedUrl: parsed.toString(),
    fileId,
  };
}
