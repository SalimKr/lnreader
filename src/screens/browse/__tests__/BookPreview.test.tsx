import { Fragment } from 'react';
import { render, screen, fireEvent, waitFor } from '@test-utils';
import NativeFile from '@modules/native-file';
import BookPreview from '../BookPreview';
import { savedOriginal, existingBook } from '@services/books/library';
jest.mock('@services/books/library', () => ({
  savedOriginal: jest.fn().mockResolvedValue(undefined),
  existingBook: jest.fn(),
}));
const mockEnqueue = jest.fn().mockResolvedValue('queued');
jest.mock('@services/backgroundTasks', () => ({
  backgroundTasks: { enqueueBook: (job: unknown) => mockEnqueue(job) },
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
jest.mock('@services/bookPreview/library', () => ({
  currentAdapter: () => require('@services/bookPreview/adapter').bundled,
  lastImport: () => ({ id: 10, name: 'Austen' }),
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
