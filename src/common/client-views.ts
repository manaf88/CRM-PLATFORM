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

/** Campaign summary: name, status and dates — never budget or notes. */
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

/** Metrics without the lead pipeline, which clients may not see. */
export function clientMetrics(
  metrics: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  if (!metrics) {
    return {};
  }

  const { leads: _leads, ...rest } = metrics;
  void _leads;

  return rest;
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

/** A monthly report without the agency's notes and lead metrics. */
export function clientReportView(report: ReportLike) {
  return {
    id: report.id,
    companyId: report.companyId,
    month: report.month,
    year: report.year,
    title: report.title,
    summary: report.summary,
    metrics: clientMetrics(report.metrics),
    recommendations: report.recommendations,
    status: report.status,
    createdAt: report.createdAt,
    updatedAt: report.updatedAt,
  };
}
