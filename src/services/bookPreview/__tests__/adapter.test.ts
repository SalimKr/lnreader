import {
  bundled,
  makeSource,
  parsePackage,
  parseResults,
  sample,
} from '../adapter';
import published from '../../../../book-adapters/z-library.json';
import arabic from '@i18n/bookPreview.ar.json';
import bookStrings from '@i18n/bookSources.ar.json';
import english from '@i18n/languages/en/strings.json';

const row = {
  ...sample,
  title: 'Pride and Prejudice',
  author: 'Jane Austen',
  extension: 'EPUB',
  year: 1813,
  language: 'English',
};
const listing = {
  books: [row, { ...row, id: 99, extension: 'pdf', language: 'Arabic' }],
};

describe('book adapter', () => {
  it('uses the server’s paging metadata and keeps distinct editions across languages', async () => {
    const digest = 'D'.repeat(64);
    const request = jest.fn().mockResolvedValue(
      JSON.stringify({
        success: 1,
        books: [
          row,
          row,
          {
            ...row,
            hash: 'new',
            language: 'Arabic',
            pages: '310',
            series: 'Books',
            volume: 2,
            sha256: digest,
          },
        ],
        pagination: { current: 2, limit: 25, total_pages: 2, next: false },
      }),
    );
    const source = makeSource(published, request);
    const page = await source.searchPage(' Jane Austen ', 2, {
      language: ' Arabic ',
      epubOnly: true,
    });
    expect(request.mock.calls[0][1]).toMatchObject({
      message: 'Jane Austen',
      'extensions[]': 'epub',
      'languages[]': 'arabic',
      page: '2',
    });
    expect(page.next).toBeUndefined();
    expect(page.total).toBe(2);
    expect(page.items).toHaveLength(2);
    expect(page.items[1]).toMatchObject({
      checksum: digest.toLowerCase(),
      pages: 310,
      series: 'Books',
      volume: '2',
    });
    await expect(source.searchPage('Jane Austen', 3)).rejects.toThrow();
  });

  it('retains previous packages and does not offer unavailable editions', async () => {
    const previous = parsePackage(JSON.stringify(bundled), 2);
    const request = jest.fn().mockResolvedValue(
      JSON.stringify({
        books: [{ ...row, deleted: 1, sha256: 'not-a-digest' }],
      }),
    );
    const source = makeSource(previous, request);
    const [item] = await source.search('Jane');
    expect(item.checksum).toBeUndefined();
    await expect(source.download(item)).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('rejects malformed or conflicting versioned filter maps', () => {
    for (const language of [
      'limit',
      'message',
      '__proto__',
      'a/b',
      'extensions[]',
    ]) {
      const options = { ...published.options, language };
      expect(() =>
        parsePackage(JSON.stringify({ ...published, options }), 2),
      ).toThrow();
    }
  });
  it('provides Arabic UI text with all substitution fields', () => {
    expect(Object.keys(bookStrings).sort()).toEqual(
      Object.keys(english.bookSources).sort(),
    );
    const fields = (s: string) => (s.match(/%\{\w+\}/g) ?? []).sort();
    for (const k of Object.keys(bookStrings) as (keyof typeof bookStrings)[]) {
      expect(fields(bookStrings[k])).toEqual(fields(english.bookSources[k]));
    }
  });
  it('loads a newer data package on the same host without executing it', () => {
    const updated = parsePackage(
      JSON.stringify(published),
      bundled.version + 1,
    );
    expect(updated.pageSize).toBe(25);
    const patch = {
      ...updated,
      results: 'editions',
      fields: { ...updated.fields, language: 'lang' },
    };
    const next = parsePackage(JSON.stringify(patch), updated.version);
    expect(
      parseResults(
        next,
        JSON.stringify({ editions: [{ ...row, lang: 'ar' }] }),
      )[0].language,
    ).toBe('ar');
  });

  it.each([
    { version: 0 },
    { api: 2 },
    { id: 'other' },
    { search: 'https://example.org/' },
    { results: 'constructor' },
    { fields: { title: 'title' } },
  ])('rejects incompatible packages %j', patch => {
    expect(() =>
      parsePackage(JSON.stringify({ ...published, ...patch }), 1),
    ).toThrow();
  });

  it('preserves each edition, resolves its detail, then transfers only the requested EPUB', async () => {
    const request = jest
      .fn()
      .mockResolvedValueOnce(JSON.stringify(listing))
      .mockResolvedValueOnce(
        JSON.stringify({ book: { ...row, description: '<p>Test</p>' } }),
      )
      .mockResolvedValueOnce('/private/book.epub');
    const source = makeSource(bundled, request);
    const items = await source.search('  Jane Austen  ', 2);
    expect(items.map(x => [x.id, x.format, x.language])).toEqual([
      [row.id, 'epub', 'English'],
      ['99', 'pdf', 'Arabic'],
    ]);
    expect(request).toHaveBeenCalledWith(bundled.search, {
      message: 'Jane Austen',
      page: '2',
      limit: '20',
    });
    await expect(source.download(items[1])).rejects.toThrow();
    const book = await source.details(items[0]);
    expect(book.description).toBe('Test');
    await expect(source.download(book)).resolves.toBe('/private/book.epub');
    expect(request).toHaveBeenCalledTimes(3);
    expect(request).toHaveBeenLastCalledWith(
      '/eapi/book/16894122/349af0/file',
      {},
    );
  });

  it('rejects unrelated details and unsafe paths before spending a download', async () => {
    const request = jest
      .fn()
      .mockResolvedValue(JSON.stringify({ book: { ...row, id: 777 } }));
    const source = makeSource(bundled, request);
    await expect(
      source.details({ ...sample, hash: '../profile' }),
    ).rejects.toThrow();
    await expect(source.details(sample)).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('distinguishes an empty catalog from HTML challenges or changed response shapes', () => {
    expect(parseResults(bundled, '{"books":[]}')).toEqual([]);
    for (const response of [
      '<html>Check</html>',
      '{}',
      '{"books":[{"id":1}]}',
    ]) {
      expect(() => parseResults(bundled, response)).toThrow();
    }
  });

  it('keeps the same UI labels and interpolation variables in Arabic and English', () => {
    expect(Object.keys(arabic).sort()).toEqual(
      Object.keys(english.bookPreview).sort(),
    );
    for (const key of Object.keys(arabic) as (keyof typeof arabic)[]) {
      expect(arabic[key].match(/%\{\w+\}/g)).toEqual(
        english.bookPreview[key].match(/%\{\w+\}/g),
      );
    }
  });
});
