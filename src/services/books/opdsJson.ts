import { plainDescription } from '@services/epub/description';
import {
  addEdition,
  resolveLink,
  type CatalogPage,
  type CatalogEntry,
} from './opdsLinks';

type Row = Record<string, unknown>;
const row = (value: unknown): value is Row =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const list = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [value];
const rows = (value: unknown) => list(value).filter(row);
const scalar = (value: unknown) =>
  typeof value === 'string' ? value.trim() : '';
function text(value: unknown): string {
  if (!row(value)) return scalar(value);
  return (
    scalar(value.en) || Object.values(value).map(scalar).find(Boolean) || ''
  );
}
const media = (link: Row) =>
  scalar(link.type).split(';')[0].trim().toLowerCase();
const feed = (link: Row) =>
  ['application/opds+json', 'application/opds-publication+json'].includes(
    media(link),
  );
const rel = (link: Row, value: string) => list(link.rel).includes(value);

// OPDS 2 defines a required "query" variable with optional metadata fields.
export function searchTemplate(template: string, query: string) {
  const encoded = encodeURIComponent(query.trim());
  let replaced = false;
  const result = template.replace(
    /\{([?&]?)([^{}]+)\}/g,
    (_, operator: string, vars: string) => {
      if (operator && !vars.split(',').includes('query')) return '';
      if (!operator && !['query', 'searchTerms'].includes(vars)) {
        throw new Error('search');
      }
      replaced = true;
      return operator ? operator + 'query=' + encoded : encoded;
    },
  );
  if (!replaced || /[{}]/.test(result)) throw new Error('search');
  return result;
}

export function parseJsonCatalog(body: string, base: string): CatalogPage {
  const data: unknown = JSON.parse(body);
  if (!row(data)) throw new Error('catalog');
  const entries: CatalogEntry[] = [];
  const page: CatalogPage = {
    address: base,
    base,
    entries,
    json: true,
    title: row(data.metadata) ? text(data.metadata.title) : '',
  };
  const links = rows(data.links);
  for (const link of links) {
    const href = scalar(link.href);
    if (rel(link, 'next')) page.next = resolveLink(href, base);
    if (rel(link, 'search') && (!media(link) || feed(link)) && href) {
      page.search = href;
    }
  }
  function navigation(link: Row, title = text(link.title)) {
    if (!title || (media(link) && !feed(link)) || link.templated) return;
    const next = resolveLink(scalar(link.href), base);
    if (next) {
      entries.push({ title, id: next, format: '', next, downloads: [] });
    }
  }
  function publication(book: Row, group?: string) {
    if (!row(book.metadata)) return;
    const meta = book.metadata,
      title = text(meta.title);
    if (!title) return;
    const id =
      scalar(meta.identifier) ||
      scalar(rows(book.links).find(l => rel(l, 'self'))?.href) ||
      title;
    const entry: CatalogEntry = {
      id,
      title,
      format: '',
      downloads: [],
      group,
      author: list(meta.author)
        .map(a => text(row(a) ? a.name : a))
        .filter(Boolean)
        .join(', '),
      language: list(meta.language).map(scalar).filter(Boolean).join(', '),
      description: plainDescription(text(meta.description)),
      cover: rows(book.images)
        .map(link => resolveLink(scalar(link.href), base))
        .find(Boolean),
    };
    for (const link of rows(book.links)) {
      const href = scalar(link.href);
      if (!href || link.templated) continue;
      const acquisition = list(link.rel)
        .map(scalar)
        .find(r =>
          /^https?:\/\/opds-spec\.org\/acquisition(?:\/open-access)?\/?$/.test(
            r,
          ),
        );
      if (acquisition) {
        addEdition(
          entry,
          base,
          href,
          media(link),
          acquisition,
          text(link.title),
          Number(link.length),
        );
      } else if (feed(link) && rel(link, 'alternate')) {
        entry.next ??= resolveLink(href, base);
      }
    }
    if (entry.next || entry.downloads.length) entries.push(entry);
  }
  function collection(dataRow: Row, group?: string) {
    for (const link of rows(dataRow.navigation)) navigation(link);
    for (const item of rows(dataRow.publications)) publication(item, group);
  }
  if (
    ['publications', 'groups', 'navigation', 'facets'].some(k =>
      Array.isArray(data[k]),
    )
  ) {
    collection(data);
    for (const group of rows(data.groups)) {
      const label = row(group.metadata) ? text(group.metadata.title) : '';
      collection(group, label);
      const more = rows(group.links).find(
        link => rel(link, 'self') || rel(link, 'collection'),
      );
      if (more && resolveLink(scalar(more.href), base) !== base) {
        navigation(more, label);
      }
    }
    for (const facet of rows(data.facets)) {
      const name = row(facet.metadata) ? text(facet.metadata.title) : '';
      for (const link of rows(facet.links)) {
        navigation(link, [name, text(link.title)].filter(Boolean).join(' · '));
      }
    }
  } else if (page.title && links.length) {
    publication(data);
  } else {
    throw new Error('catalog');
  }
  return page;
}
