import { Fragment } from 'react';
import { render, screen, fireEvent, waitFor } from '@test-utils';
import NativeFile from '@modules/native-file';
import BookPreview from '../BookPreview';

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
  default: { bookPreview: jest.fn() },
}));
jest.mock('@services/bookPreview/library', () => ({
  currentAdapter: () => require('@services/bookPreview/adapter').bundled,
  lastImport: () => undefined,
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
    .mockResolvedValueOnce(JSON.stringify({ book: novel }))
    .mockResolvedValueOnce('/local/abc.epub');
  fireEvent.press(screen.getByText('bookPreview.search'));
  fireEvent.press(await screen.findByText('Austen'));
  const download = await screen.findByText('bookPreview.download');
  expect(request).toHaveBeenCalledTimes(2);
  fireEvent.press(download);
  fireEvent.press(await screen.findByText('bookPreview.open'));
  await waitFor(() =>
    expect(navigate).toHaveBeenCalledWith('ReaderStack', {
      screen: 'Novel',
      params: expect.objectContaining({ isLocal: true, path: 'local/10' }),
    }),
  );
  expect(request).toHaveBeenCalledTimes(3);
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
