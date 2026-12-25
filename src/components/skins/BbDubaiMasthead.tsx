import clsx from 'clsx';
import { MoonStar } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '@/stores/appStore';
import { isLunarSkin, lunarSkinNames } from '@/skins/types';
import { getFeaturePageLabel, isSingleInstanceFeatureNav } from '@/utils/featureNavigation';
import { isTauri } from '@/utils/paths';
import { BbDubaiArt } from './BbDubaiArt';
import { BbDubaiBubble, useBbDubaiDialogue } from './BbDubaiDialogue';
import { BbDubaiEditorShortcut } from './BbDubaiEditorShortcut';
import { getSkinTaskState } from './state';
import { useHasBattleEditor } from './useBattleEditor';
import { useSkinMotion } from './useSkinMotion';
import './bb-dubai.css';

/** 主界面顶栏和设置预览共用立绘、月环和对白的排版。 */
export function BbDubaiMasthead({
  mobile = false,
  preview = false,
}: {
  mobile?: boolean;
  preview?: boolean;
}) {
  const { t } = useTranslation();
  const { skinId, instanceName, running, status, reduced, singleNavKicker } = useAppStore(
    useShallow((state) => {
      const instance = state.instances.find((entry) => entry.id === state.activeInstanceId);
      const isSingleNav = isSingleInstanceFeatureNav(state.projectInterface);
      return {
        skinId: state.skinId,
        reduced: state.skinReducedMotion,
        instanceName: instance?.name ?? '',
        singleNavKicker: isSingleNav ? getFeaturePageLabel(state.activeFeaturePage) : null,
        running: !!instance?.isRunning,
        status: state.activeInstanceId ? state.instanceTaskStatus[state.activeInstanceId] : null,
      };
    }),
  );
  const hasBattleEditor = useHasBattleEditor();
  const { pageVisible, systemReduced } = useSkinMotion();
  const { line, talk } = useBbDubaiDialogue(pageVisible, preview);

  if (!isLunarSkin(skinId)) return null;

  const taskState = preview ? 'idle' : getSkinTaskState(running, status);
  const showEditor = !preview && !mobile && hasBattleEditor && isTauri();
  const kicker = preview ? t('skin.regionLabel') : (singleNavKicker ?? instanceName);
  const Heading = preview ? 'h2' : 'h1';
  const talkLabel = t('skin.bbDubaiDialogue.trigger');

  return (
    <header
      className={clsx('bb-masthead', {
        'bb-masthead--mobile': mobile,
        'bb-masthead--preview': preview,
      })}
      data-skin-slot={preview ? 'skin-masthead-preview' : 'skin-masthead'}
      data-builtin-skin={preview ? skinId : undefined}
      data-task-state={taskState}
      data-reduced-motion={preview ? reduced || systemReduced : undefined}
    >
      <div className="bb-masthead__copy">
        <div className="bb-masthead__kicker">
          <MoonStar aria-hidden="true" />
          <span title={kicker}>{kicker}</span>
        </div>
        <Heading>{t(lunarSkinNames[skinId])}</Heading>
        <div className="bb-masthead__actions">
          <div className="bb-masthead__status" role="status" aria-live="polite">
            <span aria-hidden="true" />
            {t(`skin.state.${taskState}`)}
          </div>
          {showEditor && <BbDubaiEditorShortcut />}
        </div>
        {preview && (
          <button type="button" className="builtin-skin__interact" onClick={talk}>
            {talkLabel}
          </button>
        )}
      </div>
      <span className="bb-masthead__ring" aria-hidden="true" />
      <span className="bb-masthead__tag" aria-hidden="true">
        {t('skin.bbDubaiCharacterTitle')}
      </span>
      <button
        type="button"
        className="bb-masthead__art"
        data-bb-dialogue-trigger
        aria-label={talkLabel}
        onClick={talk}
      >
        <BbDubaiArt animated />
      </button>
      <BbDubaiBubble line={line} />
    </header>
  );
}
