import { useTranslation } from 'react-i18next';
import { useOptionalAuth } from '../auth/AuthProvider';
import { LANGUAGES, setLanguage, type Language } from './index';

/** Language select for the Layout header (R§14, R§15). Signed in, the choice is also saved to the account; a failed save keeps the switch. */
export function LanguageSwitcher() {
  const { t, i18n } = useTranslation();
  const auth = useOptionalAuth();
  const choose = (lang: Language) => {
    if (auth) void auth.chooseLanguage(lang).catch(() => undefined);
    else setLanguage(lang);
  };
  return (
    <label>
      <span className="visually-hidden">{t('common.language')}</span>
      <select data-testid="language-switcher" value={i18n.language} onChange={(e) => choose(e.target.value as Language)}>
        {LANGUAGES.map((l) => (
          <option key={l} value={l}>
            {t(`common.languages.${l}`)}
          </option>
        ))}
      </select>
    </label>
  );
}
