import type { InflightPrItem, PackageSummary } from '../../shared/types';
import { publicationLabel } from '../../shared/publication';
import { releaseState } from '../../shared/release';
import type { Locale } from '../i18n';
import type { RouteState } from '../lib/router';

export function packageRoute(pkg: PackageSummary): RouteState {
  const pr = pkg.inflight;
  return {
    name: 'package', id: pkg.id, pr: pr?.prNumber,
    target: pr?.lane === 'removal' ? undefined : pr?.targetVersion ?? undefined
  };
}

function branchLabel(id: string, zh: boolean) {
  const branch = id.match(/^(?:Python\.Python\.(3\.\d+)|OpenJS\.NodeJS\.(\d+))$/);
  if (branch) return `${branch[1] || branch[2]}.x ${zh ? '分支' : 'branch'}`;
  if (id === 'OpenJS.NodeJS.LTS') return zh ? '长期支持版' : 'Long-term support';
  if (id === 'OpenJS.NodeJS') return zh ? '不限定主版本' : 'Any major version';
  if (/^(?:Microsoft\.OpenJDK|Oracle\.JDK|BellSoft\.LibericaJDK)\.\d+$|\.\d+\.JDK$/.test(id)) {
    return zh ? 'JDK · 开发工具包' : 'JDK · Development kit';
  }
  if (/\.\d+\.JRE$/.test(id)) return zh ? 'JRE · 运行环境' : 'JRE · Runtime';
  if (id === 'Tencent.WeChat.Universal') return zh ? '微信 · Universal' : 'Universal';
  if (id === 'Tencent.WeChat') return zh ? '微信 · WeChat' : 'WeChat';
  if (id === 'Tencent.WeType') return zh ? '微信输入法' : 'Input method';
  const firefox = id.match(/^Mozilla\.Firefox(?:\.(ESR|DeveloperEdition))?(?:\.([a-z]{2,3}(?:-[A-Z]{2})?))?$/);
  if (firefox) {
    const language = firefox[2] || 'en-US';
    const channel = firefox[1] === 'ESR' ? 'ESR' : firefox[1] ? (zh ? '开发版' : 'Developer') : '';
    return [channel, zh && language === 'zh-CN' ? '简体中文' : language].filter(Boolean).join(' · ');
  }
}

function prLabel(pr: InflightPrItem, version: string | null, locale: Locale) {
  const zh = locale === 'zh';
  if (pr.stale) return zh ? '上次记录' : 'Last known';
  const state = releaseState(pr, version);
  if (state) return publicationLabel(state, locale);
  if (pr.lane === 'removal') return zh ? '移除申请' : 'Removal PR';
  if (pr.stage === 'blocked') return zh ? '需修复' : 'Needs fix';
  if (pr.stage === 'publishing') return zh ? '已批准' : 'Approved';
  if (pr.stage === 'validating') return zh ? '验证中' : 'Validating';
  return zh ? '审核中' : 'In review';
}

export function ResultVersions({ pkg, locale }: { pkg: PackageSummary; locale: Locale }) {
  const zh = locale === 'zh';
  const branch = branchLabel(pkg.id, zh);
  const pr = pkg.inflight;
  return (
    <span className="flex flex-wrap items-center gap-1.5 text-[11px] leading-snug [overflow-wrap:anywhere]">
      {pkg.latestVersion ? (
        <span className="rounded-md px-1.5 py-0.5 tint-ok">
          {zh ? '目录' : 'Catalog'} {pkg.latestVersion}
        </span>
      ) : <span className="tint-muted rounded-md px-1.5 py-0.5">{zh ? '尚未收录' : 'Not listed'}</span>}
      {branch && <span style={{ color: 'var(--muted)' }}>{branch}</span>}
      {pr && (
        <span className="rounded-md px-1.5 py-0.5 tint-warn">
          {prLabel(pr, pkg.latestVersion, locale)} {pr.targetVersion || `#${pr.prNumber}`}
        </span>
      )}
    </span>
  );
}
