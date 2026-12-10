export type PrStage = 'validating' | 'moderator' | 'publishing' | 'blocked';
export type PrLane = 'update' | 'newpkg' | 'removal' | 'other';
export type PackageCategory = 'dev' | 'productivity' | 'utility' | 'media' | 'other';
export type EtaConfidence = 'high' | 'medium' | 'low';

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
  etaMinMinutes?: number | null;
  etaMaxMinutes?: number | null;
  etaConfidence?: EtaConfidence;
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

export interface ManifestInstallerItem {
  architecture: string;
  installerType: string | null;
  scope: string | null;
  installerLocale: string | null;
  installerUrl: string;
  installerSha256: string | null;
}

export interface ManifestPackageDependency {
  packageId: string;
  minimumVersion?: string | null;
}

export interface ManifestMetadata {
  shortDescription: string | null;
  shortDescriptionZh?: string | null;
  description: string | null;
  descriptionZh?: string | null;
  homepage: string | null;
  license: string | null;
  licenseUrl: string | null;
  releaseNotesUrl: string | null;
  releaseNotes?: string | null;
  releaseNotesZh?: string | null;
  releaseDate?: string | null;
  publisherUrl: string | null;
  installerType: string | null;
  architectures: string[];
  sampleSha256: string | null;
  sampleInstallerUrl: string | null;
  manifestPath: string | null;
  installers?: ManifestInstallerItem[];
  elevationRequirement?: string | null;
  scopes?: string[];
  upgradeBehavior?: string | null;
  minimumOsVersion?: string | null;
  commands?: string[];
  packageDependencies?: ManifestPackageDependency[];
}

export interface PackageVersionsResponse {
  packageId: string;
  latestVersion: string | null;
  versions: string[];
}

export interface BadgeStyleOptions {
  style?: 'flat' | 'flat-square';
  label?: string;
  color?: string;
}

export interface RecentMergedPrItem {
  prNumber: number;
  title: string;
  packageId: string;
  packageName?: string | null;
  publisher?: string;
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
  relatedPackages: PackageSummary[];
}

export interface DailyThroughputPoint {
  date: string;
  label: string;
  openedCount: number;
  mergedCount: number;
  closedUnmergedCount: number;
  netBacklogDelta: number;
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
    mergedNewPkg7d: number;
    mergedNewPkg30d: number;
    newPkg7dDailyRate: number;
    newPkg30dDailyRate: number;
    newPkgEtaMinDays: number;
    newPkgEtaMaxDays: number;
    netDelta7d: number;
    p50UpdateMinutes: number;
    p90UpdateMinutes: number;
    p50NewPkgMinutes: number;
    p90NewPkgMinutes: number;
    weatherStatus: 'clear' | 'busy' | 'congested';
  };
  dailySeries: DailyThroughputPoint[];
  justPublished: RecentMergedPrItem[];
  newlyAdded: RecentMergedPrItem[];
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
  passedInLane: number;
  velocityPerHour: number;
  newPkg7dDailyRate: number;
  newPkg30dDailyRate: number;
  mergedNewPkg7d: number;
  mergedNewPkg30d: number;
  fixCommand: string | null;
  localTestCommand: string;
}

export interface AuthorProfileResponse {
  author: string;
  openPrs: InflightPrItem[];
  recentMergedPrs: RecentMergedPrItem[];
  totalOpenCount: number;
  totalMergedCount: number;
}

export interface PaginatedQueueResponse {
  items: InflightPrItem[];
  total: number;
  page: number;
  perPage: number;
  totalPages: number;
}
