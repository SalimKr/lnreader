import NativeFile from '@modules/native-file';
import { prepareDocument } from '../documents';
import { kindleChapter, kindleVersion } from '../kindle';
import { bookFormat } from '../formats';

const mockOpen = jest.fn();
jest.mock('expo-file-system', () => ({
  File: class {
    open = mockOpen;
  },
  FileMode: { ReadOnly: 'r' },
}));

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
function mockText(...chunks: Uint8Array[]) {
  const close = jest.fn();
  const readBytes = jest.fn(async () => chunks.shift() ?? new Uint8Array());
  mockOpen.mockReturnValue({ close, readBytes });
  return { close, readBytes };
}
it('streams and escapes TXT across byte, CRLF and chapter boundaries', async () => {
  const text = 'x'.repeat(15999) + '🌙' + 'ي'.repeat(70000);
  const raw = new TextEncoder().encode('\uFEFF' + text);
  const reader = mockText(
    raw.slice(0, 16003),
    raw.slice(16003, 16005),
    raw.slice(16005, 65535),
    raw.slice(65535, 131071),
    raw.slice(131071),
  );
  await prepareDocument('/book.txt', 'txt', '/tmp', jest.fn());
  const html = jest
    .mocked(NativeFile.writeFile)
    .mock.calls.map(([, part]) => part);
  expect(html.join('').replace(/<[^>]+>/g, '')).toBe(text);
  expect(html.length).toBeGreaterThan(4);
  expect(reader.readBytes).toHaveBeenCalledWith(65536);
  expect(reader.close).toHaveBeenCalledTimes(1);
  expect(NativeFile.readFile).not.toHaveBeenCalled();
  mockText(
    new TextEncoder().encode('مرحبا\r'),
    new TextEncoder().encode('\nالعالم\r\n\r\n<img>'),
  );
  await prepareDocument('/book.txt', 'txt', '/tmp', jest.fn());
  expect(NativeFile.writeFile).toHaveBeenLastCalledWith(
    '/tmp/1.html',
    '<p dir="auto">مرحبا العالم</p>\n<p dir="auto">&lt;img&gt;</p>',
  );
});
it('closes the text handle on cancellation or invalid input', async () => {
  const reader = mockText(new Uint8Array(65536).fill(65), new Uint8Array([66]));
  const stop = jest
    .fn()
    .mockImplementationOnce(() => {})
    .mockImplementation(() => {
      throw new Error('cancelled');
    });
  await expect(
    prepareDocument('/book.txt', 'txt', '/tmp', stop),
  ).rejects.toThrow('cancelled');
  expect(reader.close).toHaveBeenCalledTimes(1);
  expect(reader.readBytes).toHaveBeenCalledTimes(1);
  expect(NativeFile.writeFile).not.toHaveBeenCalled();
  for (const input of ['', '  \n', 'abc\0def']) {
    const invalid = mockText(new TextEncoder().encode(input));
    await expect(
      prepareDocument('/book.txt', 'txt', '/tmp', jest.fn()),
    ).rejects.toThrow('book');
    expect(invalid.close).toHaveBeenCalledTimes(1);
  }
});
it('distinguishes supported MIME types', () => {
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
