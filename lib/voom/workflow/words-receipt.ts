import 'server-only';
import { createHash } from 'node:crypto';

/**
 * The Plan words-review receipt (`mara_drafts.content_meta.planWordsReview`).
 * One definition shared by the words service (which writes and checks it) and
 * the workflow read (which reports whether a Plan item still needs its words
 * reviewed). Pure: no I/O.
 */
export const WORDS_REVIEW_KEY = 'planWordsReview';
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** SHA-256 of exactly the words an owner reviews: title, caption, picture idea, kind, description, script. */
export function wordsFingerprint(row: Record<string, unknown>): string {
  const meta = object(row.content_meta);
  return createHash('sha256').update(JSON.stringify([row.title,row.content,row.media_brief ?? '',row.kind,meta.description ?? '',meta.script ?? []])).digest('hex');
}

/** True only when a stored receipt matches the CURRENT saved words. */
export function wordsReviewed(row: Record<string, unknown>): boolean {
  const receipt = object(object(row.content_meta)[WORDS_REVIEW_KEY]);
  const version = row.content_version;
  return typeof receipt.version === 'number' && receipt.version > 0 && typeof version === 'number'
    && receipt.version <= version && receipt.fingerprint === wordsFingerprint(row);
}
