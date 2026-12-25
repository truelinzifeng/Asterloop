import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Info, Mail, FileText, Loader2, Sparkles } from 'lucide-react';
import clsx from 'clsx';

import { useAppStore } from '@/stores/appStore';
import { ManualWelcomeDialog } from '@/components/WelcomeDialog';
import { isSingleInstanceFeatureNav } from '@/utils/featureNavigation';
import { ASTERLOOP_APP_VERSION } from '@/services/asterloopUpdateService';
import { getInterfaceLangKey } from '@/i18n';
import {
  resolveContent,
  loadIconAsDataUrl,
  simpleMarkdownToHtml,
  resolveI18nText,
} from '@/services/contentResolver';

interface ResolvedContent {
  description: string;
  license: string;
  contact: string;
  iconPath: string | undefined;
}

export function AboutSection() {
  const { t } = useTranslation();
  const { projectInterface, interfaceTranslations, basePath, language } = useAppStore();

  const [resolvedContent, setResolvedContent] = useState<ResolvedContent>({
    description: '',
    license: '',
    contact: '',
    iconPath: undefined,
  });
  const [isLoading, setIsLoading] = useState(true);
  const [showWelcomeDialog, setShowWelcomeDialog] = useState(false);
  const closeWelcomeDialog = useCallback(() => setShowWelcomeDialog(false), []);

  const langKey = getInterfaceLangKey(language);
  const translations = interfaceTranslations[langKey];

  const isAsterloop = isSingleInstanceFeatureNav(projectInterface);
  const projectName =
    resolveI18nText(projectInterface?.label, translations) || projectInterface?.name || 'MXU';

  if (isAsterloop) {
    const upstreamVersion = projectInterface?.version || '未知';
    return (
      <section id="section-about" className="space-y-4 scroll-mt-4" data-testid="about-asterloop">
        <h2 className="text-sm font-semibold text-text-primary uppercase tracking-wider flex items-center gap-2">
          <Info className="w-4 h-4" />
          关于星回
        </h2>

        <div className="bg-bg-secondary rounded-xl p-6 border border-border space-y-5">
          <div className="flex items-center gap-4">
            <img
              src="/asterloop-icon.svg"
              alt="星回 Asterloop"
              className="w-16 h-16 rounded-2xl shadow-md shrink-0"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-xl font-bold text-text-primary">星回 Asterloop</h3>
                <span className="mg-badge mg-badge--accent font-mono text-[12px]">
                  v{ASTERLOOP_APP_VERSION}
                </span>
              </div>
              <p className="text-[13px] text-text-muted mt-1">
                内置 MaaFgo 业务资源版本：<span className="font-mono text-text-secondary">{upstreamVersion}</span>
              </p>
            </div>
          </div>

          <div className="text-[13.5px] leading-relaxed text-text-secondary space-y-2">
            <p className="text-text-primary">
              星回由 truelinzifeng 基于 MaaFgo、MXU 和 MaaFramework 定制，围绕单设备刷取重新整理了操作界面，内置编队编辑器，改进了柱子战、羁绊换人和从者强化操作。
            </p>
            <p>
              星回是个人定制版本，主要供本人使用和熟人交流，不主动推广。本项目独立维护，与游戏官方及上游项目无隶属关系。使用自动化功能存在账号风险，请自行判断。
            </p>
          </div>

          <div className="space-y-2">
            <button
              type="button"
              data-testid="about-open-notice-btn"
              onClick={() => setShowWelcomeDialog(true)}
              className="w-full px-4 py-2.5 rounded-lg bg-bg-tertiary hover:bg-bg-hover text-sm font-medium text-text-primary transition-colors flex items-center justify-center gap-2 cursor-pointer"
            >
              <Sparkles className="w-4 h-4 text-accent" />
              查看星回说明
            </button>

            <div className="px-4 py-3 rounded-lg bg-bg-tertiary text-[13px] text-text-secondary space-y-1.5">
              <div className="font-medium text-text-primary flex items-center gap-2">
                <FileText className="w-4 h-4 text-text-muted" />
                <span>开源许可与上游致谢</span>
              </div>
              <p className="pl-6 leading-relaxed">
                遵循 <strong>GNU General Public License v3.0 (GPL-3.0)</strong>。感谢上游开源项目{' '}
                <a
                  href="https://github.com/xlxyvergil/MaaFgo"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-accent hover:underline"
                >
                  MaaFgo
                </a>
                、
                <a
                  href="https://github.com/MistEO/MXU"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-accent hover:underline"
                >
                  MXU
                </a>{' '}
                与{' '}
                <a
                  href="https://maafw.xyz"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-accent hover:underline"
                >
                  MaaFramework
                </a>
                。
              </p>
              <p className="pl-6 text-[12px] text-text-muted">
                星回仓库：
                <a
                  href="https://github.com/truelinzifeng/Asterloop"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-accent hover:underline ml-1"
                >
                  github.com/truelinzifeng/Asterloop
                </a>
              </p>
            </div>
          </div>
        </div>

        {showWelcomeDialog && <ManualWelcomeDialog onClose={closeWelcomeDialog} />}
      </section>
    );
  }

  // 解析内容（支持文件路径、URL、国际化）
  useEffect(() => {
    if (!projectInterface) return;

    const loadContent = async () => {
      setIsLoading(true);

      const options = { translations, basePath };

      const [description, license, contact, iconPath] = await Promise.all([
        resolveContent(projectInterface.description, options),
        resolveContent(projectInterface.license, options),
        resolveContent(projectInterface.contact, options),
        loadIconAsDataUrl(projectInterface.icon, basePath, translations),
      ]);

      setResolvedContent({ description, license, contact, iconPath });
      setIsLoading(false);
    };

    loadContent();
  }, [projectInterface, langKey, basePath, translations]);

  // 渲染 Markdown 内容
  const renderMarkdown = (content: string) => {
    if (!content) return null;
    return (
      <div
        className="text-sm text-text-secondary prose prose-sm max-w-none"
        dangerouslySetInnerHTML={{ __html: simpleMarkdownToHtml(content) }}
      />
    );
  };

  return (
    <section id="section-about" className="space-y-4 scroll-mt-4">
      <h2 className="text-sm font-semibold text-text-primary uppercase tracking-wider flex items-center gap-2">
        <Info className="w-4 h-4" />
        {t('about.title')}
      </h2>

      <div className="bg-bg-secondary rounded-xl p-6 border border-border">
        {/* Logo 和名称 */}
        <div className="text-center mb-6">
          {resolvedContent.iconPath ? (
            <img
              src={resolvedContent.iconPath}
              alt={projectName}
              className="w-20 h-20 mx-auto mb-4 rounded-2xl shadow-lg object-contain"
              onError={(e) => {
                e.currentTarget.style.display = 'none';
                e.currentTarget.nextElementSibling?.classList.remove('hidden');
              }}
            />
          ) : null}
          <div
            className={clsx(
              'w-20 h-20 mx-auto mb-4 rounded-2xl bg-gradient-to-br from-accent to-accent-hover flex items-center justify-center shadow-lg',
              resolvedContent.iconPath && 'hidden',
            )}
          >
            <span className="text-3xl font-bold text-white">
              {projectName.charAt(0).toUpperCase()}
            </span>
          </div>
          <h3 className="text-xl font-bold text-text-primary">{projectName}</h3>
          {/* <p className="text-sm text-text-secondary mt-1">
            {t('about.version')}: {version}
          </p> */}
        </div>

        {/* 内容加载中 */}
        {isLoading ? (
          <div className="flex items-center justify-center py-4">
            <Loader2 className="w-5 h-5 animate-spin text-accent" />
          </div>
        ) : (
          <>
            {/* 描述 */}
            {resolvedContent.description && (
              <div className="mb-6 text-center">{renderMarkdown(resolvedContent.description)}</div>
            )}

            {/* 信息列表 */}
            <div className="space-y-2">
              {/* 公告信息 */}
              {projectInterface?.welcome && (
                <button
                  type="button"
                  onClick={() => setShowWelcomeDialog(true)}
                  className="w-full px-4 py-3 rounded-lg bg-bg-tertiary hover:bg-bg-hover text-sm font-medium text-text-primary transition-colors flex items-center justify-center gap-2"
                >
                  <Sparkles className="w-5 h-5 text-accent" />
                  {t('welcome.viewAgain')}
                </button>
              )}

              {/* 联系方式 */}
              {resolvedContent.contact && (
                <div className="px-4 py-3 rounded-lg bg-bg-tertiary">
                  <div className="flex items-center gap-3 mb-2">
                    <Mail className="w-5 h-5 text-text-muted flex-shrink-0" />
                    <span className="text-sm font-medium text-text-primary">
                      {t('about.contact')}
                    </span>
                  </div>
                  <div className="ml-8">{renderMarkdown(resolvedContent.contact)}</div>
                </div>
              )}

              {/* 许可证 */}
              {resolvedContent.license && (
                <div className="px-4 py-3 rounded-lg bg-bg-tertiary">
                  <div className="flex items-center gap-3 mb-2">
                    <FileText className="w-5 h-5 text-text-muted flex-shrink-0" />
                    <span className="text-sm font-medium text-text-primary">
                      {t('about.license')}
                    </span>
                  </div>
                  <div className="ml-8">{renderMarkdown(resolvedContent.license)}</div>
                </div>
              )}
            </div>
          </>
        )}

        {/* 底部信息 */}
        <div className="text-center pt-4 mt-4 border-t border-border">
          <p className="text-xs text-text-muted">
            Powered by{' '}
            <a
              href="https://maafw.xyz"
              target="_blank"
              rel="noopener noreferrer"
              className="text-accent hover:underline"
            >
              MaaFramework
            </a>
            {' & '}
            <a
              href="https://github.com/MistEO/MXU"
              target="_blank"
              rel="noopener noreferrer"
              className="text-accent hover:underline"
            >
              MXU
            </a>
          </p>
        </div>
      </div>

      {showWelcomeDialog && projectInterface?.welcome && (
        <ManualWelcomeDialog onClose={closeWelcomeDialog} />
      )}
    </section>
  );
}
