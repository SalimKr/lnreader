import NativeFile from '@modules/native-file';
import { downloadBook } from '../transfer';
import { bookJob } from '../jobs';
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
    return { name: 'Book' };
  }),
}));
jest.mock('../library', () => ({
  originalDirectory: () => '/private/book-originals',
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
    await expect(downloadBook(job, update, context)).rejects.toThrow(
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
  );
  expect(enqueueBook).not.toHaveBeenCalled();
});
