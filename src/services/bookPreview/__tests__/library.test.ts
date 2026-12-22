import NativeFile from '@modules/native-file';
import { importEpub } from '@services/epub/import';
import {
  enqueueBook,
  verifyImport,
  currentAdapter,
  updateAdapter,
} from '../library';
import { bundled } from '../adapter';
import { savedOriginal, rememberOriginal } from '../../books/library';
import published from '../../../../book-adapters/z-library.json';
import directory from '../../../../book-adapters/index.json';

const mockEntries = new Map<string, unknown>();
jest.mock('@utils/mmkv/mmkv', () => ({
  MMKVStorage: {
    getNumber: (k: string) => mockEntries.get(k),
    getString: (k: string) => mockEntries.get(k),
    set: (k: string, v: unknown) => mockEntries.set(k, v),
  },
}));
jest.mock('@services/epub/import', () => ({ importEpub: jest.fn() }));
jest.mock('@modules/nitro-epub', () => ({ epub: {} }));
jest.mock('@modules/native-file', () => ({
  __esModule: true,
  default: {
    DocumentDirectoryPath: '/private',
    ExternalCachesDirectoryPath: '/cache',
    exists: jest.fn(async () => false),
    mkdir: jest.fn(),
    unlink: jest.fn(async () => {}),
    readFile: jest.fn(async () => '<p>Text</p>'),
  },
}));
jest.mock('@utils/Storages', () => ({ NOVEL_STORAGE: '/books' }));
jest.mock('@database/queries/ChapterQueries', () => ({
  getAllNovelChapters: async () => [{ id: 7, isDownloaded: true }],
}));
jest.mock('@database/queries/NovelQueries', () => ({
  getNovelById: (id: number) => ({
    id,
    inLibrary: true,
    isLocal: true,
    pluginId: 'local',
    path: '/books/local/' + id,
  }),
}));

beforeEach(() => {
  mockEntries.clear();
  jest.clearAllMocks();
  jest.mocked(importEpub).mockImplementation(async ({ uri }) => {
    mockEntries.set('preview.book.' + uri.split('/').pop(), 5);
    return 5;
  });
});

it('recognizes a previous original and never reuses a stale mapping when the source digest changes', async () => {
  const job = {
    source: 'z-library' as const,
    id: '11',
    hash: 'abc',
    key: 'test',
    title: 'Test',
  };
  const name = 'c'.repeat(64) + '.epub';
  const path = '/private/book-originals/' + name;
  rememberOriginal(job, name);
  const exists = jest.mocked(NativeFile.exists);
  exists
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true);
  await expect(savedOriginal(job)).resolves.toBe(path);
  await expect(
    savedOriginal({ ...job, checksum: 'a'.repeat(64) }),
  ).resolves.toBeUndefined();
  expect(exists).toHaveBeenLastCalledWith(
    '/private/book-originals/' + 'a'.repeat(64) + '.epub',
  );
  mockEntries.clear();
  await expect(
    savedOriginal({ ...job, checksum: 'c'.repeat(64) }),
  ).resolves.toBe(path);
});

it('does not start a second job while acquiring the first, and preserves IDs on duplicate import', async () => {
  const events: number[] = [];
  const acquire = jest.fn(async () => {
    events.push(1);
    await Promise.resolve();
    events.push(2);
    return '/private/abc.epub';
  });
  const [a, b] = await Promise.all([
    enqueueBook(acquire),
    enqueueBook(acquire),
  ]);
  expect(events).toEqual([1, 2, 1, 2]);
  expect(a.id).toBe(b.id);
  expect(importEpub).toHaveBeenCalledTimes(1);
  expect(NativeFile.readFile).toHaveBeenCalledWith(
    '/books/local/5/7/index.html',
  );
});

it('unblocks the queue after failure and refuses false import successes', async () => {
  await expect(
    enqueueBook(async () => {
      throw new Error('denied');
    }),
  ).rejects.toThrow('denied');
  expect(importEpub).not.toHaveBeenCalled();
  jest.mocked(importEpub).mockRejectedValueOnce(new Error('invalid'));
  await expect(enqueueBook(async () => '/private/f.epub')).rejects.toThrow(
    'import',
  );
  expect(mockEntries.size).toBe(0);
  await expect(
    enqueueBook(async () => '/private/f.epub'),
  ).resolves.toMatchObject({ id: 5 });
  jest.mocked(NativeFile.readFile).mockResolvedValueOnce('');
  await expect(verifyImport(5)).rejects.toThrow();
});

it('keeps the last installed adapter when a later package is malformed or older', async () => {
  const orig = global.fetch;
  try {
    const response = (data: unknown) => ({
      ok: true,
      text: async () => JSON.stringify(data, null, 2),
    });
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(response(directory))
      .mockResolvedValueOnce(response(published))
      .mockResolvedValueOnce(response({}))
      .mockResolvedValueOnce(
        response({
          api: 1,
          sources: directory.sources.map(row =>
            row.id === bundled.id ? { ...row, version: bundled.version } : row,
          ),
        }),
      );
    await updateAdapter(bundled);
    expect(currentAdapter()).toEqual(published);
    await expect(updateAdapter(currentAdapter())).rejects.toThrow();
    await expect(updateAdapter(currentAdapter())).rejects.toThrow();
    expect(currentAdapter()).toEqual(published);
  } finally {
    global.fetch = orig;
  }
});
