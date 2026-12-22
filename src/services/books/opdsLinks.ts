import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import type { BookEdition } from './source';
import { bookFormat, type BookFormat } from './formats';

export const fingerprint = (value: string) =>
  bytesToHex(sha256(utf8ToBytes(value)));

// This reader is anonymous. Do not accept userinfo or persist signed links.
export function publicPage(input: string, base?: string) {
  const url = new URL(input, base);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    /[?&](?:[^=&#]*(?:token|signature|password|credential|secret|api[-_]?key)|auth|key|sig|expires)=/i.test(
      url.search,
    )
  ) {
    throw new Error('catalog');
  }
  url.hash = '';
  return url.href;
}
export type PageLoader = (
  url: string,
) => Promise<{ url: string; body: string }>;
export type CatalogEntry = BookEdition & {
  group?: string;
  next?: string;
  downloads: {
    id: string;
    label: string;
    format: BookFormat;
    url: string;
    bytes?: number;
  }[];
};

export function resolveLink(
  href: string | undefined,
  base: string,
  publicOnly = true,
) {
  if (!href) return;
  try {
    const url = new URL(href, base);
    if (url.protocol !== 'https:' || url.username || url.password) return;
    return publicOnly ? publicPage(url.href) : url.href;
  } catch {
    // Ignore malformed and non-public navigation links.
  }
}

export function addEdition(
  entry: CatalogEntry,
  base: string,
  href: string,
  mime: string,
  rel: string,
  title?: string,
  length?: number,
) {
  if (
    !/^https?:\/\/opds-spec\.org\/acquisition(?:\/open-access)?\/?$/.test(rel)
  ) {
    return;
  }
  const format = bookFormat(mime);
  const url = resolveLink(href, base, false);
  if (!format || !url) return;
  const label = title || format.toUpperCase();
  const location = new URL(url);
  // Preserve existing EPUB job IDs even if the feed also contains PDF links.
  const ordinal = entry.downloads.filter(d => d.format === format).length;
  const identity: (string | number)[] = [
    entry.id,
    location.origin,
    location.pathname,
    label,
    ordinal,
  ];
  if (format !== 'epub') identity.push(format);
  const id = fingerprint(JSON.stringify(identity));
  entry.downloads.push({
    id,
    label,
    url,
    format,
    bytes: length && length > 0 ? length : undefined,
  });
  entry.format ||= format;
}

export type CatalogPage = {
  title: string;
  address: string;
  base: string;
  entries: CatalogEntry[];
  next?: string;
  search?: string;
  descriptor?: string;
  json?: boolean;
};
