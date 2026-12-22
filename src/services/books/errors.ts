import { getString } from '@i18n/translations';

// The UI and the background worker must not display arbitrary source messages.
export function bookFailure(error: unknown) {
  const code = (error as { code?: string })?.code;
  if (code === 'BOOK_AUTH') return getString('bookPreview.auth');
  if (code === 'BOOK_CHALLENGE') return getString('bookPreview.challenge');
  if (code === 'BOOK_LIMIT') return getString('bookPreview.limit');
  if (code === 'BOOK_NETWORK') return getString('bookPreview.network');
  if (
    code === 'BOOK_UNAVAILABLE' ||
    (error instanceof Error && error.message === 'unavailable')
  ) {
    return getString('bookPreview.unavailable');
  }
  if (error instanceof Error && error.message === 'import') {
    return getString('bookPreview.importFailed');
  }
  return getString('bookPreview.invalid');
}

export class BookSourcePause extends Error {}
