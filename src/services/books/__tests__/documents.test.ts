import NativeFile from '@modules/native-file';
import { prepareDocument, splitText } from '../documents';
import { kindleChapter, kindleVersion } from '../kindle';
import { bookFormat } from '../formats';

jest.mock('@modules/native-file', () => ({
  __esModule: true,
  default: {
    preparePdf: jest.fn(),
    writeFile: jest.fn(async () => {}),
    readFile: jest.fn(async () => 'Readable page\n\nMore text'),
  },
}));
jest.mock('@lingo-reader/mobi-parser', () => ({}));
jest.mock('@i18n/translations', () => ({ getString: (k: string) => k }));
beforeEach(() => {
  jest.clearAllMocks();
});

it('retains page order and image-only PDF pages as local reader chapters', async () => {
  jest.mocked(NativeFile.preparePdf!).mockResolvedValue({
    pages: 6,
    title: 'Example',
    author: 'Someone',
    images: [2, 6],
  });
  const result = await prepareDocument('/book.pdf', 'pdf', '/tmp', jest.fn());
  expect(result.name).toBe('Example');
  expect(result.chapters).toHaveLength(2);
  expect(result.imagePaths).toEqual(['/tmp/page-2.jpg', '/tmp/page-6.jpg']);
  expect(NativeFile.readFile).toHaveBeenCalledTimes(4);
  expect(NativeFile.writeFile).toHaveBeenCalledWith(
    '/tmp/1.html',
    expect.stringMatching(/Readable page.*page-2\.jpg.*Readable page/s),
  );
  expect(NativeFile.writeFile).toHaveBeenCalledWith(
    '/tmp/2.html',
    '<img src="page-6.jpg" alt=""/>',
  );
});
it('splits long plain text without dropping text or interpreting embedded markup', () => {
  const chunks = splitText('x'.repeat(15999) + '🌙' + 'y'.repeat(19000));
  expect(chunks.join('').replace(/<[^>]+>/g, '')).toBe(
    'x'.repeat(15999) + '🌙' + 'y'.repeat(19000),
  );
  expect(splitText('مرحبا\n\n<img src="url">')[0]).toContain('&lt;img');
  expect(() => splitText('\0')).toThrow();
  expect(bookFormat('application/pdf; charset=UTF-8')).toBe('pdf');
  expect(bookFormat('application/zip')).toBeUndefined();
});
it('distinguishes legacy and KF8 headers and rejects encrypted or truncated records', () => {
  const input = new Uint8Array(180);
  const d = new DataView(input.buffer);
  d.setUint32(60, 0x424f4f4b);
  d.setUint32(64, 0x4d4f4249);
  d.setUint16(76, 1);
  d.setUint32(78, 90);
  d.setUint32(106, 0x4d4f4249);
  d.setUint32(126, 6);
  expect(kindleVersion(input)).toBe(6);
  d.setUint32(126, 8);
  expect(kindleVersion(input)).toBe(8);
  d.setUint16(102, 1);
  expect(() => kindleVersion(input)).toThrow();
  expect(() => kindleVersion(input.subarray(0, 100))).toThrow();
});
it('keeps extracted Kindle images and text without active content or external links', () => {
  const content = kindleChapter(
    '<h1>Title</h1><p style="color:red" onclick="run()">text <a href="file:///x">end</a></p><script>bad()</script><img src="a.jpg"><img src="https://example.org/a">',
    new Set(['a.jpg']),
  );
  expect(content.heading).toBe('Title');
  expect(content.html).toContain('a.jpg');
  expect(content.html).toContain('text end');
  expect(content.html).not.toMatch(/onclick|script|bad|example.org|style|href/);
});
