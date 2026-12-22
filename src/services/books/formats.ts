export const formats = ['epub', 'pdf', 'mobi', 'azw3', 'txt'] as const;
export type BookFormat = (typeof formats)[number];
export const documentTypes = [
  'application/epub+zip',
  'application/pdf',
  'application/x-mobipocket-ebook',
  'application/vnd.amazon.ebook',
  'application/x-mobi8-ebook',
  'application/x-azw3',
  'text/plain',
];

export function bookFormat(input: string): BookFormat | undefined {
  const value = input.split(';')[0].trim().toLowerCase().replace(/^\./, '');
  switch (value) {
    case 'application/epub+zip':
      return 'epub';
    case 'application/pdf':
      return 'pdf';
    case 'application/x-mobipocket-ebook':
      return 'mobi';
    case 'application/vnd.amazon.ebook':
    case 'application/x-mobi8-ebook':
    case 'application/x-azw3':
      return 'azw3';
    case 'text/plain':
      return 'txt';
    default:
      return formats.find(format => format === value);
  }
}
export function originalName(name: string, format: BookFormat = 'epub') {
  return /^[0-9a-f]{64}\.[a-z0-9]+$/.test(name) && name.endsWith('.' + format);
}
