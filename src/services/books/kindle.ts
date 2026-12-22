import { load } from 'cheerio';

// Only unencrypted Palm Database records with a MOBI header are supported.
// A dual-format MOBI can carry a second, KF8 header after the legacy records.
export function kindleVersion(bytes: Uint8Array) {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    data.byteLength < 86 ||
    data.getUint32(60) !== 0x424f4f4b ||
    data.getUint32(64) !== 0x4d4f4249
  ) {
    throw new Error('book');
  }
  const count = data.getUint16(76);
  if (!count || 78 + count * 8 > bytes.length) throw new Error('book');
  let version = 0,
    previous = 78 + count * 8 - 1;
  for (let i = 0; i < count; i++) {
    const offset = data.getUint32(78 + i * 8);
    if (offset <= previous || offset >= bytes.length) throw new Error('book');
    previous = offset;
    if (
      offset + 40 > bytes.length ||
      data.getUint32(offset + 16) !== 0x4d4f4249
    ) {
      if (i === 0) throw new Error('book');
      continue;
    }
    if (data.getUint16(offset + 12) !== 0) throw new Error('book');
    version = Math.max(version, data.getUint32(offset + 36));
  }
  if (!version || version > 8) throw new Error('book');
  return version;
}

// Only the reader's own styles and the images extracted alongside this book
// should be able to affect a chapter.
export function kindleChapter(input: string, images: Set<string>) {
  const $ = load(input);
  $(
    'script,style,link,iframe,object,embed,form,svg,math,video,audio,template,noscript',
  ).remove();
  const heading = $('h1,h2,h3,h4').first().text().trim();
  $('body *').each((_, el) => {
    const node = $(el);
    const src = node.attr('src');
    for (const k of Object.keys(node.attr() ?? {})) node.removeAttr(k);
    if (el.tagName === 'img') {
      if (src && images.has(src)) node.attr('src', src);
      else node.remove();
    } else if (
      !/^(?:p|br|hr|h[1-6]|div|section|blockquote|pre|code|em|strong|b|i|u|s|span|sup|sub|ul|ol|li|table|tr|th|td|thead|tbody|figure|figcaption|ruby|rt|rp|small|center)$/.test(
        el.tagName,
      )
    ) {
      node.replaceWith(node.contents());
    }
  });
  const body = $('body');
  return {
    heading,
    html:
      body.text().trim() || body.find('img').length ? (body.html() ?? '') : '',
  };
}
