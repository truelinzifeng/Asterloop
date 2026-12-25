import { useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Flame,
  Gift,
  Play,
  ShieldAlert,
  Sparkles,
  StopCircle,
  TrendingUp,
} from 'lucide-react';
import { useAppStore } from '@/stores/appStore';
import {
  findFpCeTask,
  findFreeFpTask,
  FP_CE_OPT,
  FREE_FP_TASK_NAME,
  readInputOpt,
  readSelectOpt,
} from '@/services/maafgoFarmingService';
import { taskStartService } from '@/services/taskStartService';
import { OptionEditor } from '@/components/OptionEditor';
import { FeaturePageShell } from './FeaturePageShell';

export function FpCePage() {
  const instance = useAppStore((s) => s.getActiveInstance());
  const projectInterface = useAppStore((s) => s.projectInterface);
  const setTaskOptionValue = useAppStore((s) => s.setTaskOptionValue);
  const toggleTaskEnabled = useAppStore((s) => s.toggleTaskEnabled);
  const addTaskToInstance = useAppStore((s) => s.addTaskToInstance);
  const runningFeaturePage = useAppStore((s) => s.runningFeaturePage);
  const [showKeepTargets, setShowKeepTargets] = useState(false);

  const ceTask = findFpCeTask(instance);
  const freeFpTask = findFreeFpTask(instance);

  if (!instance || !ceTask) {
    return (
      <div className="mg-page flex items-center justify-center text-text-muted p-6">
        未找到「搓丸子」任务配置。
      </div>
    );
  }

  const values = ceTask.optionValues ?? {};
  const isRunning = instance.isRunning;
  const isThisRunning = isRunning && runningFeaturePage === 'fp_ce';

  const autoCeOn = readSelectOpt(values, FP_CE_OPT.AUTO_CE, ['off', 'on'] as const, 'off') === 'on';
  const ceStar = readSelectOpt(values, FP_CE_OPT.CE_STAR, ['1', '2'] as const, '1');
  const extraMat = readSelectOpt(
    values,
    FP_CE_OPT.EXTRA_MAT,
    ['none', '3', '4', '3_4'] as const,
    'none',
  );
  const recMatOn =
    readSelectOpt(values, FP_CE_OPT.RECOMMENDED_MAT, ['off', 'on'] as const, 'off') === 'on';
  const maxMatBatches = readInputOpt(values, FP_CE_OPT.MAX_MAT_BATCHES, 'max_material_batches', '10');
  const maxCeQp = readInputOpt(values, FP_CE_OPT.MAX_CE_QP, 'max_ce_qp', '100000');
  const storeFinishedOn =
    readSelectOpt(values, FP_CE_OPT.STORE_FINISHED, ['off', 'on'] as const, 'off') === 'on';

  const autoFpOn = readSelectOpt(values, FP_CE_OPT.AUTO_FP, ['off', 'on'] as const, 'off') === 'on';
  const fpBatchSize = readSelectOpt(values, FP_CE_OPT.FP_BATCH_SIZE, ['10', '100'] as const, '10');
  const fpDirection = readSelectOpt(
    values,
    FP_CE_OPT.FP_DIRECTION,
    ['left', 'right'] as const,
    'left',
  );
  const fpMaxBatches = readInputOpt(values, FP_CE_OPT.FP_MAX_BATCHES, 'max_draw_batches', '50');
  const fpReserve = readInputOpt(values, FP_CE_OPT.FP_RESERVE, 'friend_points_reserve', '0');
  const keepTargetsOn =
    readSelectOpt(values, FP_CE_OPT.KEEP_TARGETS_MODE, ['off', 'on'] as const, 'off') === 'on';
  const keepAllStopOn =
    readSelectOpt(values, FP_CE_OPT.KEEP_ALL_STOP, ['off', 'on'] as const, 'off') === 'on';

  const storeExpOn =
    readSelectOpt(values, FP_CE_OPT.STORE_EXP, ['off', 'on'] as const, 'off') === 'on';
  const storeExp4On =
    readSelectOpt(values, FP_CE_OPT.STORE_EXP_4, ['off', 'on'] as const, 'off') === 'on';
  const storeExp5On =
    readSelectOpt(values, FP_CE_OPT.STORE_EXP_5, ['off', 'on'] as const, 'off') === 'on';

  const autoSellOn =
    readSelectOpt(values, FP_CE_OPT.AUTO_SELL, ['off', 'on'] as const, 'off') === 'on';
  const sellExp4On =
    readSelectOpt(values, FP_CE_OPT.SELL_EXP_4, ['off', 'on'] as const, 'off') === 'on';
  const sellExp5On =
    readSelectOpt(values, FP_CE_OPT.SELL_EXP_5, ['off', 'on'] as const, 'off') === 'on';

  const autoFeedOn =
    readSelectOpt(values, FP_CE_OPT.AUTO_FEED, ['off', 'on'] as const, 'off') === 'on';
  const qpFullMode = readSelectOpt(values, FP_CE_OPT.QP_FULL, ['stop', 'continue'] as const, 'stop');
  const maxCycles = readInputOpt(values, FP_CE_OPT.MAX_CYCLES, 'max_cycles', '200');

  const has100KeepConflict = autoFpOn && fpBatchSize === '100' && keepTargetsOn;

  const activeWorkflows: string[] = [];
  if (autoCeOn) activeWorkflows.push(`搓${ceStar}星丸子`);
  if (autoFpOn) activeWorkflows.push(`抽友情(${fpBatchSize}抽)`);
  if (storeExpOn) activeWorkflows.push('存经验值卡');
  if (autoSellOn) activeWorkflows.push('自动变还');
  if (autoFeedOn) activeWorkflows.push('自动喂从者');

  const syncTaskEnabled = (nextState: {
    autoCe?: boolean;
    autoFp?: boolean;
    storeExp?: boolean;
    autoSell?: boolean;
    autoFeed?: boolean;
  }) => {
    const anyOn =
      (nextState.autoCe ?? autoCeOn) ||
      (nextState.autoFp ?? autoFpOn) ||
      (nextState.storeExp ?? storeExpOn) ||
      (nextState.autoSell ?? autoSellOn) ||
      (nextState.autoFeed ?? autoFeedOn);
    if (anyOn && !ceTask.enabled) {
      toggleTaskEnabled(instance.id, ceTask.id);
    } else if (!anyOn && ceTask.enabled) {
      toggleTaskEnabled(instance.id, ceTask.id);
    }
  };

  const setSelect = (key: string, caseName: string) => {
    setTaskOptionValue(instance.id, ceTask.id, key, { type: 'select', caseName });
  };

  const setInput = (key: string, field: string, val: string) => {
    setTaskOptionValue(instance.id, ceTask.id, key, { type: 'input', values: { [field]: val } });
  };

  const toggleFlow = (
    key: string,
    field: 'autoCe' | 'autoFp' | 'storeExp' | 'autoSell' | 'autoFeed',
    next: boolean,
  ) => {
    setSelect(FP_CE_OPT.RUN_MODE, 'normal');
    setSelect(key, next ? 'on' : 'off');
    syncTaskEnabled({ [field]: next });
  };

  const canStartCe = activeWorkflows.length > 0 && !has100KeepConflict && !isRunning;

  const handleStartCe = () => {
    if (isRunning) {
      document.dispatchEvent(new CustomEvent('mxu-stop-tasks', { detail: { source: 'button' } }));
      return;
    }
    if (!canStartCe) return;
    if (!ceTask.enabled) toggleTaskEnabled(instance.id, ceTask.id);
    const freshInst = useAppStore.getState().getActiveInstance();
    if (!freshInst) return;
    void taskStartService.start(freshInst, { singleTaskId: ceTask.id });
  };

  const handleRunFreeFpOnce = () => {
    if (isRunning || !projectInterface) return;
    let targetTask = freeFpTask;
    if (!targetTask) {
      const def = projectInterface.task.find((t) => t.name === FREE_FP_TASK_NAME);
      if (!def) return;
      addTaskToInstance(instance.id, def);
      const updated = useAppStore.getState().getActiveInstance();
      targetTask = findFreeFpTask(updated);
    }
    const freshInst = useAppStore.getState().getActiveInstance();
    if (!freshInst || !targetTask) return;
    void taskStartService.start(freshInst, { singleTaskId: targetTask.id });
  };

  const mainContent = (
    <div className="space-y-3.5 max-w-[840px]">
      <div className="space-y-3">
        {/* 1. 自动搓丸子 */}
        <div
          className={`mg-card p-4 space-y-2.5 ${autoCeOn ? 'border-accent/60' : ''}`}
          data-testid="fpce-card-ce"
        >
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-9 h-9 rounded-lg bg-accent-light text-accent flex items-center justify-center shrink-0">
                <Sparkles className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <div className="text-[15px] font-semibold text-text-primary">自动搓丸子</div>
                <div className="text-[12.5px] text-text-muted mt-0.5">
                  低星未锁定礼装合成为 {ceStar} 星经验丸子
                </div>
              </div>
            </div>
            <button
              type="button"
              role="switch"
              data-testid="fpce-switch-ce"
              aria-checked={autoCeOn}
              disabled={isRunning}
              onClick={() => toggleFlow(FP_CE_OPT.AUTO_CE, 'autoCe', !autoCeOn)}
              className="mg-switch"
            />
          </div>
          {autoCeOn && (
            <div className="mg-warn-box">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>重要礼装请先在游戏内锁定；达到批次/QP 上限后需手动锁定半成品。</span>
            </div>
          )}
        </div>

        {/* 2. 自动抽友情 */}
        <div
          className={`mg-card p-4 space-y-2.5 ${autoFpOn ? 'border-accent/60' : ''}`}
          data-testid="fpce-card-fp"
        >
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-9 h-9 rounded-lg bg-accent-light text-accent flex items-center justify-center shrink-0">
                <Gift className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <div className="text-[15px] font-semibold text-text-primary">
                  自动抽友情（消耗友情点）
                </div>
                <div className="text-[12.5px] text-text-muted mt-0.5">
                  持续消耗友情点召唤，可与搓丸子联动
                </div>
              </div>
            </div>
            <button
              type="button"
              role="switch"
              data-testid="fpce-switch-fp"
              aria-checked={autoFpOn}
              disabled={isRunning}
              onClick={() => toggleFlow(FP_CE_OPT.AUTO_FP, 'autoFp', !autoFpOn)}
              className="mg-switch"
            />
          </div>

          {autoFpOn && (
            <div className="mg-warn-box">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                抽前请核对游戏「自动变还设定」（国服蓝留白卖），变还不可找回；100 抽不支持逐页保留目标。
              </span>
            </div>
          )}

          {has100KeepConflict && (
            <div className="flex items-start gap-2 p-2.5 rounded-lg border border-error/40 bg-error/10 text-error text-[13px]">
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
              <span>100 抽与「保留对象」冲突，请改为 10 抽或关闭保留对象。</span>
            </div>
          )}
        </div>
      </div>

      {/* 联动整理与消耗 */}
      <div className="mg-card p-4 space-y-2.5">
        <div className="mg-section-title mb-0.5">联动整理与消耗</div>

        <div className="divide-y divide-border">
          <div className="flex items-center justify-between gap-4 py-2.5">
            <div className="flex items-center gap-2.5 min-w-0">
              <Archive className="w-4 h-4 text-text-secondary shrink-0" />
              <div>
                <div className="text-[14px] font-medium text-text-primary">优先存入经验值卡</div>
                <div className="text-[12.5px] text-text-muted">4★ / 5★ 经验值卡优先入保管室</div>
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={storeExpOn}
              disabled={isRunning}
              onClick={() => toggleFlow(FP_CE_OPT.STORE_EXP, 'storeExp', !storeExpOn)}
              className="mg-switch"
            />
          </div>

          <div className="flex items-center justify-between gap-4 py-2.5">
            <div className="flex items-center gap-2.5 min-w-0">
              <Flame className="w-4 h-4 text-warning shrink-0" />
              <div>
                <div className="text-[14px] font-medium text-text-primary">自动变还（经验值卡）</div>
                <div className="text-[12.5px] text-warning">
                  不可逆，处理未锁定库存；友情从者与纹章贩卖暂未开放
                </div>
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={autoSellOn}
              disabled={isRunning}
              onClick={() => toggleFlow(FP_CE_OPT.AUTO_SELL, 'autoSell', !autoSellOn)}
              className="mg-switch"
            />
          </div>

          <div className="flex items-center justify-between gap-4 py-2.5">
            <div className="flex items-center gap-2.5 min-w-0">
              <TrendingUp className="w-4 h-4 text-warning shrink-0" />
              <div>
                <div className="text-[14px] font-medium text-text-primary">自动喂从者</div>
                <div className="text-[12.5px] text-warning">
                  按游戏「推荐选择」消耗经验值卡（可能含 5★）
                </div>
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={autoFeedOn}
              disabled={isRunning}
              onClick={() => toggleFlow(FP_CE_OPT.AUTO_FEED, 'autoFeed', !autoFeedOn)}
              className="mg-switch"
            />
          </div>
        </div>
      </div>

      {/* 每日免费友情 10 连 */}
      <div className="mg-card px-4 py-3.5 flex items-center justify-between gap-4 flex-wrap">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="text-[14.5px] font-semibold text-text-primary">每日免费友情 10 连</span>
            <span className="mg-badge">零友情点消耗</span>
          </div>
        </div>
        <button
          type="button"
          data-testid="fpce-run-free-10"
          disabled={isRunning}
          onClick={handleRunFreeFpOnce}
          className="mg-btn mg-btn--sm"
        >
          <Play className="w-3.5 h-3.5" />
          <span>单次执行</span>
        </button>
      </div>
    </div>
  );

  const hasRightSettings = autoCeOn || autoFpOn || storeExpOn || autoSellOn || autoFeedOn;

  const rightSettings = hasRightSettings ? (
    <div className="space-y-1">
      {autoCeOn && (
        <div className="mg-setting-group">
          <div className="mg-section-title">搓丸子设置</div>
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="mg-setting-label">丸子星级</span>
              <div className="mg-seg">
                {(['1', '2'] as const).map((star) => (
                  <button
                    key={star}
                    type="button"
                    data-active={ceStar === star}
                    disabled={isRunning}
                    onClick={() => setSelect(FP_CE_OPT.CE_STAR, star)}
                    className="mg-seg__item"
                  >
                    {star} 星
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between gap-2">
              <label htmlFor="fpce-extra-mat" className="mg-setting-label">
                额外素材
              </label>
              <select
                id="fpce-extra-mat"
                value={extraMat}
                disabled={isRunning}
                onChange={(e) => setSelect(FP_CE_OPT.EXTRA_MAT, e.target.value)}
                className="mg-select"
              >
                <option value="none">仅 1、2 星</option>
                <option value="3">允许 3 星</option>
                <option value="4">允许 4 星</option>
                <option value="3_4">允许 3、4 星</option>
              </select>
            </div>

            <div className="mg-setting-row">
              <span className="mg-setting-label">满破用推荐素材</span>
              <button
                type="button"
                role="switch"
                aria-checked={recMatOn}
                disabled={isRunning}
                onClick={() => setSelect(FP_CE_OPT.RECOMMENDED_MAT, recMatOn ? 'off' : 'on')}
                className="mg-switch"
              />
            </div>

            <div className="mg-setting-row">
              <span className="mg-setting-label">满级丸子入保管室</span>
              <button
                type="button"
                role="switch"
                aria-checked={storeFinishedOn}
                disabled={isRunning}
                onClick={() => setSelect(FP_CE_OPT.STORE_FINISHED, storeFinishedOn ? 'off' : 'on')}
                className="mg-switch"
              />
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="mg-setting-label">批次上限</span>
              <input
                type="text"
                inputMode="numeric"
                value={maxMatBatches}
                disabled={isRunning}
                onChange={(e) =>
                  setInput(FP_CE_OPT.MAX_MAT_BATCHES, 'max_material_batches', e.target.value)
                }
                className="mg-input h-8 w-24 text-center"
              />
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="mg-setting-label">QP 上限</span>
              <input
                type="text"
                inputMode="numeric"
                value={maxCeQp}
                disabled={isRunning}
                onChange={(e) => setInput(FP_CE_OPT.MAX_CE_QP, 'max_ce_qp', e.target.value)}
                className="mg-input h-8 w-28 text-center"
              />
            </div>
          </div>
        </div>
      )}

      {autoFpOn && (
        <div className="mg-setting-group">
          <div className="mg-section-title">抽友情设置</div>
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="mg-setting-label">每批抽数</span>
              <div className="mg-seg">
                {(['10', '100'] as const).map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    data-active={fpBatchSize === sz}
                    disabled={isRunning}
                    onClick={() => setSelect(FP_CE_OPT.FP_BATCH_SIZE, sz)}
                    className="mg-seg__item"
                  >
                    {sz} 抽
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="mg-setting-label">寻池方向</span>
              <div className="mg-seg">
                <button
                  type="button"
                  data-active={fpDirection === 'left'}
                  disabled={isRunning}
                  onClick={() => setSelect(FP_CE_OPT.FP_DIRECTION, 'left')}
                  className="mg-seg__item"
                >
                  向左
                </button>
                <button
                  type="button"
                  data-active={fpDirection === 'right'}
                  disabled={isRunning}
                  onClick={() => setSelect(FP_CE_OPT.FP_DIRECTION, 'right')}
                  className="mg-seg__item"
                >
                  向右
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="mg-setting-label">保留友情点</span>
              <input
                type="text"
                inputMode="numeric"
                value={fpReserve}
                disabled={isRunning}
                onChange={(e) =>
                  setInput(FP_CE_OPT.FP_RESERVE, 'friend_points_reserve', e.target.value)
                }
                className="mg-input h-8 w-28 text-center"
              />
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="mg-setting-label">最多批次</span>
              <input
                type="text"
                inputMode="numeric"
                value={fpMaxBatches}
                disabled={isRunning}
                onChange={(e) =>
                  setInput(FP_CE_OPT.FP_MAX_BATCHES, 'max_draw_batches', e.target.value)
                }
                className="mg-input h-8 w-24 text-center"
              />
            </div>

            <div className="mg-setting-row pt-1">
              <span className="mg-setting-label">保留对象</span>
              <button
                type="button"
                role="switch"
                aria-checked={keepTargetsOn}
                disabled={isRunning || fpBatchSize === '100'}
                onClick={() => setSelect(FP_CE_OPT.KEEP_TARGETS_MODE, keepTargetsOn ? 'off' : 'on')}
                className="mg-switch"
              />
            </div>

            {keepTargetsOn && fpBatchSize === '10' && (
              <div className="space-y-2 pt-1 border-t border-border/70">
                <div className="mg-setting-row">
                  <span className="mg-setting-label">满足全部后停止</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={keepAllStopOn}
                    disabled={isRunning}
                    onClick={() =>
                      setSelect(FP_CE_OPT.KEEP_ALL_STOP, keepAllStopOn ? 'off' : 'on')
                    }
                    className="mg-switch"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setShowKeepTargets((v) => !v)}
                  className="text-[13px] text-accent hover:underline cursor-pointer"
                >
                  {showKeepTargets ? '收起保留目标' : '配置 5 组保留目标'}
                </button>
                {showKeepTargets && projectInterface?.option && (
                  <div className="space-y-2">
                    {[
                      FP_CE_OPT.KEEP_TARGET_1,
                      FP_CE_OPT.KEEP_TARGET_2,
                      FP_CE_OPT.KEEP_TARGET_3,
                      FP_CE_OPT.KEEP_TARGET_4,
                      FP_CE_OPT.KEEP_TARGET_5,
                    ].map((optKey) =>
                      projectInterface.option?.[optKey] ? (
                        <OptionEditor
                          key={optKey}
                          instanceId={instance.id}
                          taskId={ceTask.id}
                          optionKey={optKey}
                          disabled={isRunning}
                        />
                      ) : null,
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {storeExpOn && (
        <div className="mg-setting-group">
          <div className="mg-section-title">存入范围</div>
          <div className="mg-setting-row">
            <span className="mg-setting-label">存入 4 星经验值卡</span>
            <button
              type="button"
              role="switch"
              aria-checked={storeExp4On}
              disabled={isRunning}
              onClick={() => setSelect(FP_CE_OPT.STORE_EXP_4, storeExp4On ? 'off' : 'on')}
              className="mg-switch"
            />
          </div>
          <div className="mg-setting-row">
            <span className="mg-setting-label">存入 5 星经验值卡</span>
            <button
              type="button"
              role="switch"
              aria-checked={storeExp5On}
              disabled={isRunning}
              onClick={() => setSelect(FP_CE_OPT.STORE_EXP_5, storeExp5On ? 'off' : 'on')}
              className="mg-switch"
            />
          </div>
        </div>
      )}

      {autoSellOn && (
        <div className="mg-setting-group">
          <div className="mg-section-title">变还范围</div>
          <div className="mg-setting-row">
            <span className="mg-setting-label">变还 4 星经验值卡</span>
            <button
              type="button"
              role="switch"
              aria-checked={sellExp4On}
              disabled={isRunning}
              onClick={() => setSelect(FP_CE_OPT.SELL_EXP_4, sellExp4On ? 'off' : 'on')}
              className="mg-switch"
            />
          </div>
          <div className="mg-setting-row">
            <span className="mg-setting-label">变还 5 星经验值卡</span>
            <button
              type="button"
              role="switch"
              aria-checked={sellExp5On}
              disabled={isRunning}
              onClick={() => setSelect(FP_CE_OPT.SELL_EXP_5, sellExp5On ? 'off' : 'on')}
              className="mg-switch"
            />
          </div>
        </div>
      )}

      {autoFeedOn && projectInterface?.option && (
        <div className="mg-setting-group">
          <div className="mg-section-title">从者升级目标</div>
          <div className="space-y-2">
            {['搓丸子-升级从者', '搓丸子-目标等级'].map((optKey) =>
              projectInterface.option?.[optKey] ? (
                <OptionEditor
                  key={optKey}
                  instanceId={instance.id}
                  taskId={ceTask.id}
                  optionKey={optKey}
                  disabled={isRunning}
                />
              ) : null,
            )}
          </div>
        </div>
      )}

      <div className="mg-setting-group">
        <div className="mg-section-title">全局限制</div>
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="mg-setting-label">QP 已满</span>
            <div className="mg-seg">
              <button
                type="button"
                data-active={qpFullMode === 'stop'}
                disabled={isRunning}
                onClick={() => setSelect(FP_CE_OPT.QP_FULL, 'stop')}
                className="mg-seg__item"
              >
                停止
              </button>
              <button
                type="button"
                data-active={qpFullMode === 'continue'}
                disabled={isRunning}
                onClick={() => setSelect(FP_CE_OPT.QP_FULL, 'continue')}
                className="mg-seg__item"
              >
                继续
              </button>
            </div>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="mg-setting-label">最多轮数</span>
            <input
              type="text"
              inputMode="numeric"
              value={maxCycles}
              disabled={isRunning}
              onChange={(e) => setInput(FP_CE_OPT.MAX_CYCLES, 'max_cycles', e.target.value)}
              className="mg-input h-8 w-24 text-center"
            />
          </div>
        </div>
      </div>
    </div>
  ) : undefined;

  const footer = (
    <>
      <div className="text-[13.5px] text-text-secondary">
        {activeWorkflows.length > 0 ? (
          <span>
            本次操作：<strong className="text-text-primary">{activeWorkflows.join(' + ')}</strong>
          </span>
        ) : (
          <span className="text-text-muted">未开启执行环节</span>
        )}
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {isRunning ? (
          <button
            type="button"
            data-role="start-stop-button"
            onClick={handleStartCe}
            className="mg-btn mg-btn--danger"
          >
            <StopCircle className="w-4 h-4" />
            <span>{isThisRunning ? '停止搓丸子' : '停止当前任务'}</span>
          </button>
        ) : (
          <button
            type="button"
            data-testid="fpce-start-btn"
            data-role="start-stop-button"
            disabled={!canStartCe}
            onClick={handleStartCe}
            className="mg-btn mg-btn--primary"
          >
            <Play className="w-4 h-4" />
            <span>开始执行</span>
          </button>
        )}
      </div>
    </>
  );

  return (
    <FeaturePageShell
      testId="page-fp-ce"
      title="友情与搓丸子"
      main={mainContent}
      rightSettings={rightSettings}
      rightSettingsTitle="参数与限制"
      footer={footer}
    />
  );
}
