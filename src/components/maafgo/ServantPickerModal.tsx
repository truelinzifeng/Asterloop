import { t } from 'i18next';
import { useAccountLibrary } from '@/services/accountLibrary';
import { compareBond, matchesOwnership } from '@/utils/accountLibrary';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  RefreshCw,
  Search,
  Trash2,
  UserRound,
  X,
} from 'lucide-react';
import {
  resolveMaafgoAssetUrl,
  type BattleDisplayCatalog,
  type GameDataRegion,
} from '@/services/maafgoFarmingService';

export interface ServantPickerEntry {
  id: number;
  name: string;
  nameJp?: string;
  collectionNo?: number;
  className?: string;
  rarity?: number;
  aliases?: string[];
}

export const SERVANT_CLASS_LABELS: Record<string, { short: string; label: string }> = {
  saber: { short: '剑', label: 'Saber' },
  archer: { short: '弓', label: 'Archer' },
  lancer: { short: '枪', label: 'Lancer' },
  rider: { short: '骑', label: 'Rider' },
  caster: { short: '术', label: 'Caster' },
  assassin: { short: '杀', label: 'Assassin' },
  berserker: { short: '狂', label: 'Berserker' },
  ruler: { short: '尺', label: 'Ruler' },
  avenger: { short: '仇', label: 'Avenger' },
  moonCancer: { short: '月', label: 'MoonCancer' },
  alterEgo: { short: '他', label: 'AlterEgo' },
  foreigner: { short: '降', label: 'Foreigner' },
  pretender: { short: '伪', label: 'Pretender' },
  shielder: { short: '盾', label: 'Shielder' },
  beast: { short: '兽', label: 'Beast' },
  unBeast: { short: '兽', label: 'Beast' },
};

const CLASS_FILTER_ORDER = [
  'saber',
  'archer',
  'lancer',
  'rider',
  'caster',
  'assassin',
  'berserker',
  'ruler',
  'avenger',
  'moonCancer',
  'alterEgo',
  'foreigner',
  'pretender',
  'shielder',
  'beast',
] as const;

export function normalizeServantClassKey(raw?: string | null): string {
  if (!raw) return '';
  const norm = raw.trim();
  if (norm === 'unBeast' || norm.toLowerCase() === 'beast' || norm.toLowerCase().startsWith('beast')) {
    return 'beast';
  }
  const lower = norm.toLowerCase();
  for (const key of Object.keys(SERVANT_CLASS_LABELS)) {
    if (key.toLowerCase() === lower) return key;
  }
  return norm;
}

export function getServantClassShort(raw?: string | null): string {
  const key = normalizeServantClassKey(raw);
  return SERVANT_CLASS_LABELS[key]?.short ?? (raw || '未知');
}

export function getServantClassDisplay(raw?: string | null): string {
  const key = normalizeServantClassKey(raw);
  const info = SERVANT_CLASS_LABELS[key];
  if (!info) return raw || '未知职阶';
  return `${info.short} · ${info.label}`;
}

export function buildServantPickerEntries(
  catalog: BattleDisplayCatalog | null,
  fallbackEntries?: ServantPickerEntry[],
  allowedIds?: Set<number> | null,
): ServantPickerEntry[] {
  const map = new Map<number, ServantPickerEntry>();

  if (fallbackEntries) {
    for (const item of fallbackEntries) {
      if (!Number.isInteger(item.id) || item.id <= 0) continue;
      if (allowedIds && !allowedIds.has(item.id)) continue;
      map.set(item.id, { ...item });
    }
  }

  if (catalog?.servants) {
    for (const [idStr, item] of Object.entries(catalog.servants)) {
      const id = Number(idStr);
      if (!Number.isInteger(id) || id <= 0) continue;
      if (allowedIds && !allowedIds.has(id)) continue;
      const prev = map.get(id);
      map.set(id, {
        id,
        name: item.name || prev?.name || `从者 ${id}`,
        nameJp: item.nameJp ?? prev?.nameJp,
        collectionNo: item.collectionNo ?? prev?.collectionNo,
        className: item.className ?? prev?.className,
        rarity: item.rarity ?? prev?.rarity,
        aliases: item.aliases ?? prev?.aliases,
      });
    }
  }

  return Array.from(map.values()).sort((a, b) => {
    const ca = a.collectionNo ?? Number.MAX_SAFE_INTEGER;
    const cb = b.collectionNo ?? Number.MAX_SAFE_INTEGER;
    if (ca !== cb) return ca - cb;
    return a.id - b.id;
  });
}

type SortKey = 'bond_asc' | 'bond_desc' | 'collection_asc' | 'collection_desc' | 'rarity_desc' | 'rarity_asc' | 'id_asc';

export interface ServantPickerModalProps {
  open: boolean;
  mode: 'single' | 'multi';
  title: string;
  subtitle?: string;
  catalog: BattleDisplayCatalog | null;
  catalogLoading?: boolean;
  catalogError?: string | null;
  onRetryCatalog?: () => void;
  region: GameDataRegion;
  allowedIds?: Set<number> | null;
  fallbackEntries?: ServantPickerEntry[];
  initialSelectedIds: number[];
  confirmLabel?: string;
  allowClear?: boolean;
  onConfirm: (selectedIds: number[]) => void;
  onCancel: () => void;
}

export function ServantFace({
  id,
  name,
  region,
  size = 44,
  localOnly = false,
}: {
  id: number;
  name: string;
  region: GameDataRegion;
  size?: number;
  localOnly?: boolean;
}) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    setFailed(false);
    setSrc(null);
    void resolveMaafgoAssetUrl('servant', id, region, undefined, localOnly).then((url) => {
      if (!alive) return;
      if (url) setSrc(url);
      else setFailed(true);
    });
    return () => {
      alive = false;
    };
  }, [id, region, localOnly]);

  if (failed || !src) {
    return (
      <div
        className="rounded-md bg-bg-tertiary border border-border flex items-center justify-center text-text-muted shrink-0"
        style={{ width: size, height: size }}
      >
        <UserRound className="w-5 h-5 opacity-60" />
      </div>
    );
  }
  return (
    <img
      src={src}
      alt={name}
      loading="lazy"
      onError={() => setFailed(true)}
      className="rounded-md object-cover border border-border/80 bg-bg-tertiary shrink-0"
      style={{ width: size, height: size }}
    />
  );
}

export function ServantPickerModal({
  open,
  mode,
  title,
  subtitle,
  catalog,
  catalogLoading = false,
  catalogError = null,
  onRetryCatalog,
  region,
  allowedIds = null,
  fallbackEntries,
  initialSelectedIds,
  confirmLabel,
  allowClear = false,
  onConfirm,
  onCancel,
}: ServantPickerModalProps) {
  const [draftIds, setDraftIds] = useState<number[]>(initialSelectedIds);
  const [search, setSearch] = useState('');
  const [classFilter, setClassFilter] = useState<string>('all');
  const [rarityFilter, setRarityFilter] = useState<number | 'all'>('all');
  const [sortBy, setSortBy] = useState<SortKey>('collection_asc');
  const { snapshot } = useAccountLibrary(region, open && mode === 'multi');
  const owned = useMemo(() => new Map(snapshot?.servants.map(row => [row.id, row])), [snapshot]);
  const [onlyOwned, setOnlyOwned] = useState(false);
  const [hideFull, setHideFull] = useState(false);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setDraftIds(
        mode === 'single'
          ? initialSelectedIds.slice(0, 1)
          : Array.from(new Set(initialSelectedIds.filter((id) => Number.isInteger(id) && id > 0))),
      );
      setOnlyOwned(false);
      setHideFull(false);
      setSearch('');
      setClassFilter('all');
      setRarityFilter('all');
      setSortBy('collection_asc');
    }
    wasOpenRef.current = open;
  }, [open, initialSelectedIds, mode]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onCancel]);

  const allEntries = useMemo(
    () => buildServantPickerEntries(catalog, fallbackEntries, allowedIds),
    [catalog, fallbackEntries, allowedIds],
  );

  const entryById = useMemo(() => {
    const m = new Map<number, ServantPickerEntry>();
    for (const e of allEntries) m.set(e.id, e);
    return m;
  }, [allEntries]);

  const filteredEntries = useMemo(() => {
    const kw = search.trim().toLowerCase();
    const list = allEntries.filter((item) => {
      if (snapshot && !matchesOwnership(owned.get(item.id), onlyOwned, hideFull)) return false;
      if (classFilter !== 'all') {
        if (normalizeServantClassKey(item.className) !== classFilter) return false;
      }
      if (rarityFilter !== 'all') {
        if (item.rarity !== rarityFilter) return false;
      }
      if (kw) {
        const matchName = item.name.toLowerCase().includes(kw);
        const matchJp = item.nameJp ? item.nameJp.toLowerCase().includes(kw) : false;
        const matchId = String(item.id).includes(kw);
        const matchNo =
          item.collectionNo !== undefined &&
          (String(item.collectionNo) === kw || `no.${item.collectionNo}` === kw || String(item.collectionNo).includes(kw));
        const matchAlias = item.aliases?.some((a) => a.toLowerCase().includes(kw)) ?? false;
        const matchClass = getServantClassDisplay(item.className).toLowerCase().includes(kw);
        if (!matchName && !matchJp && !matchId && !matchNo && !matchAlias && !matchClass) {
          return false;
        }
      }
      return true;
    });

    const sorted = [...list];
    sorted.sort((a, b) => {
      switch (sortBy) {
        case 'bond_asc':
        case 'bond_desc':
          return compareBond(owned.get(a.id), owned.get(b.id), sortBy === 'bond_asc') ||
            (a.collectionNo ?? a.id) - (b.collectionNo ?? b.id);
        case 'collection_desc': {
          const ca = a.collectionNo ?? -1;
          const cb = b.collectionNo ?? -1;
          return cb !== ca ? cb - ca : b.id - a.id;
        }
        case 'rarity_desc': {
          const ra = a.rarity ?? -1;
          const rb = b.rarity ?? -1;
          if (rb !== ra) return rb - ra;
          return (a.collectionNo ?? a.id) - (b.collectionNo ?? b.id);
        }
        case 'rarity_asc': {
          const ra = a.rarity ?? 99;
          const rb = b.rarity ?? 99;
          if (ra !== rb) return ra - rb;
          return (a.collectionNo ?? a.id) - (b.collectionNo ?? b.id);
        }
        case 'id_asc':
          return a.id - b.id;
        case 'collection_asc':
        default: {
          const ca = a.collectionNo ?? Number.MAX_SAFE_INTEGER;
          const cb = b.collectionNo ?? Number.MAX_SAFE_INTEGER;
          return ca !== cb ? ca - cb : a.id - b.id;
        }
      }
    });
    return sorted;
  }, [allEntries, search, classFilter, rarityFilter, sortBy, snapshot, owned, onlyOwned, hideFull]);

  if (!open) return null;

  const selectedIndexMap = new Map<number, number>();
  draftIds.forEach((id, idx) => selectedIndexMap.set(id, idx));

  const toggleServant = (id: number) => {
    if (mode === 'single') {
      setDraftIds([id]);
      return;
    }
    setDraftIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const moveSelected = (index: number, delta: -1 | 1) => {
    setDraftIds((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return next;
    });
  };

  const removeSelected = (id: number) => {
    setDraftIds((prev) => prev.filter((x) => x !== id));
  };

  const hasCatalogIssue = Boolean(catalogError) || (!catalogLoading && allEntries.length === 0);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] flex items-center justify-center p-4"
      data-testid="servant-picker-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div className="bg-bg-primary border border-border rounded-xl shadow-2xl w-full max-w-[920px] max-h-[86vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-border flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <div className="text-[16px] font-semibold text-text-primary">{title}</div>
            {subtitle && <div className="text-[12.5px] text-text-muted mt-0.5">{subtitle}</div>}
          </div>
          <button
            type="button"
            data-testid="servant-picker-close"
            onClick={onCancel}
            className="p-1.5 rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-hover cursor-pointer"
            aria-label="关闭选人弹窗"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Selected Queue (multi) or Selected Preview (single) */}
        {mode === 'multi' && (
          <div
            className="px-5 py-2.5 border-b border-border bg-bg-secondary/60 shrink-0"
            data-testid="servant-picker-selected-queue"
          >
            <div className="flex items-center justify-between gap-2 mb-2">
              <span className="text-[12.5px] font-medium text-text-secondary">
                已选替补顺序（{draftIds.length} 名，按此顺序依次换入；切换下方筛选或排序不改变顺序）
              </span>
              {draftIds.length > 0 && (
                <button
                  type="button"
                  data-testid="servant-picker-clear-all"
                  onClick={() => setDraftIds([])}
                  className="text-[12px] text-text-muted hover:text-error cursor-pointer inline-flex items-center gap-1"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>清空名单</span>
                </button>
              )}
            </div>
            {draftIds.length === 0 ? (
              <div className="text-[12.5px] text-text-muted py-1">
                尚未选择候选从者，点击下方列表添加。
              </div>
            ) : (
              <div className="flex items-center gap-2 overflow-x-auto pb-1">
                {draftIds.map((id, idx) => {
                  const info = entryById.get(id);
                  const name = info?.name ?? `从者 ${id}`;
                  return (
                    <div
                      key={id}
                      data-testid={`servant-queue-item-${id}`}
                      className="flex items-center gap-1.5 px-2 py-1 rounded-lg border border-accent/40 bg-bg-primary shrink-0"
                    >
                      <span className="text-[11px] font-bold text-accent tabular-nums">
                        #{idx + 1}
                      </span>
                      <ServantFace id={id} name={name} region={region} size={26} localOnly={!!snapshot} />
                      <span className="text-[12.5px] font-medium text-text-primary max-w-[112px] truncate">
                        {name}
                      </span>
                      <div className="flex items-center gap-0.5 ml-0.5">
                        <button
                          type="button"
                          data-testid={`servant-queue-up-${id}`}
                          disabled={idx === 0}
                          onClick={() => moveSelected(idx, -1)}
                          title="上移（提高优先级）"
                          className="p-0.5 rounded hover:bg-bg-hover disabled:opacity-30 cursor-pointer"
                        >
                          <ArrowUp className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          data-testid={`servant-queue-down-${id}`}
                          disabled={idx === draftIds.length - 1}
                          onClick={() => moveSelected(idx, 1)}
                          title="下移（降低优先级）"
                          className="p-0.5 rounded hover:bg-bg-hover disabled:opacity-30 cursor-pointer"
                        >
                          <ArrowDown className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          data-testid={`servant-queue-remove-${id}`}
                          onClick={() => removeSelected(id)}
                          title="移除"
                          className="p-0.5 rounded text-text-muted hover:text-error hover:bg-bg-hover cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Filter & Search Toolbar */}
        <div className="px-5 py-3 border-b border-border space-y-2.5 shrink-0 bg-bg-primary">
          <div className="flex items-center gap-2.5 flex-wrap">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="w-4 h-4 text-text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                data-testid="servant-picker-search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索中文名、日文名、昵称、图鉴号或 ID..."
                className="mg-input w-full pl-9 h-9 text-[13.5px]"
                autoFocus
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-text-muted hover:text-text-primary cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <select
              data-testid="servant-picker-sort"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortKey)}
              className="mg-select h-9 text-[13px]"
              aria-label="排序方式"
            >
              <option value="collection_asc">图鉴号升序</option>
              <option value="collection_desc">图鉴号降序</option>
              <option value="rarity_desc">星级从高到低</option>
              <option value="rarity_asc">星级从低到高</option>
              {snapshot && <>
                <option value="bond_desc">{t('account.bondDesc')}</option>
                <option value="bond_asc">{t('account.bondAsc')}</option>
              </>}
              <option value="id_asc">ID 升序</option>
            </select>

            {onRetryCatalog && (
              <button
                type="button"
                data-testid="servant-picker-retry"
                disabled={catalogLoading}
                onClick={onRetryCatalog}
                className="mg-btn mg-btn--sm h-9"
                title="重新加载从者资料"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${catalogLoading ? 'animate-spin' : ''}`} />
                <span>{catalogLoading ? '加载中' : '刷新资料'}</span>
              </button>
            )}
          </div>

          {snapshot && (
            <div className="flex flex-wrap gap-4 text-[13px] text-text-secondary">
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={onlyOwned} onChange={e => setOnlyOwned(e.target.checked)} />{t('account.onlyOwned')}</label>
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={hideFull} onChange={e => setHideFull(e.target.checked)} />{t('account.hideFull')}</label>
            </div>
          )}

          {/* Class filter chips */}
          <div className="flex items-center gap-1 flex-wrap" data-testid="servant-picker-class-filters">
            <button
              type="button"
              data-testid="servant-class-all"
              data-active={classFilter === 'all'}
              onClick={() => setClassFilter('all')}
              className="mg-slot-chip"
            >
              全部职阶
            </button>
            {CLASS_FILTER_ORDER.map((cls) => (
              <button
                key={cls}
                type="button"
                data-testid={`servant-class-${cls}`}
                data-active={classFilter === cls}
                onClick={() => setClassFilter(cls)}
                className="mg-slot-chip"
                title={SERVANT_CLASS_LABELS[cls].label}
              >
                {SERVANT_CLASS_LABELS[cls].short}
              </button>
            ))}
          </div>

          {/* Rarity filter chips */}
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1 flex-wrap" data-testid="servant-picker-rarity-filters">
              <button
                type="button"
                data-testid="servant-rarity-all"
                data-active={rarityFilter === 'all'}
                onClick={() => setRarityFilter('all')}
                className="mg-slot-chip"
              >
                全部星级
              </button>
              {[5, 4, 3, 2, 1, 0].map((star) => (
                <button
                  key={star}
                  type="button"
                  data-testid={`servant-rarity-${star}`}
                  data-active={rarityFilter === star}
                  onClick={() => setRarityFilter(star)}
                  className="mg-slot-chip"
                >
                  {star}★
                </button>
              ))}
            </div>
            <span className="text-[12px] text-text-muted tabular-nums">
              显示 {filteredEntries.length} / {allEntries.length} 位从者
            </span>
          </div>
        </div>

        {/* Servant Grid */}
        <div className="flex-1 overflow-y-auto p-4 min-h-[260px]">
          {hasCatalogIssue && allEntries.length === 0 ? (
            <div
              className="h-full flex flex-col items-center justify-center py-12 text-center space-y-3"
              data-testid="servant-picker-error"
            >
              <div className="text-[14px] text-error font-medium">
                {catalogError || '未能加载从者资料，请确认运行目录资源完整后重试。'}
              </div>
              {onRetryCatalog && (
                <button
                  type="button"
                  data-testid="servant-picker-error-retry"
                  onClick={onRetryCatalog}
                  className="mg-btn mg-btn--sm mg-btn--primary"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>重试加载资料</span>
                </button>
              )}
            </div>
          ) : filteredEntries.length === 0 ? (
            <div className="py-12 text-center text-[13.5px] text-text-muted">
              没有符合当前搜索或筛选条件的从者。
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2">
              {filteredEntries.map((item) => {
                const bond = owned.get(item.id)?.bond_level;
                const selectedIdx = selectedIndexMap.get(item.id);
                const isSelected = selectedIdx !== undefined;
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-testid={`servant-card-${item.id}`}
                    data-selected={isSelected ? 'true' : 'false'}
                    onClick={() => toggleServant(item.id)}
                    className={`flex items-center gap-2.5 p-2 rounded-lg border text-left transition-all cursor-pointer ${
                      isSelected
                        ? 'border-accent bg-accent-light/55 ring-1 ring-accent/35'
                        : 'border-border bg-bg-secondary/35 hover:bg-bg-hover/70'
                    }`}
                  >
                    <div className="relative shrink-0">
                      <ServantFace id={item.id} name={item.name} region={region} size={44} localOnly={!!snapshot} />
                      {bond != null && <span className="absolute -bottom-1 -left-1 rounded bg-accent text-white px-1 text-[11px] font-medium">{t('account.badge')}{bond}</span>}
                      {isSelected && (
                        <span className="absolute -top-1.5 -right-1.5 min-w-[20px] h-5 px-1 rounded-full bg-accent text-white text-[11px] font-bold flex items-center justify-center shadow-sm">
                          {mode === 'multi' ? selectedIdx + 1 : <Check className="w-3 h-3" />}
                        </span>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-[13px] font-medium text-text-primary truncate">
                        {item.name}
                      </div>
                      <div className="flex items-center gap-1.5 mt-0.5 text-[11.5px] text-text-muted">
                        {item.rarity !== undefined && (
                          <span className="text-amber-600 dark:text-amber-400 font-medium">
                            {item.rarity}★
                          </span>
                        )}
                        <span>{getServantClassShort(item.className)}</span>
                        {item.collectionNo !== undefined && (
                          <span className="tabular-nums opacity-75">No.{item.collectionNo}</span>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-border bg-bg-secondary/40 flex items-center justify-between gap-3 shrink-0">
          <div className="text-[12.5px] text-text-secondary truncate">
            {mode === 'single' ? (
              draftIds.length > 0 ? (
                <span>
                  当前选中：
                  <strong className="text-text-primary">
                    {entryById.get(draftIds[0])?.name ?? `从者 ${draftIds[0]}`}
                  </strong>
                  <span className="text-text-muted ml-1.5">[{draftIds[0]}]</span>
                </span>
              ) : (
                <span className="text-text-muted">请选择 1 位从者</span>
              )
            ) : (
              <span>已选择 {draftIds.length} 位候选从者</span>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {allowClear && mode === 'single' && draftIds.length > 0 && (
              <button
                type="button"
                data-testid="servant-picker-clear-single"
                onClick={() => setDraftIds([])}
                className="mg-btn mg-btn--sm"
              >
                清除选择
              </button>
            )}
            <button
              type="button"
              data-testid="servant-picker-cancel"
              onClick={onCancel}
              className="mg-btn mg-btn--sm"
            >
              取消
            </button>
            <button
              type="button"
              data-testid="servant-picker-confirm"
              disabled={mode === 'single' && !allowClear && draftIds.length === 0}
              onClick={() => onConfirm(draftIds)}
              className="mg-btn mg-btn--sm mg-btn--primary"
            >
              {confirmLabel ?? (mode === 'single' ? '确认选择' : `保存名单 (${draftIds.length})`)}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
