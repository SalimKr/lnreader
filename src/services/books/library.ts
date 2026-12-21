import { getAllNovelChapters } from '@database/queries/ChapterQueries';
import { getNovelById } from '@database/queries/NovelQueries';
import NativeFile from '@modules/native-file';
import { MMKVStorage } from '@utils/mmkv/mmkv';
import { NOVEL_STORAGE } from '@utils/Storages';

// Keep Phase 0's content-addressed index so installed previews retain progress.
export const originalKey = (file: string) =>
  'preview.book.' + file.split('/').pop();
export const bookFolder = (id: number) => NOVEL_STORAGE + '/local/' + id;
export const originalDirectory = () =>
  NativeFile.DocumentDirectoryPath + '/book-originals';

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
  return verifyImport(id);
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
