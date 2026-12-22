import { Alert } from 'react-native';
import { Appbar, Button } from 'react-native-paper';
import { useTranslateSettings } from '@hooks/persisted/useTranslateSettings';
import { getString } from '@i18n/translations';
import { backgroundTasks } from '@services/backgroundTasks';
import type { BookTranslationTarget } from '@services/books/jobs';
import { PROVIDER_LIST } from '@services/translate/types';
import { showToast } from '@utils/showToast';
import { LANGUAGES } from './TranslationOptions';

type Props = {
  title: string;
  disabled?: boolean;
} & (
  | { download: (target: BookTranslationTarget) => void }
  | { novelId: number; selection?: number[]; onQueued?: () => void }
);

export default function BookTranslationAction(props: Props) {
  const {
    translateEnabled,
    translateProvider = 'gtx',
    translateTargetLanguage: language,
  } = useTranslateSettings();
  if (!translateEnabled) return null;
  const provider = PROVIDER_LIST.find(item => item.id === translateProvider);
  if (!provider) return null;
  const selection = 'selection' in props && props.selection;
  const label = getString(
    selection
      ? 'bookSources.translateSelected'
      : 'download' in props
        ? 'bookSources.downloadTranslate'
        : 'bookSources.translateBook',
  );

  async function start() {
    const target = { provider: translateProvider, language };
    if ('download' in props) return props.download(target);
    try {
      const state = await backgroundTasks.enqueueBookTranslation(
        props.novelId,
        props.title,
        target,
        props.selection,
      );
      if (state) {
        showToast(
          getString(
            state === 'queued'
              ? 'bookSources.translationQueued'
              : 'bookSources.translationPending',
          ),
        );
        props.onQueued?.();
        return;
      }
    } catch {
      // The user can retry from the same book or chapter selection.
    }
    showToast(getString('bookSources.translationUnavailable'));
  }

  function confirm() {
    Alert.alert(
      label,
      getString('bookSources.confirmTranslate', {
        title: props.title,
        provider: provider!.label,
        language:
          LANGUAGES.find(item => item.code === language)?.label ?? language,
      }),
      [
        { text: getString('common.cancel'), style: 'cancel' },
        { text: label, onPress: () => void start() },
      ],
    );
  }

  return selection ? (
    <Appbar.Action
      accessibilityLabel={label}
      icon="translate"
      onPress={confirm}
      disabled={props.disabled}
    />
  ) : (
    <Button
      mode="contained-tonal"
      icon="translate"
      disabled={props.disabled}
      onPress={confirm}
    >
      {label}
    </Button>
  );
}
