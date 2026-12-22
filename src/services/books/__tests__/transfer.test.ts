import NativeFile from '@modules/native-file';
import { downloadBook } from '../transfer';
import { bookJob } from '../jobs';
import { savedOriginal, rememberOriginal } from '../library';
import { BookSourcePause } from '../errors';
import { enqueueBook } from '../../bookPreview/library';
import { parseCatalog } from '../opds';
import type {
  BackgroundTaskMetadata,
  TaskProgressUpdater,
} from '../../backgroundTasks/contracts';

jest.mock('@modules/native-file', () => ({
  __esModule: true,
  default: {
    transferBook: jest.fn(),
    exists: jest.fn(),
    opdsPage: jest.fn(),
    interruptBook: jest.fn(async () => {}),
    addListener: jest.fn(() => ({ remove: jest.fn() })),
  },
}));
jest.mock('../../bookPreview/library', () => ({
  currentAdapter: () => require('../../bookPreview/adapter').bundled,
  enqueueBook: jest.fn(async (acquire: () => Promise<string>) => {
    await acquire();
    return { id: 7, name: 'Book' };
  }),
}));
jest.mock('../library', () => ({
  originalDirectory: () => '/private/book-originals',
  savedOriginal: jest.fn(),
  rememberOriginal: jest.fn(),
}));
jest.mock('@utils/backgroundDelay', () => ({
  backgroundDelay: jest.fn(async () => {}),
}));
jest.mock('@i18n/translations', () => ({ getString: (s: string) => s }));
const file = 'a'.repeat(64) + '.epub';
const path = '/private/book-originals/' + file;
const job = bookJob('Test', { source: 'z-library', id: '42', hash: 'abc' });
const context = { postWarning: jest.fn(), updateCheckpoint: jest.fn() };
const transfer = jest.mocked(NativeFile.transferBook!);
let meta: BackgroundTaskMetadata;
const update: TaskProgressUpdater = transform => {
  meta = transform(meta);
};
beforeEach(() => {
  jest.clearAllMocks();
  transfer.mockReset().mockResolvedValue(path);
  meta = {
    name: 'Test',
    isRunning: true,
    progress: undefined,
    progressText: '',
  };
});
it('retries a network failure, reports bytes and checkpoints only the verified local name', async () => {
  transfer
    .mockRejectedValueOnce({ code: 'BOOK_NETWORK' })
    .mockImplementationOnce(async () => {
      const progress = jest.mocked(NativeFile.addListener!).mock.calls[0][1];
      progress({ key: 'other', bytes: 20, total: 40 });
      expect(meta.progress).toBeUndefined();
      progress({ key: job.key, bytes: 20, total: 40 });
      expect(meta.progress).toBeCloseTo(0.425);
      return path;
    });
  await downloadBook(job, update, context);
  expect(transfer).toHaveBeenCalledTimes(2);
  expect(transfer).toHaveBeenCalledWith(
    job.key,
    'z-library',
    '/eapi/book/42/abc/file',
    'epub',
  );
  expect(context.updateCheckpoint).toHaveBeenCalledWith(file);
  expect(meta).toMatchObject({
    isRunning: false,
    progress: 1,
    completionText: 'bookPreview.ready',
  });
});
it('opens an existing download after a restart without another source request', async () => {
  jest.mocked(NativeFile.exists).mockResolvedValue(true);
  await downloadBook(job, update, { ...context, checkpoint: file });
  expect(transfer).not.toHaveBeenCalled();
  expect(enqueueBook).toHaveBeenCalledTimes(1);
});

it('reuses by checksum before requesting a second copy and keeps the stable queue key', async () => {
  const selected = bookJob('Test', {
    source: 'z-library',
    id: '42',
    hash: 'abc',
    checksum: 'a'.repeat(64),
  });
  expect(selected.key).toEqual(job.key);
  jest.mocked(savedOriginal).mockResolvedValueOnce(path);
  await downloadBook(selected, update, context);
  expect(transfer).not.toHaveBeenCalled();
  expect(enqueueBook).toHaveBeenCalledTimes(1);
});

it('refuses to import a different original than the source identified', async () => {
  const selected = bookJob('Test', {
    source: 'z-library',
    id: '42',
    hash: 'abc',
    checksum: 'c'.repeat(64),
  });
  await expect(downloadBook(selected, update, context)).rejects.toThrow(
    'bookSources.badFile',
  );
  expect(enqueueBook).not.toHaveBeenCalled();
  expect(context.updateCheckpoint).not.toHaveBeenCalled();
  expect(rememberOriginal).not.toHaveBeenCalled();
});
it('cancels an active transfer on pause without importing a partial file', async () => {
  const controller = new AbortController();
  transfer.mockImplementationOnce(async () => {
    controller.abort();
    return path;
  });
  await expect(
    downloadBook(job, update, { ...context, signal: controller.signal }),
  ).rejects.toThrow();
  expect(NativeFile.interruptBook).toHaveBeenCalledWith(job.key, false);
  expect(context.updateCheckpoint).not.toHaveBeenCalled();
  expect(enqueueBook).not.toHaveBeenCalled();
});
it.each(['BOOK_AUTH', 'BOOK_LIMIT', 'BOOK_CHALLENGE'])(
  'does not retry a source refusal or disclose credentials (%s)',
  async code => {
    transfer.mockRejectedValueOnce({ code, message: 'private' });
    const failed = downloadBook(job, update, context);
    await expect(failed).rejects.toBeInstanceOf(BookSourcePause);
    await expect(failed).rejects.toThrow(
      /^bookPreview\.(auth|limit|challenge)$/,
    );
    expect(transfer).toHaveBeenCalledTimes(1);
    expect(enqueueBook).not.toHaveBeenCalled();
  },
);
it('uses a fresh anonymous OPDS acquisition link and refuses a remote result as an original', async () => {
  const url = 'https://catalog.example.org/entries/a';
  const body =
    '<entry><title>A</title><link type="application/epub+zip" rel="http://opds-spec.org/acquisition" href="/a.epub?token=new"/></entry>';
  const entry = parseCatalog(body, url).entries[0];
  const selection = bookJob('A', {
    source: 'opds',
    page: url,
    edition: entry.downloads[0].id,
  });
  jest.mocked(NativeFile.opdsPage!).mockResolvedValue({ url, body });
  transfer.mockResolvedValueOnce('https://example.org/not-a-book');
  await expect(downloadBook(selection, update, context)).rejects.toThrow(
    'bookSources.invalidEpub',
  );
  expect(transfer).toHaveBeenCalledWith(
    selection.key,
    'opds',
    'https://catalog.example.org/a.epub?token=new',
    'epub',
  );
  expect(enqueueBook).not.toHaveBeenCalled();
});
it('only hands off verified imports on request and persists no credentials', async () => {
  const enqueueBookTranslation = jest.fn().mockResolvedValue('queued');
  await downloadBook(job, update, { ...context, enqueueBookTranslation });
  expect(enqueueBookTranslation).not.toHaveBeenCalled();
  const target = {
    provider: 'gtx' as const,
    language: 'ar',
    apiKey: 'never persist',
  };
  const explicit = bookJob('Test', job, target);
  expect(explicit.key).toBe(job.key);
  expect(JSON.stringify(explicit)).not.toContain('never persist');
  await downloadBook(explicit, update, { ...context, enqueueBookTranslation });
  expect(enqueueBookTranslation).toHaveBeenCalledWith(7, 'Book', {
    provider: 'gtx',
    language: 'ar',
  });
  expect(meta.completionText).toBe('bookSources.readyToTranslate');
});
it('keeps a successful import when the translation queue fails and skips failed imports', async () => {
  const enqueueBookTranslation = jest
    .fn()
    .mockRejectedValue(new Error('storage'));
  const explicit = bookJob('Test', job, { provider: 'gtx', language: 'ar' });
  await downloadBook(explicit, update, { ...context, enqueueBookTranslation });
  expect(meta.completionText).toBe('bookSources.readyWithoutTranslation');
  jest.mocked(enqueueBook).mockRejectedValueOnce(new Error('invalid'));
  await expect(
    downloadBook(explicit, update, { ...context, enqueueBookTranslation }),
  ).rejects.toThrow('bookPreview.importFailed');
  expect(enqueueBookTranslation).toHaveBeenCalledTimes(1);
});
it('keeps old EPUB identity and never resumes another format into a PDF task', async () => {
  const selected = bookJob('Test', { ...job, format: 'pdf', author: 'Writer' });
  expect(selected.key).not.toBe(job.key);
  expect(bookJob('Test', { ...job, format: 'epub' }).key).toBe(job.key);
  const pdf = path.replace('.epub', '.pdf');
  transfer.mockResolvedValueOnce(pdf);
  await downloadBook(selected, update, { ...context, checkpoint: file });
  expect(transfer).toHaveBeenCalledWith(
    selected.key,
    'z-library',
    '/eapi/book/42/abc/file',
    'pdf',
  );
  expect(context.updateCheckpoint).toHaveBeenCalledWith(
    file.replace('.epub', '.pdf'),
  );
  expect(enqueueBook).toHaveBeenCalledWith(
    expect.any(Function),
    expect.any(Function),
    undefined,
    { title: 'Test', author: 'Writer' },
  );
  transfer.mockResolvedValueOnce(path);
  await expect(downloadBook(selected, update, context)).rejects.toThrow(
    'bookSources.invalidBook',
  );
});
