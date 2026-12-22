import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import NativeFile from '@modules/native-file';
import {
  getTranslationCachePath,
  type TranslationKey,
} from './translationCache';

// Partial results are deliberately outside the readable HTML cache. The enclosing
// chapter, provider and language scope the files. Only reuse matching source text.
export function chapterCheckpoints(key: TranslationKey) {
  const directory = getTranslationCachePath(key) + '.partial';
  return {
    async resume(
      index: number,
      source: string[],
      translate: () => Promise<string[]>,
    ) {
      const digest = bytesToHex(sha256(utf8ToBytes(JSON.stringify(source))));
      const path = directory + '/' + index + '.json';
      try {
        if (await NativeFile.exists(path)) {
          const entry = JSON.parse(await NativeFile.readFile(path));
          if (
            entry?.digest === digest &&
            Array.isArray(entry.parts) &&
            entry.parts.length === source.length &&
            entry.parts.every(
              (part: unknown) => typeof part === 'string' && part.trim(),
            )
          ) {
            return entry.parts as string[];
          }
        }
      } catch {
        // A truncated checkpoint after process death is just a cache miss.
      }
      const parts = await translate();
      try {
        await NativeFile.mkdir(directory);
        await NativeFile.writeFile(path, JSON.stringify({ digest, parts }));
      } catch {
        // Storage errors must not discard a successful network response.
      }
      return parts;
    },
    async clear() {
      await NativeFile.unlink(directory).catch(() => {});
    },
  };
}
