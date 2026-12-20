import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';

export type FilterField =
  | { name: string; label: string; type: 'text' | 'date' | 'checkbox' }
  | { name: string; label: string; type: 'select'; options: { value: string; label: string }[] };

export interface FilterBarProps {
  fields: FilterField[];
  /** The applied values (from the URL); a change here replaces what is typed. */
  values: Record<string, string>;
  /** Called with every field's value (empty string = no filter). */
  onApply(values: Record<string, string>): void;
  /** Keeps ids apart when two bars are on one page. */
  idPrefix?: string;
}

/** Filters are typed freely and applied together (Apply / Enter), so one request is made per intent (FR-035). */
export function FilterBar({ fields, values, onApply, idPrefix = 'f' }: FilterBarProps) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(values);
  useEffect(() => setDraft(values), [values]);

  const get = (name: string) => draft[name] ?? '';
  const set = (name: string, value: string) => setDraft((d) => ({ ...d, [name]: value }));
  const all = (source: Record<string, string>) => Object.fromEntries(fields.map((f) => [f.name, source[f.name] ?? '']));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onApply(all(draft));
  };
  const clear = () => {
    const empty = all({});
    setDraft(empty);
    onApply(empty);
  };

  return (
    <form role="search" aria-label={t('admin.filters.label')} className="filter-bar" onSubmit={submit}>
      {fields.map((f) => {
        const id = `${idPrefix}-${f.name}`;
        if (f.type === 'checkbox') {
          return (
            <div className="field field-check" key={f.name}>
              <input id={id} type="checkbox" checked={get(f.name) === 'true'} onChange={(e) => set(f.name, e.target.checked ? 'true' : '')} />
              <label htmlFor={id}>{f.label}</label>
            </div>
          );
        }
        return (
          <div className="field" key={f.name}>
            <label htmlFor={id}>{f.label}</label>
            {f.type === 'select' ? (
              <select id={id} value={get(f.name)} onChange={(e) => set(f.name, e.target.value)}>
                <option value="">{t('admin.filters.any')}</option>
                {f.options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            ) : (
              <input id={id} type={f.type} value={get(f.name)} onChange={(e) => set(f.name, e.target.value)} />
            )}
          </div>
        );
      })}
      <button type="submit">{t('admin.filters.apply')}</button>
      <button type="button" onClick={clear}>
        {t('admin.filters.clear')}
      </button>
    </form>
  );
}
