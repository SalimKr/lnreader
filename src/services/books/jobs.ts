import { fingerprint, publicPage } from './opds';
import type { ProviderId } from '../translate/types';
import type { BookFormat } from './formats';

export type BookTranslationTarget = { provider: ProviderId; language: string };
export type BookSelection = { format?: BookFormat; author?: string } & (
  | { source: 'z-library'; id: string; hash: string; checksum?: string }
  | { source: 'opds'; page: string; edition: string }
);
export type BookJob = BookSelection & {
  title: string;
  key: string;
  translation?: BookTranslationTarget;
};

// Construct the persisted payload field-by-field. Do not serialize the whole
// edition (which can contain artwork, signed URLs or transient request data).
export function bookJob(
  title: string,
  selection: BookSelection,
  target?: BookTranslationTarget,
): BookJob {
  const ref: BookSelection =
    selection.source === 'z-library'
      ? { source: 'z-library', id: selection.id, hash: selection.hash }
      : {
          source: 'opds',
          page: publicPage(selection.page),
          edition: selection.edition,
        };
  // A transfer's identity must remain stable for previously queued previews.
  if (selection.format && selection.format !== 'epub') {
    ref.format = selection.format;
  }
  const key = fingerprint(JSON.stringify(ref));
  if (
    selection.source === 'z-library' &&
    ref.source === 'z-library' &&
    selection.checksum &&
    /^[0-9a-f]{64}$/.test(selection.checksum)
  ) {
    ref.checksum = selection.checksum;
  }
  const job: BookJob = { ...ref, key, title };
  if (ref.format && selection.author) job.author = selection.author;
  if (target) {
    job.translation = { provider: target.provider, language: target.language };
  }
  return job;
}
