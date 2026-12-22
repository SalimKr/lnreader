import { parseCatalog, catalogSearch, resolveEdition } from '../opds';
const base = 'https://example.org/books/feed';
const publication = {
  metadata: {
    title: { fr: 'Le livre', en: 'The Book' },
    identifier: 'urn:1',
    author: ['Alice', { name: 'Bob' }],
    language: ['ar', 'en'],
    description: '<b>Summary</b>',
  },
  images: [{ href: 'art.jpg' }],
  links: [
    {
      rel: ['http://opds-spec.org/acquisition/open-access'],
      type: 'application/epub+zip',
      href: 'ebook?token=old',
    },
    {
      rel: 'http://opds-spec.org/acquisition',
      type: 'application/pdf',
      href: 'doc.pdf',
    },
    {
      rel: 'http://opds-spec.org/acquisition',
      type: 'application/x-mobipocket-ebook',
      href: 'doc.mobi',
    },
    {
      rel: 'http://opds-spec.org/acquisition',
      type: 'application/vnd.amazon.ebook',
      href: 'doc.azw3',
    },
    {
      rel: 'http://opds-spec.org/acquisition',
      type: 'text/plain; charset=utf-8',
      href: 'doc.txt',
    },
    {
      rel: 'http://opds-spec.org/acquisition/buy',
      type: 'application/epub+zip',
      href: 'buy',
    },
    {
      rel: 'http://opds-spec.org/acquisition',
      type: 'application/vnd.readium.lcp.license.v1.0+json',
      href: 'license',
    },
    {
      rel: 'http://opds-spec.org/acquisition',
      type: 'application/epub+zip',
      href: 'file:///book',
    },
  ],
};
const catalog = {
  metadata: { title: 'Library' },
  links: [
    { rel: 'next', href: '?page=2' },
    {
      rel: 'search',
      href: 'search{?query,title,author}',
      type: 'application/opds+json',
      templated: true,
    },
  ],
  navigation: [
    { title: 'Subject', href: '/subject', type: 'application/opds+json' },
  ],
  groups: [{ metadata: { title: 'Featured' }, publications: [publication] }],
  facets: [
    {
      metadata: { title: 'Language' },
      links: [{ title: 'French', href: '?lang=fr' }],
    },
  ],
};
it('opens grouped OPDS 2 feeds with navigation, facets, typed editions and safe search templates', async () => {
  const page = parseCatalog(JSON.stringify(catalog), base);
  expect(page.title).toBe('Library');
  expect(page.next).toBe(base + '?page=2');
  expect(page.entries[0].next).toBe('https://example.org/subject');
  expect(page.entries[1]).toMatchObject({
    title: 'The Book',
    group: 'Featured',
    author: 'Alice, Bob',
    language: 'ar, en',
    description: 'Summary',
    cover: 'https://example.org/books/art.jpg',
  });
  expect(page.entries[1].downloads.map(item => item.format)).toEqual([
    'epub',
    'pdf',
    'mobi',
    'azw3',
    'txt',
  ]);
  expect(page.entries[2].next).toBe(base + '?lang=fr');
  expect(await catalogSearch(page, 'a & b', jest.fn())).toBe(
    'https://example.org/books/search?query=a%20%26%20b',
  );
  await expect(
    catalogSearch({ ...page, search: 'file:///{?query}' }, 'words', jest.fn()),
  ).rejects.toThrow();
});
it('resolves a standalone OPDS publication again with a fresh acquisition link', async () => {
  const raw = JSON.stringify(publication);
  const id = parseCatalog(raw, base).entries[0].downloads[0].id;
  const load = async () => ({
    url: base,
    body: raw.replace('token=old', 'token=new'),
  });
  expect(await resolveEdition(base, id, load)).toBe(
    'https://example.org/books/ebook?token=new',
  );
  expect(() => parseCatalog('{"error":"unavailable"}', base)).toThrow();
});
