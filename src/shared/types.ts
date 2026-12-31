import type { NewPackageEta } from './newPackageEta.js';
import type { Publication } from './publication';
export type PrStage = 'validating' | 'moderator' | 'publishing' | 'blocked';
export type PrLane = 'update' | 'newpkg' | 'removal' | 'other';
export type PackageCategory = 'dev' | 'productivity' | 'utility' | 'media' | 'other';
export type EtaConfidence = 'high' | 'medium' | 'low';

export interface InflightPrItem {
  stale?: boolean;
  publication?: Publication;
  checkedAt?: string;
  rankSource?: 'exact' | 'estimated' | 'unknown';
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
  packageName?: string | null;
  packageNameZh?: string | null;
  publisher?: string | null;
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
  publication?: Publication;
  publishedVersion?: string | null;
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

export interface UpdatesResponse {
  status: OverviewResponse['status'];
  syncedAt: string;
  catalogUpdatedAt: string;
  items: (Pick<RecentMergedPrItem, 'prNumber' | 'packageId' | 'lane' | 'mergedAt' | 'targetVersion' | 'publishedVersion'> & {
    publication: Publication;
    category: PackageCategory | null;
  })[];
  reviewing: Pick<InflightPrItem, 'prNumber' | 'packageId' | 'targetVersion'>[];
}

export interface PackageDetailResponse {
  catalogUpdatedAt?: string;
  linkedPr?: InflightPrItem;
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
  status: 'fresh' | 'partial' | 'stale';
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
    pendingCdn: number;
    blocked: number;
  };
  velocity: {
    merged24h: number;
    opened24h: number | null;
    netDelta24h: number | null;
    closedUnmerged24h: number | null;
    updateHourlyRate: number;
    newPkgDailyRate: number;
    mergedNewPkg7d: number;
    mergedNewPkg30d: number;
    newPkg7dDailyRate: number;
    newPkg30dDailyRate: number;
    newPkgSamples: number;
    updateSamples: number;
    newPkgEtaMinDays: number | null;
    newPkgEtaMaxDays: number | null;
    netDelta7d: number | null;
    p50UpdateMinutes: number | null;
    p90UpdateMinutes: number | null;
    p50NewPkgMinutes: number | null;
    p90NewPkgMinutes: number | null;
    weatherStatus: 'clear' | 'busy' | 'congested';
  };
  dailySeries: DailyThroughputPoint[];
  justPublished: RecentMergedPrItem[];
  newlyAdded: RecentMergedPrItem[];
  queueItems: InflightPrItem[];
}

export interface UnifiedSearchResponse {
  correction?: string;
  query: string;
  intent: 'pr_number' | 'author' | 'package';
  packages: PackageSummary[];
  prs: InflightPrItem[];
}

export interface PrEstimatorResponse {
  newPackageEta?: NewPackageEta;
  etaPending?: boolean;
  pr: InflightPrItem;
  package: PackageSummary | null;
  aheadInLane: number;
  passedInLane: number;
  velocityPerHour: number | null;
  newPkg7dDailyRate: number | null;
  newPkg30dDailyRate: number | null;
  mergedNewPkg7d: number | null;
  mergedNewPkg30d: number | null;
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
  partial?: boolean;
  upstreamTotal?: number;
  items: InflightPrItem[];
  total: number;
  page: number;
  perPage: number;
  totalPages: number;
}
