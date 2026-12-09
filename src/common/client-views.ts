/**
 * What the client's own people may see of agency records (PO-01). Explicit
 * allowlists, not "everything minus a few fields": a column added later stays
 * internal until somebody decides otherwise.
 */

type CampaignLike = {
  id: string;
  companyId: string;
  name: string;
  status: string;
  startDate: Date | string | null;
  endDate: Date | string | null;
};

/** D-3: name, status and dates — never budget, notes, leads or staffing. */
export function clientCampaignView(campaign: CampaignLike) {
  return {
    id: campaign.id,
    companyId: campaign.companyId,
    name: campaign.name,
    status: campaign.status,
    startDate: campaign.startDate,
    endDate: campaign.endDate,
  };
}

/**
 * D-2: the metric groups a client may see — social and post performance.
 * Reach, impressions, engagement or follower figures go here when the
 * platform starts collecting them. Leads, conversion and money never do.
 */
const CLIENT_METRIC_KEYS = ['posts'];

export function clientMetrics(
  metrics: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  const safe: Record<string, unknown> = {};

  for (const key of CLIENT_METRIC_KEYS) {
    if (metrics && key in metrics) {
      safe[key] = metrics[key];
    }
  }

  return safe;
}

/**
 * Recommendations are generated text; the ones built from the lead pipeline
 * ("increase lead conversion") say something about it, so they stay internal.
 */
export function clientRecommendations(recommendations: string[]): string[] {
  return (recommendations ?? []).filter((text) => !/\blead/i.test(text));
}

/**
 * The stored summary is written for the agency and quotes the lead pipeline
 * (counts, wins, conversion rate). The client gets one written again from the
 * post figures alone.
 */
export function clientSummary(
  metrics: Record<string, unknown> | null | undefined,
): string {
  const posts = (metrics?.posts ?? {}) as {
    total?: number;
    published?: number;
    approved?: number;
  };

  return [
    `This period includes ${posts.total ?? 0} content posts.`,
    `${posts.published ?? 0} posts were published and ${posts.approved ?? 0} posts were approved.`,
  ].join(' ');
}

type ReportLike = {
  id: string;
  companyId: string;
  month: number;
  year: number;
  title: string;
  summary: string;
  metrics: Record<string, unknown>;
  recommendations: string[];
  status: string;
  createdAt: Date;
  updatedAt: Date;
};

/** D-2: a report without notes, lead figures or anything internal. */
export function clientReportView(report: ReportLike) {
  return {
    id: report.id,
    companyId: report.companyId,
    month: report.month,
    year: report.year,
    title: report.title,
    summary: clientSummary(report.metrics),
    metrics: clientMetrics(report.metrics),
    recommendations: clientRecommendations(report.recommendations),
    status: report.status,
    createdAt: report.createdAt,
    updatedAt: report.updatedAt,
  };
}

type BrandLike = {
  id: string;
  companyId: string;
  brandName: string;
  description: string | null;
  colors: unknown;
  updatedAt: Date;
};

/**
 * D-5: approved brand information only. Logo, typography, links and
 * guidelines are added here once the profile has fields for them (B-1).
 */
export function clientBrandView(profile: BrandLike) {
  return {
    id: profile.id,
    companyId: profile.companyId,
    brandName: profile.brandName,
    description: profile.description,
    colors: profile.colors,
    updatedAt: profile.updatedAt,
  };
}
