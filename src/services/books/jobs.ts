import { fingerprint, publicPage } from './opds';
export type BookSelection =
  | { source: 'z-library'; id: string; hash: string }
  | { source: 'opds'; page: string; edition: string };
export type BookJob = BookSelection & { title: string; key: string };

// Construct the persisted payload field-by-field. Do not serialize the whole
// edition (which can contain artwork, signed URLs or transient request data).
export function bookJob(title: string, selection: BookSelection): BookJob {
  const ref: BookSelection =
    selection.source === 'z-library'
      ? { source: 'z-library', id: selection.id, hash: selection.hash }
      : {
          source: 'opds',
          page: publicPage(selection.page),
          edition: selection.edition,
        };
  return { ...ref, key: fingerprint(JSON.stringify(ref)), title };
}
