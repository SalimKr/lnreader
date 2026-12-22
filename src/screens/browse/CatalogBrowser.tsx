import { useRef, useState } from 'react';
import { Image, Keyboard, StyleSheet, View, Text } from 'react-native';
import { Button, Card, TextInput } from 'react-native-paper';
import { useTheme } from '@hooks/persisted';
import { getString } from '@i18n/translations';
import { MMKVStorage } from '@utils/mmkv/mmkv';
import {
  catalogSearch,
  openCatalog,
  gutenberg,
  type CatalogPage,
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
  queue,
  disabled,
  onPage,
}: {
  queue: (
    title: string,
    ref: BookSelection,
    target?: BookTranslationTarget,
  ) => Promise<void>;
  disabled: boolean;
  onPage: () => void;
}) {
  const theme = useTheme();
  const [address, setAddress] = useState(
    () => MMKVStorage.getString(lastCatalog) || gutenberg,
  );
  const [page, setPage] = useState<CatalogPage>();
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const lock = useRef(false);
  const blocked = busy || disabled;
  const ink = { color: theme.onSurface };
  const secondary = { color: theme.onSurfaceVariant };

  async function visit(
    url: string,
    action: 'open' | 'browse' | 'back' | 'search' = 'browse',
  ) {
    if (lock.current || disabled) return;
    lock.current = true;
    setBusy(true);
    setError(false);
    Keyboard.dismiss();
    onPage();
    try {
      const target =
        action === 'search' && page
          ? await catalogSearch(page, query, fetchCatalog)
          : url;
      const next = await openCatalog(target, fetchCatalog);
      if (action === 'open') {
        MMKVStorage.set(lastCatalog, next.address);
        setAddress(next.address);
        setQuery('');
        setHistory([]);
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
  return (
    <>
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
          new URL(page.address).origin === new URL(gutenberg).origin ? (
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
          {page.entries.map((item, index) => (
            <Card
              key={item.id + '-' + index}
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
                    <Text selectable={!item.next} style={[styles.title, ink]}>
                      {item.title}
                    </Text>
                    {!!(item.author || item.language) && (
                      <Text style={secondary}>
                        {[item.author, item.language]
                          .filter(Boolean)
                          .join(' · ')}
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
                  };
                  return (
                    <View key={file.id}>
                      <Text style={secondary}>
                        {file.label}
                        {file.bytes
                          ? ' · ' + (file.bytes / 1048576).toFixed(2) + ' MiB'
                          : ''}
                      </Text>
                      <Button
                        icon="download"
                        mode="contained"
                        disabled={blocked}
                        onPress={() => queue(item.title, ref)}
                      >
                        {getString('bookPreview.download')}
                      </Button>
                      <BookTranslationAction
                        title={item.title}
                        disabled={blocked}
                        download={target => queue(item.title, ref, target)}
                      />
                    </View>
                  );
                })}
              </Card.Content>
            </Card>
          ))}
          {!!page.next && (
            <Button
              disabled={blocked}
              mode="outlined"
              onPress={() => visit(page.next!)}
            >
              {getString('bookSources.catalogNext')}
            </Button>
          )}
        </>
      ) : null}
    </>
  );
}
const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  content: { gap: 10 },
  fill: { flex: 1, minWidth: 100 },
  title: { fontSize: 16, fontWeight: '600' },
  heading: { fontSize: 20, fontWeight: '700' },
  cover: { width: 52, height: 76 },
});
