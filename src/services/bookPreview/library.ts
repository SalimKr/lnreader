import { getAllNovelChapters } from '@database/queries/ChapterQueries';
import { getNovelById } from '@database/queries/NovelQueries';
import NativeFile from '@modules/native-file';
import { epub } from '@modules/nitro-epub';
import { importEpub } from '@services/epub/import';
import { MMKVStorage } from '@utils/mmkv/mmkv';
import { NOVEL_STORAGE } from '@utils/Storages';
import { bundled, parsePackage, updateUrl, type Adapter } from './adapter';

const sourceKey = 'preview.source.z-library';
const lastKey = 'preview.book.last';

export function currentAdapter() {
  try {
    const data = MMKVStorage.getString(sourceKey);
    if (data) return parsePackage(data, bundled.version);
  } catch {
    // The bundled adapter is also the recovery path for corrupt package data.
  }
  return bundled;
}

export async function updateAdapter(current: Adapter) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(updateUrl, {
      credentials: 'omit',
      signal: controller.signal,
    });
    if (!response.ok) throw new Error('package');
    const data = await response.text();
    const next = parsePackage(data, current.version);
    if (next.version === current.version) return current;
    MMKVStorage.set(sourceKey, data);
    return next;
  } finally {
    clearTimeout(timer);
  }
}

export function lastImport() {
  const id = MMKVStorage.getNumber(lastKey);
  if (!id) return;
  const book = getNovelById(id);
  if (book?.isLocal && book.inLibrary) return book;
}

async function createControl(dir: string) {
  const output = dir + '/control.epub';
  if (await NativeFile.exists(output)) return output;
  const htmlPath = dir + '/sample.html';
  await NativeFile.writeFile(
    htmlPath,
    '<p>The sun had barely risen when the first fishing boat returned to the harbor. A folded map lay on the empty pier.</p><p lang="ar" dir="rtl">عادت السفينة إلى الميناء مع شروق الشمس.</p>',
  );
  try {
    await epub.exportEpub(
      {
        title: 'The Harbor Map',
        language: 'en',
        author: 'LNReader',
        coverPath: '',
        description: 'An English and Arabic reading sample.',
        bookId: 'urn:lnreader:control',
        javascript: '',
        stylesheet: '',
      },
      [{ title: 'Dawn', htmlPath, novelId: '1', chapterId: '1' }],
      output,
      async () => {},
    );
    return output;
  } finally {
    await NativeFile.unlink(htmlPath);
  }
}

export async function verifyImport(id: number) {
  const book = getNovelById(id);
  if (!book?.isLocal || !book.inLibrary) throw new Error('import');
  const [chapter] = await getAllNovelChapters(id);
  if (
    !chapter?.isDownloaded ||
    !(
      await NativeFile.readFile(
        `${NOVEL_STORAGE}/local/${id}/${chapter.id}/index.html`,
      )
    ).trim()
  ) {
    throw new Error('import');
  }
  return book;
}

// Keep the preview's foreground transfers serialized independently of translation.
// The durable WorkManager download queue belongs to Phase 2.
let tail = Promise.resolve();
export function enqueueBook(acquire?: () => Promise<string>) {
  const result = tail.then(async () => {
    const dir = NativeFile.DocumentDirectoryPath + '/book-originals';
    await NativeFile.mkdir(dir);
    const file = acquire ? await acquire() : await createControl(dir);
    const key = 'preview.book.' + file.split('/').pop();
    const existing = MMKVStorage.getNumber(key);
    if (existing && getNovelById(existing)?.inLibrary) {
      const book = await verifyImport(existing);
      MMKVStorage.set(lastKey, existing);
      return book;
    }
    const stage =
      NativeFile.ExternalCachesDirectoryPath + '/book-preview-' + Date.now();
    try {
      await NativeFile.mkdir(stage);
      const id = await importEpub(
        { uri: file, filename: 'book.epub' },
        () => {},
        stage,
      );
      if (!id) throw new Error('import');
      const book = await verifyImport(id);
      MMKVStorage.set(key, id);
      MMKVStorage.set(lastKey, id);
      return book;
    } catch {
      throw new Error('import');
    } finally {
      await NativeFile.unlink(stage).catch(() => {});
    }
  });
  tail = result.then(
    () => {},
    () => {},
  );
  return result;
}
