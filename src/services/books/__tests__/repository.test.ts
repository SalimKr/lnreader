import DeviceInfo from 'react-native-device-info';
import directory from '../../../../book-adapters/index.json';
import zLibrary from '../../../../book-adapters/z-library.json';
import unglue from '../../../../book-adapters/unglue.json';
import french from '../../../../book-adapters/ebooksgratuits.json';
import { bundled } from '../../bookPreview/adapter';
import { fingerprint } from '../opds';
import {
  activeCatalogs,
  checkSources,
  currentAdapter,
  installations,
  installSource,
  parseIndex,
  removeCatalog,
  savedIndex,
  switchVersion,
  verifySource,
} from '../repository';

const mockEntries = new Map<string, string>();
jest.mock('@utils/mmkv/mmkv', () => ({
  MMKVStorage: {
    getString: (k: string) => mockEntries.get(k),
    set: (k: string, v: string) => mockEntries.set(k, v),
  },
}));
const listing = directory.sources.find(item => item.id === unglue.id)!;
const network = jest.fn();
const original = global.fetch;
function text(data: unknown) {
  return JSON.stringify(data, null, 2);
}
function reply(data: unknown) {
  network.mockResolvedValueOnce({ ok: true, text: async () => text(data) });
}
beforeEach(() => {
  jest
    .mocked(DeviceInfo.getBundleId)
    .mockReturnValue('com.rajarsheechatterjee.LNReader');
  mockEntries.clear();
  network.mockReset();
  global.fetch = network;
});
afterEach(() => {
  global.fetch = original;
});

it.each([
  ['com.rajarsheechatterjee.LNReader', 'personal-apk'],
  ['com.rajarsheechatterjee.LNReader.preRelease', 'feature/book-sources'],
])(
  'keeps the directory and its packages on the same channel for %s',
  async (id, branch) => {
    jest.mocked(DeviceInfo.getBundleId).mockReturnValue(id);
    reply(directory);
    await checkSources();
    reply(unglue);
    await installSource(listing);
    const root = `https://raw.githubusercontent.com/SalimKr/lnreader/${branch}/book-adapters/`;
    expect(network.mock.calls.map(([url]) => url)).toEqual([
      root + 'index.json',
      root + 'unglue.json',
    ]);
  },
);

it('validates every published source and uses only the fixed repository to install', async () => {
  expect(parseIndex(text(directory))).toEqual(directory.sources);
  for (const pkg of [zLibrary, unglue, french]) {
    const row = directory.sources.find(item => item.id === pkg.id)!;
    expect(verifySource(row, text(pkg))).toEqual(pkg);
    reply(pkg);
    await installSource(row);
    expect(network).toHaveBeenLastCalledWith(
      'https://raw.githubusercontent.com/SalimKr/lnreader/personal-apk/book-adapters/' +
        pkg.id +
        '.json',
      expect.objectContaining({ credentials: 'omit', redirect: 'error' }),
    );
  }
  expect(activeCatalogs()).toEqual([unglue, french]);
  expect(currentAdapter()).toEqual(zLibrary);
  removeCatalog(unglue.id);
  expect(activeCatalogs()).toEqual([french]);
  expect(() => removeCatalog(bundled.id)).toThrow();
  expect(currentAdapter()).toEqual(zLibrary);
});

it('recovers a legacy Z-Library installation and restores either version offline', () => {
  mockEntries.set('preview.source.z-library', text(zLibrary));
  expect(currentAdapter()).toEqual(zLibrary);
  switchVersion(bundled.id);
  expect(currentAdapter()).toEqual(bundled);
  switchVersion(bundled.id);
  expect(currentAdapter()).toEqual(zLibrary);
  const records = JSON.parse(mockEntries.get('books.sources.installed')!);
  records[0].current.search = '/different';
  mockEntries.set('books.sources.installed', text(records));
  expect(currentAdapter()).toEqual(bundled);
  expect(network).not.toHaveBeenCalled();
});

it('preserves the last valid directory and rejects a substituted file, stale version, or mismatched metadata', async () => {
  const next = { ...unglue, version: 2, url: 'https://unglue.it/new/' };
  const row = { ...listing, version: 2, sha256: fingerprint(text(next)) };
  const index = {
    api: 1,
    sources: [row, ...directory.sources.filter(i => i.id !== row.id)],
  };
  reply(index);
  await checkSources();
  reply({ ...index, api: 2 });
  await expect(checkSources()).rejects.toThrow();
  expect(savedIndex()).toEqual(index.sources);
  reply(unglue);
  await installSource(listing);
  reply({ ...next, url: 'https://other.example.org/' });
  await expect(installSource(row)).rejects.toThrow();
  expect(activeCatalogs()).toEqual([unglue]);
  expect(() => verifySource({ ...row, name: 'Wrong' }, text(next))).toThrow();
  reply(next);
  await installSource(row);
  expect(activeCatalogs()).toEqual([next]);
  reply(unglue);
  await expect(installSource(listing)).rejects.toThrow();
  switchVersion(unglue.id);
  expect(activeCatalogs()).toEqual([unglue]);
  switchVersion(unglue.id);
  expect(activeCatalogs()).toEqual([next]);
  expect(installations()[0].current).toEqual(bundled);
});

it.each([
  { id: '../escape' },
  { id: 'gutenberg' },
  { version: 0 },
  { name: '\u202eunsafe' },
  { origin: 'https://user:pass@invalid.example' },
  { origin: 'http://bad.example' },
  { sha256: 'not a digest' },
])('rejects invalid directory entries %j', patch => {
  expect(() =>
    parseIndex(
      text({
        ...directory,
        sources: [...directory.sources, { ...listing, id: 'new', ...patch }],
      }),
    ),
  ).toThrow();
});

it.each([
  { url: 'https://example.org/?token=a' },
  { url: 'http://unglue.it/' },
  { kind: 'javascript' },
  { headers: {} },
  { id: '../z-library' },
])('rejects invalid packages even with a matching digest %j', patch => {
  const raw = text({ ...unglue, ...patch });
  expect(() =>
    verifySource({ ...listing, sha256: fingerprint(raw) }, raw),
  ).toThrow();
});
