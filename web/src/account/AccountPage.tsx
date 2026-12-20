import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { ApiError } from '../api/client';
import { useAuth } from '../auth/AuthProvider';
import { dropEmpty, Field, formErrorText, passwordError, serverFieldErrors, type FieldErrors } from '../auth/form';
import { useToast } from '../components/Toast';
import { LANGUAGES, type Language } from '../i18n';

/** `/account` (US1; R§10, R§15): password change, language, log out everywhere. */
export function AccountPage() {
  const { t, i18n } = useTranslation();
  const auth = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const [currentPassword, setCurrent] = useState('');
  const [newPassword, setNew] = useState('');
  const [fields, setFields] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string>();
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  const user = auth.user;
  if (!user) return null;

  const showError = (err: unknown) => {
    if (!(err instanceof ApiError)) throw err;
    toast.show({ kind: 'error', message: formErrorText(t, err) });
  };

  async function submitPassword(e: FormEvent) {
    e.preventDefault();
    const local = dropEmpty({
      currentPassword: currentPassword ? undefined : t('validation.required'),
      newPassword: passwordError(t, newPassword),
    });
    setFields(local);
    setFormError(undefined);
    setDone(false);
    if (Object.keys(local).length) return;
    setBusy(true);
    try {
      await auth.changePassword(currentPassword, newPassword);
      setCurrent('');
      setNew('');
      setDone(true);
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      if (err.code === 'INVALID_CURRENT_PASSWORD') setFields({ currentPassword: t('errors.INVALID_CURRENT_PASSWORD') });
      else if (err.code === 'VALIDATION_FAILED') setFields(serverFieldErrors(t, err));
      else if (err.code === 'UNKNOWN_OUTCOME') toast.show({ kind: 'error', message: t('common.auth.unknownOutcome') });
      else setFormError(formErrorText(t, err));
    } finally {
      setBusy(false);
    }
  }

  async function logoutEverywhere() {
    try {
      await auth.logoutEverywhere();
      navigate('/login', { replace: true });
    } catch (err) {
      showError(err);
    }
  }

  return (
    <section className="account-page">
      <h1>{t('common.account.title')}</h1>
      <p>{user.name}</p>
      <p>{user.email}</p>
      {user.mustChangePassword ? <p className="notice">{t('common.account.mustChange')}</p> : null}

      <h2>{t('common.account.passwordSection')}</h2>
      <form noValidate onSubmit={submitPassword}>
        {formError ? <p role="alert">{formError}</p> : null}
        {done ? <p role="status">{t('common.account.passwordChanged')}</p> : null}
        <Field
          name="currentPassword"
          type="password"
          autoComplete="current-password"
          label={t('common.account.currentPassword')}
          value={currentPassword}
          onChange={(e) => setCurrent(e.target.value)}
          error={fields.currentPassword}
        />
        <Field
          name="newPassword"
          type="password"
          autoComplete="new-password"
          label={t('common.account.newPassword')}
          value={newPassword}
          onChange={(e) => setNew(e.target.value)}
          error={fields.newPassword}
        />
        <button type="submit" disabled={busy}>
          {t('common.account.changePassword')}
        </button>
      </form>

      <label htmlFor="account-language">{t('common.language')}</label>
      <select
        id="account-language"
        value={i18n.language}
        onChange={(e) => void auth.chooseLanguage(e.target.value as Language).catch(showError)}
      >
        {LANGUAGES.map((l) => (
          <option key={l} value={l}>
            {t(`common.languages.${l}`)}
          </option>
        ))}
      </select>

      <h2>{t('common.account.logoutEverywhere')}</h2>
      <p>{t('common.account.logoutEverywhereHelp')}</p>
      <button type="button" onClick={() => void logoutEverywhere()}>
        {t('common.account.logoutEverywhere')}
      </button>
    </section>
  );
}
