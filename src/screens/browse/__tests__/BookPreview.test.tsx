import { Fragment } from 'react';
import { Alert } from 'react-native';
import DeviceInfo from 'react-native-device-info';
import { act } from '@testing-library/react-native';
import BookTranslationAction from '@components/translation/BookTranslationAction';
import { render, screen, fireEvent, waitFor } from '@test-utils';
import NativeFile from '@modules/native-file';
import BookPreview from '../BookPreview';
import { savedOriginal, existingBook } from '@services/books/library';
import { activeCatalogs, currentAdapter } from '@services/books/repository';
import directory from '../../../../book-adapters/index.json';
import french from '../../../../book-adapters/ebooksgratuits.json';
import published from '../../../../book-adapters/z-library.json';
jest.mock('@services/books/library', () => ({
  savedOriginal: jest.fn().mockResolvedValue(undefined),
  existingBook: jest.fn(),
}));
const mockEnqueue = jest.fn().mockResolvedValue('queued');
const mockTranslate = jest.fn().mockResolvedValue('queued');
let mockEnabled = false;
jest.mock('@hooks/persisted/useTranslateSettings', () => ({
  useTranslateSettings: () => ({
    translateEnabled: mockEnabled,
    translateProvider: 'gtx',
    translateTargetLanguage: 'ar',
  }),
  initialTranslateSettings: { translateTargetLanguage: 'ar' },
}));
jest.mock('@utils/showToast', () => ({ showToast: jest.fn() }));
jest.mock('@services/translate/providerConfig', () => ({
  getProviderConfig: () => ({}),
}));
jest.mock('@utils/translate', () => ({
  translateSummary: jest.fn(async () => 'نبذة'),
}));
jest.mock('@services/backgroundTasks', () => ({
  backgroundTasks: {
    enqueueBook: (job: unknown) => mockEnqueue(job),
    enqueueBookTranslation: (...args: unknown[]) => mockTranslate(...args),
  },
}));
jest.mock('@hooks/persisted/useBackgroundTasks', () => ({
  useBackgroundTasks: () => 0,
}));

jest.mock('@screens/novel/NovelContext', () => ({}));
jest.mock('@components', () => ({
  SafeAreaView: require('react-native').View,
  Appbar: () => null,
}));
jest.mock('@i18n/translations', () => ({ getString: (key: string) => key }));
jest.mock('@hooks/persisted', () => ({ useTheme: () => ({}) }));
jest.mock('react-native-webview', () => ({ WebView: () => null }));
jest.mock('@modules/native-file', () => ({
  __esModule: true,
  default: { bookPreview: jest.fn(), opdsPage: jest.fn() },
}));
jest.mock('@react-navigation/native', () => ({ useIsFocused: () => true }));
const mockLastImport = jest.fn((id?: number) => ({
  id: id ?? 10,
  name: 'Previous import',
}));
jest.mock('@services/bookPreview/library', () => ({
  currentAdapter: () => require('@services/books/repository').currentAdapter(),
  lastImportKey: 'preview.book.last',
  lastImport: (id?: number) => mockLastImport(id),
  enqueueBook: async (acquire: () => Promise<string>) => {
    await acquire();
    return { id: 10, name: 'Austen' };
  },
  verifyImport: async () => ({
    id: 10,
    name: 'Austen',
    pluginId: 'local',
    path: 'local/10',
    cover: null,
  }),
}));

const request = jest.mocked(NativeFile.bookPreview!);
const novel = {
  id: 12,
  hash: 'abc',
  title: 'Austen',
  author: 'Jane',
  extension: 'epub',
};
beforeEach(() => {
  jest
    .mocked(DeviceInfo.getBundleId)
    .mockReturnValue('com.rajarsheechatterjee.LNReader');
  mockEnabled = false;
  mockTranslate.mockClear();
});
afterEach(() => {
  jest.restoreAllMocks();
});
it('keeps the previous import lookup out of the search typing path', () => {
  mockLastImport.mockClear();
  start();
  expect(mockLastImport).toHaveBeenCalled();
  mockLastImport.mockClear();
  const input = screen.getByLabelText('bookSources.searchHint');
  for (const value of ['A', 'Au', 'Aus']) fireEvent.changeText(input, value);
  expect(mockLastImport).not.toHaveBeenCalled();
});

function start() {
  request.mockReset();
  mockEnqueue.mockClear();
  const navigate = jest.fn();
  render(
    <BookPreview navigation={{ navigate } as never} route={{} as never} />,
    { wrapper: Fragment },
  );
  return navigate;
}

it('keeps source updates but hides preview labels and test imports in the personal APK', () => {
  start();
  expect(screen.getByText('bookPreview.update')).toBeTruthy();
  expect(screen.queryByText('bookPreview.preview')).toBeNull();
  expect(screen.queryByText('bookSources.diagnostics')).toBeNull();
  expect(screen.queryByText('bookPreview.control')).toBeNull();
});

it('retains source diagnostics in the separate preview APK', async () => {
  jest
    .mocked(DeviceInfo.getBundleId)
    .mockReturnValue('com.rajarsheechatterjee.LNReader.preRelease');
  start();
  expect(screen.getByText('bookPreview.preview')).toBeTruthy();
  fireEvent.press(screen.getByText('bookSources.diagnostics'));
  await screen.findByText('bookPreview.control');
});

it('refreshes sources, rolls the primary adapter back offline and opens an installed OPDS feed', async () => {
  const response = (pkg: unknown) =>
    ({ ok: true, text: async () => JSON.stringify(pkg, null, 2) }) as Response;
  const get = jest
    .spyOn(global, 'fetch')
    .mockResolvedValueOnce(response(directory))
    .mockResolvedValueOnce(response(published))
    .mockResolvedValueOnce(response(french));
  const catalog = jest.mocked(NativeFile.opdsPage!);
  catalog.mockResolvedValueOnce({
    url: french.url,
    body: '<feed><title>French classics</title><entry><title>Five weeks in a balloon</title><link title="EPUB" type="application/epub+zip" rel="http://opds-spec.org/acquisition" href="/book.epub"/></entry></feed>',
  });
  start();
  fireEvent.press(screen.getByLabelText('bookSources.manageSources'));
  fireEvent.press(await screen.findByText('bookSources.sourceCheck'));
  await screen.findByText('bookSources.sourceChecked');
  fireEvent.press(screen.getByText('bookSources.sourceUpdate'));
  fireEvent.press(await screen.findByText('bookSources.sourceRollback'));
  await screen.findByText('bookSources.sourceRestore');
  expect(currentAdapter().version).toBe(2);
  expect(get).toHaveBeenCalledTimes(2);
  fireEvent.press(screen.getAllByText('bookSources.sourceInstall')[0]);
  fireEvent.press(await screen.findByText('bookSources.sourceBrowse'));
  await screen.findByText('Five weeks in a balloon');
  expect(activeCatalogs()).toEqual([french]);
  expect(catalog).toHaveBeenCalledWith(french.url);
  expect(request).not.toHaveBeenCalled();
  expect(mockEnqueue).not.toHaveBeenCalled();
  fireEvent.press(screen.getByText('bookSources.sourceMore'));
  fireEvent.press(await screen.findByText('bookSources.sourceRemove'));
  await screen.findByText('bookSources.sourceRemoved');
  expect(activeCatalogs()).toEqual([]);
  expect(get).toHaveBeenCalledTimes(3);
  catalog.mockClear();
});

it('requires a deliberate download action and opens the verified local record', async () => {
  const navigate = start();
  request
    .mockResolvedValueOnce(JSON.stringify({ books: [novel] }))
    .mockResolvedValueOnce(JSON.stringify({ book: novel }));
  fireEvent.changeText(
    screen.getByLabelText('bookSources.searchHint'),
    'Austen',
  );
  fireEvent.press(screen.getByText('bookPreview.search'));
  fireEvent.press(await screen.findByText('Austen'));
  const download = await screen.findByText('bookPreview.download');
  expect(screen.queryByText('bookSources.downloadTranslate')).toBeNull();
  expect(request).toHaveBeenCalledTimes(2);
  fireEvent.press(download);
  await screen.findByText('bookSources.queueAdded');
  expect(mockEnqueue).toHaveBeenCalledWith(
    expect.objectContaining({
      source: 'z-library',
      id: '12',
      hash: 'abc',
      title: 'Austen',
    }),
  );
  fireEvent.press(screen.getByText('bookPreview.back'));
  fireEvent.press(await screen.findByText('bookPreview.open'));
  await waitFor(() =>
    expect(navigate).toHaveBeenCalledWith('ReaderStack', {
      screen: 'Novel',
      params: expect.objectContaining({ isLocal: true, path: 'local/10' }),
    }),
  );
  expect(request).toHaveBeenCalledTimes(2);
});

it('translates a catalog summary independently and asks before scheduling a book', async () => {
  mockEnabled = true;
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  start();
  request
    .mockResolvedValueOnce(JSON.stringify({ books: [novel] }))
    .mockResolvedValueOnce(
      JSON.stringify({ book: { ...novel, description: '<p>A novel.</p>' } }),
    );
  fireEvent.press(screen.getByText('bookPreview.popular'));
  await screen.findByText('Austen');
  fireEvent.press(screen.getByLabelText('bookSources.gridView'));
  fireEvent.press(await screen.findByText('Austen'));
  await screen.findByText('A novel.');
  fireEvent.press(screen.getByLabelText('novelScreen.translateSummary'));
  await screen.findByText('نبذة');
  fireEvent.press(screen.getByText('bookSources.downloadTranslate'));
  expect(mockEnqueue).not.toHaveBeenCalled();
  expect(alert.mock.calls[0][2]?.[0].style).toBe('cancel');
  await act(async () => {
    alert.mock.calls[0][2]?.[1].onPress?.();
  });
  expect(mockEnqueue).toHaveBeenCalledWith(
    expect.objectContaining({
      source: 'z-library',
      translation: { provider: 'gtx', language: 'ar' },
    }),
  );
  expect(mockTranslate).not.toHaveBeenCalled();
});

it('only queues the selected chapters of an existing local book', async () => {
  mockEnabled = true;
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const clear = jest.fn();
  render(
    <BookTranslationAction
      title="Austen"
      novelId={10}
      selection={[8, 24]}
      onQueued={clear}
    />,
    { wrapper: Fragment },
  );
  fireEvent.press(screen.getByLabelText('bookSources.translateSelected'));
  expect(mockTranslate).not.toHaveBeenCalled();
  await act(async () => {
    alert.mock.calls[0][2]?.[1].onPress?.();
  });
  expect(mockTranslate).toHaveBeenCalledWith(
    10,
    'Austen',
    { provider: 'gtx', language: 'ar' },
    [8, 24],
  );
  expect(clear).toHaveBeenCalled();
});

it('reports a login requirement without exposing private error details or retrying', async () => {
  start();
  request.mockRejectedValueOnce({
    code: 'BOOK_AUTH',
    message: 'private account information',
  });
  fireEvent.press(screen.getByText('bookPreview.check'));
  await screen.findByText('bookPreview.auth');
  expect(screen.queryByText(/private account/)).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
});

it('keeps the original search filters on subsequent pages and opens a saved edition without charging another download', async () => {
  const navigate = start();
  request
    .mockResolvedValueOnce(
      JSON.stringify({
        books: [novel],
        pagination: { current: 1, total_pages: 2 },
      }),
    )
    .mockResolvedValueOnce(
      JSON.stringify({
        books: [novel],
        pagination: { current: 2, total_pages: 2 },
      }),
    )
    .mockResolvedValueOnce(JSON.stringify({ book: novel }));
  fireEvent.changeText(
    screen.getByLabelText('bookSources.searchHint'),
    'Austen',
  );
  fireEvent.press(screen.getByText('bookSources.arabicFilter'));
  fireEvent.press(screen.getByText('bookPreview.search'));
  await screen.findByText('bookPreview.more');
  fireEvent.press(screen.getByText('bookSources.englishFilter'));
  fireEvent.press(screen.getByText('bookPreview.more'));
  expect(request).toHaveBeenCalledTimes(2);
  await screen.findByText('bookPreview.previous');
  expect(screen.queryByText('bookPreview.more')).toBeNull();
  expect(request.mock.calls[1][1]).toMatchObject({
    page: '2',
    'languages[]': 'arabic',
    'extensions[]': 'epub',
  });
  jest.mocked(savedOriginal).mockResolvedValueOnce('/private/saved.epub');
  jest
    .mocked(existingBook)
    .mockResolvedValueOnce({ id: 10 } as Awaited<
      ReturnType<typeof existingBook>
    >);
  fireEvent.press(screen.getByText('Austen'));
  fireEvent.press(await screen.findByText('bookSources.localEdition'));
  await waitFor(() => expect(navigate).toHaveBeenCalled());
  expect(mockEnqueue).not.toHaveBeenCalled();
});

it('opens an OPDS catalog, follows a relative link and queues a public edition without using the signed-in source', async () => {
  start();
  const catalog = jest.mocked(NativeFile.opdsPage!);
  catalog
    .mockResolvedValueOnce({
      url: 'https://catalog.example.org/feed',
      body: '<feed><title>Catalog</title><entry><title>Fiction</title><link rel="subsection" type="application/atom+xml" href="/fiction"/></entry></feed>',
    })
    .mockResolvedValueOnce({
      url: 'https://catalog.example.org/fiction',
      body: '<feed><title>Novels</title><entry><title>Frankenstein</title><link title="EPUB" type="application/epub+zip" rel="http://opds-spec.org/acquisition" href="/a.epub?token=private"/></entry></feed>',
    });
  fireEvent.press(screen.getByText('bookSources.catalog'));
  fireEvent.press(screen.getByText('bookSources.gutenberg'));
  fireEvent.press(await screen.findByText('bookSources.section'));
  fireEvent.press(await screen.findByText('bookPreview.download'));
  await screen.findByText('bookSources.queueAdded');
  expect(mockEnqueue).toHaveBeenLastCalledWith(
    expect.objectContaining({
      source: 'opds',
      page: 'https://catalog.example.org/fiction',
      title: 'Frankenstein',
    }),
  );
  expect(JSON.stringify(mockEnqueue.mock.calls.at(-1))).not.toContain(
    'private',
  );
  expect(request).not.toHaveBeenCalled();
});
