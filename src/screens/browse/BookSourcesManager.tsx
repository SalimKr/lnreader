import { type ComponentRef, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
} from 'react-native';
import { Button, Card } from 'react-native-paper';
import { Appbar, SafeAreaView } from '@components';
import { useTheme } from '@hooks/persisted';
import { getString } from '@i18n/translations';
import { origin } from '@services/bookPreview/adapter';
import {
  checkSources,
  installations,
  installSource,
  removeCatalog,
  savedIndex,
  switchVersion,
} from '@services/books/repository';

export default function BookSourcesManager({
  close,
  changed,
  browse,
}: {
  close: () => void;
  changed: () => void;
  browse: (url: string) => void;
}) {
  const theme = useTheme();
  const [index, setIndex] = useState(savedIndex);
  const [installed, setInstalled] = useState(installations);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);

  async function run(action: () => Promise<string>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setMessage('');
    scroll.current?.scrollTo({ y: 0, animated: false });
    try {
      setMessage(await action());
      setInstalled(installations());
      changed();
    } catch {
      setMessage(getString('bookSources.sourceFailure'));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const ids = new Set([
    ...installed.map(row => row.current.id),
    ...index.map(item => item.id),
  ]);
  const muted = { color: theme.onSurfaceVariant };
  const done = () => {
    if (!lock.current) close();
  };
  return (
    <Modal visible onRequestClose={done} animationType="slide">
      <SafeAreaView>
        <Appbar
          mode="small"
          title={getString('bookSources.manageSources')}
          theme={theme}
          handleGoBack={done}
        />
        <ScrollView ref={scroll} contentContainerStyle={styles.container}>
          <Text style={muted}>{getString('bookSources.sourceInfo')}</Text>
          <Button
            disabled={busy}
            mode="contained"
            icon="refresh"
            onPress={() =>
              run(async () => {
                setIndex(await checkSources());
                return getString('bookSources.sourceChecked');
              })
            }
          >
            {getString('bookSources.sourceCheck')}
          </Button>
          {busy && <ActivityIndicator color={theme.primary} />}
          {!!message && (
            <Text
              style={{ color: theme.onSurface }}
              accessibilityLiveRegion="polite"
            >
              {message}
            </Text>
          )}
          {Array.from(ids, id => {
            const installedSource = installed.find(
              row => row.current.id === id,
            );
            const current = installedSource?.current;
            const previous = installedSource?.previous;
            const catalog = current && 'kind' in current ? current : undefined;
            const available = index.find(item => item.id === id);
            const update =
              available &&
              available.version >
                Math.max(current?.version ?? 0, previous?.version ?? 0)
                ? available
                : undefined;
            const name = catalog?.name ?? available?.name ?? 'Z-Library';
            const host = catalog
              ? new URL(catalog.url).origin
              : (available?.origin ?? origin);
            const saved = getString('bookSources.sourceSaved', { name });
            return (
              <Card key={id} mode="outlined">
                <Card.Content style={styles.content}>
                  <Text style={[styles.title, { color: theme.onSurface }]}>
                    {name}
                  </Text>
                  <Text style={muted} selectable>
                    {host}
                  </Text>
                  {!!current && (
                    <Text style={muted}>
                      {getString('bookSources.sourceInstalled', {
                        version: current.version,
                      })}
                    </Text>
                  )}
                  {update && update.origin !== host && (
                    <Text style={muted} selectable>
                      {update.origin}
                    </Text>
                  )}
                  {update && (
                    <Button
                      mode="contained-tonal"
                      disabled={busy}
                      icon="download"
                      onPress={() =>
                        run(async () => {
                          await installSource(update);
                          return saved;
                        })
                      }
                    >
                      {getString(
                        current
                          ? 'bookSources.sourceUpdate'
                          : 'bookSources.sourceInstall',
                        { version: update.version },
                      )}
                    </Button>
                  )}
                  {catalog && (
                    <Button
                      mode="outlined"
                      icon="book-open-variant"
                      disabled={busy}
                      onPress={() => browse(catalog.url)}
                    >
                      {getString('bookSources.sourceBrowse')}
                    </Button>
                  )}
                  {previous && current && (
                    <Button
                      disabled={busy}
                      icon="history"
                      onPress={() =>
                        run(async () => {
                          switchVersion(id);
                          return saved;
                        })
                      }
                    >
                      {getString(
                        previous.version < current.version
                          ? 'bookSources.sourceRollback'
                          : 'bookSources.sourceRestore',
                        { version: previous.version },
                      )}
                    </Button>
                  )}
                  {catalog && (
                    <Button
                      textColor={theme.error}
                      disabled={busy}
                      onPress={() =>
                        run(async () => {
                          removeCatalog(id);
                          return getString('bookSources.sourceRemoved');
                        })
                      }
                    >
                      {getString('bookSources.sourceRemove')}
                    </Button>
                  )}
                </Card.Content>
              </Card>
            );
          })}
          <Button disabled={busy} onPress={done}>
            {getString('common.close')}
          </Button>
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}
const styles = StyleSheet.create({
  container: { padding: 16, gap: 14, paddingBottom: 40 },
  content: { gap: 8 },
  title: { fontSize: 18, fontWeight: '600' },
});
