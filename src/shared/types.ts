export type PrStage = 'validating' | 'moderator' | 'publishing' | 'blocked';
export type PrLane = 'update' | 'newpkg' | 'removal' | 'other';
export type PackageCategory = 'dev' | 'productivity' | 'utility' | 'media' | 'other';

export interface InflightPrItem {
  prNumber: number;
  title: string;
  packageId: string;
  packageName: string | null;
  publishedVersion: string | null;
  targetVersion: string | null;
  author: string;
  stage: PrStage;
  lane: PrLane;
  queueRank: number | null;
  laneTotal: number;
  estimatedWaitMinutes: number | null;
  labels: string[];
  blockingReason: string | null;
  createdAt: string;
  updatedAt: string;
  mergedAt: string | null;
  htmlUrl: string;
}

export interface PackageSummary {
  id: string;
  name: string;
  publisher: string;
  moniker: string | null;
  latestVersion: string | null;
  tags: string[];
  commands: string[];
  category: PackageCategory;
  inflight: InflightPrItem | null;
}

export interface ManifestMetadata {
  shortDescription: string | null;
  description: string | null;
  homepage: string | null;
  license: string | null;
  licenseUrl: string | null;
  releaseNotesUrl: string | null;
  publisherUrl: string | null;
  installerType: string | null;
  architectures: string[];
  sampleSha256: string | null;
  sampleInstallerUrl: string | null;
  manifestPath: string | null;
}

export interface RecentMergedPrItem {
  prNumber: number;
  title: string;
  packageId: string;
  targetVersion: string | null;
  author: string;
  lane: PrLane;
  mergedAt: string;
  waitMinutes: number;
  htmlUrl: string;
}

export interface PackageDetailResponse {
  package: PackageSummary;
  manifest: ManifestMetadata | null;
  inflightPrs: InflightPrItem[];
  recentMergedPrs: RecentMergedPrItem[];
}

export interface DailyThroughputPoint {
  date: string;
  label: string;
  openedCount: number;
  mergedCount: number;
  mergedUpdateCount: number;
  mergedNewPkgCount: number;
}

export interface OverviewResponse {
  syncedAt: string;
  cdnMeta: {
    sourceVersion: string;
    lastModified: string;
    etag: string;
    totalPackages: number;
  };
  funnel: {
    totalOpen: number;
    validating: number;
    moderator: number;
    moderatorUpdate: number;
    moderatorNewPkg: number;
    publishing: number;
    blocked: number;
  };
  velocity: {
    merged24h: number;
    opened24h: number;
    netDelta24h: number;
    closedUnmerged24h: number;
    updateHourlyRate: number;
    newPkgDailyRate: number;
    p50UpdateMinutes: number;
    p90UpdateMinutes: number;
    p50NewPkgMinutes: number;
    p90NewPkgMinutes: number;
    weatherStatus: 'clear' | 'busy' | 'congested';
  };
  dailySeries: DailyThroughputPoint[];
  queueItems: InflightPrItem[];
}

export interface UnifiedSearchResponse {
  query: string;
  intent: 'pr_number' | 'author' | 'package';
  packages: PackageSummary[];
  prs: InflightPrItem[];
}

export interface PrEstimatorResponse {
  pr: InflightPrItem;
  package: PackageSummary | null;
  aheadInLane: number;
  velocityPerHour: number;
  fixCommand: string | null;
  localTestCommand: string;
}
