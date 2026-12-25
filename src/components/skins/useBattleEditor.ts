import { useAppStore } from '@/stores/appStore';

/** 当前项目是否提供 MaaFGO 的「打开编队与战斗编辑器」入口（仅 Windows 桌面）。 */
export function useHasBattleEditor(): boolean {
  const backendOS = useAppStore((state) => state.backendOS);
  const projectInterface = useAppStore((state) => state.projectInterface);
  return (
    backendOS === 'windows' &&
    projectInterface?.name === 'MaaFgo' &&
    !!projectInterface.task.some((task) => task.name === '打开编队与战斗编辑器')
  );
}
