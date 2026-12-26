import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ExternalLink, FileUp, FolderOpen, Play, Settings2 } from 'lucide-react';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { open } from '@tauri-apps/plugin-dialog';
import { openUrl } from '@tauri-apps/plugin-opener';
import { useAppStore } from '@/stores/appStore';
import { isTauri } from '@/utils/paths';
import { accountTools, useAccountLibrary, type AccountTools } from '@/services/accountLibrary';
import {
  loadBattleCatalog,
  resolveGameDataRegion,
  resolveMaafgoAssetUrl,
  type GameDataRegion,
  type BattleDisplayCatalog,
} from '@/services/maafgoFarmingService';
import { compareBond, materialInfo, type AccountSnapshot } from '@/utils/accountLibrary';
import { materialGroups } from '@/utils/accountMaterials';
import { FeaturePageShell } from './FeaturePageShell';
import {
  ServantFace,
  getServantClassDisplay,
  normalizeServantClassKey,
} from './ServantPickerModal';

export function AccountLibraryPage() {
  const region = useAppStore((s) => {
    const inst = s.getActiveInstance();
    return resolveGameDataRegion(
      (inst && s.selectedResource[inst.id]) ||
        inst?.resourceName ||
        s.projectInterface?.resource[0]?.name,
    );
  });
  return <Library key={region} region={region} />;
}

function Library({ region }: { region: GameDataRegion }) {
  const { t } = useTranslation();
  const { snapshot, importFile, loading, failed } = useAccountLibrary(region);
  const [tools, setTools] = useState<AccountTools | null>(null);
  const [settings, setSettings] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [catalog, setCatalog] = useState<BattleDisplayCatalog | null>(null);
  const [view, setView] = useState<'servants' | 'items'>('servants');
  const running = useRef(false);
  const desktop = isTauri();

  useEffect(() => {
    if (!desktop) return;
    void accountTools('read')
      .then(paths => { setTools(paths); if (!paths.script) setSettings(true); })
      .catch(() => setMessage(t('account.toolError')));
    void loadBattleCatalog(region).then(setCatalog);
  }, [desktop, region, t]);

  const perform = useCallback(
    async (
      action: 'file' | 'latest' | 'launch' | 'script' | 'directory' | 'clear',
      path?: string,
    ) => {
      if (running.current || loading) return;
      running.current = true;
      setBusy(true);
      setMessage('');
      try {
        if (action === 'file' || action === 'latest') {
          const file =
            action === 'file'
              ? (path ?? (await open({ multiple: false, directory: false })))
              : undefined;
          if (action === 'file' && !file) return;
          await importFile(file ?? undefined);
          setMessage(t('account.success'));
        } else {
          setTools(await accountTools(action));
          if (action === 'launch') setMessage(t('account.started'));
        }
      } catch (error) {
        const key =
          error === 'region'
            ? 'wrongRegion'
            : error === 'directory'
              ? 'badDirectory'
              : error === 'empty'
                ? 'emptyDirectory'
                : action === 'file' || action === 'latest'
                  ? 'invalid'
                  : 'toolError';
        setMessage(t('account.' + key));
      } finally {
        running.current = false;
        setBusy(false);
      }
    },
    [loading, importFile, t],
  );

  useEffect(() => {
    if (!desktop) return;
    let alive = true;
    const listener = getCurrentWebviewWindow().onDragDropEvent(({ payload }) => {
      if (!alive || payload.type !== 'drop') return;
      if (payload.paths.length === 1) void perform('file', payload.paths[0]);
      else setMessage(t('account.oneFile'));
    });
    return () => {
      alive = false;
      void listener.then((off) => off()).catch(() => {});
    };
  }, [desktop, perform, t]);

  const disabled = busy || loading || !desktop;
  return (
    <FeaturePageShell
      title={t('account.title')}
      testId="account-library-page"
      hideFooter
      main={
        <div className="flex flex-col gap-3 text-text-primary">
          <section className="mg-card px-4 py-3 space-y-3">
            <div className="flex items-center flex-wrap gap-x-3 gap-y-1">
              <h2 className="font-semibold text-base">{t('account.title')}</h2>
              <span className="mg-badge">{region}</span>
              {snapshot && (
                <>
                  <span className="text-sm text-text-secondary">
                    {t('account.summary', {
                      servants: snapshot.servants.length,
                      items: snapshot.items.length,
                    })}
                  </span>
                  <span className="text-xs text-text-muted ml-auto">
                    {t('account.last')} {new Date(snapshot.importedAt).toLocaleString()}
                  </span>
                </>
              )}
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <button
                className="mg-btn mg-btn--primary"
                disabled={disabled}
                onClick={() => void perform('file')}
              >
                <FileUp size={16} />
                {t('account.import')}
              </button>
              <button
                className="mg-btn"
                disabled={disabled}
                title={tools?.script ?? undefined}
                onClick={() => (tools?.script ? void perform('launch') : setSettings(true))}
              >
                <Play size={15} />
                {t('account.launch')}
              </button>
              <button
                className="mg-btn"
                disabled={disabled}
                title={tools?.directory ?? undefined}
                onClick={() => (tools?.directory ? void perform('latest') : setSettings(true))}
              >
                <FolderOpen size={16} />
                {t('account.latest')}
              </button>
              <button
                className="mg-btn mg-btn--ghost"
                disabled={disabled}
                aria-expanded={settings}
                onClick={() => setSettings(!settings)}
              >
                <Settings2 size={16} />
                {t('account.tools')}
              </button>
              <button
                className="mg-btn mg-btn--ghost ml-auto"
                disabled={!desktop}
                onClick={() =>
                  void openUrl('https://chaldea.center/').catch(() =>
                    setMessage(t('account.openError')),
                  )
                }
              >
                {t('account.external')}
                <ExternalLink size={15} />
              </button>
            </div>
            {settings && (
              <div className="border-t border-border pt-2 text-[13px] text-text-secondary space-y-2">
                <p>{t('account.guide')}</p>
                {(['script', 'directory'] as const).map((key) => (
                  <div key={key} className="flex items-center gap-2">
                    <button
                      className="mg-btn mg-btn--sm"
                      disabled={disabled}
                      onClick={() => void perform(key)}
                    >
                      {t('account.' + key)}
                    </button>
                    <span className="truncate" title={tools?.[key] ?? undefined}>
                      {tools?.[key] || t('account.notSet')}
                    </span>
                  </div>
                ))}
                {(tools?.script || tools?.directory) && (
                  <button
                    className="mg-btn mg-btn--ghost mg-btn--sm"
                    disabled={disabled}
                    onClick={() => void perform('clear')}
                  >
                    {t('account.clear')}
                  </button>
                )}
              </div>
            )}
            {(busy || message || failed) && (
              <p role="status" className="text-[13px] text-text-secondary">
                {busy ? t('account.busy') : message || t('account.readError')}
              </p>
            )}
          </section>
          {snapshot ? (
            <section className="mg-card p-3">
              <div className="mg-seg mb-3">
                {(['servants', 'items'] as const).map((k) => (
                  <button
                    key={k}
                    className="mg-seg__item"
                    data-active={view === k}
                    aria-pressed={view === k}
                    onClick={() => setView(k)}
                  >
                    {t('account.' + k)} · {snapshot[k].length}
                  </button>
                ))}
              </div>
              {view === 'servants' ? (
                <Servants data={snapshot} catalog={catalog} />
              ) : (
                <Items data={snapshot} catalog={catalog} />
              )}
            </section>
          ) : (
            <section className="mg-card py-12 px-6 text-center text-sm text-text-secondary">
              <FileUp size={26} className="mx-auto mb-3 text-text-muted" />
              <p>{t(!desktop ? 'account.desktop' : loading ? 'account.busy' : 'account.empty')}</p>
              <p className="mt-2 text-xs text-text-muted">{t('account.privacy')}</p>
            </section>
          )}
        </div>
      }
    />
  );
}

interface ViewProps {
  data: AccountSnapshot;
  catalog: BattleDisplayCatalog | null;
}

function Servants({ data, catalog }: ViewProps) {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const [cls, setCls] = useState('');
  const [stars, setStars] = useState('');
  const [sort, setSort] = useState('bondDesc');
  const [skills, setSkills] = useState(false);
  const classes = [...new Set(data.servants.map((s) => normalizeServantClassKey(s.class)))].filter(
    Boolean,
  );
  const rows = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    return data.servants
      .filter((s) => {
        if (
          (cls && normalizeServantClassKey(s.class) !== cls) ||
          (stars && String(s.rarity) !== stars)
        )
          return false;
        const meta = catalog?.servants[s.id];
        return (
          !keyword ||
          [s.name, s.id, s.collection_no, meta?.name, meta?.nameJp, ...(meta?.aliases ?? [])]
            .join(' ')
            .toLowerCase()
            .includes(keyword)
        );
      })
      .sort((a, b) => {
        const byNo = (a.collection_no ?? a.id) - (b.collection_no ?? b.id);
        if (sort === 'number') return byNo;
        if (sort === 'level') return (b.level ?? -1) - (a.level ?? -1) || byNo;
        if (sort === 'stars') return (b.rarity ?? -1) - (a.rarity ?? -1) || byNo;
        return compareBond(a, b, sort === 'bondAsc') || byNo;
      });
  }, [data, catalog, search, cls, stars, sort]);

  return (
    <>
      <div className="flex items-center gap-2 flex-wrap mb-3">
        <input
          type="search"
          className="mg-input grow min-w-36"
          placeholder={t('account.search')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          className="mg-select"
          aria-label={t('account.classes')}
          value={cls}
          onChange={(e) => setCls(e.target.value)}
        >
          <option value="">{t('account.classes')}</option>
          {classes.map((c) => (
            <option key={c} value={c}>
              {getServantClassDisplay(c)}
            </option>
          ))}
        </select>
        <select
          className="mg-select"
          aria-label={t('account.allStars')}
          value={stars}
          onChange={(e) => setStars(e.target.value)}
        >
          <option value="">{t('account.allStars')}</option>
          {[5, 4, 3, 2, 1, 0].map((n) => (
            <option key={n} value={n}>
              {n}★
            </option>
          ))}
        </select>
        <select
          className="mg-select"
          aria-label={t('account.sort')}
          value={sort}
          onChange={(e) => setSort(e.target.value)}
        >
          {['bondDesc', 'bondAsc', 'level', 'number', 'stars'].map((k) => (
            <option key={k} value={k}>
              {t('account.' + k)}
            </option>
          ))}
        </select>
        <label className="text-[13px] flex items-center gap-1.5 px-1">
          <input type="checkbox" checked={skills} onChange={(e) => setSkills(e.target.checked)} />
          {t('account.skills')}
        </label>
      </div>
      <div className="grid gap-2 grid-cols-[repeat(auto-fill,minmax(min(100%,202px),1fr))]">
        {rows.map((s) => (
          <article
            key={s.id}
            className="flex items-center gap-2.5 p-2 rounded-md border border-border bg-bg-secondary"
          >
            <ServantFace id={s.id} name={s.name} region={data.region} size={54} localOnly />
            <div className="min-w-0 text-[12px] text-text-secondary tabular-nums leading-[18px]">
              <h3 className="truncate font-semibold text-[13px] text-text-primary" title={s.name}>
                {catalog?.servants[s.id]?.name || s.name}
              </h3>
              <div>
                Lv.{s.level ?? '—'} · {t('account.np')}
                {s.np ?? '—'}
              </div>
              <div className="text-accent">
                {t('account.bond')} {s.bond_level ?? '—'}/{s.bond_limit ?? '—'}
              </div>
              {skills && <div>{s.skills.map((n) => n ?? '—').join('/')}</div>}
            </div>
          </article>
        ))}
      </div>
      {!rows.length && (
        <p className="text-center text-sm py-6 text-text-muted">{t('account.none')}</p>
      )}
    </>
  );
}

function ItemIcon({ id, label, region }: { id: number; label: string; region: GameDataRegion }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void resolveMaafgoAssetUrl('item', id, region, undefined, true).then((url) => {
      if (alive) setSrc(url);
    });
    return () => {
      alive = false;
    };
  }, [id, region]);
  return src ? (
    <img src={src} alt="" width={36} height={36} loading="lazy" onError={() => setSrc(null)} />
  ) : (
    <span className="mg-badge shrink-0">{label.slice(0, 2)}</span>
  );
}

function Items({ data, catalog }: ViewProps) {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [sort, setSort] = useState('standard');
  const keyword = search.trim().toLowerCase();
  const rows = data.items
    .map((row) => ({ ...row, ...materialInfo(row.id, catalog?.items?.[row.id]?.name) }))
    .filter(
      (r) =>
        (!category || r.group === category) &&
        (r.label.toLowerCase().includes(keyword) || String(r.id).includes(keyword)),
    )
    .sort(
      (a, b) =>
        (sort === 'quantity'
          ? b.count - a.count
          : materialGroups.indexOf(a.group) - materialGroups.indexOf(b.group)) || a.id - b.id,
    );
  return (
    <>
      <div className="flex gap-2 flex-wrap mb-3">
        <input
          type="search"
          className="mg-input grow min-w-36"
          placeholder={t('account.searchItem')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          className="mg-select"
          aria-label={t('account.categories')}
          value={category}
          onChange={(e) => setCategory(e.target.value)}
        >
          <option value="">{t('account.categories')}</option>
          {materialGroups.map((k) => (
            <option key={k} value={k}>
              {t('account.' + k)}
            </option>
          ))}
        </select>
        <select
          className="mg-select"
          aria-label={t('account.sort')}
          value={sort}
          onChange={(e) => setSort(e.target.value)}
        >
          <option value="standard">{t('account.standard')}</option>
          <option value="quantity">{t('account.quantity')}</option>
        </select>
      </div>
      <div className="grid gap-2 grid-cols-[repeat(auto-fill,minmax(min(100%,200px),1fr))]">
        {rows.map((r) => (
          <article
            key={r.id}
            className="flex items-center gap-2 p-2 border border-border rounded-md text-[13px]"
          >
            <ItemIcon id={r.id} label={r.label} region={data.region} />
            <span className="truncate" title={r.label}>
              {r.label}
            </span>
            <strong className="ml-auto tabular-nums">×{r.count}</strong>
          </article>
        ))}
      </div>
      {!rows.length && (
        <p className="text-center text-sm py-6 text-text-muted">{t('account.none')}</p>
      )}
    </>
  );
}
