import { load, type Cheerio, type Element } from 'cheerio';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { plainDescription } from '@services/epub/description';
import type { BookEdition } from './source';

export const gutenberg = 'https://www.gutenberg.org/ebooks/search.opds/';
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
  next?: string;
  downloads: { id: string; label: string; url: string; bytes?: number }[];
};
type Node = Cheerio<Element>;
function children(node: Node, name: string) {
  return node
    .children()
    .filter((_, child) => child.name.split(':').pop() === name);
}
function text(node: Node, name: string) {
  return children(node, name).first().text().trim();
}
function resolveLink(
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
const isAtom = (type: string) =>
  type.toLowerCase().includes('application/atom+xml');

export function parseCatalog(xml: string, address: string) {
  const $ = load(xml, { xmlMode: true });
  const feed = $.root().children().first();
  const kind = feed[0]?.name.split(':').pop();
  if (kind !== 'feed' && kind !== 'entry') throw new Error('catalog');
  const base = publicPage(feed.attr('xml:base') || address, address);
  let next: string | undefined,
    search: string | undefined,
    descriptor: string | undefined;
  if (kind === 'feed') {
    children(feed, 'link').each((_, el) => {
      const link = $(el),
        rel = link.attr('rel'),
        href = link.attr('href');
      if (rel === 'next') next = resolveLink(href, base);
      if (rel === 'search' && href) {
        if (href.includes('{searchTerms}')) {
          search = href;
        } else if (link.attr('type')?.includes('opensearchdescription')) {
          descriptor = resolveLink(href, base);
        }
      }
    });
  }
  const entries: CatalogEntry[] = [];
  const rows = kind === 'entry' ? feed : children(feed, 'entry');
  rows.each((_, element) => {
    const node = $(element);
    const entryBase =
      kind === 'entry' ? base : publicPage(node.attr('xml:base') || base, base);
    const title = text(node, 'title');
    if (!title) return;
    const id = text(node, 'id') || title;
    const entry: CatalogEntry = {
      id,
      title,
      format: '',
      downloads: [],
      language: text(node, 'language'),
      author: children(node, 'author')
        .toArray()
        .map(a => text($(a), 'name'))
        .filter(Boolean)
        .join(', '),
      description: plainDescription(
        text(node, 'summary') || text(node, 'content'),
      ),
    };
    children(node, 'link').each((_index, child) => {
      const link = $(child);
      const rel = link.attr('rel') ?? 'alternate';
      const mime = (link.attr('type') ?? '').toLowerCase();
      const href = link.attr('href');
      if (!href) return;
      if (
        /^https?:\/\/opds-spec\.org\/acquisition(?:\/open-access)?\/?$/.test(
          rel,
        ) &&
        mime.split(';')[0].trim() === 'application/epub+zip'
      ) {
        const url = resolveLink(href, entryBase, false);
        if (!url) return;
        const label = link.attr('title') || 'EPUB';
        const location = new URL(url);
        // Store only a digest of the edition and its public path in the job.
        const key = fingerprint(
          JSON.stringify([
            id,
            location.origin,
            location.pathname,
            label,
            entry.downloads.length,
          ]),
        );
        entry.downloads.push({
          id: key,
          label,
          url,
          bytes: Number(link.attr('length')) || undefined,
        });
        entry.format = 'epub';
      } else if (
        isAtom(mime) &&
        ['subsection', 'alternate', 'collection'].includes(rel)
      ) {
        entry.next ??= resolveLink(href, entryBase);
      } else if (/\/image(?:\/thumbnail)?$/.test(rel)) {
        if (/^data:image\/(?:png|jpeg|webp);base64,/i.test(href)) {
          entry.cover ??= href;
        } else if (!entry.cover || rel.endsWith('/image')) {
          entry.cover = resolveLink(href, entryBase);
        }
      }
    });
    if (entry.next || entry.downloads.length) entries.push(entry);
  });
  return {
    title: text(feed, 'title'),
    base,
    address: publicPage(address),
    entries,
    next,
    search,
    descriptor,
  };
}
export type CatalogPage = ReturnType<typeof parseCatalog>;
export async function openCatalog(address: string, fetchPage: PageLoader) {
  const response = await fetchPage(publicPage(address));
  return parseCatalog(response.body, response.url);
}
export async function catalogSearch(
  page: CatalogPage,
  query: string,
  fetchPage: PageLoader,
) {
  let template = page.search,
    base = page.base;
  // Gutenberg advertises a missing OpenSearch document. Its direct search works.
  if (new URL(page.address).origin === new URL(gutenberg).origin) {
    template = gutenberg + '?query={searchTerms}';
  }
  if (!template && page.descriptor) {
    const descriptor = await fetchPage(page.descriptor);
    base = descriptor.url;
    const $ = load(descriptor.body, { xmlMode: true });
    $('*').each((_, node) => {
      const item = $(node);
      if (
        'name' in node &&
        node.name.split(':').pop() === 'Url' &&
        isAtom(item.attr('type') ?? '') &&
        (item.attr('method') ?? 'GET').toUpperCase() === 'GET'
      ) {
        template ??= item.attr('template');
      }
    });
  }
  if (!template?.includes('{searchTerms}')) throw new Error('search');
  return publicPage(
    template
      .replace(/\{searchTerms\}/g, encodeURIComponent(query.trim()))
      .replace(/\{[^{}]+\?\}/g, ''),
    base,
  );
}
export async function resolveEdition(
  address: string,
  edition: string,
  fetchPage: PageLoader,
) {
  const page = await openCatalog(address, fetchPage);
  const file = page.entries
    .flatMap(item => item.downloads)
    .find(d => d.id === edition);
  if (!file) throw new Error('unavailable');
  return file.url;
}
