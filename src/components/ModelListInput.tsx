import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown } from 'lucide-react';
import { useAppStore } from '@/stores/appStore';
import { getModelList, modelConnection, type ModelSource } from '@/services/modelList';

const buttonClass =
  'rounded-md border border-border px-2.5 py-1.5 text-sm text-text-primary hover:bg-bg-hover disabled:opacity-50';
const noModels: string[] = [];

export function ModelListInput({
  source,
  option,
  input,
  value,
  onChange,
  label,
  disabled,
  placeholder,
  invalid,
}: {
  source: ModelSource;
  option: string;
  input: string;
  value: string;
  onChange: (value: string) => void;
  label: string;
  disabled?: boolean;
  placeholder?: string;
  invalid?: boolean;
}) {
  const { t } = useTranslation();
  const pi = useAppStore((s) => s.projectInterface);
  const options = useAppStore((s) => s.globalOptionValues);
  const { baseUrl, apiKey } = modelConnection(source, pi?.option ?? {}, options);
  const models = useAppStore((s) => s.modelLists[source.api_key]?.[baseUrl]) ?? noModels;
  const cache = useAppStore((s) => s.cacheModelList);
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const generation = useRef(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const [active, setActive] = useState(-1);
  const visible = models.filter((model) => model.toLowerCase().includes(filter.toLowerCase()));
  const expanded = open && visible.length > 0 && !disabled;

  useEffect(() => {
    setNotice(null);
    setOpen(false);
    setBusy(false);
    return () => {
      generation.current++;
    };
  }, [apiKey, baseUrl, pi?.name, source.api_key, source.base_url]);

  function choose(model: string) {
    onChange(model);
    setOpen(false);
    setActive(-1);
    field.current?.focus();
  }

  async function request(showChoices: boolean) {
    const ticket = ++generation.current;
    setBusy(true);
    setNotice(null);
    setOpen(false);
    const result = !baseUrl
      ? { status: 'address' as const }
      : !apiKey
        ? { status: 'missingKey' as const }
        : await getModelList({ project: pi?.name ?? '', option, input });
    if (generation.current !== ticket) return;
    setBusy(false);
    if (result.status !== 'ok') {
      setNotice({
        error: true,
        text: t(
          'modelPicker.' + result.status,
          result.status === 'http' ? { code: result.code } : {},
        ),
      });
      return;
    }
    cache(source.api_key, baseUrl, result.models);
    setNotice({
      error: false,
      text: t(showChoices ? 'modelPicker.loaded' : 'modelPicker.connected', {
        count: result.models.length,
      }),
    });
    if (showChoices) {
      setFilter('');
      setActive(-1);
      setOpen(true);
      field.current?.focus();
    }
  }

  return (
    <div className="min-w-[min(14rem,100%)] flex-1 basis-[50%]">
      <div className="flex flex-wrap gap-2">
        <div
          className="relative min-w-32 flex-1"
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
          }}
        >
          <input
            ref={field}
            type="text"
            role="combobox"
            aria-label={label}
            aria-autocomplete="list"
            aria-controls={id}
            aria-expanded={Boolean(expanded)}
            aria-invalid={invalid}
            aria-activedescendant={expanded && active >= 0 ? id + '-' + active : undefined}
            autoComplete="off"
            spellCheck={false}
            disabled={disabled}
            value={value}
            placeholder={placeholder}
            className="w-full rounded-md border border-border bg-bg-secondary px-3 py-1.5 pr-8 text-sm text-text-primary focus:border-accent focus:outline-none"
            onChange={(e) => {
              onChange(e.target.value);
              setFilter(e.target.value);
              setActive(-1);
              setOpen(true);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setOpen(false);
                return;
              }
              if (e.key === 'Enter' && expanded && visible[active] !== undefined) {
                e.preventDefault();
                choose(visible[active]);
                return;
              }
              if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
              e.preventDefault();
              if (!expanded) {
                setFilter('');
                setOpen(true);
                setActive(e.key === 'ArrowDown' ? 0 : models.length - 1);
              } else
                setActive(
                  e.key === 'ArrowDown'
                    ? (active + 1) % visible.length
                    : active <= 0
                      ? visible.length - 1
                      : active - 1,
                );
            }}
          />
          <button
            type="button"
            aria-label={t('modelPicker.choices')}
            aria-controls={id}
            aria-expanded={Boolean(expanded)}
            disabled={disabled || models.length === 0}
            className="absolute inset-y-0 right-0 px-2 text-text-secondary disabled:opacity-40"
            onClick={() => {
              setFilter('');
              setActive(-1);
              setOpen(!expanded);
              field.current?.focus();
            }}
          >
            <ChevronDown className="h-4 w-4" />
          </button>
          {expanded && (
            <ul
              id={id}
              role="listbox"
              aria-label={label}
              className="absolute z-30 mt-1 max-h-56 w-full overflow-auto rounded-md border border-border bg-bg-secondary py-1 shadow-lg"
            >
              {visible.map((model, i) => (
                <li
                  key={model}
                  id={id + '-' + i}
                  role="option"
                  aria-selected={model === value}
                  className={
                    'cursor-pointer break-all px-3 py-1.5 text-sm hover:bg-bg-hover ' +
                    (i === active ? 'bg-bg-hover' : '')
                  }
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => choose(model)}
                >
                  {model}
                </li>
              ))}
            </ul>
          )}
        </div>
        <button
          type="button"
          disabled={disabled || busy}
          className={buttonClass}
          onClick={() => request(true)}
        >
          {t('modelPicker.fetch')}
        </button>
        <button
          type="button"
          disabled={disabled || busy}
          className={buttonClass}
          onClick={() => request(false)}
        >
          {t('modelPicker.test')}
        </button>
      </div>
      {notice && (
        <p
          role={notice.error ? 'alert' : 'status'}
          className={'mt-1 text-xs ' + (notice.error ? 'text-error' : 'text-text-secondary')}
        >
          {notice.text}
        </p>
      )}
    </div>
  );
}
