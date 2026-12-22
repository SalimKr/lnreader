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
import { originalDirectory, savedOriginal, rememberOriginal } from './library';
import { bookFailure, BookSourcePause } from './errors';
import type { BookJob } from './jobs';
import { originalName } from './formats';
import { resolveEdition } from './opds';

export function fetchCatalog(url: string) {
  if (!NativeFile.opdsPage) throw new Error('catalog');
  return NativeFile.opdsPage(url);
}

export async function downloadBook(
  job: BookJob,
  update: TaskProgressUpdater,
  context: BackgroundTaskExecutionContext,
) {
  const { checkpoint, signal } = context;
  const format = job.format ?? 'epub';
  const check = () => {
    if (signal?.aborted) throw new Error('cancelled');
  };
  const status = (progressText: string, progress?: number) =>
    update(meta => ({ ...meta, isRunning: true, progressText, progress }));
  const original = async () => {
    check();
    if (
      checkpoint &&
      originalName(checkpoint, format) &&
      (job.source !== 'z-library' ||
        !job.checksum ||
        checkpoint === job.checksum + '.' + format)
    ) {
      const path = originalDirectory() + '/' + checkpoint;
      if (await NativeFile.exists(path)) return path;
    }
    if (job.source === 'z-library') {
      const local = await savedOriginal(job);
      if (local) {
        status(getString('bookSources.localCopy'), 0.85);
        return local;
      }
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
          path = await NativeFile.transferBook(
            job.key,
            job.source,
            ref,
            format,
          );
        } catch (error) {
          check();
          const code = (error as { code?: string })?.code;
          if (
            job.source === 'z-library' &&
            (code === 'BOOK_AUTH' ||
              code === 'BOOK_CHALLENGE' ||
              code === 'BOOK_LIMIT')
          ) {
            throw new BookSourcePause(bookFailure(error));
          }
          if (code !== 'BOOK_NETWORK') {
            throw new Error(bookFailure(error));
          }
          await throwIfOffline();
          if (attempt >= 2) throw new Error(bookFailure(error));
          await backgroundDelay(2000 * 2 ** attempt, signal);
          continue;
        }
        check();
        const name = path.split('/').pop() ?? '';
        if (
          !originalName(name, format) ||
          path !== originalDirectory() + '/' + name
        ) {
          throw new Error(
            getString(
              format === 'epub'
                ? 'bookSources.invalidEpub'
                : 'bookSources.invalidBook',
            ),
          );
        }
        if (job.source === 'z-library') {
          if (job.checksum && name !== job.checksum + '.' + format) {
            throw new Error(getString('bookSources.badFile'));
          }
          rememberOriginal(job, name);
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
      { title: job.title, author: job.author },
    );
    check();
    // The verified book stays usable even if scheduling translation fails.
    // Wait for queue persistence only. The translation worker runs independently.
    let message:
      | 'bookPreview.ready'
      | 'bookSources.readyToTranslate'
      | 'bookSources.readyWithoutTranslation' = 'bookPreview.ready';
    if (job.translation) {
      message = 'bookSources.readyWithoutTranslation';
      try {
        if (
          await context.enqueueBookTranslation?.(
            book.id,
            book.name,
            job.translation,
          )
        ) {
          message = 'bookSources.readyToTranslate';
        }
      } catch {
        // Completion tells the reader how to retry without another transfer.
      }
      check();
    }
    update(meta => ({
      ...meta,
      isRunning: false,
      progress: 1,
      completionText: getString(message, { title: book.name }),
    }));
  } catch {
    throw new Error(getString('bookPreview.importFailed'));
  }
}
