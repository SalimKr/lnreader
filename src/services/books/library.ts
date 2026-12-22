import { getBookChapterIndex } from '@database/queries/ChapterQueries';
import { getNovelById } from '@database/queries/NovelQueries';
import NativeFile from '@modules/native-file';
import { MMKVStorage } from '@utils/mmkv/mmkv';
import { NOVEL_STORAGE } from '@utils/Storages';
import type { BookJob } from './jobs';
import { originalName } from './formats';

// Keep Phase 0's content-addressed index so installed previews retain progress.
export const originalKey = (file: string) =>
  'preview.book.' + file.split('/').pop();
export const bookFolder = (id: number) => NOVEL_STORAGE + '/local/' + id;
export const originalDirectory = () =>
  NativeFile.DocumentDirectoryPath + '/book-originals';

type ZJob = Extract<BookJob, { source: 'z-library' }>;
const sourceFileKey = (job: ZJob) => 'books.original.' + job.key;

// Match earlier imports by their content digest, even if the source index is
// missing. A changed digest takes precedence over a previous edition mapping.
export async function savedOriginal(job: ZJob) {
  const name = job.checksum
    ? job.checksum + '.' + (job.format ?? 'epub')
    : MMKVStorage.getString(sourceFileKey(job));
  if (!name || !originalName(name, job.format)) return;
  const path = originalDirectory() + '/' + name;
  if (await NativeFile.exists(path)) return path;
}

export function rememberOriginal(job: ZJob, name: string) {
  if (originalName(name, job.format)) {
    MMKVStorage.set(sourceFileKey(job), name);
  }
}

export async function existingBook(file: string) {
  const id = MMKVStorage.getNumber(originalKey(file));
  if (!id) return;
  const book = getNovelById(id);
  if (
    !book?.isLocal ||
    book.pluginId !== 'local' ||
    book.path !== bookFolder(id) ||
    !book.inLibrary
  ) {
    return;
  }
  // A restored database may reuse an ID for another local book.
  const marker = book.path + '/.original';
  if (
    (await NativeFile.exists(marker)) &&
    (await NativeFile.readFile(marker)) !== originalKey(file)
  ) {
    return;
  }
  return verifyBook(book);
}

export async function verifyImport(id: number) {
  return verifyBook(getNovelById(id));
}

async function verifyBook(book: ReturnType<typeof getNovelById>) {
  if (!book?.isLocal || !book.inLibrary) throw new Error('import');
  const { id } = book;
  const [chapter] = await getBookChapterIndex(id, 1);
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
