import { getNovelById } from '@database/queries/NovelQueries';
import NativeFile from '@modules/native-file';
import { epub } from '@modules/nitro-epub';
import { importEpub } from '@services/epub/import';
import type { TaskProgressUpdater } from '@services/backgroundTasks/contracts';
import { MMKVStorage } from '@utils/mmkv/mmkv';
import {
  existingBook,
  originalDirectory,
  verifyImport,
} from '@services/books/library';
import { bundled, parsePackage, updateUrl, type Adapter } from './adapter';
export { verifyImport };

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

// Keep local control imports and downloaded originals on one import lane.
let tail = Promise.resolve();
export function enqueueBook(
  acquire?: () => Promise<string>,
  progress: TaskProgressUpdater = () => {},
  signal?: AbortSignal,
) {
  const result = tail.then(async () => {
    const dir = originalDirectory();
    await NativeFile.mkdir(dir);
    const file = acquire ? await acquire() : await createControl(dir);
    if (signal?.aborted) throw new Error('cancelled');
    try {
      const existing = await existingBook(file);
      const book =
        existing ??
        (await verifyImport(
          await importEpub(
            { uri: file, filename: 'book.epub' },
            progress,
            signal,
          ),
        ));
      MMKVStorage.set(lastKey, book.id);
      return book;
    } catch {
      throw new Error('import');
    }
  });
  tail = result.then(
    () => {},
    () => {},
  );
  return result;
}
