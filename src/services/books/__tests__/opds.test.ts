import { bookJob } from '../jobs';
import {
  catalogSearch,
  gutenberg,
  openCatalog,
  parseCatalog,
  publicPage,
  resolveEdition,
} from '../opds';

const base = 'https://books.example.org/feeds/root.xml';
const xml = (
  token: string,
) => `<a:feed xmlns:a="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/terms/" xml:base="../catalog/">
  <a:title>Library</a:title><a:link rel="next" href="?page=2"/>
  <a:link rel="search" href="search.xml" type="application/opensearchdescription+xml"/>
  <a:entry><a:id>entry-1</a:id><a:title>A &amp; B</a:title>
    <a:author><a:name>Author</a:name></a:author><dc:language>ar</dc:language>
    <a:summary>&lt;p&gt;My story&lt;/p&gt;</a:summary>
    <a:link type="image/png" rel="http://opds-spec.org/image/thumbnail" href="art.png"/>
    <a:link type="application/epub+zip" rel="http://opds-spec.org/acquisition/open-access" href="file.epub?token=${token}" title="Illustrated"/>
    <a:link type="application/epub+zip" rel="http://opds-spec.org/acquisition" href="other.epub" title="Text"/>
    <a:link type="application/epub+zip" rel="http://opds-spec.org/acquisition/buy" href="store"/>
    <a:link type="application/pdf" rel="http://opds-spec.org/acquisition" href="file.pdf"/>
  </a:entry>
  <a:entry><a:title>Next</a:title><a:link rel="subsection" type="application/atom+xml;profile=opds-catalog" href="more"/></a:entry>
</a:feed>`;
it('resolves Atom metadata, pagination, navigation and direct EPUB editions', () => {
  const page = parseCatalog(xml('a'), base);
  expect(page.next).toBe('https://books.example.org/catalog/?page=2');
  expect(page.entries[0]).toMatchObject({
    title: 'A & B',
    author: 'Author',
    language: 'ar',
    description: 'My story',
    cover: 'https://books.example.org/catalog/art.png',
  });
  expect(page.entries[0].downloads.map(item => item.label)).toEqual([
    'Illustrated',
    'Text',
    'PDF',
  ]);
  expect(page.entries[1].next).toBe('https://books.example.org/catalog/more');
});
it('re-resolves a changing acquisition token and refuses a missing edition', async () => {
  const page = parseCatalog(xml('private'), base);
  const edition = page.entries[0].downloads[0].id;
  const task = bookJob('A & B', {
    source: 'opds',
    page: page.address,
    edition,
  });
  const load = async () => ({ url: base, body: xml('refreshed') });
  expect(JSON.stringify(task)).not.toMatch(/token|private|file\.epub/);
  expect(await resolveEdition(base, edition, load)).toContain(
    'token=refreshed',
  );
  await expect(resolveEdition(base, 'missing', load)).rejects.toThrow(
    'unavailable',
  );
});
it('supports OpenSearch templates and the working Gutenberg search path', async () => {
  const page = parseCatalog(xml('a'), base);
  const fetchPage = jest.fn(async () => ({
    url: 'https://books.example.org/catalog/search.xml',
    body: '<OpenSearchDescription><Url type="application/atom+xml" template="results?q={searchTerms}"/></OpenSearchDescription>',
  }));
  expect(await catalogSearch(page, 'x & y', fetchPage)).toBe(
    'https://books.example.org/catalog/results?q=x%20%26%20y',
  );
  expect(
    await catalogSearch(
      parseCatalog('<feed/>', gutenberg),
      'Frankenstein',
      fetchPage,
    ),
  ).toBe(gutenberg + '?query=Frankenstein');
  expect(fetchPage).toHaveBeenCalledTimes(1);
});
it('rejects nonpublic addresses before requesting a page and ignores links requiring purchase', async () => {
  for (const url of [
    'file:///etc/passwd',
    'http://books.example.org/',
    'https://me:pass@books.example.org/',
    'https://books.example.org/?access_token=secret',
  ]) {
    expect(() => publicPage(url)).toThrow();
  }
  const fetchPage = jest.fn();
  await expect(openCatalog('data:text/plain,a', fetchPage)).rejects.toThrow();
  expect(fetchPage).not.toHaveBeenCalled();
  expect(() => parseCatalog('<html>sign in</html>', base)).toThrow();
  expect(
    parseCatalog(
      '<entry><title>Book</title><link rel="http://opds-spec.org/acquisition/buy" type="application/epub+zip" href="./pay"/></entry>',
      base,
    ).entries,
  ).toEqual([]);
});
