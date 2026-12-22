import NativeFile from '@modules/native-file';
import NativeZipArchive from '@modules/native-zip-archive';
import { importEpub, importEpubBatch } from '../import';
import { copyAssets, epubPath } from '../assets';
import { plainDescription } from '../description';

const mockStorage = new Map<string, number>();
const mockFiles = new Map<string, string>();
const mockInsert = jest.fn();
const mockQuery = jest.fn();
const mockCurrent = jest.fn();
const mockPending = jest.fn();
const mockParse = jest.fn();
jest.mock('@utils/mmkv/mmkv', () => ({
  MMKVStorage: {
    getNumber: (key: string) => mockStorage.get(key),
    set: (key: string, value: number) => mockStorage.set(key, value),
  },
}));
jest.mock('@database/schema', () => ({
  novelSchema: 'Novel',
  chapterSchema: 'Chapter',
}));
jest.mock('@database/db', () => ({
  dbManager: {
    write: (task: Function) =>
      task({
        insert: (table: string) => ({
          values: (row: object) => ({ run: () => mockInsert(table, row) }),
        }),
      }),
    writeRaw: (task: Function) => task({ execute: mockQuery }),
  },
}));
jest.mock('@database/queries/ChapterQueries', () => ({
  getAllNovelChapters: async () => [{ id: 51, isDownloaded: true }],
}));
jest.mock('@database/queries/NovelQueries', () => ({
  getNovelByPath: () => mockPending(),
  getNovelById: (id: number) => mockCurrent(id),
}));
jest.mock('@utils/Storages', () => ({ NOVEL_STORAGE: '/books' }));
jest.mock('@modules/native-zip-archive', () => ({
  __esModule: true,
  default: { unzip: jest.fn() },
}));
jest.mock('@modules/nitro-epub', () => ({
  epub: { parseNovelAndChapters: (path: string) => mockParse(path) },
}));
jest.mock('@modules/native-file', () => ({
  __esModule: true,
  default: {
    ExternalCachesDirectoryPath: '/cache',
    preserveEpub: jest.fn(async () => '/private/book-originals/test.epub'),
    mkdir: jest.fn(),
    unlink: jest.fn(async () => {}),
    copyFile: jest.fn(),
    exists: jest.fn(
      async (path: string) => path.endsWith('.jpg') || mockFiles.has(path),
    ),
    writeFile: jest.fn(async (path: string, text: string) => {
      mockFiles.set(path, text);
    }),
    readFile: jest.fn(async (path: string) => {
      if (path.endsWith('front.xhtml')) return '';
      if (path.endsWith('chapter.xhtml')) {
        return '<img src="../art/pic.jpg"><img src="../map/pic.jpg"><a href="#end">End</a>';
      }
      if (!mockFiles.has(path)) throw new Error('file missing');
      return mockFiles.get(path);
    }),
  },
}));

const file = { filename: 'book.epub', uri: 'content://local/book.epub' };
const update = jest.fn();
beforeEach(() => {
  jest.clearAllMocks();
  mockStorage.clear();
  mockFiles.clear();
  mockQuery.mockResolvedValue({ rows: [{ id: 9 }] });
  let next = 51;
  mockInsert.mockImplementation((table: string) => ({
    insertId: table === 'Novel' ? 9 : next++,
  }));
  mockParse.mockImplementation((root: string) => ({
    name: 'The book',
    summary: '<p>First &#8212; <i>line</i></p>',
    chapters: [
      { name: 'Cover', path: root + '/text/front.xhtml' },
      { name: 'Chapter', path: root + '/text/chapter.xhtml' },
    ],
    imagePaths: [root + '/art/pic.jpg', root + '/map/pic.jpg'],
    cssPaths: [],
    cover: root + '/art/pic.jpg',
  }));
  mockCurrent.mockReturnValue({
    id: 9,
    pluginId: 'local',
    path: '/books/local/9',
    inLibrary: true,
    isLocal: true,
    lastReadAt: 'yesterday',
  });
});

it('preserves the original, blank pages, duplicate asset names and progress across two entry points', async () => {
  const results = await Promise.all([
    importEpub(file, update),
    importEpub({ ...file, uri: '/private/book-originals/test.epub' }, update),
  ]);
  expect(results).toEqual([9, 9]);
  expect(NativeZipArchive.unzip).toHaveBeenCalledTimes(1);
  expect(mockInsert).toHaveBeenCalledTimes(3);
  expect(mockInsert).toHaveBeenCalledWith(
    'Novel',
    expect.objectContaining({ inLibrary: false, summary: 'First — line' }),
  );
  expect(mockFiles.get('/books/local/9/51/index.html')).toEqual('<p></p>');
  const html = mockFiles.get('/books/local/9/52/index.html');
  expect(html).toContain('file:///books/local/9/assets/art/pic.jpg');
  expect(html).toContain('file:///books/local/9/assets/map/pic.jpg');
  expect(html).toContain('href="#end"');
  expect(mockQuery).toHaveBeenCalledWith(
    expect.stringContaining('inLibrary=1'),
    ['/books/local/9', 'file:///books/local/9/assets/art/pic.jpg', 9],
  );
  expect(NativeFile.unlink).toHaveBeenCalledWith(
    expect.stringMatching(/^\/cache\/epub-/),
  );
  expect(NativeFile.unlink).not.toHaveBeenCalledWith(
    '/private/book-originals/test.epub',
  );
});

it('rejects an incomplete import, removes only its pending row and allows a retry', async () => {
  mockParse.mockImplementationOnce((root: string) => ({
    name: 'Bad',
    imagePaths: [],
    cssPaths: [],
    chapters: [{ path: root + '/missing.xhtml' }],
  }));
  await expect(importEpub(file, update)).rejects.toThrow('file missing');
  expect(mockQuery).toHaveBeenCalledWith('DELETE FROM Novel WHERE id=?', [9]);
  expect(NativeFile.unlink).toHaveBeenCalledWith('/books/local/9');
  expect(mockStorage.size).toBe(0);
  await expect(importEpub(file, update)).resolves.toBe(9);
});

it('reclaims an interrupted import only when its hidden row is still owned', async () => {
  mockPending.mockReturnValueOnce({ id: 2, inLibrary: false, isLocal: true });
  mockQuery.mockResolvedValueOnce({ rows: [] });
  await importEpub(file, update);
  expect(NativeFile.unlink).not.toHaveBeenCalledWith('/books/local/2');
  expect(mockQuery).not.toHaveBeenCalledWith(
    expect.stringContaining('DELETE'),
    [2],
  );
});

it('reports a failed file by name and continues the import batch', async () => {
  mockParse.mockResolvedValueOnce({ chapters: [] });
  await expect(
    importEpubBatch(
      { files: [{ ...file, filename: 'bad.epub' }, file] },
      update,
    ),
  ).rejects.toThrow('bad.epub');
  expect(mockParse).toHaveBeenCalledTimes(2);
  expect(mockStorage.get('preview.book.test.epub')).toBe(9);
});

it('creates each asset directory once and skips duplicate files and missing paths', async () => {
  const paths = ['a.jpg', 'b.jpg', 'a.jpg', 'missing', 'missing'].map(
    name => '/root/art/' + name,
  );
  const images = await copyAssets('/root', '/book', paths, jest.fn());
  expect(NativeFile.exists).toHaveBeenCalledTimes(3);
  expect(NativeFile.mkdir).toHaveBeenCalledTimes(1);
  expect(NativeFile.copyFile).toHaveBeenCalledTimes(2);
  expect(images.uri(paths[3])).toBe('');
});

it('stops copying on cancellation, cleans pending data and permits a new import', async () => {
  const controller = new AbortController();
  jest.mocked(NativeFile.copyFile).mockImplementationOnce(async () => {
    controller.abort();
  });
  await expect(importEpub(file, update, controller.signal)).rejects.toThrow(
    'cancelled',
  );
  expect(NativeFile.copyFile).toHaveBeenCalledTimes(1);
  expect(mockStorage.size).toBe(0);
  expect(NativeFile.unlink).toHaveBeenCalledWith('/books/local/9');
  expect(mockQuery).toHaveBeenCalledWith('DELETE FROM Novel WHERE id=?', [9]);
  await expect(importEpub(file, update)).resolves.toBe(9);
});

it('confines decoded asset paths and converts OPF markup to text', () => {
  expect(epubPath('/root', '/root/t/../photo%201.jpg')).toBe(
    '/root/photo 1.jpg',
  );
  expect(() => epubPath('/root', '/root/%2e%2e/other')).toThrow();
  expect(() => epubPath('/root', '/root2/other')).toThrow();
  expect(
    plainDescription('<p>A &amp; B</p><script>x</script><p>Two<br>Lines</p>'),
  ).toBe('A & B\n\nTwo\nLines');
});
