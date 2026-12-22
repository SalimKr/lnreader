import NativeFile from '@modules/native-file';
import { getString } from '@i18n/translations';

function decode(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

// Keep relative directories (two sections often both contain "image1.jpg").
export function epubPath(root: string, raw: string) {
  if (!raw.startsWith(root + '/')) {
    throw new Error(getString('bookSources.invalidEpub'));
  }
  const parts: string[] = [];
  for (const segment of decode(raw.slice(root.length + 1))
    .replace(/\\/g, '/')
    .split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (!parts.pop()) throw new Error(getString('bookSources.invalidEpub'));
    } else {
      if (segment.includes('\0')) {
        throw new Error(getString('bookSources.invalidEpub'));
      }
      parts.push(segment);
    }
  }
  if (!parts.length) throw new Error(getString('bookSources.invalidEpub'));
  return root + '/' + parts.join('/');
}

export async function copyAssets(
  root: string,
  folder: string,
  paths: string[],
  check: () => void,
) {
  const assets = new Map<string, string>();
  const directories = new Set<string>();
  for (const raw of paths) {
    check();
    if (!raw) continue;
    const src = epubPath(root, raw);
    if (assets.has(src)) continue;
    if (!(await NativeFile.exists(src))) {
      assets.set(src, '');
      continue;
    }
    const dest = folder + '/assets' + src.slice(root.length);
    const directory = dest.slice(0, dest.lastIndexOf('/'));
    if (!directories.has(directory)) {
      await NativeFile.mkdir(directory);
      directories.add(directory);
    }
    check();
    await NativeFile.copyFile(src, dest);
    assets.set(
      src,
      'file://' + encodeURI(dest).replace(/#/g, '%23').replace(/\?/g, '%3F'),
    );
  }
  return {
    uri: (path: string) =>
      path ? (assets.get(epubPath(root, path)) ?? '') : '',
    link: (chapter: string, html: string) =>
      html.replace(
        /(\s(?:src|href|xlink:href)\s*=\s*)(["'])([^"']+)\2/gi,
        (match, prefix: string, quote: string, value: string) => {
          if (/^(?:[a-z][\w+.-]*:|\/|#)/i.test(value)) return match;
          const [name, fragment] = value.split('#');
          const path =
            chapter.slice(0, chapter.lastIndexOf('/') + 1) + name.split('?')[0];
          let asset;
          try {
            asset = assets.get(epubPath(root, path));
          } catch {
            return match;
          }
          return asset
            ? prefix + quote + asset + (fragment ? '#' + fragment : '') + quote
            : match;
        },
      ),
  };
}
