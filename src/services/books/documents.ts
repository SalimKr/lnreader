import { File, FileMode } from 'expo-file-system';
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
        escapeText(
          block
            .split('\n')
            .map(line => line.trim())
            .join(' '),
        ) +
        '</p>',
    )
    .join('\n');
}
const PART_SIZE = 16000;

// Keep separator searches inside one chapter, even for books without spaces.
function partEnd(text: string) {
  const window = text.slice(0, PART_SIZE + 2);
  for (const separator of ['\n\n', '\n', ' ']) {
    const stop = window.lastIndexOf(separator, PART_SIZE);
    if (stop > PART_SIZE / 2) return stop;
  }
  return /[\uD800-\uDBFF]/.test(text[PART_SIZE - 1])
    ? PART_SIZE - 1
    : PART_SIZE;
}

// Keep a trailing multi-byte character or CR until the next read. This also
// works on Android decoders that do not implement streaming TextDecoder.
function safeEnd(bytes: Uint8Array) {
  const last = bytes.length - 1;
  if (bytes[last] === 13) return last;
  if (bytes[last] < 128) return bytes.length;
  let start = last;
  while (start > 0 && last - start < 3 && (bytes[start] & 0xc0) === 0x80) {
    start--;
  }
  return start;
}

async function prepareText(
  file: string,
  check: () => void,
  write: (html: string) => Promise<void>,
) {
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  const reader = new File('file://' + file).open(FileMode.ReadOnly);
  let carry = new Uint8Array(0);
  let text = '';
  try {
    for (;;) {
      check();
      const bytes = await reader.readBytes(64 * 1024);
      const done = !bytes.length;
      const buffer = carry.length
        ? new Uint8Array(carry.length + bytes.length)
        : bytes;
      if (carry.length) {
        buffer.set(carry);
        buffer.set(bytes, carry.length);
      }
      const end = done ? buffer.length : safeEnd(buffer);
      carry = buffer.slice(end);
      const chunk = decoder.decode(buffer.subarray(0, end));
      if (chunk.includes('\0')) throw new Error('book');
      text += chunk.replace(/\r\n?/g, '\n');
      while (text.length > PART_SIZE + 1 || (done && text.length)) {
        const stop = text.length > PART_SIZE ? partEnd(text) : text.length;
        const part = text.slice(0, stop).trim();
        if (part) await write(paragraphs(part));
        text = text.slice(stop);
      }
      if (done) break;
    }
  } finally {
    reader.close();
  }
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
    await prepareText(file, check, write);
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
