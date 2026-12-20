import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ApiError } from '../api/client';
import { safeReturnTo } from '../app/RequireAuth';
import { useToast } from '../components/Toast';
import { useAuth } from './AuthProvider';
import { dropEmpty, Field, formErrorText, passwordError, serverFieldErrors, type FieldErrors } from './form';

/** Basic shape only; the server applies R§12 in full. */
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** `/register` (US1, FR-001): checks the R§12 bounds before sending; registers in the current language. */
export function RegisterPage() {
  const { t } = useTranslation();
  const auth = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const [params] = useSearchParams();
  const returnTo = params.get('returnTo');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fields, setFields] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string>();
  const [busy, setBusy] = useState(false);

  function check(): FieldErrors {
    const n = name.trim();
    const m = email.trim();
    return dropEmpty({
      name: !n ? t('validation.required') : n.length > 100 ? t('validation.maxLength', { max: 100 }) : undefined,
      email: !m
        ? t('validation.required')
        : m.length > 254
          ? t('validation.maxLength', { max: 254 })
          : EMAIL_SHAPE.test(m)
            ? undefined
            : t('validation.email'),
      password: passwordError(t, password),
    });
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const local = check();
    setFields(local);
    setFormError(undefined);
    if (Object.keys(local).length) return;
    setBusy(true);
    try {
      await auth.register({ name: name.trim(), email: email.trim(), password });
      navigate(safeReturnTo(returnTo), { replace: true });
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      if (err.code === 'EMAIL_TAKEN') setFields({ email: t('errors.EMAIL_TAKEN') });
      else if (err.code === 'VALIDATION_FAILED') setFields(serverFieldErrors(t, err));
      else if (err.code === 'UNKNOWN_OUTCOME') toast.show({ kind: 'error', message: t('common.auth.unknownOutcome') });
      else setFormError(formErrorText(t, err));
    } finally {
      setBusy(false);
    }
  }

  const loginLink = returnTo ? `/login?returnTo=${encodeURIComponent(returnTo)}` : '/login';
  return (
    <section className="auth-page">
      <h1>{t('common.auth.registerTitle')}</h1>
      <form noValidate onSubmit={submit}>
        {formError ? <p role="alert">{formError}</p> : null}
        <Field name="name" autoComplete="name" label={t('common.auth.name')} value={name} onChange={(e) => setName(e.target.value)} error={fields.name} />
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
          autoComplete="new-password"
          label={t('common.auth.password')}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          error={fields.password}
        />
        <button type="submit" disabled={busy}>
          {t('common.auth.register')}
        </button>
      </form>
      <p>
        {t('common.auth.haveAccount')} <Link to={loginLink}>{t('common.signIn')}</Link>
      </p>
    </section>
  );
}
