import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  BackHandler,
  Image,
  Keyboard,
  FlatList,
  useWindowDimensions,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useIsFocused, useNavigation } from '@react-navigation/native';
import { useMMKVBoolean, useMMKVNumber } from 'react-native-mmkv';
import { MMKVStorage } from '@utils/mmkv/mmkv';
import {
  Button,
  Card,
  Chip,
  IconButton,
  ProgressBar,
  TextInput,
} from 'react-native-paper';
import { WebView } from 'react-native-webview';
import { Appbar, SafeAreaView } from '@components';
import { useTheme } from '@hooks/persisted';
import { getString } from '@i18n/translations';
import NativeFile from '@modules/native-file';
import type { BookPreviewProps } from '@navigators/types';
import { useBackgroundTasks } from '@hooks/persisted/useBackgroundTasks';
import { backgroundTasks } from '@services/backgroundTasks';
import {
  bookJob,
  type BookSelection,
  type BookTranslationTarget,
} from '@services/books/jobs';
import { existingBook, savedOriginal } from '@services/books/library';
import { bookFailure } from '@services/books/errors';
import BookTranslationAction from '@components/translation/BookTranslationAction';
import NovelSummary from '@screens/novel/components/NovelSummary/NovelSummary';
import CatalogBrowser from './CatalogBrowser';
import BookSourcesManager from './BookSourcesManager';
import { activeCatalogs, isBookPreview } from '@services/books/repository';
import { bookFormat, formats } from '@services/books/formats';
import {
  makeSource,
  origin,
  sample,
  PageMismatch,
  type SearchFilters,
  type Edition,
  type Reference,
} from '@services/bookPreview/adapter';
import {
  currentAdapter,
  enqueueBook,
  lastImport,
  lastImportKey,
  updateAdapter,
  verifyImport,
} from '@services/bookPreview/library';

function editionRef(item: Edition) {
  return {
    source: 'z-library' as const,
    id: item.id,
    hash: item.hash,
    checksum: item.checksum,
    format: bookFormat(item.format),
    author: item.author,
  };
}

function info(book: Edition) {
  return [
    book.author,
    book.year,
    book.language,
    book.format.toUpperCase(),
    book.size,
    book.edition,
    [book.series, book.volume].filter(Boolean).join(' '),
    book.pages ? getString('bookSources.pageCount', { pages: book.pages }) : '',
    book.publisher,
  ]
    .filter(Boolean)
    .join(' · ');
}

export default function BookPreview({ navigation }: BookPreviewProps) {
  return (
    <SafeAreaView>
      <BookBrowser navigation={navigation} active embedded={false} />
    </SafeAreaView>
  );
}

export function BooksTab({ active }: { active: boolean }) {
  const navigation = useNavigation<BookPreviewProps['navigation']>();
  return <BookBrowser navigation={navigation} active={active} embedded />;
}

function BookTranslationProgress() {
  const theme = useTheme();
  const task = useBackgroundTasks(tasks =>
    tasks.find(
      row => row.task.name === 'TRANSLATE_NOVEL' && row.task.data.bookTarget,
    ),
  );
  if (!task) return null;
  return (
    <View style={styles.content}>
      <Text numberOfLines={2} style={{ color: theme.onSurfaceVariant }}>
        {task.meta.name}
        {task.meta.progressText ? ' · ' + task.meta.progressText : ''}
      </Text>
      <ProgressBar progress={task.meta.progress ?? 0} color={theme.primary} />
    </View>
  );
}

function BookBrowser({
  navigation,
  active,
  embedded,
}: Pick<BookPreviewProps, 'navigation'> & {
  active: boolean;
  embedded: boolean;
}) {
  const theme = useTheme();
  const [grid, setGrid] = useMMKVBoolean('books.coverGrid');
  const { width } = useWindowDimensions();
  const columns = grid ? Math.max(2, Math.floor(width / 170)) : 1;
  const [adapter, setAdapter] = useState(currentAdapter);
  const [catalog, setCatalog] = useState(false);
  const [manage, setManage] = useState(false);
  const [catalogs, setCatalogs] = useState(activeCatalogs);
  const [destination, setDestination] = useState<string>();
  const count = useBackgroundTasks(
    tasks => tasks.filter(row => row.task.name === 'DOWNLOAD_BOOK').length,
  );
  const [web, setWeb] = useState(false);
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState<SearchFilters>({ epubOnly: true });
  const [applied, setApplied] = useState<SearchFilters>({});
  const [nextPage, setNextPage] = useState<number>();
  const [totalPages, setTotalPages] = useState<number>();
  const [verified, setVerified] = useState(false);
  const preview = isBookPreview();
  const [diagnostics, setDiagnostics] = useState(false);
  const paused = useBackgroundTasks(tasks =>
    tasks.find(
      row =>
        row.task.name === 'DOWNLOAD_BOOK' &&
        row.task.data.source === 'z-library' &&
        row.state === 'paused',
    ),
  );
  const [results, setResults] = useState<Edition[]>([]);
  const [selection, setSelection] = useState<Edition>();
  const [page, setPage] = useState(1);
  const [term, setTerm] = useState('');
  const [lastId] = useMMKVNumber(lastImportKey, MMKVStorage);
  const focused = useIsFocused();
  const showLast = active && focused && !selection && !catalog;
  const last = useMemo(
    () => (showLast ? lastImport(lastId) : undefined),
    [showLast, lastId],
  );
  const [local, setLocal] = useState<{
    item: Edition;
    path: string;
    novelId?: number;
  }>();
  const saved = local?.item === selection ? local : undefined;
  useEffect(() => {
    if (!selection) return;
    const job = bookJob(selection.title, editionRef(selection));
    let current = true;
    async function lookup(item: Edition) {
      if (job.source !== 'z-library') return;
      const path = await savedOriginal(job);
      const book = path ? await existingBook(path) : undefined;
      if (current) {
        setLocal(path ? { item, path, novelId: book?.id } : undefined);
      }
    }
    lookup(selection).catch(() => {
      if (current) setLocal(undefined);
    });
    return () => {
      current = false;
    };
  }, [selection, count]);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const lock = useRef(false);
  const scroll = useRef<FlatList<Edition>>(null);
  const offset = useRef(0);
  const restore = useRef<number | undefined>(undefined);
  function backToResults() {
    restore.current = offset.current;
    setSelection(undefined);
    setMessage('');
  }
  const closeDetails = useEffectEvent(backToResults);
  const source = makeSource(adapter, (path, fields) => {
    if (!NativeFile.bookPreview) throw new Error('unavailable');
    return NativeFile.bookPreview(path, fields);
  });

  async function run(task: () => Promise<void>, transfer = false) {
    if (lock.current) return;
    lock.current = true;
    Keyboard.dismiss();
    scroll.current?.scrollToOffset({ offset: 0, animated: false });
    setBusy(getString(transfer ? 'bookPreview.importing' : 'bookPreview.wait'));
    setMessage('');
    try {
      await task();
    } catch (error) {
      if ((error as { code?: string })?.code === 'BOOK_AUTH') {
        setVerified(false);
      }
      setMessage(
        error instanceof PageMismatch
          ? getString('bookSources.updatedResults')
          : bookFailure(error),
      );
    } finally {
      setBusy('');
      lock.current = false;
    }
  }

  function search(text: string, next = 1, criteria = filters) {
    return run(async () => {
      const pageData = await source.searchPage(text, next, criteria);
      setSelection(undefined);
      offset.current = 0;
      restore.current = undefined;
      setTerm(text.trim());
      setPage(pageData.page);
      setApplied(criteria);
      setTotalPages(pageData.total);
      setNextPage(pageData.next);
      setResults(pageData.items);
      setMessage(
        pageData.items.length
          ? getString('bookPreview.results', { count: pageData.items.length })
          : getString('bookPreview.empty'),
      );
    });
  }

  function details(ref: Reference) {
    restore.current = undefined;
    return run(async () => {
      const item = await source.details(ref);
      setSelection(item);
    });
  }

  function check() {
    setWeb(false);
    return run(async () => {
      setVerified(false);
      await source.session();
      setVerified(true);
      setMessage(getString('bookPreview.signedIn'));
    });
  }

  const closeSignIn = useEffectEvent(check);
  useEffect(() => {
    if (!active || (!web && !selection && !catalog)) return;
    const subscription = BackHandler.addEventListener(
      'hardwareBackPress',
      () => {
        if (!navigation.isFocused()) return false;
        if (web) void closeSignIn();
        else if (catalog) setCatalog(false);
        else closeDetails();
        return true;
      },
    );
    return () => subscription.remove();
  }, [active, web, selection, catalog, navigation]);

  function openBook(id: number) {
    return run(async () => {
      const book = await verifyImport(id);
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
    });
  }

  function queue(
    title: string,
    ref: BookSelection,
    target?: BookTranslationTarget,
  ) {
    return run(async () => {
      try {
        const result = await backgroundTasks.enqueueBook(
          bookJob(title, ref, target),
        );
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
      if (saved?.novelId) return openBook(saved.novelId);
      if (saved) {
        return run(async () => {
          const book = await enqueueBook(
            async () => saved.path,
            undefined,
            undefined,
            { title: item.title, author: item.author },
          );
          setLocal({ ...saved, novelId: book.id });
          setMessage(getString('bookPreview.ready', { title: book.name }));
        }, true);
      }
      return queue(item.title, editionRef(item));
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
      <>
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
      </>
    );
  }
  const header = (
    <View style={styles.section}>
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
        {!catalog && (
          <IconButton
            icon="puzzle-outline"
            disabled={disabled}
            accessibilityLabel={getString('bookSources.manageSources')}
            onPress={() => setManage(true)}
          />
        )}
        <IconButton
          icon="translate"
          accessibilityLabel={getString('bookSources.translationSettings')}
          onPress={() =>
            navigation.navigate('MoreStack', {
              screen: 'SettingsStack',
              params: { screen: 'TranslateSettings' },
            })
          }
        />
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
      <BookTranslationProgress />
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
      {!catalog && !!paused && (
        <Card mode="outlined">
          <Card.Content style={styles.content}>
            <Text style={[ink, styles.header]}>
              {getString('bookSources.sourcePaused', {
                title: paused.meta.name,
              })}
            </Text>
            {!!paused.meta.progressText && (
              <Text style={muted}>{paused.meta.progressText}</Text>
            )}
            <Button
              mode="outlined"
              icon="play"
              disabled={disabled}
              onPress={() =>
                run(async () => {
                  try {
                    await backgroundTasks.setBookPaused(paused.id, false);
                    setMessage(getString('bookSources.sourceResumed'));
                  } catch {
                    setMessage(getString('bookSources.resumeFailed'));
                  }
                })
              }
            >
              {getString('bookSources.resumeSource')}
            </Button>
          </Card.Content>
        </Card>
      )}
      {last && (
        <View style={styles.content}>
          <Text style={[styles.header, ink]} numberOfLines={1}>
            {last.name}
          </Text>
          <View style={styles.row}>
            <Button
              mode="outlined"
              icon="book-open-variant"
              disabled={disabled}
              onPress={() => openBook(last.id)}
            >
              {getString('bookPreview.open')}
            </Button>
            <BookTranslationAction
              novelId={last.id}
              title={last.name}
              disabled={disabled}
            />
          </View>
        </View>
      )}
      {!catalog && (
        <>
          {selection ? (
            <>
              {embedded && (
                <Button
                  disabled={disabled}
                  onPress={backToResults}
                  icon="chevron-left"
                >
                  {getString('bookSources.backToResults')}
                </Button>
              )}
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
                  {selection.unavailable && !saved ? (
                    <Text style={muted}>
                      {getString('bookSources.sourceUnavailable')}
                    </Text>
                  ) : bookFormat(selection.format) || saved ? (
                    <>
                      {selection.format === 'pdf' && (
                        <Text style={muted}>
                          {getString('bookSources.pdfNote')}
                        </Text>
                      )}
                      {!saved && (
                        <Text style={muted}>
                          {getString('bookPreview.consent')}
                        </Text>
                      )}
                      <Button
                        disabled={disabled}
                        mode="contained"
                        icon={saved?.novelId ? 'book-open-variant' : 'download'}
                        onPress={() => acquire(selection)}
                      >
                        {saved?.novelId
                          ? getString('bookSources.localEdition')
                          : saved
                            ? getString('bookSources.storedOriginal')
                            : selection.format === 'epub'
                              ? getString('bookPreview.download')
                              : getString('bookSources.downloadFormat', {
                                  format: selection.format.toUpperCase(),
                                })}
                      </Button>
                      {saved?.novelId ? (
                        <BookTranslationAction
                          title={selection.title}
                          novelId={saved.novelId}
                          disabled={disabled}
                        />
                      ) : (
                        <BookTranslationAction
                          title={selection.title}
                          disabled={disabled}
                          download={target =>
                            queue(
                              selection.title,
                              editionRef(selection),
                              target,
                            )
                          }
                        />
                      )}
                    </>
                  ) : (
                    <Text style={ink}>
                      {getString('bookPreview.unsupported')}
                    </Text>
                  )}
                  <Button disabled={disabled} onPress={backToResults}>
                    {getString('bookPreview.back')}
                  </Button>
                  <Button
                    disabled={disabled}
                    icon="bookshelf"
                    onPress={() => {
                      setQuery(selection.title);
                      setFilters({});
                      void search(selection.title, 1, {});
                    }}
                  >
                    {getString('bookSources.moreEditions')}
                  </Button>
                  {!!selection.description && (
                    <NovelSummary
                      selectable
                      key={selection.id}
                      summary={selection.description}
                      theme={theme}
                      isExpanded={false}
                    />
                  )}
                </Card.Content>
              </Card>
            </>
          ) : (
            <>
              <TextInput
                label={getString('bookPreview.query')}
                accessibilityLabel={getString('bookSources.searchHint')}
                value={query}
                onChangeText={setQuery}
                mode="outlined"
                returnKeyType="search"
                onSubmitEditing={() => {
                  if (query.trim()) void search(query);
                }}
              />
              <TextInput
                mode="outlined"
                label={getString('bookSources.languageFilter')}
                value={filters.language ?? ''}
                onChangeText={language => setFilters({ ...filters, language })}
                autoCorrect={false}
              />
              <View style={styles.row}>
                <Chip
                  selected={!!filters.epubOnly}
                  disabled={disabled}
                  onPress={() =>
                    setFilters({
                      ...filters,
                      epubOnly: !filters.epubOnly,
                      format: undefined,
                    })
                  }
                >
                  {getString('bookSources.epubOnly')}
                </Chip>
                {formats
                  .filter(kind => kind !== 'epub')
                  .map(kind => (
                    <Chip
                      key={kind}
                      disabled={disabled}
                      selected={filters.format === kind}
                      onPress={() =>
                        setFilters({
                          ...filters,
                          epubOnly: false,
                          format: filters.format === kind ? undefined : kind,
                        })
                      }
                    >
                      {kind.toUpperCase()}
                    </Chip>
                  ))}
              </View>
              <Text style={muted}>{getString('bookSources.fileFormats')}</Text>
              <View style={styles.row}>
                {(['', 'english', 'arabic'] as const).map(language => (
                  <Chip
                    key={language}
                    disabled={disabled}
                    selected={
                      (filters.language ?? '').toLowerCase() === language
                    }
                    onPress={() => setFilters({ ...filters, language })}
                  >
                    {getString(
                      language === 'english'
                        ? 'bookSources.englishFilter'
                        : language === 'arabic'
                          ? 'bookSources.arabicFilter'
                          : 'bookSources.anyLanguage',
                    )}
                  </Chip>
                ))}
              </View>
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
              {getString(
                verified ? 'bookSources.account' : 'bookPreview.signIn',
              )}
            </Button>
            <Button disabled={disabled} onPress={check}>
              {getString('bookPreview.check')}
            </Button>
          </View>
          {!selection && (
            <>
              {!!results.length && (
                <View style={styles.row}>
                  <Text style={muted}>
                    {totalPages
                      ? getString('bookSources.pageOf', {
                          page,
                          total: totalPages,
                        })
                      : getString('bookSources.page', { page })}
                  </Text>
                  <IconButton
                    icon={grid ? 'view-list' : 'view-grid'}
                    accessibilityLabel={getString(
                      grid ? 'bookSources.listView' : 'bookSources.gridView',
                    )}
                    onPress={() => setGrid(!grid)}
                  />
                </View>
              )}
            </>
          )}
        </>
      )}
    </View>
  );
  return (
    <>
      {!embedded && (
        <Appbar
          mode="small"
          title={getString('bookPreview.title')}
          theme={theme}
          handleGoBack={() =>
            catalog
              ? setCatalog(false)
              : selection
                ? backToResults()
                : navigation.goBack()
          }
        />
      )}
      {manage && active && (
        <BookSourcesManager
          close={() => setManage(false)}
          changed={() => {
            setCatalogs(activeCatalogs());
            const updated = currentAdapter();
            if (updated.version !== adapter.version) {
              setAdapter(updated);
              setSelection(undefined);
              setResults([]);
              setTerm('');
              setMessage('');
            }
          }}
          browse={url => {
            setManage(false);
            setDestination(url);
            setCatalog(true);
          }}
        />
      )}
      {catalog ? (
        <CatalogBrowser
          header={header}
          catalogs={catalogs}
          manage={() => setManage(true)}
          destination={destination}
          queue={queue}
          disabled={disabled}
          onPage={() => {
            setMessage('');
            setDestination(undefined);
          }}
        />
      ) : (
        <FlatList<Edition>
          key={columns}
          numColumns={columns}
          columnWrapperStyle={columns > 1 ? styles.columns : undefined}
          data={selection ? [] : results}
          ref={scroll}
          contentContainerStyle={styles.container}
          keyboardShouldPersistTaps="handled"
          onScroll={({ nativeEvent }) => {
            if (
              !catalog &&
              !selection &&
              !lock.current &&
              restore.current === undefined
            ) {
              offset.current = Math.max(0, nativeEvent.contentOffset.y);
            }
          }}
          onContentSizeChange={() => {
            if (!catalog && !selection && restore.current !== undefined) {
              scroll.current?.scrollToOffset({
                offset: restore.current,
                animated: false,
              });
              restore.current = undefined;
            }
          }}
          keyExtractor={(item, index) => item.id + '-' + index}
          renderItem={({ item }) => (
            <Card
              mode="outlined"
              disabled={disabled}
              onPress={() => details(item)}
              style={
                grid
                  ? { width: (width - 32 - 12 * (columns - 1)) / columns }
                  : undefined
              }
            >
              <Card.Content style={grid ? styles.content : styles.record}>
                {item.cover ? (
                  <Image
                    style={grid ? styles.gridCover : styles.cover}
                    resizeMode="contain"
                    source={{ uri: item.cover }}
                  />
                ) : (
                  <View
                    style={[
                      grid ? styles.gridCover : styles.cover,
                      styles.placeholder,
                      { backgroundColor: theme.surfaceVariant },
                    ]}
                  >
                    <Text style={[styles.title, muted]}>
                      {item.title.slice(0, 1)}
                    </Text>
                  </View>
                )}
                <View
                  style={grid ? styles.content : [styles.flex, styles.content]}
                >
                  <Text
                    numberOfLines={grid ? 3 : undefined}
                    style={[styles.header, ink]}
                  >
                    {item.title}
                  </Text>
                  <Text numberOfLines={grid ? 3 : undefined} style={muted}>
                    {info(item) || getString('bookPreview.unknown')}
                  </Text>
                </View>
              </Card.Content>
            </Card>
          )}
          ListHeaderComponent={header}
          ListFooterComponent={
            !selection ? (
              <View style={styles.section}>
                {!!term && (
                  <View style={styles.row}>
                    {page > 1 && (
                      <Button
                        disabled={disabled}
                        onPress={() => search(term, page - 1, applied)}
                      >
                        {getString('bookPreview.previous')}
                      </Button>
                    )}
                    {!!nextPage && (
                      <Button
                        disabled={disabled}
                        onPress={() => search(term, nextPage, applied)}
                      >
                        {getString('bookPreview.more')}
                      </Button>
                    )}
                  </View>
                )}
                <Card mode="outlined">
                  <Card.Content style={styles.content}>
                    {!catalog && (
                      <View style={styles.row}>
                        <Text style={[styles.header, ink]}>
                          {getString('bookPreview.provider', {
                            version: adapter.version,
                          })}
                        </Text>
                        {(verified || preview) && (
                          <Chip compact>
                            {getString(
                              verified
                                ? 'bookSources.sessionVerified'
                                : 'bookPreview.preview',
                            )}
                          </Chip>
                        )}
                      </View>
                    )}

                    <Button
                      mode="contained-tonal"
                      disabled={disabled}
                      onPress={refresh}
                    >
                      {getString('bookPreview.update')}
                    </Button>
                    {preview && (
                      <Button
                        disabled={disabled}
                        onPress={() => setDiagnostics(!diagnostics)}
                      >
                        {getString('bookSources.diagnostics')}
                      </Button>
                    )}
                    {preview && diagnostics && (
                      <>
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
                      </>
                    )}
                  </Card.Content>
                </Card>
              </View>
            ) : undefined
          }
        />
      )}
    </>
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
  columns: { gap: 12 },
  section: { gap: 12 },
  gridCover: { width: '100%', aspectRatio: 0.72, borderRadius: 6 },
  placeholder: { alignItems: 'center', justifyContent: 'center' },
});
