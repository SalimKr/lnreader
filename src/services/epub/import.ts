import dayjs from 'dayjs';
import { getNovelByPath } from '@database/queries/NovelQueries';
import { getString } from '@i18n/translations';
import { MMKVStorage } from '@utils/mmkv/mmkv';
import {
  bookFolder,
  existingBook,
  originalDirectory,
  originalKey,
} from '@services/books/library';
import { plainDescription } from './description';
import { copyAssets, epubPath } from './assets';
import { dbManager } from '@database/db';
import { novelSchema, chapterSchema } from '@database/schema';
import type {
  BackgroundTaskMetadata,
  EpubImportFile,
  TaskProgressUpdater,
} from '@services/backgroundTasks/contracts';
import NativeFile from '@modules/native-file';
import NativeZipArchive from '@modules/native-zip-archive';
import { epub } from '@modules/nitro-epub';
import { bookFormat, type BookFormat } from '../books/formats';
import { prepareDocument } from '../books/documents';
import { createImportProgressReporter } from './importProgress';

let sequence = 0;
let tail = Promise.resolve();

// The Android document picker and source downloads share a content-addressed
// original. Keep copies of picker files on platforms without the native helper.
async function preserve(uri: string, token: string, format: BookFormat) {
  if (format !== 'epub') {
    if (!NativeFile.preserveDocument) {
      throw new Error(getString('bookSources.invalidBook'));
    }
    return NativeFile.preserveDocument(uri, format).catch(() => {
      throw new Error(getString('bookSources.invalidBook'));
    });
  }
  if (NativeFile.preserveEpub) {
    try {
      return await NativeFile.preserveEpub(uri);
    } catch (error) {
      if ((error as { code?: string }).code === 'INVALID_EPUB') {
        throw new Error(getString('bookSources.invalidEpub'));
      }
      throw error;
    }
  }
  const dir = originalDirectory();
  await NativeFile.mkdir(dir);
  const file = dir + '/' + token + '.epub';
  await NativeFile.copyFile(uri, file);
  return file;
}

async function discardPending(id: number, pending: string) {
  const removed = await dbManager.writeRaw(async tx => {
    const owned = await tx.execute(
      "SELECT id FROM Novel WHERE id=? AND path=? AND pluginId='local' AND isLocal=1 AND inLibrary=0",
      [id, pending],
    );
    if (!owned.rows?.length) return false;
    await tx.execute('DELETE FROM Chapter WHERE novelId=?', [id]);
    await tx.execute('DELETE FROM Novel WHERE id=?', [id]);
    return true;
  });
  if (removed) await NativeFile.unlink(bookFolder(id)).catch(() => {});
}

async function importOne(
  { uri, filename, title, author }: EpubImportFile,
  setMeta: TaskProgressUpdater,
  signal?: AbortSignal,
): Promise<number> {
  const check = () => {
    if (signal?.aborted) throw new Error('cancelled');
  };
  check();
  setMeta(meta => ({ ...meta, isRunning: true, progress: 0 }));
  const token = Date.now() + '-' + ++sequence;
  const format = bookFormat(filename.split('.').pop() ?? '') ?? 'epub';
  const file = await preserve(uri, token, format);
  const existing = await existingBook(file);
  if (existing) return existing.id;
  const key = originalKey(file);
  const pending = 'epub-pending/' + key;
  const stale = getNovelByPath(pending, 'local');
  if (stale?.isLocal && !stale.inLibrary) {
    await discardPending(stale.id, pending);
  }
  const root = NativeFile.ExternalCachesDirectoryPath + '/epub-' + token;
  let ownedId: number | undefined;
  try {
    await NativeFile.mkdir(root);
    if (format === 'epub') {
      await NativeZipArchive.unzip(file, root);
    } else {
      setMeta(meta => ({
        ...meta,
        progressText: getString('bookSources.preparingFormat', {
          format: format.toUpperCase(),
        }),
      }));
    }
    check();
    const novel =
      format === 'epub'
        ? await epub.parseNovelAndChapters(root)
        : await prepareDocument(file, format, root, check).catch(() => {
            check();
            throw new Error(getString('bookSources.invalidBook'));
          });
    check();
    if (!novel.chapters?.length) {
      throw new Error(getString('bookSources.invalidEpub'));
    }
    const { insertId: id } = await dbManager.write(async tx =>
      tx
        .insert(novelSchema)
        .values({
          pluginId: 'local',
          isLocal: true,
          inLibrary: false,
          path: pending,
          name:
            novel.name?.trim() ||
            title ||
            filename.replace(/\.(epub|pdf|mobi|azw3|txt)$/i, '') ||
            filename,
          author: novel.author || author || '',
          artist: novel.artist || '',
          summary: plainDescription(novel.summary || ''),
        })
        .run(),
    );
    if (!id) {
      throw new Error(getString('advancedSettingsScreen.novelInsertFailed'));
    }
    ownedId = id;
    const folder = bookFolder(id);
    await NativeFile.mkdir(folder);
    setMeta(meta => ({
      ...meta,
      progressText: getString('advancedSettingsScreen.importStaticFiles'),
    }));
    const assets = await copyAssets(
      root,
      folder,
      [...novel.imagePaths, ...novel.cssPaths, novel.cover || ''],
      check,
    );
    const cover = assets.uri(novel.cover || '');
    const report = createImportProgressReporter(setMeta);
    const releaseTime = dayjs().toISOString();
    for (const [position, chapter] of novel.chapters.entries()) {
      check();
      const path = epubPath(root, chapter.path);
      const text = await NativeFile.readFile(path);
      const name =
        chapter.name?.trim() || path.slice(path.lastIndexOf('/') + 1);
      const { insertId } = await dbManager.write(async tx =>
        tx
          .insert(chapterSchema)
          .values({
            novelId: id,
            name,
            path: folder + '/' + position,
            position,
            releaseTime,
            isDownloaded: true,
          })
          .run(),
      );
      if (!insertId) {
        throw new Error(
          getString('advancedSettingsScreen.chapterInsertFailed'),
        );
      }
      const dest = folder + '/' + insertId;
      await NativeFile.mkdir(dest);
      await NativeFile.writeFile(
        dest + '/index.html',
        text.trim() ? assets.link(chapter.path, text) : '<p></p>',
      );
      report(position + 1, novel.chapters.length, name);
    }
    await NativeFile.writeFile(folder + '/.original', key);
    check();
    MMKVStorage.set(key, id);
    // Publish the finished book and Local category together, without holding a
    // database transaction across native file I/O.
    await dbManager.writeRaw(async tx => {
      await tx.execute(
        'INSERT INTO NovelCategory (novelId,categoryId) VALUES (?,2)',
        [id],
      );
      await tx.execute(
        'UPDATE Novel SET path=?,cover=?,inLibrary=1 WHERE id=?',
        [folder, cover, id],
      );
    });
    return id;
  } catch (error) {
    if (ownedId) {
      await discardPending(ownedId, pending);
    }
    throw error;
  } finally {
    await NativeFile.unlink(root).catch(() => {});
  }
}

// Serialize imports from both entry points, independently of the translation queue.
export function importEpub(
  file: EpubImportFile,
  setMeta: TaskProgressUpdater,
  signal?: AbortSignal,
) {
  const result = tail.then(() => importOne(file, setMeta, signal));
  tail = result.then(
    () => {},
    () => {},
  );
  return result;
}

export const importEpubBatch = async (
  { files }: { files: EpubImportFile[] },
  setMeta: TaskProgressUpdater,
) => {
  if (!files.length) return;

  const failures: string[] = [];

  for (let index = 0; index < files.length; index++) {
    const file = files[index];
    let fileMeta: BackgroundTaskMetadata = {
      name: file.filename,
      isRunning: true,
      progress: 0,
      progressText: undefined,
    };
    let progressError: unknown;
    const updateFileProgress: TaskProgressUpdater = transformer => {
      fileMeta = transformer(fileMeta);
      try {
        setMeta(meta => ({
          ...meta,
          isRunning: true,
          progress: (index + (fileMeta.progress ?? 0)) / files.length,
          progressText: `${index + 1}/${files.length} · ${file.filename}${
            fileMeta.progressText ? ` · ${fileMeta.progressText}` : ''
          }`,
        }));
      } catch (error) {
        progressError = error;
        throw error;
      }
    };

    try {
      await importEpub(file, updateFileProgress);
    } catch (error) {
      if (error === progressError) throw error;

      failures.push(
        `${file.filename}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  setMeta(meta => ({
    ...meta,
    progress: 1,
    isRunning: false,
  }));

  if (failures.length) {
    throw new Error(
      getString('bookSources.importFailures', {
        failed: failures.length,
        total: files.length,
        details: failures.join(' · '),
      }),
    );
  }
};
