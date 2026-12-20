import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

/** The actions for the selected rows; shown only while something is selected. */
export function BulkBar({ count, children }: { count: number; children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <div role="toolbar" aria-label={t('admin.bulk.label')} className="bulk-bar">
      <span>{t('admin.table.selected', { count })}</span>
      {children}
    </div>
  );
}
