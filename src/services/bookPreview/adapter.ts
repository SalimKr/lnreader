import type { BookSource } from '@services/books/source';
import { bookFormat, type BookFormat } from '@services/books/formats';
import { plainDescription } from '@services/epub/description';

// The source package is declarative. No downloaded code, origins or headers.
export const origin = 'https://z-lib.gd';

export const bundled = {
  api: 1,
  id: 'z-library',
  version: 2,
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

const defaults = {
  language: 'languages[]',
  format: 'extensions[]',
  pagination: 'pagination',
  checksum: 'sha256',
  series: 'series',
  volume: 'volume',
  pages: 'pages',
};
export type Adapter = typeof bundled & { options?: typeof defaults };
export interface SearchFilters {
  language?: string;
  epubOnly?: boolean;
  format?: BookFormat;
}
export class PageMismatch extends Error {}
export type Edition = Record<keyof Adapter['fields'], string> & {
  id: string;
  hash: string;
  checksum?: string;
  series: string;
  volume: string;
  pages?: number;
  unavailable: boolean;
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
    Object.keys(pkg).some(k => k !== 'options' && !Object.hasOwn(bundled, k)) ||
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
    ['page', 'limit'].includes(pkg.queryField) ||
    !pkg.fields ||
    Object.keys(pkg.fields).length !== Object.keys(bundled.fields).length ||
    !Object.keys(bundled.fields).every(k =>
      field(pkg.fields[k as keyof Adapter['fields']]),
    )
  ) {
    throw new Error('package');
  }
  if (pkg.options !== undefined) {
    if (
      !pkg.options ||
      typeof pkg.options !== 'object' ||
      Object.keys(pkg.options).length !== Object.keys(defaults).length
    ) {
      throw new Error('package');
    }
    const options = pkg.options;
    const parameter = (name: string) =>
      typeof name === 'string' &&
      field(name.replace(/\[\]$/, '')) &&
      !['page', 'limit', pkg.queryField].includes(name);
    if (
      !parameter(options.language) ||
      !parameter(options.format) ||
      options.language === options.format ||
      ![
        options.pagination,
        options.checksum,
        options.series,
        options.volume,
        options.pages,
      ].every(field)
    ) {
      throw new Error('package');
    }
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
  const fields = adapter.options ?? defaults;
  item.format = item.format.toLowerCase().replace(/^\./, '');
  item.format = bookFormat(item.format) ?? item.format;
  item.series = scalar(row[fields.series]);
  item.volume = scalar(row[fields.volume]);
  const pages = Number(row[fields.pages]);
  if (Number.isSafeInteger(pages) && pages > 0) item.pages = pages;
  const digest = scalar(row[fields.checksum]).toLowerCase();
  if (/^[0-9a-f]{64}$/.test(digest) && !/^0+$/.test(digest)) {
    item.checksum = digest;
  }
  item.unavailable =
    row.active === false ||
    scalar(row.active) === '0' ||
    row.deleted === true ||
    scalar(row.deleted) === '1';
  item.description = plainDescription(item.description);
  if (!/^https:\/\/[a-zA-Z0-9.-]+\//.test(item.cover)) item.cover = '';
  return item;
}

export function parseResults(adapter: Adapter, body: string) {
  return readEditions(adapter, JSON.parse(body)[adapter.results]);
}

function readEditions(adapter: Adapter, rows: unknown) {
  if (!Array.isArray(rows)) throw new Error('invalid');
  const books = rows
    .map(row => edition(adapter, row))
    .filter((b): b is Edition => !!b);
  if (rows.length && !books.length) throw new Error('invalid');
  return Array.from(
    new Map(books.map(item => [item.id + '/' + item.hash, item])).values(),
  );
}

export function parseDetail(adapter: Adapter, ref: Reference, body: string) {
  const item = edition(adapter, JSON.parse(body)[adapter.detail]);
  if (!item || item.id !== ref.id || item.hash !== ref.hash) {
    throw new Error('invalid');
  }
  return item;
}

export function searchRequest(
  adapter: Adapter,
  text: string,
  page: number,
  filters: SearchFilters = {},
) {
  if (!Number.isSafeInteger(page) || page < 1) throw new PageMismatch();
  const language = filters.language?.trim().toLowerCase();
  const params = adapter.options ?? defaults;
  return text.trim()
    ? {
        path: adapter.search,
        fields: {
          [adapter.queryField]: text.trim(),
          page: String(page),
          limit: String(adapter.pageSize),
          ...(language ? { [params.language]: language } : {}),
          ...(filters.epubOnly || filters.format
            ? { [params.format]: filters.epubOnly ? 'epub' : filters.format }
            : {}),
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
  const searchPage = async (
    text: string,
    page = 1,
    filters: SearchFilters = {},
  ) => {
    const { path, fields } = searchRequest(adapter, text, page, filters);
    const payload = JSON.parse(await request(path, fields));
    const rows = payload[adapter.results];
    const items = readEditions(adapter, rows);
    if (!text.trim()) {
      return { items, page: 1, next: undefined, total: undefined };
    }
    const pagination = payload[(adapter.options ?? defaults).pagination];
    const current = Number(pagination?.current);
    if (current > 0 && current !== page) throw new PageMismatch();
    const pages = Number(pagination?.total_pages);
    const total =
      Number.isSafeInteger(pages) && pages >= page ? pages : undefined;
    const hasNext =
      total !== undefined
        ? page < total
        : pagination?.next !== undefined
          ? pagination.next === true || Number(pagination.next) > page
          : rows.length >= adapter.pageSize;
    return {
      items,
      page,
      total,
      next: hasNext && items.length ? page + 1 : undefined,
    };
  };
  return {
    id: adapter.id,
    version: adapter.version,
    formats,
    searchPage,
    async search(text: string, page = 1, filters?: SearchFilters) {
      return (await searchPage(text, page, filters)).items;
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
      if (item.unavailable || !formats.includes(item.format)) {
        throw new Error('invalid');
      }
      return request(detailPath(adapter, item) + '/file', {});
    },
  } satisfies BookSource<Reference, Edition> & {
    searchPage: typeof searchPage;
  };
}
