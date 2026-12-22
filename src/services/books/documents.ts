import { File } from 'expo-file-system';
import { initKf8File, initMobiFile } from '@lingo-reader/mobi-parser';
import NativeFile from '@modules/native-file';
import { getString } from '@i18n/translations';
import { kindleChapter, kindleVersion } from './kindle';
import type { BookFormat } from './formats';

function escapeText(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}
function paragraphs(value: string) {
  return value
    .trim()
    .split(/\n\s*\n/)
    .map(
      block =>
        '<p dir="auto">' +
        escapeText(block.trim()).replace(/\s*\n\s*/g, ' ') +
        '</p>',
    )
    .join('\n');
}
export function splitText(text: string) {
  if (!text.trim() || text.includes('\0')) throw new Error('book');
  const parts: string[] = [];
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  let start = 0;
  while (start < normalized.length) {
    let end = Math.min(start + 16000, normalized.length);
    if (end < normalized.length) {
      for (const separator of ['\n\n', '\n', ' ']) {
        const stop = normalized.lastIndexOf(separator, end);
        if (stop > start + 8000) {
          end = stop;
          break;
        }
      }
      if (/[\uD800-\uDBFF]/.test(normalized[end - 1])) end--;
    }
    const part = normalized.slice(start, end).trim();
    if (part) parts.push(paragraphs(part));
    start = end;
  }
  return parts;
}

export async function prepareDocument(
  file: string,
  format: BookFormat,
  root: string,
  check: () => void,
) {
  const chapters: { name: string; path: string }[] = [];
  const imagePaths: string[] = [];
  const book = {
    name: '',
    author: '',
    artist: '',
    summary: '',
    cover: '',
    imagePaths,
    cssPaths: [] as string[],
    chapters,
  };
  async function write(html: string, name?: string) {
    check();
    if (!html.trim()) return;
    const number = chapters.length + 1;
    const path = root + '/' + number + '.html';
    await NativeFile.writeFile(path, html);
    chapters.push({
      name: name || getString('bookSources.bookPart', { number }),
      path,
    });
  }
  if (format === 'txt') {
    const text = await NativeFile.readFile(file);
    for (const part of splitText(text)) await write(part);
  } else if (format === 'pdf') {
    if (!NativeFile.preparePdf) throw new Error('pdf');
    const pdf = await NativeFile.preparePdf(file, root);
    book.name = pdf.title;
    book.author = pdf.author;
    const scanned = new Set(pdf.images);
    for (let first = 1; first <= pdf.pages; first += 5) {
      const last = Math.min(first + 4, pdf.pages);
      const pageHtml: string[] = [];
      for (let n = first; n <= last; n++) {
        check();
        if (scanned.has(n)) {
          imagePaths.push(root + '/page-' + n + '.jpg');
          pageHtml.push('<img src="page-' + n + '.jpg" alt=""/>');
        } else {
          pageHtml.push(
            paragraphs(await NativeFile.readFile(root + '/page-' + n + '.txt')),
          );
        }
      }
      await write(
        pageHtml.join('<hr/>'),
        getString('bookSources.pagesFromTo', { first, last }),
      );
    }
  } else {
    const bytes = await new File('file://' + file).bytes();
    const init = kindleVersion(bytes) === 8 ? initKf8File : initMobiFile;
    const images = new Set<string>();
    function save(data: Uint8Array | string, type: string) {
      if (
        typeof data === 'string' ||
        !/^image\/(?:jpeg|jpg|png|gif|webp|bmp)$/.test(type)
      ) {
        return '';
      }
      const name = 'image-' + images.size + '.' + type.slice(6);
      const path = root + '/' + name;
      new File('file://' + path).writeSync(data);
      images.add(name);
      imagePaths.push(path);
      return name;
    }
    // The React Native build patches the browser parser's resource callback.
    // There is no DOM Blob store in a headless Android worker.
    const parser = await init(bytes, save as unknown as string);
    const meta = parser.getMetadata();
    book.name = meta.title;
    book.author = meta.author?.join(', ') ?? '';
    book.summary = meta.description;
    for (const chapter of parser.getSpine()) {
      check();
      const text = parser.loadChapter(chapter.id);
      if (!text) throw new Error('book');
      const { heading, html } = kindleChapter(text.html, images);
      await write(html, heading);
    }
    try {
      const cover = parser.getCoverImage();
      if (images.has(cover)) book.cover = root + '/' + cover;
    } catch {
      // Older Palm books can omit cover records.
    }
  }
  if (!chapters.length) throw new Error('book');
  return book;
}
