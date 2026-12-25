import { useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Wrench } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { nativeLocalLinkErrorKey, openLocalContentLink } from '@/utils/localContentLink';
import { loggers } from '@/utils/logger';
import { isTauri } from '@/utils/paths';

export function BbDubaiEditorShortcut() {
  const { t } = useTranslation();
  const [opening, setOpening] = useState(false);
  const label = t('skin.battleEditorShortcut');

  async function openEditor() {
    if (opening) return;
    setOpening(true);
    try {
      await openLocalContentLink('./打开编队编辑器.cmd', {
        desktop: isTauri(),
        trustedSource: true,
        open: (relativePath) => invoke('open_local_link', { relativePath }),
      });
    } catch (error) {
      loggers.ui.warn('Failed to open the MaaFGO battle editor launcher:', error);
      toast.error(
        t(
          nativeLocalLinkErrorKey(error) === 'notFound'
            ? 'localLink.notFound'
            : 'skin.battleEditorOpenFailed',
        ),
      );
    } finally {
      setOpening(false);
    }
  }

  return (
    <button
      type="button"
      className="bb-dubai-editor-shortcut"
      data-skin-slot="battle-editor-shortcut"
      title={label}
      disabled={opening}
      aria-busy={opening}
      onClick={openEditor}
    >
      <Wrench aria-hidden="true" />
      <span>{label}</span>
    </button>
  );
}
