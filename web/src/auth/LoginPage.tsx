import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ApiError } from '../api/client';
import { safeReturnTo } from '../app/RequireAuth';
import { useToast } from '../components/Toast';
import { useAuth } from './AuthProvider';
import { dropEmpty, Field, formErrorText, serverFieldErrors, type FieldErrors } from './form';

/** `/login` (US1): on success go to a safe `returnTo` (R§14). */
export function LoginPage() {
  const { t } = useTranslation();
  const auth = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const [params] = useSearchParams();
  const returnTo = params.get('returnTo');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fields, setFields] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const local = dropEmpty({
      email: email.trim() ? undefined : t('validation.required'),
      password: password ? undefined : t('validation.required'),
    });
    setFields(local);
    setFormError(undefined);
    if (Object.keys(local).length) return;
    setBusy(true);
    try {
      const { mustChangePassword } = await auth.login(email.trim(), password);
      // contracts/api.md: a gated account goes to the password form first.
      navigate(mustChangePassword ? '/account' : safeReturnTo(returnTo), { replace: true });
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      if (err.code === 'VALIDATION_FAILED') setFields(serverFieldErrors(t, err));
      // No retry on login: the outcome is unknown (contracts/api.md, UNKNOWN_OUTCOME).
      else if (err.code === 'UNKNOWN_OUTCOME') toast.show({ kind: 'error', message: t('common.auth.unknownOutcome') });
      else setFormError(formErrorText(t, err));
    } finally {
      setBusy(false);
    }
  }

  const registerLink = returnTo ? `/register?returnTo=${encodeURIComponent(returnTo)}` : '/register';
  return (
    <section className="auth-page">
      <h1>{t('common.auth.loginTitle')}</h1>
      <form noValidate onSubmit={submit}>
        {formError ? <p role="alert">{formError}</p> : null}
        <Field
          name="email"
          type="email"
          autoComplete="email"
          label={t('common.auth.email')}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          error={fields.email}
        />
        <Field
          name="password"
          type="password"
          autoComplete="current-password"
          label={t('common.auth.password')}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          error={fields.password}
        />
        <button type="submit" disabled={busy}>
          {t('common.signIn')}
        </button>
      </form>
      <p>
        {t('common.auth.noAccount')} <Link to={registerLink}>{t('common.auth.register')}</Link>
      </p>
    </section>
  );
}
