import { useEffect, useMemo, useRef, useState } from 'react';
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  arrayMove,
  rectSortingStrategy,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Check, ChevronDown, HelpCircle, Plus, UserRound } from 'lucide-react';
import {
  BOND_ROTATION_LEVEL_OPTIONS,
  getServantDisplayName,
  resolveMaafgoAssetUrl,
  type BattleDisplayCatalog,
  type GameDataRegion,
} from '@/services/maafgoFarmingService';
import { getServantClassDisplay } from './ServantPickerModal';

function formatCompactTriggerSummary(replaceMax: boolean, replaceLevels: number[]): string {
  const parts: string[] = [];
  if (replaceMax) parts.push('满绊');
  const sorted = [...replaceLevels].sort((a, b) => a - b);
  for (const lv of sorted) {
    parts.push(`${lv} 级`);
  }
  if (parts.length === 0) return '未设置';
  if (parts.length <= 3) return parts.join('、');
  return `${parts.slice(0, 2).join('、')} 等 ${parts.length} 项`;
}

export interface BondTriggerPopoverProps {
  replaceMax: boolean;
  replaceLevels: number[];
  disabled?: boolean;
  onToggleMax: () => void;
  onToggleLevel: (level: number) => void;
}

/**
 * 紧凑单行「触发条件」+ 就近多选浮层 + 按需规则说明。
 * 允许连续多选，点击外部或按 Escape 收起。
 */
export function BondTriggerPopover({
  replaceMax,
  replaceLevels,
  disabled = false,
  onToggleMax,
  onToggleLevel,
}: BondTriggerPopoverProps) {
  const [open, setOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [openUpward, setOpenUpward] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open && !helpOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
        setHelpOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
        setHelpOpen(false);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, helpOpen]);

  const handleTogglePopover = () => {
    if (disabled) return;
    setHelpOpen(false);
    setOpen((prev) => {
      const next = !prev;
      if (next && triggerBtnRef.current) {
        const rect = triggerBtnRef.current.getBoundingClientRect();
        const spaceBelow = window.innerHeight - rect.bottom;
        setOpenUpward(spaceBelow < 210);
      }
      return next;
    });
  };

  const summary = formatCompactTriggerSummary(replaceMax, replaceLevels);
  const hasAny = replaceMax || replaceLevels.length > 0;

  return (
    <div className="relative" ref={rootRef}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1 min-w-0">
          <span className="text-[12.5px] font-medium text-text-secondary whitespace-nowrap">
            触发条件
          </span>
          <button
            type="button"
            data-testid="bond-rot-help-btn"
            aria-label="查看羁绊触发规则说明"
            aria-expanded={helpOpen}
            onClick={() => {
              setOpen(false);
              setHelpOpen((v) => !v);
            }}
            className="p-0.5 rounded text-text-muted hover:text-text-primary hover:bg-bg-hover cursor-pointer transition-colors"
            title="查看触发与留图规则说明"
          >
            <HelpCircle className="w-3.5 h-3.5" />
          </button>
        </div>

        <button
          ref={triggerBtnRef}
          type="button"
          data-testid="bond-rot-trigger-summary"
          aria-haspopup="listbox"
          aria-expanded={open}
          disabled={disabled}
          onClick={handleTogglePopover}
          className={`mg-bond-trigger-btn${!hasAny ? ' mg-bond-trigger-btn--empty' : ''}`}
        >
          <span className="truncate">{summary}</span>
          <ChevronDown
            className={`w-3.5 h-3.5 shrink-0 text-text-muted transition-transform ${open ? 'rotate-180' : ''}`}
          />
        </button>
      </div>

      {helpOpen && (
        <div
          data-testid="bond-rot-help-popover"
          className="mg-bond-help-popover"
          role="note"
        >
          <p>
            <strong>9 级与 10–15 级规则：</strong>刚升到 9 级（9 级换人）不保存纪念截图；刚升到 10–15 级无论是否选额外动作、无论是否末场，一律先保存 1 张达成截图到{' '}
            <code>debug/screencap/</code>。
          </p>
          <p className="mt-1">
            <strong>互斥策略与筛选：</strong>10 级及以上在「仅留图 / 喂梦火 / 换人 / 停止」中互斥单选；指定等级筛选只限制额外动作，不影响 10–15 级留图。选择「停止」时截图后立即停在该画面。
          </p>
        </div>
      )}

      {open && (
        <div
          data-testid="bond-rot-trigger-popover"
          className={`mg-bond-trigger-popover${openUpward ? ' mg-bond-trigger-popover--up' : ''}`}
          role="group"
          aria-label="选择羁绊触发条件"
        >
          <button
            type="button"
            data-testid="bond-rot-trigger-max"
            data-active={replaceMax}
            disabled={disabled}
            onClick={onToggleMax}
            className="mg-bond-trigger-opt mg-bond-trigger-opt--full"
          >
            <span>满绊（羁绊达到上限）</span>
            {replaceMax && <Check className="w-3.5 h-3.5 shrink-0" />}
          </button>

          <div className="mg-bond-trigger-divider" />

          <div className="grid grid-cols-4 gap-1.5">
            {BOND_ROTATION_LEVEL_OPTIONS.map((lv) => {
              const active = replaceLevels.includes(lv);
              return (
                <button
                  key={lv}
                  type="button"
                  data-testid={`bond-rot-level-${lv}`}
                  data-active={active}
                  disabled={disabled}
                  onClick={() => onToggleLevel(lv)}
                  className="mg-bond-trigger-opt justify-center"
                >
                  {lv} 级
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

interface SquareServantAvatarProps {
  id: number;
  name: string;
  region: GameDataRegion;
  size: number;
}

function SquareServantAvatar({ id, name, region, size }: SquareServantAvatarProps) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    setFailed(false);
    setSrc(null);
    void resolveMaafgoAssetUrl('servant', id, region).then((url) => {
      if (!alive) return;
      if (url) setSrc(url);
      else setFailed(true);
    });
    return () => {
      alive = false;
    };
  }, [id, region]);

  if (!src || failed) {
    return (
      <div
        className="w-full h-full flex flex-col items-center justify-center bg-bg-tertiary text-text-muted px-1"
        style={{ width: size, height: size }}
      >
        <UserRound className="w-4 h-4 opacity-55 shrink-0" />
        <span className="text-[9.5px] leading-tight truncate w-full text-center mt-0.5">
          {name}
        </span>
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={name}
      draggable={false}
      loading="lazy"
      onError={() => setFailed(true)}
      className="w-full h-full object-cover select-none pointer-events-none"
      style={{ width: size, height: size }}
    />
  );
}

interface SortableAvatarTileProps {
  id: number;
  index: number;
  title: string;
  name: string;
  region: GameDataRegion;
  size: number;
  disabled: boolean;
  onTileClick: () => void;
}

function SortableAvatarTile({
  id,
  index,
  title,
  name,
  region,
  size,
  disabled,
  onTileClick,
}: SortableAvatarTileProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id, disabled });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    width: size,
    height: size,
    zIndex: isDragging ? 20 : undefined,
  };

  return (
    <button
      ref={setNodeRef}
      type="button"
      data-testid={`bond-rot-avatar-${id}`}
      data-order-index={index}
      data-dragging={isDragging ? 'true' : 'false'}
      style={style}
      title={title}
      aria-label={title}
      disabled={disabled}
      onClick={onTileClick}
      className={`mg-bond-avatar-tile mg-bond-avatar-tile--editable${isDragging ? ' mg-bond-avatar-tile--dragging' : ''}`}
      {...attributes}
      {...listeners}
    >
      <SquareServantAvatar id={id} name={name} region={region} size={size} />
    </button>
  );
}

export interface BondCandidateAvatarGridProps {
  servantIds: number[];
  region: GameDataRegion;
  catalog?: BattleDisplayCatalog | null;
  editable?: boolean;
  disabled?: boolean;
  size?: 'md' | 'sm';
  testId?: string;
  onReorder?: (nextIds: number[]) => void;
  onOpenPicker?: () => void;
}

/**
 * 羁绊换人候选方形头像队列：
 * - 参考顶部队伍预览的方形圆角头像风格，常态仅展示清晰头像，姓名与职阶悬停可见；
 * - 从左到右、从上到下即实际替补顺序，长队列自动换行并支持局部滚动（绝不截断前 6）；
 * - editable=true 时支持直接拖拽调序（松手即保存、不误触发弹窗），轻点头像或 + 打开选人弹窗。
 */
export function BondCandidateAvatarGrid({
  servantIds,
  region,
  catalog,
  editable = false,
  disabled = false,
  size = 'md',
  testId = 'bond-rot-avatar-grid',
  onReorder,
  onOpenPicker,
}: BondCandidateAvatarGridProps) {
  const lastDragEndAtRef = useRef<number>(0);
  // 46px * 5 + 6px * 4 = 254px，常用窗口宽度下 4 个头像与末尾「＋」稳排同一行
  const avatarPx = size === 'sm' ? 36 : 46;

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 6 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  const metaById = useMemo(() => {
    const map = new Map<number, { name: string; classText: string }>();
    for (const id of servantIds) {
      const item = catalog?.servants?.[String(id)];
      const name = item?.name || getServantDisplayName(id);
      const classText = item?.className ? getServantClassDisplay(item.className) : '';
      map.set(id, { name, classText });
    }
    return map;
  }, [servantIds, catalog]);

  const buildTooltip = (id: number, idx: number) => {
    const info = metaById.get(id);
    const name = info?.name ?? getServantDisplayName(id);
    const cls = info?.classText ? ` · ${info.classText}` : '';
    const suffix = editable && !disabled ? '（拖动调序，点击编辑名单）' : '';
    return `#${idx + 1} ${name}${cls}${suffix}`;
  };

  const handleDragEnd = (event: DragEndEvent) => {
    lastDragEndAtRef.current = Date.now();
    const { active, over } = event;
    if (!over || active.id === over.id || !onReorder) return;
    const oldIdx = servantIds.indexOf(Number(active.id));
    const newIdx = servantIds.indexOf(Number(over.id));
    if (oldIdx === -1 || newIdx === -1) return;
    onReorder(arrayMove(servantIds, oldIdx, newIdx));
  };

  const handleAvatarClick = () => {
    if (!editable || disabled || !onOpenPicker) return;
    if (Date.now() - lastDragEndAtRef.current < 180) return;
    onOpenPicker();
  };

  if (!editable) {
    return (
      <div
        data-testid={testId}
        className={`mg-bond-avatar-grid${size === 'sm' ? ' mg-bond-avatar-grid--sm' : ''}`}
      >
        {servantIds.map((id, idx) => {
          const info = metaById.get(id);
          const name = info?.name ?? getServantDisplayName(id);
          const title = buildTooltip(id, idx);
          return (
            <div
              key={id}
              data-testid={`${testId}-item-${id}`}
              data-order-index={idx}
              title={title}
              style={{ width: avatarPx, height: avatarPx }}
              className="mg-bond-avatar-tile"
            >
              <SquareServantAvatar id={id} name={name} region={region} size={avatarPx} />
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragEnd={handleDragEnd}
      onDragCancel={() => {
        lastDragEndAtRef.current = Date.now();
      }}
    >
      <SortableContext items={servantIds} strategy={rectSortingStrategy}>
        <div
          data-testid={testId}
          className="mg-bond-avatar-grid mg-bond-avatar-grid--editable"
        >
          {servantIds.map((id, idx) => {
            const info = metaById.get(id);
            const name = info?.name ?? getServantDisplayName(id);
            return (
              <SortableAvatarTile
                key={id}
                id={id}
                index={idx}
                name={name}
                title={buildTooltip(id, idx)}
                region={region}
                size={avatarPx}
                disabled={disabled}
                onTileClick={handleAvatarClick}
              />
            );
          })}

          <button
            type="button"
            data-testid="bond-rot-open-picker"
            disabled={disabled}
            onClick={() => !disabled && onOpenPicker?.()}
            style={{ width: avatarPx, height: avatarPx }}
            title={servantIds.length > 0 ? '点击添加或编辑备选换上场从者' : '添加备选换上场从者'}
            aria-label="添加备选换上场从者"
            className="mg-bond-add-tile"
          >
            <Plus className="w-5 h-5" />
          </button>
        </div>
      </SortableContext>
    </DndContext>
  );
}
