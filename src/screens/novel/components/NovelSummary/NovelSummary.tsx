import { getString } from '@i18n/translations';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import MaterialCommunityIcons from '@react-native-vector-icons/material-design-icons';

import {
  LANGUAGES,
  LanguagePickerModal,
} from '@components/translation/TranslationOptions';
import {
  initialTranslateSettings,
  useTranslateSettings,
  type TranslateSettings,
} from '@hooks/persisted/useTranslateSettings';
import { getProviderConfig } from '@services/translate/providerConfig';
import {
  GtxCooldownError,
  gtxQueue,
} from '@services/translate/providers/gtxQueue';
import { translationAttributes } from '@utils/chapterHtml';
import { translateSummary } from '@utils/translate';
import NativeFile from '@modules/native-file';
import { plainDescription } from '@services/epub/description';
import { ThemeColors } from '@theme/types';

interface NovelSummaryProps {
  summary: string;
  selectable?: boolean;
  isLocal?: boolean;
  isExpanded: boolean;
  theme: ThemeColors;
}

const NovelSummary = ({
  summary: raw,
  isLocal,
  ...rest
}: NovelSummaryProps) => {
  const summary = useMemo(
    () => (isLocal ? plainDescription(raw) : raw),
    [raw, isLocal],
  );
  const props = { ...rest, summary, isLocal };
  const settings = useTranslateSettings();
  if (!props.summary.trim()) {
    return <SummaryText {...props} summary="" />;
  }
  if (!settings.translateEnabled) return <SummaryText {...props} />;

  // A refresh or a change of provider must also discard in-flight results.
  const {
    translateProvider,
    translateTargetLanguage,
    deeplPlan,
    microsoftRegion,
  } = settings;
  return (
    <TranslatableSummary
      key={JSON.stringify([
        translateProvider,
        translateTargetLanguage,
        deeplPlan,
        microsoftRegion,
        settings.allowOfflineDescriptions,
        props.summary,
      ])}
      {...props}
      settings={settings}
    />
  );
};

function TranslatableSummary({
  summary,
  selectable,
  isLocal,
  theme,
  isExpanded,
  settings,
}: NovelSummaryProps & { settings: TranslateSettings }) {
  const [language, setLanguage] = useState(
    settings.translateTargetLanguage ||
      initialTranslateSettings.translateTargetLanguage,
  );
  const [pickerOpen, setPickerOpen] = useState(false);
  const [translated, setTranslated] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [onDevice, setOnDevice] = useState(false);
  const [waiting, setWaiting] = useState('');
  const request = useRef<AbortController | null>(null);
  const results = useRef(new Map<string, string>());
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      request.current?.abort();
    };
  }, []);
  const canRetry = useSyncExternalStore(
    gtxQueue.subscribeRetry,
    gtxQueue.canRetryNow,
  );
  const allowDevice =
    isLocal &&
    settings.allowOfflineDescriptions === true &&
    (settings.translateProvider ?? 'gtx') === 'gtx' &&
    !!NativeFile.translateDescription;

  const showOriginal = () => {
    request.current?.abort();
    request.current = null;
    setLoading(false);
    setTranslated('');
    setError('');
    setWaiting('');
    setOnDevice(false);
  };

  const translate = async (device = false) => {
    if (!mounted.current || request.current || (device && !allowDevice)) return;
    const cacheKey = device ? 'device/' + language : language;
    const cached = results.current.get(cacheKey);
    setError('');
    setWaiting('');
    setOnDevice(device);
    if (cached) {
      setTranslated(cached);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    request.current = controller;
    setLoading(true);
    try {
      const provider = settings.translateProvider ?? 'gtx';
      if (device && NativeFile.translateDescription) {
        const result = await NativeFile.translateDescription(summary, language);
        if (signal.aborted) return;
        if (!result.trim()) throw new Error('empty');
        results.current.set(cacheKey, result);
        setTranslated(result);
        return;
      }
      const config = await getProviderConfig(provider, settings, signal);
      if (signal.aborted) return;
      if (provider !== 'gtx' && !config.apiKey) {
        setError(getString('novelScreen.summaryKeyRequired'));
        return;
      }
      const result = await translateSummary(summary, language, {
        ...config,
        onCooldown: retryAt => {
          if (!signal.aborted) {
            setWaiting(
              getString('bookSources.retryDescription', {
                time: new Date(retryAt).toLocaleTimeString(),
              }),
            );
          }
        },
        onChunkComplete: () => {
          if (!signal.aborted) setWaiting('');
        },
      });
      if (signal.aborted) return;
      results.current.set(cacheKey, result);
      setTranslated(result);
    } catch (failure) {
      if (signal.aborted) return;
      if (device) {
        setError(
          getString(
            (failure as { code?: string })?.code === 'UNSUPPORTED_LANGUAGE'
              ? 'bookSources.languageUnavailable'
              : 'bookSources.deviceFailed',
          ),
        );
        return;
      }
      setError(
        failure instanceof GtxCooldownError
          ? failure.message
          : getString('translation.failed'),
      );
    } finally {
      if (!signal.aborted) {
        request.current = null;
        setLoading(false);
        setWaiting('');
      }
    }
  };

  const offerDevice = () => {
    const active = request.current;
    Alert.alert(
      getString('bookSources.device'),
      getString('bookSources.modelNotice'),
      [
        { text: getString('common.cancel'), style: 'cancel' },
        {
          text: getString('bookSources.translateGoogle'),
          onPress: () => {
            if (active !== request.current || active?.signal.aborted) return;
            showOriginal();
            void translate(true);
          },
        },
      ],
    );
  };

  const label =
    LANGUAGES.find(item => item.code === language)?.label ??
    language.toUpperCase();
  const action = loading
    ? getString('common.cancel')
    : translated
      ? getString('novelScreen.showOriginal')
      : error
        ? getString('common.retry')
        : getString('novelScreen.translateSummary');
  return (
    <>
      <View style={styles.controls}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={action}
          accessibilityState={{ busy: loading }}
          onPress={loading || translated ? showOriginal : () => translate()}
          style={styles.action}
          android_ripple={{ color: theme.surfaceVariant }}
        >
          {loading ? (
            <ActivityIndicator size="small" color={theme.primary} />
          ) : (
            <MaterialCommunityIcons
              name={translated ? 'undo' : 'translate'}
              size={19}
              color={theme.primary}
            />
          )}
          <Text style={[styles.actionLabel, { color: theme.primary }]}>
            {action}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={getString('translation.translateTo', {
            language: label,
          })}
          accessibilityHint={getString('translation.selectTargetLanguage')}
          onPress={() => setPickerOpen(true)}
          style={styles.language}
        >
          <View
            style={[styles.chip, { backgroundColor: theme.surfaceVariant }]}
          >
            <Text style={{ color: theme.onSurfaceVariant }}>{label}</Text>
            <MaterialCommunityIcons
              name="chevron-down"
              color={theme.onSurfaceVariant}
              size={18}
            />
          </View>
        </Pressable>
      </View>
      {waiting ? (
        <Text
          accessibilityLiveRegion="polite"
          style={{ color: theme.onSurfaceVariant }}
        >
          {waiting}
        </Text>
      ) : null}
      {waiting && canRetry ? (
        <Pressable
          accessibilityRole="button"
          style={styles.action}
          onPress={gtxQueue.retryNow}
        >
          <Text style={[styles.actionLabel, { color: theme.primary }]}>
            {getString('translation.retryGoogle')}
          </Text>
        </Pressable>
      ) : null}
      {allowDevice && !translated && (!loading || waiting) ? (
        <Pressable
          accessibilityRole="button"
          style={styles.action}
          onPress={offerDevice}
        >
          <MaterialCommunityIcons
            name="cellphone"
            size={18}
            color={theme.primary}
          />
          <Text style={[styles.actionLabel, { color: theme.primary }]}>
            {getString('bookSources.device')}
          </Text>
        </Pressable>
      ) : null}
      {loading && onDevice ? (
        <Text style={{ color: theme.onSurfaceVariant }}>
          {getString('bookSources.preparing')}
        </Text>
      ) : null}
      {error ? (
        <Text
          accessibilityLiveRegion="polite"
          style={[styles.error, { color: theme.error }]}
        >
          {error}
        </Text>
      ) : null}
      <SummaryText
        theme={theme}
        selectable={selectable}
        summary={translated || summary}
        isExpanded={isExpanded}
        language={translated ? language : undefined}
      />
      {translated && onDevice ? (
        <Pressable
          accessibilityLabel={getString('bookSources.notice')}
          accessibilityRole="link"
          style={styles.attribution}
          onPress={() =>
            void Linking.openURL(
              'https://docs.cloud.google.com/translate/attribution#disclaimer',
            ).catch(() => {})
          }
        >
          <Image
            source={require('../../../../../assets/google-translate.png')}
            style={{ width: 176, height: 16 }}
          />
        </Pressable>
      ) : null}
      {pickerOpen && (
        <LanguagePickerModal
          visible
          currentLanguage={language}
          onDismiss={() => setPickerOpen(false)}
          onSelect={code => {
            if (language === code) return;
            showOriginal();
            setLanguage(code);
          }}
        />
      )}
    </>
  );
}

const SummaryText = ({
  summary,
  selectable,
  isExpanded,
  theme,
  language,
}: NovelSummaryProps & { language?: string }) => {
  const textColor = theme.onSurfaceVariant;
  const direction = language ? translationAttributes(language).dir : undefined;

  const [expanded, setExpanded] = useState(isExpanded);
  return (
    <Pressable
      style={styles.summaryContainer}
      onPress={() => setExpanded(value => !value)}
      disabled={!summary}
      accessibilityState={{ expanded }}
    >
      <Text
        selectable={selectable}
        style={[
          styles.summaryText,
          { color: textColor },
          direction && {
            writingDirection: direction === 'rtl' ? 'rtl' : 'ltr',
            textAlign: direction === 'rtl' ? 'right' : 'left',
          },
        ]}
        numberOfLines={expanded ? undefined : 3}
      >
        {summary || getString('novelScreen.noSummary')}
      </Text>
      {summary ? (
        <MaterialCommunityIcons
          name={expanded ? 'chevron-up' : 'chevron-down'}
          color={theme.onBackground}
          size={24}
          style={styles.icon}
        />
      ) : null}
    </Pressable>
  );
};

export default NovelSummary;

const styles = StyleSheet.create({
  attribution: {
    backgroundColor: '#fff',
    padding: 6,
    borderRadius: 4,
    alignSelf: 'flex-start',
  },
  controls: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    paddingHorizontal: 16,
    columnGap: 8,
  },
  action: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 48,
    gap: 8,
    flexShrink: 1,
  },
  actionLabel: { fontWeight: '500', flexShrink: 1 },
  language: { minHeight: 48, justifyContent: 'center' },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 16,
    paddingVertical: 6,
    paddingLeft: 12,
    paddingRight: 6,
    gap: 4,
  },
  error: { paddingHorizontal: 16 },
  icon: { alignSelf: 'center' },
  summaryContainer: {
    marginBottom: 8,
    paddingHorizontal: 16,
    paddingTop: 8,
  },
  summaryText: {
    lineHeight: 20,
  },
});
