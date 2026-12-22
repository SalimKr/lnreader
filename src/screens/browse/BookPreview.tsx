import { type ComponentRef, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Keyboard,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Button, Card, Chip, TextInput } from 'react-native-paper';
import { WebView } from 'react-native-webview';
import { Appbar, SafeAreaView } from '@components';
import { useTheme } from '@hooks/persisted';
import { getString } from '@i18n/translations';
import NativeFile from '@modules/native-file';
import type { BookPreviewProps } from '@navigators/types';
import { useBackgroundTasks } from '@hooks/persisted/useBackgroundTasks';
import { backgroundTasks } from '@services/backgroundTasks';
import { bookJob, type BookSelection } from '@services/books/jobs';
import CatalogBrowser from './CatalogBrowser';
import {
  makeSource,
  origin,
  sample,
  type Edition,
  type Reference,
} from '@services/bookPreview/adapter';
import {
  currentAdapter,
  enqueueBook,
  lastImport,
  updateAdapter,
  verifyImport,
} from '@services/bookPreview/library';

function failure(error: unknown) {
  const code = (error as { code?: string })?.code;
  if (code === 'BOOK_AUTH') return getString('bookPreview.auth');
  if (code === 'BOOK_CHALLENGE') return getString('bookPreview.challenge');
  if (code === 'BOOK_LIMIT') return getString('bookPreview.limit');
  if (code === 'BOOK_NETWORK') return getString('bookPreview.network');
  if (code === 'BOOK_UNAVAILABLE') return getString('bookPreview.unavailable');
  if (error instanceof Error && error.message === 'import') {
    return getString('bookPreview.importFailed');
  }
  return getString('bookPreview.invalid');
}

function info(book: Edition) {
  return [
    book.author,
    book.year,
    book.language,
    book.format.toUpperCase(),
    book.size,
    book.edition,
    book.publisher,
  ]
    .filter(Boolean)
    .join(' · ');
}

export default function BookPreview({ navigation }: BookPreviewProps) {
  const theme = useTheme();
  const [adapter, setAdapter] = useState(currentAdapter);
  const [catalog, setCatalog] = useState(false);
  const count = useBackgroundTasks(
    tasks => tasks.filter(row => row.task.name === 'DOWNLOAD_BOOK').length,
  );
  const [web, setWeb] = useState(false);
  const [query, setQuery] = useState('Pride and Prejudice');
  const [results, setResults] = useState<Edition[]>([]);
  const [selection, setSelection] = useState<Edition>();
  const [page, setPage] = useState(1);
  const [term, setTerm] = useState('');
  const last = lastImport();
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const lock = useRef(false);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const source = makeSource(adapter, (path, fields) => {
    if (!NativeFile.bookPreview) throw new Error('unavailable');
    return NativeFile.bookPreview(path, fields);
  });

  async function run(task: () => Promise<void>, transfer = false) {
    if (lock.current) return;
    lock.current = true;
    Keyboard.dismiss();
    scroll.current?.scrollTo({ y: 0, animated: false });
    setBusy(getString(transfer ? 'bookPreview.importing' : 'bookPreview.wait'));
    setMessage('');
    try {
      await task();
    } catch (error) {
      setMessage(failure(error));
    } finally {
      setBusy('');
      lock.current = false;
    }
  }

  function search(text: string, next = 1) {
    return run(async () => {
      setResults([]);
      setSelection(undefined);
      const books = await source.search(text, next);
      setTerm(text);
      setPage(next);
      setResults(books);
      setMessage(
        books.length
          ? getString('bookPreview.results', { count: books.length })
          : getString('bookPreview.empty'),
      );
    });
  }

  function details(ref: Reference) {
    return run(async () => {
      const item = await source.details(ref);
      setSelection(item);
    });
  }

  function check() {
    setWeb(false);
    return run(async () => {
      await source.session();
      setMessage(getString('bookPreview.signedIn'));
    });
  }

  function queue(title: string, ref: BookSelection) {
    return run(async () => {
      try {
        const result = await backgroundTasks.enqueueBook(bookJob(title, ref));
        setMessage(
          getString(
            result === 'queued'
              ? 'bookSources.queueAdded'
              : result === 'duplicate'
                ? 'bookSources.queueExisting'
                : 'bookSources.queueError',
          ),
        );
      } catch {
        setMessage(getString('bookSources.queueError'));
      }
    });
  }

  function acquire(item?: Edition) {
    if (item) {
      return queue(item.title, {
        source: 'z-library',
        id: item.id,
        hash: item.hash,
      });
    }
    return run(async () => {
      const book = await enqueueBook();
      setSelection(undefined);
      setMessage(getString('bookPreview.ready', { title: book.name }));
    }, true);
  }

  function refresh() {
    return run(async () => {
      try {
        const next = await updateAdapter(adapter);
        setAdapter(next);
        setMessage(
          getString(
            next === adapter ? 'bookPreview.latest' : 'bookPreview.updated',
          ),
        );
      } catch {
        setMessage(getString('bookPreview.updateFailed'));
      }
    });
  }

  const ink = { color: theme.onSurface };
  const muted = { color: theme.onSurfaceVariant };
  const disabled = !!busy;
  if (web) {
    return (
      <SafeAreaView>
        <Appbar
          mode="small"
          title={getString('bookPreview.close')}
          theme={theme}
          handleGoBack={check}
        />
        <Text style={[styles.note, ink]}>
          {getString('bookPreview.sessionNote', { host: origin })}
        </Text>
        {!!message && <Text style={[styles.note, ink]}>{message}</Text>}
        <WebView
          source={{ uri: origin + '/' }}
          sharedCookiesEnabled
          thirdPartyCookiesEnabled={false}
          allowFileAccess={false}
          mixedContentMode="never"
          originWhitelist={['*']}
          onOpenWindow={() => setMessage(getString('bookPreview.blocked'))}
          onShouldStartLoadWithRequest={({ url }) => {
            if (url.startsWith(origin + '/')) return true;
            setMessage(getString('bookPreview.blocked'));
            return false;
          }}
        />
      </SafeAreaView>
    );
  }
  return (
    <SafeAreaView>
      <Appbar
        mode="small"
        title={getString('bookPreview.title')}
        theme={theme}
        handleGoBack={() =>
          catalog
            ? setCatalog(false)
            : selection
              ? setSelection(undefined)
              : navigation.goBack()
        }
      />
      <ScrollView
        ref={scroll}
        contentContainerStyle={styles.container}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.row}>
          <Chip
            selected={!catalog}
            disabled={disabled}
            onPress={() => {
              setMessage('');
              setCatalog(false);
            }}
          >
            {getString('bookSources.sourceMain')}
          </Chip>
          <Chip
            selected={catalog}
            disabled={disabled}
            onPress={() => {
              setMessage('');
              setCatalog(true);
            }}
          >
            {getString('bookSources.catalog')}
          </Chip>
        </View>
        <Button
          mode="outlined"
          icon="tray-arrow-down"
          onPress={() =>
            navigation.navigate('MoreStack', { screen: 'TaskQueue' })
          }
        >
          {getString('bookSources.queueOpen', { count })}
        </Button>
        {!catalog && (
          <View style={styles.row}>
            <Text style={[styles.header, ink]}>
              {getString('bookPreview.provider', { version: adapter.version })}
            </Text>
            <Chip compact>{getString('bookPreview.preview')}</Chip>
          </View>
        )}
        {!!(busy || message) && (
          <View
            style={[styles.status, { backgroundColor: theme.surfaceVariant }]}
          >
            {disabled && <ActivityIndicator color={theme.primary} />}
            <Text accessibilityLiveRegion="polite" style={[styles.flex, ink]}>
              {busy || message}
            </Text>
          </View>
        )}
        {last && (
          <Button
            mode="outlined"
            icon="book-open-variant"
            disabled={disabled}
            onPress={() =>
              run(async () => {
                const book = await verifyImport(last.id);
                navigation.navigate('ReaderStack', {
                  screen: 'Novel',
                  params: {
                    path: book.path,
                    pluginId: book.pluginId,
                    name: book.name,
                    cover: book.cover,
                    isLocal: true,
                  },
                });
              })
            }
          >
            {getString('bookPreview.open')}
          </Button>
        )}
        {catalog ? (
          <CatalogBrowser
            queue={queue}
            disabled={disabled}
            onPage={() => {
              setMessage('');
              scroll.current?.scrollTo({ y: 0, animated: false });
            }}
          />
        ) : (
          <>
            {selection ? (
              <Card mode="contained">
                <Card.Content style={styles.content}>
                  {!!selection.cover && (
                    <Image
                      source={{ uri: selection.cover }}
                      style={styles.art}
                      resizeMode="contain"
                    />
                  )}
                  <Text selectable style={[styles.title, ink]}>
                    {selection.title}
                  </Text>
                  <Text selectable style={muted}>
                    {info(selection)}
                  </Text>
                  {!!selection.identifier && (
                    <Text selectable style={muted}>
                      {selection.identifier}
                    </Text>
                  )}
                  {selection.format === 'epub' ? (
                    <>
                      <Text style={muted}>
                        {getString('bookPreview.consent')}
                      </Text>
                      <Button
                        disabled={disabled}
                        mode="contained"
                        icon="download"
                        onPress={() => acquire(selection)}
                      >
                        {getString('bookPreview.download')}
                      </Button>
                    </>
                  ) : (
                    <Text style={ink}>
                      {getString('bookPreview.unsupported')}
                    </Text>
                  )}
                  <Button
                    disabled={disabled}
                    onPress={() => {
                      setSelection(undefined);
                      setMessage('');
                    }}
                  >
                    {getString('bookPreview.back')}
                  </Button>
                  {!!selection.description && (
                    <Text selectable style={[styles.body, ink]}>
                      {selection.description}
                    </Text>
                  )}
                </Card.Content>
              </Card>
            ) : (
              <>
                <TextInput
                  label={getString('bookPreview.query')}
                  value={query}
                  onChangeText={setQuery}
                  mode="outlined"
                  returnKeyType="search"
                  onSubmitEditing={() => search(query)}
                />
                <View style={styles.row}>
                  <Button
                    mode="contained"
                    disabled={disabled || !query.trim()}
                    icon="magnify"
                    onPress={() => search(query)}
                  >
                    {getString('bookPreview.search')}
                  </Button>
                  <Button
                    mode="outlined"
                    disabled={disabled}
                    onPress={() => search('')}
                  >
                    {getString('bookPreview.popular')}
                  </Button>
                </View>
              </>
            )}
            <View style={styles.row}>
              <Button
                disabled={disabled}
                mode="outlined"
                onPress={() => {
                  setMessage('');
                  setWeb(true);
                }}
              >
                {getString('bookPreview.signIn')}
              </Button>
              <Button disabled={disabled} onPress={check}>
                {getString('bookPreview.check')}
              </Button>
            </View>
            {!selection && (
              <>
                {results.map((item, i) => (
                  <Card
                    mode="outlined"
                    key={item.id + '-' + i}
                    disabled={disabled}
                    onPress={() => details(item)}
                  >
                    <Card.Content style={styles.record}>
                      {!!item.cover && (
                        <Image
                          style={styles.cover}
                          source={{ uri: item.cover }}
                        />
                      )}
                      <View style={[styles.flex, styles.content]}>
                        <Text style={[styles.header, ink]}>{item.title}</Text>
                        <Text style={muted}>
                          {info(item) || getString('bookPreview.unknown')}
                        </Text>
                      </View>
                    </Card.Content>
                  </Card>
                ))}
                {!!term && (
                  <View style={styles.row}>
                    {page > 1 && (
                      <Button
                        disabled={disabled}
                        onPress={() => search(term, page - 1)}
                      >
                        {getString('bookPreview.previous')}
                      </Button>
                    )}
                    {results.length > 0 && (
                      <Button
                        disabled={disabled}
                        onPress={() => search(term, page + 1)}
                      >
                        {getString('bookPreview.more')}
                      </Button>
                    )}
                  </View>
                )}
                <Card mode="outlined">
                  <Card.Content style={styles.content}>
                    <Button
                      mode="contained-tonal"
                      disabled={disabled}
                      onPress={refresh}
                    >
                      {getString('bookPreview.update')}
                    </Button>
                    <Button
                      mode="outlined"
                      disabled={disabled}
                      onPress={() => details(sample)}
                    >
                      {getString('bookPreview.sample')}
                    </Button>
                    <Button
                      mode="outlined"
                      disabled={disabled}
                      onPress={() => acquire()}
                    >
                      {getString('bookPreview.control')}
                    </Button>
                    <Text style={muted}>
                      {getString('bookPreview.controlInfo')}
                    </Text>
                  </Card.Content>
                </Card>
              </>
            )}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}
const styles = StyleSheet.create({
  container: { padding: 16, gap: 14, paddingBottom: 42 },
  content: { gap: 10 },
  row: {
    flexDirection: 'row',
    gap: 6,
    alignItems: 'center',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
  },
  record: { flexDirection: 'row', gap: 14, alignItems: 'center' },
  status: { flexDirection: 'row', padding: 14, gap: 10, borderRadius: 14 },
  note: { padding: 12 },
  flex: { flex: 1 },
  title: { fontSize: 22, fontWeight: '700' },
  header: { fontSize: 16, fontWeight: '600' },
  cover: { width: 54, height: 82, borderRadius: 5 },
  art: { width: 126, height: 172, alignSelf: 'center' },
  body: { fontSize: 15, lineHeight: 23 },
});
