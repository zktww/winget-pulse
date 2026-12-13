import type {
  EtaConfidence,
  InflightPrItem,
  PackageCategory,
  PrLane,
  PrStage
} from '../shared/types';

export interface ParsedPrTarget {
  packageId: string;
  targetVersion: string | null;
  inferredLane: PrLane;
}

const TITLE_PATTERNS: Array<{ regex: RegExp; lane?: PrLane }> = [
  { regex: /^New package:\s*([^\s]+)\s+version\s+(.+)$/i, lane: 'newpkg' },
  { regex: /^New version:\s*([^\s]+)\s+version\s+(.+)$/i, lane: 'update' },
  { regex: /^Update version:\s*([^\s]+)\s+version\s+(.+)$/i, lane: 'update' },
  { regex: /^Update:\s*([^\s]+)\s+(?:version|to)\s+(.+)$/i, lane: 'update' },
  { regex: /^Add\s+([^\s]+)\s+version\s+(.+)$/i, lane: 'newpkg' },
  { regex: /^Remove(?:\s+version)?:\s*([^\s]+)(?:\s+version\s+(.+))?$/i, lane: 'removal' },
  { regex: /^Automatic deletion of\s+([^\s]+)\s+(.+)$/i, lane: 'removal' },
  { regex: /^([A-Za-z0-9_-]+(?:\.[A-Za-z0-9_+-]+)+)\s+version\s+([^\s]+)$/i },
  { regex: /^\[?([A-Za-z0-9_-]+(?:\.[A-Za-z0-9_+-]+)+)\]?\s*[:\-–]\s*v?([0-9][^\s]*)$/i }
];

export function isValidWinGetPackageId(raw: string | undefined | null): boolean {
  if (!raw) return false;
  const s = raw.trim();
  if (s.length < 3 || s.length > 128 || !s.includes('.')) return false;
  if (s.toLowerCase() === 'unknown.prtitle') return false;
  if (/[\s/\\:()<>|"?*]/.test(s)) return false;
  if (/\.(?:installer|version|locale\.[A-Za-z0-9-]+)\.ya?ml$/i.test(s)) return false;
  // Reject pure semver / numeric version tokens such as "2.9.0.9", "v1.2.3", or "1.0.0-beta.1"
  if (/^v?\d+(?:\.\d+)+(?:[-+_][A-Za-z0-9._-]+)?$/i.test(s)) return false;
  const segs = s.split('.');
  if (segs.length < 2 || segs.some((seg) => !seg)) return false;
  if ((s.match(/[A-Za-z]/g)?.length ?? 0) < 2) return false;
  if (/^\d+$/.test(segs[0]) && /^\d+$/.test(segs[1])) return false;
  return true;
}

function cleanParsedTitleVersion(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Strip trailing PR-title remarks that repeat the version or annotate upstream Git tags,
  // e.g. "2.56.1.2 (2.56.1.windows.2)" -> "2.56.1.2", while preserving real versions like "2.13.2 (07-06-2024)"
  const parenMatch = trimmed.match(/^([^\s()]+)\s+\(([^)]+)\)$/);
  if (parenMatch) {
    const [, baseVer, note] = parenMatch;
    const majorMinor = baseVer.split('.').slice(0, 2).join('.');
    const cleanNote = note.trim().replace(/^v/i, '');
    if (
      (majorMinor.includes('.') && cleanNote.startsWith(`${majorMinor}.`)) ||
      /\b(?:windows|tag|commit|sha|release)\b/i.test(note)
    ) {
      return baseVer;
    }
  }
  return trimmed;
}

export function parsePrTitleAndPaths(title: string, filePaths?: string[]): ParsedPrTarget {
  const trimmed = title.trim();

  for (const { regex, lane } of TITLE_PATTERNS) {
    const match = trimmed.match(regex);
    if (match && isValidWinGetPackageId(match[1])) {
      return {
        packageId: match[1].trim(),
        targetVersion: cleanParsedTitleVersion(match[2]),
        inferredLane: lane ?? 'update'
      };
    }
  }

  if (filePaths && filePaths.length > 0) {
    for (const filePath of filePaths) {
      if (!filePath.startsWith('manifests/') || !/\.ya?ml$/i.test(filePath)) continue;
      const parts = filePath.split('/');
      if (parts.length >= 5) {
        const fileName = parts[parts.length - 1];
        const versionSegment = parts[parts.length - 2];
        const pkgFromFile = fileName
          .replace(/\.(?:installer|version|locale\.[A-Za-z0-9-]+)\.ya?ml$/i, '')
          .replace(/\.ya?ml$/i, '');
        if (isValidWinGetPackageId(pkgFromFile)) {
          return {
            packageId: pkgFromFile,
            targetVersion: versionSegment || null,
            inferredLane: 'update'
          };
        }
        const dirPkg = parts.slice(2, parts.length - 2).join('.');
        if (isValidWinGetPackageId(dirPkg)) {
          return {
            packageId: dirPkg,
            targetVersion: versionSegment || null,
            inferredLane: 'update'
          };
        }
      }
    }
  }

  let matchedPkgId: string | null = null;
  for (const m of trimmed.matchAll(/\b([A-Za-z0-9][A-Za-z0-9_-]*\.[A-Za-z0-9._+-]+)\b/g)) {
    if (isValidWinGetPackageId(m[1])) {
      matchedPkgId = m[1];
      break;
    }
  }
  const verMatch = trimmed.match(/\bv?(\d+\.\d+(?:\.[A-Za-z0-9._-]+)?)\b/);
  const inferredLane: PrLane = /^(?:remove|delete|revert|automatic deletion)\b/i.test(trimmed)
    ? 'removal'
    : /^add\b|new\s+package/i.test(trimmed)
      ? 'newpkg'
      : 'update';

  return {
    packageId: matchedPkgId ?? 'Unknown.PRTitle',
    targetVersion: verMatch ? verMatch[1] : null,
    inferredLane
  };
}

export function classifyPrLabels(
  labels: string[],
  title: string,
  inferredLane: PrLane,
  isMerged: boolean
): { stage: PrStage; lane: PrLane; blockingReason: string | null } {
  const set = new Set(labels);

  let lane: PrLane = inferredLane;
  if (set.has('New-Package') || (!set.has('New-Manifest') && /^new\s+package:/i.test(title))) {
    lane = 'newpkg';
  } else if (
    set.has('Remove-Package') ||
    set.has('Highest-Version-Removal') ||
    /^(?:remove|delete|revert|automatic deletion)/i.test(title)
  ) {
    lane = 'removal';
  } else if (set.has('New-Manifest')) {
    lane = 'update';
  }

  if (isMerged) {
    return { stage: 'publishing', lane, blockingReason: null };
  }

  let blockingReason: string | null = null;
  const hasUnwaived = (lbl: string): boolean => set.has(lbl) && !set.has(`Waived-${lbl}`);

  if (set.has('Draft')) {
    blockingReason = '当前处于草稿状态 (Draft PR)，转为 Ready for review 后才会进入审核队列';
  } else if (hasUnwaived('Error-Hash-Mismatch') || hasUnwaived('Installer-Hash-Mismatch')) {
    blockingReason = '安装包 SHA256 哈希与上游下载文件不一致 (Error-Hash-Mismatch)';
  } else if (hasUnwaived('Validation-404-Error') || hasUnwaived('Error-Installer-Availability')) {
    blockingReason = '安装包下载链接不可用或返回 404 (Validation-404-Error)';
  } else if (
    hasUnwaived('Validation-Defender-Error') ||
    hasUnwaived('Validation-SmartScreen-Error') ||
    hasUnwaived('Validation-Virus-Scan-Error') ||
    hasUnwaived('PUA-Detection')
  ) {
    blockingReason = '触发 Defender / SmartScreen 安全信誉告警，需人工豁免或申诉';
  } else if (
    hasUnwaived('Binary-Validation-Error') ||
    hasUnwaived('Validation-Executable-Error') ||
    hasUnwaived('Validation-Unattended-Failed') ||
    hasUnwaived('Validation-Installation-Error') ||
    hasUnwaived('Installation-Validation-Error')
  ) {
    blockingReason = '沙箱静默安装测试失败 (Binary / Unattended Validation Error)';
  } else if (
    hasUnwaived('Manifest-Validation-Error') ||
    hasUnwaived('Manifest-Version-Deprecated') ||
    hasUnwaived('Manifest-Installer-Validation-Error') ||
    hasUnwaived('Package-Metadata-Invalid')
  ) {
    blockingReason = 'YAML 清单格式校验失败或使用了已废弃的 Schema 版本';
  } else if (hasUnwaived('Validation-Merge-Conflict')) {
    blockingReason = '存在分支合并冲突，需同步上游 master 分支 (Validation-Merge-Conflict)';
  } else if (hasUnwaived('Validation-Domain')) {
    blockingReason = '下载源域名变更，待核验官方域名归属 (Validation-Domain)';
  } else if (set.has('Needs-CLA')) {
    blockingReason = '提交者尚未签署微软贡献者许可协议 (Needs-CLA)';
  } else if (set.has('Possible-Duplicate')) {
    blockingReason = '疑似与现有在途 PR 或已收录软件包重复 (Possible-Duplicate)';
  } else if (set.has('Changes-Requested')) {
    blockingReason = '审核员已提出修改意见，等待作者更新提交 (Changes-Requested)';
  } else if (set.has('Blocking-Issue') || set.has('Needs-Author-Feedback')) {
    blockingReason = '存在阻塞项，等待作者补充反馈或修改提交 (Needs-Author-Feedback)';
  } else {
    const internalErr = labels.find(
      (l) => /^Internal-Error(?:-|$)/i.test(l) && !set.has(`Waived-${l}`)
    );
    if (internalErr) {
      blockingReason = `微软沙箱扫描或流水线内部校验异常 (${internalErr})`;
    } else if (
      set.has('Needs-Attention') ||
      set.has('Author-Not-Authorized') ||
      set.has('Blocked-InstallerType') ||
      set.has('License-Blocks-Install')
    ) {
      const attnLbl =
        labels.find((l) =>
          ['Author-Not-Authorized', 'Blocked-InstallerType', 'License-Blocks-Install', 'Needs-Attention'].includes(l)
        ) ?? 'Needs-Attention';
      blockingReason = `自动化校验标记需人工或作者关注处理 (${attnLbl})`;
    } else {
      const genericErr = labels.find(
        (l) =>
          !/^Waived-/i.test(l) &&
          !set.has(`Waived-${l}`) &&
          /(?:^|-)Error(?:-|$)|Failed$|Timeout$|Mismatch$|Invalid$|Conflict$|Expired$/i.test(l)
      );
      if (genericErr) {
        blockingReason = `自动化流水线检测异常 (${genericErr})`;
      }
    }
  }

  if (blockingReason) {
    return { stage: 'blocked', lane, blockingReason };
  }

  if (set.has('Moderator-Approved')) {
    return { stage: 'publishing', lane, blockingReason: null };
  }

  if (set.has('Validation-Completed') || set.has('Manual-Validation-Completed')) {
    return { stage: 'moderator', lane, blockingReason: null };
  }

  return { stage: 'validating', lane, blockingReason: null };
}

export function inferPackageCategory(id: string, name: string, tags: string[]): PackageCategory {
  const haystack = `${id} ${name} ${tags.join(' ')}`.toLowerCase();

  if (
    /\b(git|sdk|cli|ide|code|compiler|python|node|nodejs|rust|golang|java|dotnet|docker|kubernetes|k8s|terminal|shell|vim|neovim|vscode|cursor|jetbrains|adb|postman|database|sql|postgres|redis|api|devtools|developer|programming)\b/.test(
      haystack
    )
  ) {
    return 'dev';
  }

  if (
    /\b(note|notes|markdown|office|pdf|document|obsidian|notion|logseq|todo|calendar|mail|email|chat|slack|discord|teams|zoom|writing|ebook|calibre|productivity|anki|mindmap)\b/.test(
      haystack
    )
  ) {
    return 'productivity';
  }

  if (
    /\b(video|audio|music|media|player|vlc|obs|ffmpeg|spotify|photo|image|blender|gimp|krita|inkscape|davinci|design|font|streaming|recorder|camera)\b/.test(
      haystack
    )
  ) {
    return 'media';
  }

  if (
    /\b(zip|7zip|archive|browser|chrome|firefox|edge|brave|zen|vpn|proxy|network|ssh|ftp|system|powertoys|driver|clean|monitor|cpu|gpu|disk|backup|password|bitwarden|keepass|security|antivirus|utility|utilities|launcher|clipboard|screenshot)\b/.test(
      haystack
    )
  ) {
    return 'utility';
  }

  return 'other';
}

export function computePercentile(values: number[], percentile: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((percentile / 100) * sorted.length)));
  if (percentile === 50 && sorted.length % 2 === 0) return Math.round((sorted[idx - 1] + sorted[idx]) / 2);
  return Math.round(sorted[idx]);
}

export function assignFifoRanksAndEtas(
  items: InflightPrItem[],
  updateHourlyRate: number,
  newPkgHourlyRate: number
): InflightPrItem[] {
  const safeUpdateRate = Math.max(1.5, updateHourlyRate);
  const safeNewPkgRate = Math.max(0.25, newPkgHourlyRate);

  const moderatorUpdates = items
    .filter((i) => i.stage === 'moderator' && i.lane !== 'newpkg')
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));

  const moderatorNewPkgs = items
    .filter((i) => i.stage === 'moderator' && i.lane === 'newpkg')
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));

  const validatingTotal = items.filter((i) => i.stage === 'validating').length;
  const publishingTotal = items.filter((i) => i.stage === 'publishing').length;
  const blockedTotal = items.filter((i) => i.stage === 'blocked').length;

  const rankMap = new Map<number, { rank: number | null; total: number; eta: number | null }>();

  moderatorUpdates.forEach((item, idx) => {
    const rank = idx + 1;
    const etaMins = Math.max(8, Math.round((rank / safeUpdateRate) * 60));
    rankMap.set(item.prNumber, {
      rank,
      total: moderatorUpdates.length,
      eta: etaMins
    });
  });

  moderatorNewPkgs.forEach((item, idx) => {
    const rank = idx + 1;
    const etaMins = Math.max(30, Math.round((rank / safeNewPkgRate) * 60));
    rankMap.set(item.prNumber, {
      rank,
      total: moderatorNewPkgs.length,
      eta: etaMins
    });
  });

  return items.map((item) => {
    const modInfo = rankMap.get(item.prNumber);
    if (modInfo) {
      return {
        ...item,
        queueRank: modInfo.rank,
        laneTotal: modInfo.total,
        estimatedWaitMinutes: modInfo.eta
      };
    }
    if (item.stage === 'validating') {
      const elapsedMins = Math.max(0, Math.round((Date.now() - Date.parse(item.createdAt)) / 60000));
      return {
        ...item,
        queueRank: null,
        laneTotal: validatingTotal,
        estimatedWaitMinutes: Math.max(3, 12 - Math.min(9, elapsedMins))
      };
    }
    if (item.stage === 'publishing') {
      return {
        ...item,
        queueRank: null,
        laneTotal: publishingTotal,
        estimatedWaitMinutes: 15
      };
    }
    return {
      ...item,
      queueRank: null,
      laneTotal: blockedTotal,
      estimatedWaitMinutes: null
    };
  });
}

export function computeEtaRange(opts: {
  stage: PrStage;
  lane: PrLane;
  rank: number | null;
  updateHourlyRate: number;
  newPkg7dDailyRate?: number;
  newPkg30dDailyRate?: number;
  isMergedSynced?: boolean;
}): {
  estimatedWaitMinutes: number | null;
  etaMinMinutes: number | null;
  etaMaxMinutes: number | null;
  etaConfidence: EtaConfidence;
} {
  if (opts.isMergedSynced) {
    return {
      estimatedWaitMinutes: 0,
      etaMinMinutes: 0,
      etaMaxMinutes: 0,
      etaConfidence: 'high'
    };
  }

  if (opts.stage === 'blocked') {
    return {
      estimatedWaitMinutes: null,
      etaMinMinutes: null,
      etaMaxMinutes: null,
      etaConfidence: 'low'
    };
  }

  if (opts.stage === 'publishing') {
    return {
      estimatedWaitMinutes: 15,
      etaMinMinutes: 8,
      etaMaxMinutes: 30,
      etaConfidence: 'high'
    };
  }

  if (opts.stage === 'validating') {
    return {
      estimatedWaitMinutes: 10,
      etaMinMinutes: 5,
      etaMaxMinutes: 20,
      etaConfidence: 'high'
    };
  }

  const r = Math.max(1, opts.rank ?? 1);
  if (opts.lane !== 'newpkg') {
    const baseHourly = Math.max(1.5, opts.updateHourlyRate);
    const fastHourly = Math.max(2.5, baseHourly * 1.3);
    const slowHourly = Math.max(1.2, baseHourly * 0.72);
    const minMins = Math.max(5, Math.round((r / fastHourly) * 60));
    const maxMins = Math.max(minMins + 8, Math.round((r / slowHourly) * 60));
    return {
      estimatedWaitMinutes: Math.round((minMins + maxMins) / 2),
      etaMinMinutes: minMins,
      etaMaxMinutes: maxMins,
      etaConfidence: 'high'
    };
  }

  const rate7d = Math.max(4, opts.newPkg7dDailyRate ?? 11);
  const rate30d = Math.max(8, opts.newPkg30dDailyRate ?? 23);
  const fasterMerge = Math.max(rate7d, rate30d);
  const slowerMerge = Math.min(rate7d, rate30d);

  // Effective green-lane outflow combines merges + moderator review triage (Needs-Author-Feedback / duplicate closures)
  const optimisticOutflowPerDay = Math.max(280, Math.round(fasterMerge * 15));
  const conservativeOutflowPerDay = Math.min(
    Math.round(optimisticOutflowPerDay * 0.65),
    Math.max(125, Math.round(slowerMerge * 11.5))
  );

  const minMins = Math.max(360, Math.round((r / optimisticOutflowPerDay) * 1440));
  const maxMins = Math.max(minMins + 720, Math.round((r / conservativeOutflowPerDay) * 1440));

  return {
    estimatedWaitMinutes: Math.round((minMins + maxMins) / 2),
    etaMinMinutes: minMins,
    etaMaxMinutes: maxMins,
    etaConfidence: 'medium'
  };
}

export function buildManifestBaseUrl(repo: string, packageId: string, version: string): string {
  const firstLetter = packageId.charAt(0).toLowerCase();
  const segments = packageId.split('.').map((s) => encodeURIComponent(s)).join('/');
  return `https://raw.githubusercontent.com/${repo}/master/manifests/${firstLetter}/${segments}/${encodeURIComponent(version)}`;
}
