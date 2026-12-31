import { SettingsHint, SettingsPage } from '../components/SettingsPage';
import { ChoiceCards, Section } from '../components/ui';
import { SUPPORTED_LANGUAGES, getLanguage, i18nEvents, setLanguage, t } from '../i18n';
import { useBus } from '../app/useBus';

/** The language of the app's texts. */
export function LanguageScreen() {
  useBus(i18nEvents, ['language.changed']);
  return (
    <SettingsPage>
      <Section>
        <ChoiceCards value={getLanguage()} onChange={setLanguage}
          options={SUPPORTED_LANGUAGES.map(language => ({ value: language.code, label: language.label }))} />
        <SettingsHint>{t('settings.languageHint')}</SettingsHint>
      </Section>
    </SettingsPage>
  );
}
