/**
 * 只读上游版本公告服务（个人模式专用）
 *
 * 严格约束：
 * - 仅获取上游 GitHub Release 文本元数据（tag_name / published_at / body），绝不下载安装包或替换任何程序/Agent/资源；
 * - 优先展示本地缓存，联网失败或超时绝不阻塞启动，绝不唤起浏览器；
 * - 区分「本机实际业务版本」与「上游最新公告版本」。
 */

import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import { isTauri } from '@/utils/paths';
import * as semver from 'semver';

export interface UpstreamAnnouncement {
  versionName: string;
  publishedAt: string;
  body: string;
  fetchedAt: number;
  source: 'github' | 'cache';
}

const ANNOUNCEMENT_CACHE_KEY = 'mxu-upstream-announcement-cache-v1';
const DEFAULT_GITHUB_REPO = 'xlxyvergil/MaaFgo';

function parseRepoFromGithubUrl(githubUrl?: string): { owner: string; repo: string } {
  if (githubUrl) {
    const match = githubUrl.match(/github\.com\/([^/]+)\/([^/.]+)/);
    if (match) {
      return { owner: match[1], repo: match[2] };
    }
  }
  const [owner, repo] = DEFAULT_GITHUB_REPO.split('/');
  return { owner, repo };
}

export function isUpstreamNewerThanLocal(
  upstreamVersion: string | undefined,
  localVersion: string | undefined,
): boolean {
  if (!upstreamVersion || !localVersion) return false;
  const cleanUp = semver.coerce(upstreamVersion);
  const cleanLocal = semver.coerce(localVersion);
  if (cleanUp && cleanLocal) {
    return semver.gt(cleanUp, cleanLocal);
  }
  return upstreamVersion.trim() !== localVersion.trim();
}

export function formatAnnouncementDate(isoOrDate: string | undefined): string {
  if (!isoOrDate) return '';
  const d = new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return isoOrDate.slice(0, 10);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function loadCachedUpstreamAnnouncement(): UpstreamAnnouncement | null {
  try {
    const raw = localStorage.getItem(ANNOUNCEMENT_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<UpstreamAnnouncement>;
    if (
      typeof parsed?.versionName === 'string' &&
      parsed.versionName.trim().length > 0 &&
      typeof parsed.body === 'string'
    ) {
      return {
        versionName: parsed.versionName,
        publishedAt: typeof parsed.publishedAt === 'string' ? parsed.publishedAt : '',
        body: parsed.body,
        fetchedAt: typeof parsed.fetchedAt === 'number' ? parsed.fetchedAt : 0,
        source: 'cache',
      };
    }
  } catch {
    // ignore corrupt cache
  }
  return null;
}

export function saveCachedUpstreamAnnouncement(announcement: UpstreamAnnouncement): void {
  try {
    localStorage.setItem(
      ANNOUNCEMENT_CACHE_KEY,
      JSON.stringify({
        versionName: announcement.versionName,
        publishedAt: announcement.publishedAt,
        body: announcement.body,
        fetchedAt: announcement.fetchedAt,
      }),
    );
  } catch {
    // ignore storage quota errors
  }
}

/**
 * 仅拉取上游最新 Release 文本公告（绝不下载附件、不安装、不唤起浏览器）。
 */
export async function fetchUpstreamAnnouncementText(options?: {
  githubUrl?: string;
  timeoutMs?: number;
}): Promise<{ announcement: UpstreamAnnouncement | null; error?: string }> {
  const { owner, repo } = parseRepoFromGithubUrl(options?.githubUrl);
  const apiUrl = `https://api.github.com/repos/${owner}/${repo}/releases/latest`;
  const timeoutMs = options?.timeoutMs ?? 8000;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const doFetch = isTauri() ? tauriFetch : fetch;
    const resp = await doFetch(apiUrl, {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'MaaFgo-Personal-AnnouncementOnly',
      },
      signal: controller.signal,
    });
    if (!resp.ok) {
      return {
        announcement: loadCachedUpstreamAnnouncement(),
        error: `上游公告请求失败（HTTP ${resp.status}）`,
      };
    }
    const data = (await resp.json()) as {
      tag_name?: unknown;
      published_at?: unknown;
      body?: unknown;
    };
    const versionName = typeof data?.tag_name === 'string' ? data.tag_name.trim() : '';
    const body = typeof data?.body === 'string' ? data.body : '';
    const publishedAt = typeof data?.published_at === 'string' ? data.published_at : '';
    if (!versionName) {
      return {
        announcement: loadCachedUpstreamAnnouncement(),
        error: '上游公告格式异常（缺少版本号）',
      };
    }
    const announcement: UpstreamAnnouncement = {
      versionName,
      publishedAt,
      body,
      fetchedAt: Date.now(),
      source: 'github',
    };
    saveCachedUpstreamAnnouncement(announcement);
    return { announcement };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      announcement: loadCachedUpstreamAnnouncement(),
      error: msg.includes('abort') ? '拉取上游公告超时，已保留本地缓存' : `拉取上游公告失败：${msg}`,
    };
  } finally {
    clearTimeout(timer);
  }
}
