import DeviceInfo from 'react-native-device-info';
import { MMKVStorage } from '@utils/mmkv/mmkv';
import {
  bundled,
  origin,
  parsePackage,
  type Adapter,
} from '../bookPreview/adapter';
import { fingerprint, publicPage } from './opds';
import shipped from '../../../book-adapters/index.json';

// Only the side-by-side preview can load experimental source packages.
export function isBookPreview() {
  return DeviceInfo.getBundleId().endsWith('.preRelease');
}

const installedKey = 'books.sources.installed';
const legacyKey = 'preview.source.z-library';
const indexKey = 'books.sources.index';

export type Listing = (typeof shipped.sources)[number];
export type Catalog = {
  api: 1;
  id: string;
  version: number;
  kind: 'opds';
  name: string;
  url: string;
};
type Source = Catalog | Adapter;
export type Installation = { current: Source; previous?: Source };

function validId(id: unknown): id is string {
  return (
    typeof id === 'string' &&
    /^[a-z][a-z0-9-]{0,62}$/.test(id) &&
    id !== 'gutenberg'
  );
}
function validName(name: unknown) {
  return (
    typeof name === 'string' &&
    /^[^\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]{1,90}$/u.test(name) &&
    name.trim() === name
  );
}
function catalogOrigin(address: string) {
  const url = new URL(publicPage(address));
  if (
    url.port ||
    !/^[a-z0-9.-]+\.[a-z]+$/.test(url.hostname) ||
    url.origin === origin
  ) {
    throw new Error('catalog');
  }
  return url.origin;
}
export function parseIndex(text: string): Listing[] {
  if (text.length > 262144) throw new Error('index');
  const { api, sources } = JSON.parse(text);
  if (api !== 1 || !Array.isArray(sources)) throw new Error('index');
  const ids = new Set<string>();
  for (const row of sources) {
    if (
      !validId(row?.id) ||
      ids.has(row.id) ||
      !validName(row.name) ||
      !Number.isSafeInteger(row.version) ||
      row.version < 1 ||
      typeof row.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(row.sha256) ||
      (row.id === bundled.id
        ? row.origin !== origin ||
          row.name !== 'Z-Library' ||
          row.version < bundled.version
        : catalogOrigin(row.origin) !== row.origin)
    ) {
      throw new Error('index');
    }
    ids.add(row.id);
  }
  if (!ids.has(bundled.id)) throw new Error('index');
  return sources;
}

function parseSource(data: string): Source {
  if (data.length > 16384) throw new Error('package');
  const item = JSON.parse(data);
  if (item.id === bundled.id) return parsePackage(data, bundled.version);
  if (
    item.api !== 1 ||
    !validId(item.id) ||
    item.kind !== 'opds' ||
    !validName(item.name) ||
    !Number.isSafeInteger(item.version) ||
    item.version < 1 ||
    Object.keys(item).length !== 6 ||
    typeof item.url !== 'string' ||
    publicPage(item.url) !== item.url
  ) {
    throw new Error('package');
  }
  catalogOrigin(item.url);
  return item;
}

export function verifySource(listing: Listing, body: string) {
  const text = body.replace(/\r\n/g, '\n').trim();
  if (text.length > 16384 || fingerprint(text) !== listing.sha256) {
    throw new Error('digest');
  }
  const source = parseSource(text);
  if (
    source.id !== listing.id ||
    source.version !== listing.version ||
    ('kind' in source &&
      (source.name !== listing.name ||
        catalogOrigin(source.url) !== listing.origin))
  ) {
    throw new Error('mismatch');
  }
  return source;
}

async function request(path: string) {
  const branch = isBookPreview() ? 'feature/book-sources' : 'personal-apk';
  const url = `https://raw.githubusercontent.com/SalimKr/lnreader/${branch}/book-adapters/${path}.json`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      credentials: 'omit',
      redirect: 'error',
      headers: { 'Cache-Control': 'no-cache' },
    });
    if (!response.ok || (response.url && response.url !== url)) {
      throw new Error('request');
    }
    return await response.text();
  } finally {
    clearTimeout(timer);
  }
}

export function savedIndex() {
  try {
    const text = MMKVStorage.getString(indexKey);
    if (text) return parseIndex(text);
  } catch {
    // The packaged directory remains usable offline.
  }
  return shipped.sources;
}
export async function checkSources() {
  const text = await request('index');
  const index = parseIndex(text);
  MMKVStorage.set(indexKey, text);
  return index;
}

function readCopy(value: unknown, id: string) {
  try {
    if (!value) return;
    const pkg = parseSource(JSON.stringify(value));
    if (pkg.id === id) return pkg;
  } catch {
    // Validate each slot independently so a broken update cannot hide its backup.
  }
}

export function installations(): Installation[] {
  let primary: Installation = { current: bundled };
  try {
    const raw = MMKVStorage.getString(legacyKey);
    if (raw) {
      const legacy = parsePackage(raw, bundled.version);
      if (legacy.version > bundled.version) {
        primary = { current: legacy, previous: bundled };
      }
    }
  } catch {
    // An invalid legacy package must not prevent the bundled adapter loading.
  }
  const records = new Map<string, Installation>([[bundled.id, primary]]);
  try {
    const data = MMKVStorage.getString(installedKey);
    if (data) {
      for (const record of JSON.parse(data)) {
        if (!validId(record?.id)) continue;
        const previous = readCopy(record.previous, record.id);
        const current = readCopy(record.current, record.id);
        if (current) records.set(record.id, { current, previous });
        else if (previous) records.set(record.id, { current: previous });
      }
    }
  } catch {
    // Malformed storage must not prevent opening Books or the library.
  }
  return Array.from(records.values());
}

function save(records: Installation[]) {
  // Commit both versions in one MMKV write after verification.
  MMKVStorage.set(
    installedKey,
    JSON.stringify(records.map(r => ({ id: r.current.id, ...r }))),
  );
}
export function activeCatalogs() {
  return installations().flatMap(({ current }) =>
    'kind' in current ? [current] : [],
  );
}
export function currentAdapter(): Adapter {
  const source = installations()[0].current;
  return 'kind' in source ? bundled : source;
}

export async function installSource(listing: Listing) {
  if (!validId(listing.id)) throw new Error('id');
  const source = verifySource(listing, await request(listing.id));
  const records = installations();
  const row = records.find(r => r.current.id === source.id);
  if (row) {
    if (
      source.version <=
      Math.max(row.current.version, row.previous?.version ?? 0)
    ) {
      throw new Error('version');
    }
    row.previous = row.current;
    row.current = source;
  } else {
    records.push({ current: source });
  }
  save(records);
}

export function switchVersion(id: string) {
  const records = installations();
  const row = records.find(r => r.current.id === id);
  if (!row?.previous) throw new Error('version');
  [row.current, row.previous] = [row.previous, row.current];
  save(records);
}

export function removeCatalog(id: string) {
  if (id === bundled.id) throw new Error('primary');
  save(installations().filter(row => row.current.id !== id));
}
