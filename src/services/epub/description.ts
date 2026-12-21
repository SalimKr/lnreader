import { load } from 'cheerio';

// OPF metadata may contain literal HTML, or entity-encoded HTML inside XML.
export function plainDescription(input: string) {
  if (!/[<&]/.test(input)) return input.trim();
  const $ = load(input, undefined, false);
  $('style,script,noscript,template').remove();
  $('br').replaceWith('\n');
  $('p,li,h1,h2,h3,h4,h5,h6,div,section,blockquote').each((_, node) => {
    $(node).before('\n').after('\n');
  });
  return $.root()
    .text()
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]*\r?\n[ \t]*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
