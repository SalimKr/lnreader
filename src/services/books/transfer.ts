import NativeFile from '@modules/native-file';
import { getString } from '@i18n/translations';
import { backgroundDelay } from '@utils/backgroundDelay';
import { throwIfOffline } from '../backgroundTasks/connectivity';
import type {
  BackgroundTaskExecutionContext,
  TaskProgressUpdater,
} from '../backgroundTasks/contracts';
import { currentAdapter, enqueueBook } from '../bookPreview/library';
import { detailPath } from '../bookPreview/adapter';
import { originalDirectory } from './library';
import type { BookJob } from './jobs';
import { resolveEdition } from './opds';

export function fetchCatalog(url: string) {
  if (!NativeFile.opdsPage) throw new Error('catalog');
  return NativeFile.opdsPage(url);
}

export function transferFailure(error: unknown) {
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

export async function downloadBook(
  job: BookJob,
  update: TaskProgressUpdater,
  context: BackgroundTaskExecutionContext,
) {
  const { checkpoint, signal } = context;
  const check = () => {
    if (signal?.aborted) throw new Error('cancelled');
  };
  const status = (progressText: string, progress?: number) =>
    update(meta => ({ ...meta, isRunning: true, progressText, progress }));
  const original = async () => {
    check();
    if (checkpoint && /^[a-f0-9]{64}\.epub$/.test(checkpoint)) {
      const path = originalDirectory() + '/' + checkpoint;
      if (await NativeFile.exists(path)) return path;
    }
    const abort = () => {
      void NativeFile.interruptBook?.(job.key, false).catch(() => {});
    };
    const subscription = NativeFile.addListener?.(
      'BookTransferProgress',
      ({ key, bytes, total }) => {
        if (key !== job.key || signal?.aborted) return;
        const size = (bytes / 1048576).toFixed(2) + ' MiB';
        status(
          getString('bookSources.transferProgress', { size }),
          total > 0 ? Math.min(1, bytes / total) * 0.85 : undefined,
        );
      },
    );
    signal?.addEventListener('abort', abort);
    try {
      for (let attempt = 0; ; attempt++) {
        check();
        status(
          getString(
            attempt ? 'bookSources.retryBook' : 'bookSources.preparingBook',
          ),
        );
        let path: string;
        try {
          const ref =
            job.source === 'z-library'
              ? detailPath(currentAdapter(), job) + '/file'
              : await resolveEdition(job.page, job.edition, fetchCatalog);
          check();
          if (!NativeFile.transferBook) throw new Error('unavailable');
          path = await NativeFile.transferBook(job.key, job.source, ref);
        } catch (error) {
          check();
          if ((error as { code?: string })?.code !== 'BOOK_NETWORK') {
            throw new Error(transferFailure(error));
          }
          await throwIfOffline();
          if (attempt >= 2) throw new Error(transferFailure(error));
          await backgroundDelay(2000 * 2 ** attempt, signal);
          continue;
        }
        check();
        const name = path.split('/').pop() ?? '';
        if (
          !/^[a-f0-9]{64}\.epub$/.test(name) ||
          path !== originalDirectory() + '/' + name
        ) {
          throw new Error(getString('bookSources.invalidEpub'));
        }
        await context.updateCheckpoint(name);
        return path;
      }
    } finally {
      signal?.removeEventListener('abort', abort);
      subscription?.remove();
    }
  };
  const path = await original();
  check();
  status(getString('bookPreview.importing'), 0.85);
  try {
    const book = await enqueueBook(
      async () => path,
      transform =>
        update(meta => {
          const changed = transform({
            ...meta,
            progress: 0,
            progressText: undefined,
          });
          return {
            ...changed,
            progress: 0.85 + 0.15 * (changed.progress ?? 0),
            progressText: changed.progressText
              ? getString('bookSources.importingBook', {
                  detail: changed.progressText,
                })
              : getString('bookPreview.importing'),
          };
        }),
      signal,
    );
    check();
    update(meta => ({
      ...meta,
      isRunning: false,
      progress: 1,
      completionText: getString('bookPreview.ready', { title: book.name }),
    }));
  } catch {
    throw new Error(getString('bookPreview.importFailed'));
  }
}
