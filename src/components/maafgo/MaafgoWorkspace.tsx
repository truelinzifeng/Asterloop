import { AccountLibraryPage } from './AccountLibraryPage';
import { useAppStore } from '@/stores/appStore';
import { FarmingPage } from './FarmingPage';
import { LotteryPage } from './LotteryPage';
import { FpCePage } from './FpCePage';
import { MorePage } from './MorePage';
import { CustomFeaturePage } from './CustomFeaturePage';

export function MaafgoWorkspace() {
  const activeFeaturePage = useAppStore((s) => s.activeFeaturePage);
  const activeCustomFeatureKey = useAppStore((s) => s.activeCustomFeatureKey);

  switch (activeFeaturePage) {
    case 'farming':
      return <FarmingPage />;
    case 'lottery':
      return <LotteryPage />;
    case 'fp_ce':
      return <FpCePage />;
    case 'account':
      return <AccountLibraryPage />;
    case 'custom':
      return <CustomFeaturePage featureKey={activeCustomFeatureKey} />;
    case 'more':
      return <MorePage />;
  }
}
