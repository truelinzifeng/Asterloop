import {
  AlertTriangle,
  Flame,
  Gift,
  PackageCheck,
  Play,
  StopCircle,
} from 'lucide-react';
import { useAppStore } from '@/stores/appStore';
import {
  findLotteryTask,
  LOTTERY_OPT,
  readInputOpt,
  readSwitchOpt,
} from '@/services/maafgoFarmingService';
import { taskStartService } from '@/services/taskStartService';
import { FeaturePageShell } from './FeaturePageShell';

export function LotteryPage() {
  const instance = useAppStore((s) => s.getActiveInstance());
  const setTaskOptionValue = useAppStore((s) => s.setTaskOptionValue);
  const toggleTaskEnabled = useAppStore((s) => s.toggleTaskEnabled);
  const runningFeaturePage = useAppStore((s) => s.runningFeaturePage);

  const task = findLotteryTask(instance);
  if (!instance || !task) {
    return (
      <div className="mg-page flex items-center justify-center text-text-muted p-6">
        未找到「无限池 / 整理礼物盒」任务配置。
      </div>
    );
  }

  const values = task.optionValues ?? {};
  const isRunning = instance.isRunning;
  const isThisRunning = isRunning && runningFeaturePage === 'lottery';

  const lotteryOn = readSwitchOpt(values, LOTTERY_OPT.LOTTERY, false);
  const collectOn = readSwitchOpt(values, LOTTERY_OPT.COLLECT, false);
  const sellOn = readSwitchOpt(values, LOTTERY_OPT.SELL, false);

  const oneKey3 = readSwitchOpt(values, LOTTERY_OPT.ONE_KEY_3, false);
  const oneKey4 = readSwitchOpt(values, LOTTERY_OPT.ONE_KEY_4, false);
  const oneKey5 = readSwitchOpt(values, LOTTERY_OPT.ONE_KEY_5, false);
  const keep3 = readSwitchOpt(values, LOTTERY_OPT.KEEP_3, false);
  const keep4 = readSwitchOpt(values, LOTTERY_OPT.KEEP_4, false);
  const keep5 = readSwitchOpt(values, LOTTERY_OPT.KEEP_5, false);
  const keep3Num = readInputOpt(values, LOTTERY_OPT.KEEP_3_NUM, 'keep3_num', '5');
  const keep4Num = readInputOpt(values, LOTTERY_OPT.KEEP_4_NUM, 'keep4_num', '5');
  const keep5Num = readInputOpt(values, LOTTERY_OPT.KEEP_5_NUM, 'keep5_num', '5');

  const sell3 = readSwitchOpt(values, LOTTERY_OPT.SELL_3, false);
  const sell4 = readSwitchOpt(values, LOTTERY_OPT.SELL_4, false);
  const sell5 = readSwitchOpt(values, LOTTERY_OPT.SELL_5, false);
  const qpFullContinue = readSwitchOpt(values, LOTTERY_OPT.QP_FULL, true);

  const activeStages: string[] = [];
  if (lotteryOn) activeStages.push('无限池抽奖');
  if (collectOn) activeStages.push('整理礼物盒');
  if (sellOn) activeStages.push('变还种火');

  // 只有在用户明确开启业务开关时才启用底层任务；若全部关闭则不误启用旧配置
  const setStageSwitch = (key: string, nextVal: boolean) => {
    setTaskOptionValue(instance.id, task.id, key, { type: 'switch', value: nextVal });
    const nextLottery = key === LOTTERY_OPT.LOTTERY ? nextVal : lotteryOn;
    const nextCollect = key === LOTTERY_OPT.COLLECT ? nextVal : collectOn;
    const nextSell = key === LOTTERY_OPT.SELL ? nextVal : sellOn;
    const anyStageActive = nextLottery || nextCollect || nextSell;
    if (anyStageActive && !task.enabled) {
      toggleTaskEnabled(instance.id, task.id);
    } else if (!anyStageActive && task.enabled) {
      toggleTaskEnabled(instance.id, task.id);
    }
  };

  const setOptSwitch = (key: string, value: boolean) => {
    setTaskOptionValue(instance.id, task.id, key, { type: 'switch', value });
  };

  const setOptInput = (key: string, field: string, val: string) => {
    setTaskOptionValue(instance.id, task.id, key, { type: 'input', values: { [field]: val } });
  };

  const canStart = activeStages.length > 0 && !isRunning;

  const handleStartOrStop = () => {
    if (isRunning) {
      document.dispatchEvent(new CustomEvent('mxu-stop-tasks', { detail: { source: 'button' } }));
      return;
    }
    if (!canStart) return;
    if (!task.enabled) {
      toggleTaskEnabled(instance.id, task.id);
    }
    const freshInst = useAppStore.getState().getActiveInstance();
    if (!freshInst) return;
    void taskStartService.start(freshInst, { singleTaskId: task.id });
  };

  const mainContent = (
    <div className="space-y-3 max-w-[880px] w-full">
      {/* 环节 1：无限池抽奖 */}
      <div
        className={`mg-card p-4 transition-colors ${lotteryOn ? 'border-accent/60' : ''}`}
        data-testid="lottery-stage-draw"
      >
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-accent-light text-accent flex items-center justify-center shrink-0">
              <Gift className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="text-[15px] font-semibold text-text-primary">无限池抽奖</div>
              <div className="text-[12.5px] text-text-muted mt-0.5">
                抽空自动重置；礼物盒满时自动衔接整理
              </div>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            data-testid="lottery-switch-draw"
            aria-checked={lotteryOn}
            disabled={isRunning}
            onClick={() => setStageSwitch(LOTTERY_OPT.LOTTERY, !lotteryOn)}
            className="mg-switch"
          />
        </div>
      </div>

      {/* 环节 2：整理礼物盒 */}
      <div
        className={`mg-card p-4 transition-colors ${collectOn ? 'border-accent/60' : ''}`}
        data-testid="lottery-stage-collect"
      >
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-accent-light text-accent flex items-center justify-center shrink-0">
              <PackageCheck className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="text-[15px] font-semibold text-text-primary">整理礼物盒</div>
              <div className="text-[12.5px] text-text-muted mt-0.5">
                按星级一键领取或按堆叠上限保留
              </div>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            data-testid="lottery-switch-collect"
            aria-checked={collectOn}
            disabled={isRunning}
            onClick={() => setStageSwitch(LOTTERY_OPT.COLLECT, !collectOn)}
            className="mg-switch"
          />
        </div>
      </div>

      {/* 环节 3：变还种火 */}
      <div
        className={`mg-card p-4 transition-colors ${sellOn ? 'border-warning/60' : ''}`}
        data-testid="lottery-stage-sell"
      >
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-warning/15 text-warning flex items-center justify-center shrink-0">
              <Flame className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="text-[15px] font-semibold text-text-primary">变还种火</div>
              <div className="text-[12.5px] text-warning mt-0.5">
                不可逆操作，卖出前请在右侧核对星级与 QP 规则
              </div>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            data-testid="lottery-switch-sell"
            aria-checked={sellOn}
            disabled={isRunning}
            onClick={() => setStageSwitch(LOTTERY_OPT.SELL, !sellOn)}
            className="mg-switch"
          />
        </div>
      </div>
    </div>
  );

  // 仅当有子设置时显示右侧栏
  const hasRightSettings = collectOn || sellOn;
  const rightSettings = hasRightSettings ? (
    <div className="space-y-1">
      {collectOn && (
        <div className="mg-setting-group">
          <div className="mg-section-title">领取与保留</div>
          <div className="space-y-1">
            <div className="mg-setting-row">
              <span className="mg-setting-label">一键领取 3 星狗粮</span>
              <button
                type="button"
                role="switch"
                aria-checked={oneKey3}
                disabled={isRunning}
                onClick={() => setOptSwitch(LOTTERY_OPT.ONE_KEY_3, !oneKey3)}
                className="mg-switch"
              />
            </div>
            <div className="mg-setting-row">
              <span className="mg-setting-label">一键领取 4 星狗粮</span>
              <button
                type="button"
                role="switch"
                aria-checked={oneKey4}
                disabled={isRunning}
                onClick={() => setOptSwitch(LOTTERY_OPT.ONE_KEY_4, !oneKey4)}
                className="mg-switch"
              />
            </div>
            <div className="mg-setting-row">
              <span className="mg-setting-label">一键领取 5 星狗粮</span>
              <button
                type="button"
                role="switch"
                aria-checked={oneKey5}
                disabled={isRunning}
                onClick={() => setOptSwitch(LOTTERY_OPT.ONE_KEY_5, !oneKey5)}
                className="mg-switch"
              />
            </div>
          </div>

          <div className="mt-3 pt-2.5 border-t border-border/70 space-y-2">
            {[
              {
                label: '保留 3 星狗粮',
                enabled: keep3,
                optKey: LOTTERY_OPT.KEEP_3,
                numKey: LOTTERY_OPT.KEEP_3_NUM,
                field: 'keep3_num',
                val: keep3Num,
              },
              {
                label: '保留 4 星狗粮',
                enabled: keep4,
                optKey: LOTTERY_OPT.KEEP_4,
                numKey: LOTTERY_OPT.KEEP_4_NUM,
                field: 'keep4_num',
                val: keep4Num,
              },
              {
                label: '保留 5 星狗粮',
                enabled: keep5,
                optKey: LOTTERY_OPT.KEEP_5,
                numKey: LOTTERY_OPT.KEEP_5_NUM,
                field: 'keep5_num',
                val: keep5Num,
              },
            ].map((row) => (
              <div key={row.optKey} className="space-y-1.5">
                <div className="mg-setting-row">
                  <span className="mg-setting-label">{row.label}</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={row.enabled}
                    disabled={isRunning}
                    onClick={() => setOptSwitch(row.optKey, !row.enabled)}
                    className="mg-switch"
                  />
                </div>
                {row.enabled && (
                  <div className="flex items-center justify-between gap-2 pl-2">
                    <span className="text-[13px] text-text-secondary">堆叠上限（2–50）</span>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={row.val}
                      disabled={isRunning}
                      onChange={(e) => setOptInput(row.numKey, row.field, e.target.value)}
                      className="mg-input h-8 w-20 text-center"
                    />
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {sellOn && (
        <div className="mg-setting-group">
          <div className="mg-section-title">变还星级</div>
          <div className="mg-warn-box mb-2.5">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>变还操作不可撤销，请确认勾选星级。</span>
          </div>
          <div className="space-y-2.5">
            <div className="mg-setting-row">
              <span className="mg-setting-label">变还 3 星狗粮</span>
              <button
                type="button"
                role="switch"
                aria-checked={sell3}
                disabled={isRunning}
                onClick={() => setOptSwitch(LOTTERY_OPT.SELL_3, !sell3)}
                className="mg-switch"
              />
            </div>
            <div className="mg-setting-row">
              <span className="mg-setting-label">变还 4 星狗粮</span>
              <button
                type="button"
                role="switch"
                aria-checked={sell4}
                disabled={isRunning}
                onClick={() => setOptSwitch(LOTTERY_OPT.SELL_4, !sell4)}
                className="mg-switch"
              />
            </div>
            <div className="mg-setting-row">
              <span className="mg-setting-label">变还 5 星狗粮</span>
              <button
                type="button"
                role="switch"
                aria-checked={sell5}
                disabled={isRunning}
                onClick={() => setOptSwitch(LOTTERY_OPT.SELL_5, !sell5)}
                className="mg-switch"
              />
            </div>
            <div className="mg-setting-row pt-2 border-t border-border/70">
              <span className="mg-setting-label">QP 满时继续变还</span>
              <button
                type="button"
                role="switch"
                aria-checked={qpFullContinue}
                disabled={isRunning}
                onClick={() => setOptSwitch(LOTTERY_OPT.QP_FULL, !qpFullContinue)}
                className="mg-switch"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  ) : undefined;

  // 执行顺序只在此底栏动态呈现一处（去除页面顶部重复流程条）
  const footer = (
    <>
      <div className="text-[13.5px] text-text-secondary" data-testid="lottery-flow-order">
        {activeStages.length > 0 ? (
          <span>
            执行顺序：<strong className="text-text-primary">{activeStages.join(' → ')}</strong>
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
            onClick={handleStartOrStop}
            className="mg-btn mg-btn--danger"
          >
            <StopCircle className="w-4 h-4" />
            <span>{isThisRunning ? '停止无限池' : '停止当前任务'}</span>
          </button>
        ) : (
          <button
            type="button"
            data-testid="lottery-start-btn"
            data-role="start-stop-button"
            disabled={!canStart}
            onClick={handleStartOrStop}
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
      testId="page-lottery"
      title="无限池"
      main={mainContent}
      rightSettings={rightSettings}
      rightSettingsTitle="环节细项"
      footer={footer}
    />
  );
}
