// Create a reviewable split without checking out files, moving refs or using
// the user's index. See README.md for the one-time PR #1860 transition.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { isDeepStrictEqual } = require('node:util');

const root = path.resolve(__dirname, '../..');
const [destination, snapshot] = process.argv.slice(2);
if (!destination || (snapshot && !/^[0-9a-f]{40}$/.test(snapshot))) {
  throw new Error(
    'Usage: node scripts/fork/prepare-upstream.cjs <new-directory> [snapshot-tree]',
  );
}
const output = path.resolve(destination);
const relative = path.relative(root, output);
if (
  !path.isAbsolute(relative) &&
  relative !== '..' &&
  !relative.startsWith('..' + path.sep)
) {
  throw new Error('Choose a new directory outside the repository.');
}

// Keep upstream build settings, the official updater, and unrelated local
// workarounds. Every excluded change remains available in the reverse patch.
const separate = [
  '.github/workflows/build.yml',
  '.github/workflows/translation-apk.yml',
  'scripts/fork/',
  'src/components/AppUpdateChecker/',
  'src/screens/more/About.tsx',
  'src/screens/more/__tests__/About.test.tsx',
  'src/i18n/languages/af_ZA/strings.json',
  'src/screens/settings/SettingsCustomCodeScreen/Components/CodeInput.tsx',
  '.node-version',
  'package.json',
  'pnpm-lock.yaml',
  'jest.config.js',
  'plugins/android/android-build-types.gradle',
];
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'lnreader-pr-'));
const index = path.join(temp, 'index');
const git = (args, input) =>
  execFileSync('git', args, {
    cwd: root,
    input,
    env: { ...process.env, GIT_INDEX_FILE: index },
    maxBuffer: 64 * 1024 * 1024,
  });
const read = (...args) => git(args).toString().trim();
const diff = (from, to, ...paths) =>
  git([
    'diff',
    '--binary',
    '--no-ext-diff',
    '--no-textconv',
    '--full-index',
    '--no-renames',
    from,
    to,
    '--',
    ...paths,
  ]);
const apply = (base, patch) => {
  git(['read-tree', base]);
  if (patch.length)
    git(['apply', '--cached', '--whitespace=nowarn', '-'], patch);
  return read('write-tree');
};

// A dedicated personal branch can follow the PR branch with ordinary merges.
// Preserve the workflow filename, release tags, updater metadata and APK name.
function personalBranch(source) {
  git(['read-tree', source]);
  for (const file of [
    '.github/workflows/build.yml',
    '.github/workflows/translation-apk.yml',
  ]) {
    const yaml = git(['show', ':' + file]).toString();
    const updated = yaml
      .replaceAll(
        "github.ref_name == 'translation'",
        "github.ref_name == 'personal-apk'",
      )
      .replaceAll('branches: [translation]', 'branches: [personal-apk]')
      .replaceAll('refs/heads/translation', 'refs/heads/personal-apk')
      .replaceAll('commits/translation"', 'commits/personal-apk"')
      .replaceAll('commit is on translation.', 'commit is on personal-apk.');
    if (
      !updated.includes('refs/heads/personal-apk') ||
      !updated.includes(
        file.endsWith('/build.yml')
          ? 'branches: [personal-apk]'
          : 'commits/personal-apk"',
      )
    ) {
      throw new Error(
        'Review branch guards before moving the release workflow.',
      );
    }
    writeBlob(file, updated);
  }
  return read('write-tree');
}

function writeBlob(file, contents) {
  const hash = git(['hash-object', '-w', '--stdin'], contents)
    .toString()
    .trim();
  git(['update-index', '--cacheinfo', '100644,' + hash + ',' + file]);
}

function separateUpdaterStrings(base) {
  const english = 'src/i18n/languages/en/strings.json';
  const types = 'src/i18n/types/index.ts';
  const keys = [
    'checkUpdates',
    'checkingUpdates',
    'downloadApk',
    'upToDate',
    'updateCheckFailed',
    'updateOpenFailed',
  ];
  const upstream = JSON.parse(read('show', base + ':' + english)).aboutScreen;
  if (keys.some(key => key in upstream)) {
    throw new Error(
      'Upstream now has overlapping update strings. Review the split.',
    );
  }
  for (const file of [english, types]) {
    const contents = git(['show', ':' + file]).toString();
    const pattern =
      file === english ? /^    "([^"]+)":/ : /^  'aboutScreen\.([^']+)':/;
    const filtered = contents
      .split('\n')
      .filter(line => !keys.includes(line.match(pattern)?.[1]))
      .join('\n');
    if (file === english) {
      const before = JSON.parse(contents);
      for (const key of keys) delete before.aboutScreen[key];
      if (!isDeepStrictEqual(before, JSON.parse(filtered))) {
        throw new Error('Review the updater strings before preparing the PR.');
      }
    }
    writeBlob(file, filtered);
  }
}

try {
  const head = read('rev-parse', 'HEAD');
  const upstream = read('rev-parse', 'upstream/master');
  const base = read('merge-base', head, upstream);
  const source = read('rev-parse', (snapshot || head) + '^{tree}');
  const manifest = rev => JSON.parse(read('show', rev + ':package.json'));
  const before = manifest(base);
  const after = manifest(source);
  for (const field of ['dependencies', 'devDependencies', 'pnpm']) {
    if (!isDeepStrictEqual(before[field], after[field])) {
      throw new Error(
        'Review package and lockfile changes before excluding them.',
      );
    }
  }

  apply(base, diff(base, source, '.', ...separate.map(p => ':(exclude)' + p)));
  separateUpdaterStrings(base);
  const clean = read('write-tree');
  const features = diff(base, clean);
  const personal = diff(clean, source);
  const cleanup = diff(source, clean);
  const integrated = apply(upstream, features);
  git(['diff', '--check', upstream, integrated]);
  const files = read('diff', '--name-only', upstream, integrated).split('\n');
  const markers =
    /SalimKr|translationUpdateRepo|LNReader-translation\.apk|useForkUpdateChecker|FORK_REPOSITORY/i;
  if (
    files.some(f =>
      separate.some(p => f === p || (p.endsWith('/') && f.startsWith(p))),
    ) ||
    features
      .toString()
      .split('\n')
      .some(line => line.startsWith('+') && markers.test(line))
  ) {
    throw new Error('Personal updater or build settings found in the PR.');
  }
  if (apply(source, cleanup) !== clean || apply(clean, personal) !== source) {
    throw new Error('Could not reproduce both trees exactly.');
  }
  const release = personalBranch(source);
  const releasePatch = diff(clean, release);
  if (apply(clean, releasePatch) !== release)
    throw new Error('Release patch did not apply.');
  const report = {
    release,
    head,
    source,
    base,
    upstream,
    clean,
    integrated,
    files,
    excluded: read('diff', '--name-only', clean, source).split('\n'),
  };
  fs.mkdirSync(output);
  for (const [name, contents] of Object.entries({
    'upstream.patch': diff(upstream, integrated),
    'clean-translation.patch': cleanup,
    'restore-personal.patch': personal,
    'personal-apk.patch': releasePatch,
    'review.json': JSON.stringify(report, null, 2) + '\n',
  })) {
    fs.writeFileSync(path.join(output, name), contents, { flag: 'wx' });
  }
  console.log(
    'Verified',
    files.length,
    'PR files against',
    upstream,
    'in',
    output,
  );
} finally {
  for (const file of [index, index + '.lock']) fs.rmSync(file, { force: true });
  fs.rmdirSync(temp);
}
