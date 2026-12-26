/**
 * 故障弹窗首屏文案映射（仅在执行阶段可确认时使用具体阶段文案，禁止在首屏堆砌节点名、堆栈或脱敏占位符）
 */
import type { BugIncident } from '@/services/bugReportService';

export interface FaultFirstScreenCopy {
  tone: 'error' | 'waiting' | 'recovered';
  title: string;
  happened: string;
  nextStep: string;
  taskLabel: string | null;
  progressLabel: string | null;
  timeLabel: string | null;
  occurrenceCount: number;
}

const REDACTION_TOKEN_RE = /<(?:USER_DIR|IP_REDACTED|DEVICE_REDACTED|UID_REDACTED|SECRET_REDACTED|IMAGE_OMITTED)>/g;

function cleanPlainLine(raw: string | undefined | null): string {
  if (!raw) return '';
  return raw.replace(REDACTION_TOKEN_RE, '').replace(/\s+/g, ' ').trim();
}

function formatReliableTime(iso: string | undefined | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatReliableTaskName(inc: BugIncident): string | null {
  const modeMap: Record<string, string> = {
    finale: '柱子战（终章）',
    normal: '重复刷取',
    lottery: '无限池 / 整理礼物盒',
    fp_ce: '友情与搓丸子',
  };
  if (inc.taskMode && modeMap[inc.taskMode]) {
    return modeMap[inc.taskMode];
  }
  const name = cleanPlainLine(inc.taskName);
  if (!name || name === '未知' || name === '任务启动') return null;
  return name;
}

function formatReliableProgress(inc: BugIncident): string | null {
  const completed = Number(inc.completedBattles ?? 0);
  const target = inc.targetBattles != null ? Number(inc.targetBattles) : null;
  if (target != null && target > 0 && completed >= 0) {
    return `已完成 ${completed} / ${target} 场`;
  }
  if (completed > 0) {
    return `已完成 ${completed} 场`;
  }
  return null;
}

function hasTrailStage(inc: BugIncident, ...stages: string[]): boolean {
  return (inc.trail ?? []).some((s) => stages.includes(s.stage));
}

function hasSucceededTrailStage(inc: BugIncident, ...stages: string[]): boolean {
  return (inc.trail ?? []).some((s) => stages.includes(s.stage) && s.status === 'succeeded');
}

export function buildFaultFirstScreenCopy(inc: BugIncident): FaultFirstScreenCopy {
  const taskLabel = formatReliableTaskName(inc);
  const progressLabel = formatReliableProgress(inc);
  const timeLabel = formatReliableTime(inc.lastSeenAt || inc.firstSeenAt);
  const occurrenceCount = Math.max(1, Number(inc.occurrenceCount || 1));

  // 1. 疑似停滞（与已确认失败明确区分，恢复后自动更新提示）
  if (inc.kind === 'suspected_stall') {
    if (inc.recoveredAt) {
      return {
        tone: 'recovered',
        title: '任务已恢复推进',
        happened: '刚才等待一段时间后，已观测到游戏画面继续推进，当前任务仍在正常运行。',
        nextStep: '无需重启任务，点击「知道了」关闭提示即可。',
        taskLabel,
        progressLabel,
        timeLabel,
        occurrenceCount,
      };
    }
    return {
      tone: 'waiting',
      title: '任务仍在等待中',
      happened: '当前步骤已等待较长时间，尚未确认下一步画面变化（系统不会自动重开任务）。',
      nextStep: '请查看游戏是否正在加载或有弹窗遮挡；若确认卡住请手动停止后导出本次故障。',
      taskLabel,
      progressLabel,
      timeLabel,
      occurrenceCount,
    };
  }

  // 2. 重启后发现上次异常中断
  if (inc.kind === 'interrupted' || inc.errorCode === 'ABNORMAL_EXIT_NO_END_MARKER') {
    return {
      tone: 'error',
      title: '上次任务异常中断',
      happened: '重启后检测到上次运行未正常结束，具体中断原因无法确认。',
      nextStep: '请先查看游戏当前画面、体力与仓库状态，确认无误后再手动启动。',
      taskLabel,
      progressLabel,
      timeLabel,
      occurrenceCount,
    };
  }

  const stage = inc.confirmedStage || inc.originalFailureStage || '';
  const failedNode = inc.originalFailedNode || inc.waitingNode || '';
  const sellStarted = hasTrailStage(inc, '变还开始', '变还种火');
  const sellFinished = hasSucceededTrailStage(inc, '变还完成', '变还种火');

  // 3. 明确确认：满仓后在返回主界面阶段失败（且确认尚未开始出售种火）
  if (
    inc.errorCode === 'FINALE_RETURN_HOME_FAILED' ||
    (inc.taskMode === 'finale' &&
      !sellStarted &&
      (stage === '返回主界面' ||
        stage === '确认无弹窗' ||
        failedNode === '回主界面' ||
        failedNode === '主界面判断-main-ui' ||
        failedNode === '无弹窗'))
  ) {
    return {
      tone: 'error',
      title: '满仓整理已停止',
      happened: '未能返回游戏主界面，本次尚未开始出售种火。',
      nextStep: '请查看游戏是否有弹窗遮挡。确认当前画面和仓库状态后，再手动启动。',
      taskLabel,
      progressLabel,
      timeLabel,
      occurrenceCount,
    };
  }

  // 4. 明确确认：满仓出售阶段失败
  if (
    inc.errorCode === 'FINALE_SELL_FAILED' ||
    (inc.taskMode === 'finale' && sellStarted && !sellFinished && (stage === '变还开始' || stage === '变还种火'))
  ) {
    return {
      tone: 'error',
      title: '满仓整理未完成',
      happened: '已进入整理流程，但未能确认完成本次种火出售。',
      nextStep: '请查看游戏当前画面和仓库状态，确认是否已出售后再手动启动。',
      taskLabel,
      progressLabel,
      timeLabel,
      occurrenceCount,
    };
  }

  // 5. 明确确认：满仓出售已完成，但未能返回原关卡助战页
  if (
    inc.errorCode === 'FINALE_RETURN_QUEST_FAILED' ||
    (inc.taskMode === 'finale' && sellFinished && (stage === '回关' || stage === '返回目标关卡' || stage === '助战确认'))
  ) {
    return {
      tone: 'error',
      title: '整理后未能回到关卡',
      happened: '本次种火整理已完成，但未能确认回到原关卡的助战选择页。',
      nextStep: '请查看游戏当前画面与体力状态，手动进入关卡后再启动。',
      taskLabel,
      progressLabel,
      timeLabel,
      occurrenceCount,
    };
  }

  // 6. 明确确认：满仓整理后仓库仍满
  if (inc.errorCode === 'FINALE_STILL_FULL_AFTER_CLEAN') {
    return {
      tone: 'error',
      title: '从者仓库仍然已满',
      happened: '整理后再次进本时仓库依然已满，本次任务已安全停止。',
      nextStep: '请检查仓库剩余空间与可出售种火星级，腾出栏位后再手动启动。',
      taskLabel,
      progressLabel,
      timeLabel,
      occurrenceCount,
    };
  }

  // 7. 明确确认：羁绊换人或喂梦火阶段失败
  if (
    inc.errorCode === 'BOND_ROTATION_FAILED' ||
    stage === '羁绊换人' ||
    stage === '羁绊处理' ||
    failedNode.includes('羁绊换人')
  ) {
    return {
      tone: 'error',
      title: '羁绊处理已停止',
      happened: '未能确认完成本场的羁绊换人或梦火操作，已安全停机。',
      nextStep: '请查看游戏当前编队、候补名单与羁绊状态，确认无误后再手动启动。',
      taskLabel,
      progressLabel,
      timeLabel,
      occurrenceCount,
    };
  }

  // 8. 启动前设备连接 / 资源检查失败
  if (inc.errorCode === 'START_CONTROLLER_FAILED') {
    return {
      tone: 'error',
      title: '未能连接模拟器',
      happened: '启动前连接游戏设备失败，本次任务尚未开始。',
      nextStep: '请确认模拟器正在运行且连接设置正确，再手动启动。',
      taskLabel,
      progressLabel,
      timeLabel,
      occurrenceCount,
    };
  }

  if (inc.errorCode === 'START_RESOURCE_FAILED') {
    return {
      tone: 'error',
      title: '未能加载游戏资源',
      happened: '启动前加载资源失败，本次任务尚未开始。',
      nextStep: '请检查区服资源选择是否完整，确认无误后再手动启动。',
      taskLabel,
      progressLabel,
      timeLabel,
      occurrenceCount,
    };
  }

  if (inc.errorCode === 'START_PRECHECK_FAILED') {
    const cleanReason = cleanPlainLine(inc.errorSummary);
    return {
      tone: 'error',
      title: '启动前检查未通过',
      happened:
        cleanReason && cleanReason.length <= 64
          ? cleanReason
          : '当前页面的部分设置尚未就绪，本次任务尚未开始。',
      nextStep: '请核对当前页面设置后，再手动启动。',
      taskLabel,
      progressLabel,
      timeLabel,
      occurrenceCount,
    };
  }

  // 9. 通用未细分阶段故障（绝不猜测未证实的具体阶段）
  return {
    tone: 'error',
    title: '任务已停止',
    happened: '运行过程中遇到异常，本次任务已安全停止。',
    nextStep: '请查看游戏当前画面，确认状态无误后再手动启动。',
    taskLabel,
    progressLabel,
    timeLabel,
    occurrenceCount,
  };
}
