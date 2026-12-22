import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactElement,
} from 'react';
import type { Catalog } from '@services/books/repository';
import {
  FlatList,
  Image,
  Keyboard,
  StyleSheet,
  View,
  Text,
} from 'react-native';
import { Button, Card, TextInput } from 'react-native-paper';
import { useTheme } from '@hooks/persisted';
import { getString } from '@i18n/translations';
import { MMKVStorage } from '@utils/mmkv/mmkv';
import {
  catalogSearch,
  openCatalog,
  gutenberg,
  type CatalogPage,
  type CatalogEntry,
} from '@services/books/opds';
import BookTranslationAction from '@components/translation/BookTranslationAction';
import NovelSummary from '@screens/novel/components/NovelSummary/NovelSummary';
import type {
  BookSelection,
  BookTranslationTarget,
} from '@services/books/jobs';
import { fetchCatalog } from '@services/books/transfer';

const lastCatalog = 'books.catalog.public';
export default function CatalogBrowser({
  header,
  catalogs,
  manage,
  destination,
  queue,
  disabled,
  onPage,
}: {
  header: ReactElement;
  catalogs: Catalog[];
  manage: () => void;
  destination?: string;
  queue: (
    title: string,
    ref: BookSelection,
    target?: BookTranslationTarget,
  ) => Promise<void>;
  disabled: boolean;
  onPage: () => void;
}) {
  const theme = useTheme();
  const scroll = useRef<FlatList<CatalogEntry>>(null);
  const toTop = () =>
    scroll.current?.scrollToOffset({ offset: 0, animated: false });
  function acquire(
    title: string,
    ref: BookSelection,
    target?: BookTranslationTarget,
  ) {
    toTop();
    return queue(title, ref, target);
  }
  const [address, setAddress] = useState(
    () => MMKVStorage.getString(lastCatalog) || gutenberg,
  );
  const [page, setPage] = useState<CatalogPage>();
  const [query, setQuery] = useState('');
  const [visiting, setBusy] = useState(false);
  const busy = visiting || !!destination;
  const [error, setError] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const lock = useRef(false);
  const blocked = busy || disabled;
  const ink = { color: theme.onSurface };
  const secondary = { color: theme.onSurfaceVariant };

  function remember(next: CatalogPage) {
    MMKVStorage.set(lastCatalog, next.address);
    setAddress(next.address);
    setQuery('');
    setHistory([]);
  }

  async function visit(
    url: string,
    action: 'open' | 'browse' | 'back' | 'search' = 'browse',
  ) {
    if (lock.current || blocked) return;
    lock.current = true;
    setBusy(true);
    setError(false);
    Keyboard.dismiss();
    toTop();
    onPage();
    try {
      const target =
        action === 'search' && page
          ? await catalogSearch(page, query, fetchCatalog)
          : url;
      const next = await openCatalog(target, fetchCatalog);
      if (action === 'open') {
        remember(next);
      } else if (action === 'back') {
        setHistory(previous => previous.slice(0, -1));
      } else if (page && next.address !== page.address) {
        setHistory(previous => [...previous, page.address]);
      }
      setPage(next);
    } catch {
      setError(true);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const openedFromManager = useEffectEvent(
    (url: string, next?: CatalogPage) => {
      onPage();
      toTop();
      setError(!next);
      setPage(next);
      if (next) remember(next);
      else setAddress(url);
    },
  );
  useEffect(() => {
    if (!destination) return;
    let active = true;
    openCatalog(destination, fetchCatalog).then(
      next => {
        if (active) openedFromManager(destination, next);
      },
      () => {
        if (active) openedFromManager(destination);
      },
    );
    return () => {
      active = false;
    };
  }, [destination]);
  const controls = (
    <View style={styles.container}>
      {header}
      <View style={styles.row}>
        {catalogs.map(item => (
          <Button
            key={item.id}
            mode="outlined"
            disabled={blocked}
            onPress={() => visit(item.url, 'open')}
          >
            {item.name}
          </Button>
        ))}
        <Button
          icon="plus"
          disabled={blocked}
          onPress={manage}
          accessibilityLabel={getString('bookSources.manageSources')}
        >
          {getString('bookSources.sourceMore')}
        </Button>
      </View>
      <TextInput
        mode="outlined"
        label={getString('bookSources.catalogUrl')}
        value={address}
        keyboardType="url"
        autoCapitalize="none"
        autoCorrect={false}
        onChangeText={setAddress}
        onSubmitEditing={() => visit(address.trim(), 'open')}
      />
      <Text style={secondary}>{getString('bookSources.catalogNote')}</Text>
      <View style={styles.row}>
        <Button
          mode="contained"
          disabled={blocked || !address.trim()}
          onPress={() => visit(address.trim(), 'open')}
        >
          {getString('bookSources.openCatalog')}
        </Button>
        <Button
          mode="outlined"
          disabled={blocked}
          onPress={() => visit(gutenberg, 'open')}
        >
          {getString('bookSources.gutenberg')}
        </Button>
      </View>
      {busy ? (
        <Text style={secondary} accessibilityLiveRegion="polite">
          {getString('bookPreview.wait')}
        </Text>
      ) : null}
      {error ? (
        <Text style={{ color: theme.error }} accessibilityLiveRegion="polite">
          {getString('bookSources.catalogError')}
        </Text>
      ) : null}
      {page ? (
        <>
          {history.length > 0 ? (
            <Button
              disabled={blocked}
              mode="text"
              onPress={() => visit(history[history.length - 1], 'back')}
            >
              {getString('bookSources.backCatalog')}
            </Button>
          ) : null}
          <Text style={[styles.heading, ink]}>{page.title}</Text>
          {page.search ||
          page.descriptor ||
          (!page.json &&
            new URL(page.address).origin === new URL(gutenberg).origin) ? (
            <View style={styles.row}>
              <TextInput
                style={styles.fill}
                label={getString('bookSources.searchCatalog')}
                mode="outlined"
                value={query}
                onChangeText={setQuery}
                returnKeyType="search"
                onSubmitEditing={() => {
                  if (query.trim()) void visit('', 'search');
                }}
              />
              <Button
                disabled={blocked || !query.trim()}
                mode="contained"
                onPress={() => visit('', 'search')}
              >
                {getString('bookPreview.search')}
              </Button>
            </View>
          ) : null}
          {!page.entries.length ? (
            <Text style={secondary}>
              {getString('bookSources.catalogEmpty')}
            </Text>
          ) : null}
        </>
      ) : null}
    </View>
  );
  return (
    <FlatList<CatalogEntry>
      ref={scroll}
      contentContainerStyle={styles.list}
      keyboardShouldPersistTaps="handled"
      data={page?.entries ?? []}
      ListHeaderComponent={controls}
      keyExtractor={(item, index) => item.id + '-' + index}
      initialNumToRender={5}
      windowSize={7}
      renderItem={({ item }) =>
        page ? (
          <Card
            mode="outlined"
            disabled={blocked}
            onPress={item.next ? () => visit(item.next!) : undefined}
          >
            <Card.Content style={styles.content}>
              <View style={styles.row}>
                {!!item.cover && (
                  <Image
                    resizeMode="contain"
                    source={{ uri: item.cover }}
                    style={styles.cover}
                  />
                )}
                <View style={styles.fill}>
                  {!!item.group && <Text style={secondary}>{item.group}</Text>}
                  <Text selectable={!item.next} style={[styles.title, ink]}>
                    {item.title}
                  </Text>
                  {!!(item.author || item.language) && (
                    <Text style={secondary}>
                      {[item.author, item.language].filter(Boolean).join(' · ')}
                    </Text>
                  )}
                  {!!item.description && !item.downloads.length && (
                    <Text style={secondary} numberOfLines={3}>
                      {item.description}
                    </Text>
                  )}
                </View>
              </View>
              {!!item.description && !!item.downloads.length && (
                <NovelSummary
                  selectable
                  summary={item.description}
                  theme={theme}
                  isExpanded={false}
                />
              )}
              {!!item.next && (
                <Button disabled={blocked} onPress={() => visit(item.next!)}>
                  {getString('bookSources.section')}
                </Button>
              )}
              {item.downloads.map(file => {
                const ref = {
                  source: 'opds' as const,
                  page: page.address,
                  edition: file.id,
                  format: file.format,
                  author: item.author,
                };
                return (
                  <View key={file.id}>
                    <Text style={secondary}>
                      {file.label}
                      {file.bytes
                        ? ' · ' + (file.bytes / 1048576).toFixed(2) + ' MiB'
                        : ''}
                    </Text>
                    {file.format === 'pdf' && (
                      <Text style={secondary}>
                        {getString('bookSources.pdfNote')}
                      </Text>
                    )}
                    <Button
                      icon="download"
                      mode="contained"
                      disabled={blocked}
                      onPress={() => acquire(item.title, ref)}
                    >
                      {file.format === 'epub'
                        ? getString('bookPreview.download')
                        : getString('bookSources.downloadFormat', {
                            format: file.format.toUpperCase(),
                          })}
                    </Button>
                    <BookTranslationAction
                      title={item.title}
                      disabled={blocked}
                      download={target => acquire(item.title, ref, target)}
                    />
                  </View>
                );
              })}
            </Card.Content>
          </Card>
        ) : null
      }
      ListFooterComponent={
        page?.next ? (
          <Button
            disabled={blocked}
            mode="outlined"
            onPress={() => visit(page.next!)}
          >
            {getString('bookSources.catalogNext')}
          </Button>
        ) : undefined
      }
    />
  );
}
const styles = StyleSheet.create({
  list: { padding: 16, gap: 14, paddingBottom: 42 },
  container: { gap: 12 },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  content: { gap: 10 },
  fill: { flex: 1, minWidth: 100 },
  title: { fontSize: 16, fontWeight: '600' },
  heading: { fontSize: 20, fontWeight: '700' },
  cover: { width: 52, height: 76 },
});
