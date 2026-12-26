import { t } from 'i18next';
import type { UnifiedBondPolicyState } from '@/services/maafgoFarmingService';
import { useEffect, useRef, useState } from 'react';
import { Ban, Check, ChevronUp, Sparkles, UserRound } from 'lucide-react';
import { useAppStore } from '@/stores/appStore';
import {
  ensureBackgroundGameDataRefresh,
  getAppleShortLabel,
  getBattleCatalogRevision,
  getEquipDisplayName,
  getMysticCodeDisplayName,
  getServantDisplayName,
  isInvalidEquipId,
  isInvalidMysticCodeId,
  isInvalidServantId,
  loadBattleCatalog,
  normalizeSchemeSlots,
  PERSONAL_APPLE_OPTIONS,
  resolveGameDataRegion,
  resolveMaafgoAssetUrl,
  subscribeBattleCatalog,
  type AppleCaseName,
  type BattleSchemeSummary,
  type GameDataRegion,
} from '@/services/maafgoFarmingService';

interface MaafgoAssetImgProps {
  kind: 'apple' | 'servant' | 'equip' | 'mystic';
  id: string | number | null | undefined;
  alt: string;
  region?: GameDataRegion;
  revision?: number;
  className?: string;
  fallback?: React.ReactNode;
}

/**
 * 复用 MaaFGO 真实图标资源（本地随包 -> 区服磁盘缓存 -> 按需联网补图）：
 * 仅在存在真实图片时渲染 <img>；缺图或未匹配 ID 时展示清晰 fallback（绝不伪造头像）。
 */
export function MaafgoAssetImg({
  kind,
  id,
  alt,
  region,
  revision,
  className,
  fallback = null,
}: MaafgoAssetImgProps) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    setFailed(false);
    if (id === null || id === undefined || id === '') {
      setSrc(null);
      return;
    }
    void resolveMaafgoAssetUrl(kind, id, region, revision).then((url) => {
      if (active) setSrc(url);
    });
    return () => {
      active = false;
    };
  }, [kind, id, region, revision]);

  if (!src || failed) {
    return <>{fallback}</>;
  }

  return (
    <img src={src} alt={alt} className={className} loading="lazy" onError={() => setFailed(true)} />
  );
}

interface ApplePopoverPickerProps {
  value: AppleCaseName;
  onChange: (value: AppleCaseName) => void;
  disabled?: boolean;
  testIdPrefix: 'footer' | 'confirm';
}

/**
 * 苹果选择小按钮 + 向上展开小浮层（底栏与启动确认弹窗共用同一实现与数据）：
 * 仅含「不用、金苹果、银苹果、铜苹果、蓝苹果」，绝不含圣晶石与耗尽轮换。
 */
export function ApplePopoverPicker({
  value,
  onChange,
  disabled = false,
  testIdPrefix,
}: ApplePopoverPickerProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  const currentOpt =
    PERSONAL_APPLE_OPTIONS.find((item) => item.value === value) ?? PERSONAL_APPLE_OPTIONS[0];

  return (
    <div className="relative" ref={rootRef}>
      <button
        type="button"
        data-testid={`${testIdPrefix}-apple-trigger`}
        data-apple-value={value}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="mg-apple-btn"
      >
        <span className="mg-apple-btn__icon">
          {currentOpt.assetId ? (
            <MaafgoAssetImg
              kind="apple"
              id={currentOpt.assetId}
              alt={currentOpt.label}
              className={
                testIdPrefix === 'footer' ? 'w-6 h-6 object-contain' : 'w-5 h-5 object-contain'
              }
              fallback={<span className="mg-apple-dot" data-kind={currentOpt.value} />}
            />
          ) : (
            <Ban
              className={
                testIdPrefix === 'footer'
                  ? 'w-4.5 h-4.5 text-text-muted'
                  : 'w-4 h-4 text-text-muted'
              }
            />
          )}
        </span>
        <span
          className={
            testIdPrefix === 'footer'
              ? 'text-[14.5px] font-medium text-text-primary whitespace-nowrap'
              : 'text-[13.5px] font-medium text-text-primary whitespace-nowrap'
          }
        >
          {getAppleShortLabel(value)}
        </span>
        <ChevronUp
          className={`w-3.5 h-3.5 text-text-muted transition-transform ${open ? '' : 'rotate-180'}`}
        />
      </button>

      {open && (
        <div
          role="listbox"
          aria-label="选择体力恢复苹果"
          data-testid={`${testIdPrefix}-apple-popover`}
          className={`mg-apple-popover${testIdPrefix === 'confirm' ? ' mg-apple-popover--right' : ''}`}
        >
          {PERSONAL_APPLE_OPTIONS.map((opt) => {
            const selected = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={selected}
                data-testid={`${testIdPrefix}-apple-opt-${opt.value}`}
                onClick={() => {
                  onChange(opt.value);
                  setOpen(false);
                }}
                className="mg-apple-popover__item"
                data-selected={selected ? 'true' : 'false'}
              >
                <span className="w-5 h-5 inline-flex items-center justify-center shrink-0">
                  {opt.assetId ? (
                    <MaafgoAssetImg
                      kind="apple"
                      id={opt.assetId}
                      alt={opt.label}
                      className="w-5 h-5 object-contain"
                      fallback={<span className="mg-apple-dot" data-kind={opt.value} />}
                    />
                  ) : (
                    <Ban className="w-4 h-4 text-text-muted" />
                  )}
                </span>
                <span className="flex-1 text-left text-[13.5px]">{opt.label}</span>
                {selected && <Check className="w-4 h-4 text-accent shrink-0" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

interface TeapotToggleProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  testId: string;
}

/** 茶壶单一滑动开关（开 = Yes，关 = No；底栏与确认弹窗共用） */
export function TeapotToggle({ checked, onChange, disabled = false, testId }: TeapotToggleProps) {
  const isFooter = testId.startsWith('footer');
  return (
    <label className="inline-flex items-center gap-2.5 select-none cursor-pointer">
      <span
        className={`${isFooter ? 'text-[14.5px] font-medium' : 'text-[13.5px]'} text-text-secondary whitespace-nowrap`}
      >
        使用茶壶
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        data-testid={testId}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className="mg-switch"
      />
    </label>
  );
}

interface TeamPreviewStripProps {
  policy?: UnifiedBondPolicyState;
  scheme: BattleSchemeSummary | null;
  compact?: boolean;
}

/**
 * 一行小队预览（前三后三区分 + 真实本地从者头像/礼装图/御主礼装 + 助战标记 + 空位）：
 * 缺图时显示可识别名称或 #ID，绝不捏造头像或错位补齐。
 */
export function TeamPreviewStrip({ scheme, policy, compact = false }: TeamPreviewStripProps) {
  const instance = useAppStore((s) => s.getActiveInstance());
  const selectedResource = useAppStore((s) => s.selectedResource);
  const projectInterface = useAppStore((s) => s.projectInterface);
  const currentResName =
    (instance ? selectedResource[instance.id] : undefined) ||
    instance?.resourceName ||
    projectInterface?.resource[0]?.name ||
    '';
  const activeRegion = resolveGameDataRegion(currentResName);

  const [catalogRev, setCatalogRev] = useState(() => getBattleCatalogRevision());
  useEffect(() => {
    const unsub = subscribeBattleCatalog(() => setCatalogRev(getBattleCatalogRevision()));
    void loadBattleCatalog(activeRegion);
    ensureBackgroundGameDataRefresh(activeRegion);
    return unsub;
  }, [activeRegion]);

  if (!scheme) return null;
  const slots = normalizeSchemeSlots(scheme);
  const frontSlots = slots.slice(0, 3);
  const backSlots = slots.slice(3, 6);

  const renderSlot = (slot: (typeof slots)[number]) => {
    const isEmpty = !slot.svtId && !slot.isSupport;
    const tags: string[] = [];
    if (policy && !isEmpty && !slot.isSupport && !policy.hasLegacyConflict) {
      if (policy.nineSlots.includes(slot.index + 1) && policy.nineAction !== 'off')
        tags.push('9' + t(policy.nineAction === 'stop' ? 'farmingDesk.stop' : 'farmingDesk.swap'));
      if (policy.tenPlusSlots.includes(slot.index + 1) && policy.tenPlusAction !== 'none') {
        const level =
          policy.tenPlusLevels.join('/') ||
          (policy.tenPlusAction === 'stop' ? '10+' : t('farmingDesk.max'));
        tags.push(
          level +
            t(
              policy.tenPlusAction === 'rotate'
                ? 'farmingDesk.swap'
                : policy.tenPlusAction === 'flame'
                  ? 'farmingDesk.lantern'
                  : 'farmingDesk.stop',
            ),
        );
      }
    }
    const servantInvalid = isInvalidServantId(slot.svtId);
    const equipInvalid = isInvalidEquipId(slot.equipId);
    const servantName = slot.svtId
      ? getServantDisplayName(slot.svtId)
      : slot.isSupport
        ? '不限从者'
        : '空位';
    const equipName = getEquipDisplayName(slot.equipId);

    return (
      <div
        key={slot.index}
        data-testid={`team-slot-${slot.index}`}
        data-empty={isEmpty ? 'true' : 'false'}
        data-support={slot.isSupport ? 'true' : 'false'}
        data-invalid-servant={servantInvalid ? 'true' : 'false'}
        data-invalid-equip={equipInvalid ? 'true' : 'false'}
        className={`mg-team-slot${compact ? ' mg-team-slot--compact' : ''}`}
        title={
          isEmpty
            ? `第 ${slot.index + 1} 位：空位`
            : `${slot.role === 'front' ? '前排' : '后备'} ${slot.index + 1} 位：${servantName}${slot.isSupport ? (slot.isGrand ? '（冠位助战）' : '（助战）') : ''}${slot.equipId ? ` · ${equipName}${slot.equipLimitBreak ? '(满破)' : ''}` : ''}`
        }
      >
        <div className="mg-team-slot__avatar">
          {isEmpty ? (
            <span className="text-[11px] text-text-muted">空位</span>
          ) : slot.svtId ? (
            <MaafgoAssetImg
              kind="servant"
              id={slot.svtId}
              alt={servantName}
              region={activeRegion}
              revision={catalogRev}
              className="w-full h-full object-cover"
              fallback={
                <div
                  className="mg-team-slot__fallback"
                  data-testid={`team-slot-fallback-${slot.index}`}
                >
                  <UserRound className="w-3.5 h-3.5 opacity-60 shrink-0" />
                  <span className="truncate w-full text-center px-0.5">{servantName}</span>
                </div>
              }
            />
          ) : (
            <div className="mg-team-slot__fallback">
              <Sparkles className="w-3.5 h-3.5 text-accent shrink-0" />
              <span className="truncate w-full text-center px-0.5">助战</span>
            </div>
          )}

          {slot.isSupport && (
            <span className="mg-team-slot__sup-tag">{slot.isGrand ? '冠' : '助'}</span>
          )}

          {slot.equipId && !isEmpty && (
            <span
              className="mg-team-slot__equip"
              title={`${equipName}${slot.equipLimitBreak ? '（满破）' : ''}`}
            >
              <MaafgoAssetImg
                kind="equip"
                id={slot.equipId}
                alt={equipName}
                region={activeRegion}
                revision={catalogRev}
                className="w-full h-full object-cover"
                fallback={
                  <span
                    className={`text-[9px] font-semibold leading-none px-0.5 ${equipInvalid ? 'text-warning' : 'text-white'}`}
                    title={
                      equipInvalid
                        ? `${equipName}（当前 ${activeRegion} 区服目录无此 ID，请核对方案）`
                        : `${equipName}（有效条目，本地与缓存暂无图）`
                    }
                  >
                    {equipInvalid ? '!' : '礼'}
                  </span>
                }
              />
              {slot.equipLimitBreak && <span className="mg-team-slot__lb-dot" title="满破" />}
            </span>
          )}
        </div>

        {tags.map((tag) => (
          <span key={tag} className="mg-position-rule">
            {tag}
          </span>
        ))}
        {!compact && (
          <div className="mg-team-slot__name" title={servantName}>
            {isEmpty ? '空位' : servantName}
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      className={`mg-team-strip${compact ? ' mg-team-strip--compact' : ''}`}
      data-testid={compact ? 'confirm-team-preview' : 'active-team-preview'}
    >
      <div className="mg-team-group">
        <span className="mg-team-group__label">前排</span>
        <div className="mg-team-group__slots">{frontSlots.map(renderSlot)}</div>
      </div>

      <span className="mg-team-divider" aria-hidden="true" />

      <div className="mg-team-group">
        <span className="mg-team-group__label">后备</span>
        <div className="mg-team-group__slots">{backSlots.map(renderSlot)}</div>
      </div>

      {scheme.mysticCodeId !== null && (
        <>
          <span className="mg-team-divider" aria-hidden="true" />
          <div
            className="mg-team-mc"
            data-invalid-mystic={isInvalidMysticCodeId(scheme.mysticCodeId) ? 'true' : 'false'}
            title={`${getMysticCodeDisplayName(scheme.mysticCodeId)}${scheme.mysticCodeLevel ? ` Lv.${scheme.mysticCodeLevel}` : ''}`}
          >
            <div className="mg-team-mc__icon">
              <MaafgoAssetImg
                kind="mystic"
                id={scheme.mysticCodeId}
                alt={getMysticCodeDisplayName(scheme.mysticCodeId)}
                region={activeRegion}
                revision={catalogRev}
                className="w-full h-full object-cover"
                fallback={
                  <span className="text-[10px] font-medium text-text-secondary px-1 text-center leading-tight">
                    御主
                  </span>
                }
              />
            </div>
            {!compact && (
              <span className="mg-team-mc__label">
                {getMysticCodeDisplayName(scheme.mysticCodeId)}
              </span>
            )}
          </div>
        </>
      )}
    </div>
  );
}
