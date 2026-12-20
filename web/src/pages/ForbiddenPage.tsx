import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

export function ForbiddenPage() {
  const { t } = useTranslation();
  return (
    <section data-testid="forbidden-page">
      <h1>{t('common.forbidden.title')}</h1>
      <p>{t('common.forbidden.body')}</p>
      <Link to="/">{t('common.forbidden.home')}</Link>
    </section>
  );
}
