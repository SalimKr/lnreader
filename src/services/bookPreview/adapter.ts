import type { BookSource } from '@services/books/source';
import { plainDescription } from '@services/epub/description';

// The source package is declarative. No downloaded code, origins or headers.
export const origin = 'https://z-lib.gd';
export const updateUrl =
  'https://raw.githubusercontent.com/SalimKr/lnreader/feature/book-sources/book-adapters/z-library.json';

export const bundled = {
  api: 1,
  id: 'z-library',
  version: 1,
  search: '/eapi/book/search',
  popular: '/eapi/book/most-popular',
  details: '/eapi/book/{id}/{hash}',
  queryField: 'message',
  results: 'books',
  detail: 'book',
  pageSize: 20,
  fields: {
    title: 'title',
    author: 'author',
    format: 'extension',
    language: 'language',
    edition: 'edition',
    publisher: 'publisher',
    year: 'year',
    size: 'filesizeString',
    cover: 'cover',
    description: 'description',
    identifier: 'identifier',
  },
};

export type Adapter = typeof bundled;
export type Edition = Record<keyof Adapter['fields'], string> & {
  id: string;
  hash: string;
};
export type Reference = Pick<Edition, 'id' | 'hash'>;
export const sample: Reference = { id: '16894122', hash: '349af0' };

export function parsePackage(data: string, minVersion: number): Adapter {
  if (data.length > 16384) throw new Error('package');
  const pkg: Adapter = JSON.parse(data);
  const field = (v: unknown) =>
    typeof v === 'string' &&
    /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(v) &&
    !Object.hasOwn(Object.prototype, v);
  if (
    !pkg ||
    pkg.api !== bundled.api ||
    pkg.id !== bundled.id ||
    !Number.isSafeInteger(pkg.version) ||
    pkg.version < minVersion ||
    pkg.search !== bundled.search ||
    pkg.popular !== bundled.popular ||
    pkg.details !== bundled.details ||
    !Number.isInteger(pkg.pageSize) ||
    pkg.pageSize < 1 ||
    pkg.pageSize > 100 ||
    ![pkg.results, pkg.detail, pkg.queryField].every(field) ||
    !pkg.fields ||
    Object.keys(pkg.fields).length !== Object.keys(bundled.fields).length ||
    !Object.keys(bundled.fields).every(k =>
      field(pkg.fields[k as keyof Adapter['fields']]),
    )
  ) {
    throw new Error('package');
  }
  return pkg;
}

function scalar(value: unknown) {
  return typeof value === 'string' || typeof value === 'number'
    ? String(value).trim()
    : '';
}

function valid(ref: Reference) {
  return /^[0-9]+$/.test(ref.id) && /^[a-zA-Z0-9]+$/.test(ref.hash);
}

export function detailPath(adapter: Adapter, ref: Reference) {
  if (!valid(ref)) throw new Error('invalid');
  return adapter.details.replace('{id}', ref.id).replace('{hash}', ref.hash);
}

function edition(
  adapter: Adapter,
  row: Record<string, unknown>,
): Edition | undefined {
  if (!row || typeof row !== 'object') return;
  const item = { id: scalar(row.id), hash: scalar(row.hash) } as Edition;
  for (const key of Object.keys(
    bundled.fields,
  ) as (keyof Adapter['fields'])[]) {
    item[key] = scalar(row[adapter.fields[key]]);
  }
  if (!item.title || !valid(item)) return;
  item.format = item.format.toLowerCase();
  item.description = plainDescription(item.description);
  if (!/^https:\/\/[a-zA-Z0-9.-]+\//.test(item.cover)) item.cover = '';
  return item;
}

export function parseResults(adapter: Adapter, body: string) {
  const rows = JSON.parse(body)[adapter.results];
  if (!Array.isArray(rows)) throw new Error('invalid');
  const books = rows
    .map(row => edition(adapter, row))
    .filter((b): b is Edition => !!b);
  if (rows.length && !books.length) throw new Error('invalid');
  return books;
}

export function parseDetail(adapter: Adapter, ref: Reference, body: string) {
  const item = edition(adapter, JSON.parse(body)[adapter.detail]);
  if (!item || item.id !== ref.id || item.hash !== ref.hash) {
    throw new Error('invalid');
  }
  return item;
}

export function searchRequest(adapter: Adapter, text: string, page: number) {
  return text.trim()
    ? {
        path: adapter.search,
        fields: {
          [adapter.queryField]: text.trim(),
          page: String(page),
          limit: String(adapter.pageSize),
        } as Record<string, string>,
      }
    : { path: adapter.popular, fields: {} as Record<string, string> };
}

export type RequestBook = (
  path: string,
  fields: Record<string, string>,
) => Promise<string>;
export function makeSource(adapter: Adapter, request: RequestBook) {
  const formats = ['epub'];
  return {
    id: adapter.id,
    version: adapter.version,
    formats,
    async search(text: string, page = 1) {
      const { path, fields } = searchRequest(adapter, text, page);
      return parseResults(adapter, await request(path, fields));
    },
    async details(ref: Reference) {
      return parseDetail(
        adapter,
        ref,
        await request(detailPath(adapter, ref), {}),
      );
    },
    async session() {
      await request('/eapi/user/profile', {});
    },
    async download(item: Edition) {
      if (!formats.includes(item.format)) throw new Error('invalid');
      return request(detailPath(adapter, item) + '/file', {});
    },
  } satisfies BookSource<Reference, Edition>;
}
