import { NOVEL_STORAGE } from '@utils/Storages';
import { getPlugin } from '@plugins/pluginManager';
import { fetchPluginChapter } from '@services/plugin/fetch';
import { getString } from '@i18n/translations';
import { getChapter } from '@database/queries/ChapterQueries';
import { getNovelById } from '@database/queries/NovelQueries';
import type {
  BackgroundTask,
  BackgroundTaskExecutionContext,
  TaskProgressUpdater,
} from '@services/backgroundTasks/contracts';
import NativeFile from '@modules/native-file';
import { getMMKVObject } from '@utils/mmkv/mmkv';
import {
  TRANSLATE_SETTINGS,
  TranslateSettings,
  initialTranslateSettings,
} from '@hooks/persisted/useTranslateSettings';
import { findCachedTranslation, translationKey } from './translationCache';
import { GtxCooldownError } from './providers/gtxQueue';
import { translateForStorage } from './translateForStorage';
import { NoTranslatableTextError } from './types';
import {
  OfflineError,
  throwIfOffline,
} from '@services/backgroundTasks/connectivity';

export const translateNovel = async (
  {
    novelId,
    chapterIds,
    bookTarget,
  }: Extract<BackgroundTask, { name: 'TRANSLATE_NOVEL' }>['data'],
  setMeta: TaskProgressUpdater,
  { signal }: BackgroundTaskExecutionContext,
) => {
  setMeta(meta => ({
    ...meta,
    isRunning: true,
  }));

  const novel = await getNovelById(novelId);
  if (!novel) {
    throw new Error('Novel not found: ' + novelId);
  }

  const settings =
    getMMKVObject<TranslateSettings>(TRANSLATE_SETTINGS) ??
    initialTranslateSettings;
  // Never redirect an approved book to a different provider on retry.
  if (
    bookTarget &&
    (!settings.translateEnabled ||
      (settings.translateProvider ?? 'gtx') !== bookTarget.provider)
  ) {
    throw new Error(getString('bookSources.translationUnavailable'));
  }
  const translateSettings = bookTarget
    ? { ...settings, translateTargetLanguage: bookTarget.language }
    : settings;
  if (!translateSettings.translateEnabled) {
    throw new Error('Translation is not enabled in settings.');
  }

  const plugin = getPlugin(novel.pluginId);

  const total = chapterIds.length;
  let next = 0;
  let completed = 0;
  const failures: string[] = [];
  let cached = 0;
  let skipped = 0;

  const translateOne = async (
    chapter: Awaited<ReturnType<typeof getChapter>>,
  ) => {
    if (!chapter || chapter.novelId !== novelId) {
      throw new Error('Chapter unavailable');
    }
    // The menu requests downloaded chapters only, even when all IDs were selected.
    if (novel.pluginId !== 'local' && !chapter.isDownloaded) {
      skipped++;
      return;
    }
    const key = translationKey(novel, chapter.id, translateSettings);
    if (await findCachedTranslation(key)) {
      cached++;
      return;
    }

    const filePath = `${NOVEL_STORAGE}/${novel.pluginId}/${novel.id}/${chapter.id}/index.html`;
    let text: string;
    if (await NativeFile.exists(filePath)) {
      text = await NativeFile.readFile(filePath);
    } else if (novel.pluginId !== 'local' && plugin) {
      try {
        text = await fetchPluginChapter(plugin, chapter.path, signal);
      } catch (error) {
        if (!signal?.aborted) await throwIfOffline();
        throw error;
      }
    } else {
      throw new Error('Downloaded chapter unavailable');
    }
    await translateForStorage(key, text, translateSettings, signal, message => {
      setMeta(meta => ({ ...meta, progressText: message }));
    });
  };

  // Claim work only when a worker is ready. A long Google cooldown must never
  // exhaust a lock timeout for chapters which have not even started.
  const work = async () => {
    while (next < total) {
      if (signal?.aborted) throw new Error('Translation cancelled');
      const chapterId = chapterIds[next++];
      let label = '#' + chapterId;
      try {
        const chapter = await getChapter(chapterId);
        if (chapter?.novelId === novelId && chapter.name) {
          label += ' ' + chapter.name.replace(/\s+/g, ' ');
        }
        await translateOne(chapter);
      } catch (error) {
        if (
          signal?.aborted ||
          error instanceof GtxCooldownError ||
          error instanceof OfflineError
        ) {
          throw error;
        }
        if (
          novel.pluginId === 'local' &&
          error instanceof NoTranslatableTextError
        ) {
          skipped++;
        } else {
          failures.push(
            `${label} — ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      completed++;
      setMeta(meta => ({
        ...meta,
        progress: completed / total,
        progressText: getString('notifications.TRANSLATE_NOVEL_PROGRESS', {
          current: completed,
          total,
        }),
      }));
    }
  };
  const workers =
    (translateSettings.translateProvider ?? 'gtx') === 'gtx' ? 1 : 4;
  await Promise.all(Array.from({ length: Math.min(workers, total) }, work));
  const summary = getString(
    novel.pluginId === 'local' || failures.length
      ? 'bookSources.translationCounts'
      : 'translation.summary',
    {
      translated: total - cached - skipped - failures.length,
      cached,
      skipped,
      failed: failures.length,
    },
  );
  if (failures.length) throw new Error([summary, ...failures].join('\n'));
  setMeta(meta => ({
    ...meta,
    progress: 1,
    progressText: summary,
    completionText: summary,
    isRunning: false,
  }));
};
