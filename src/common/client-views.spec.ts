import {
  clientMetrics,
  clientRecommendations,
  clientReportView,
  clientSummary,
} from './client-views';

/** What a client account may read of a report (D-2, B-2). */
describe('client report view', () => {
  const report = {
    id: 'r-1',
    companyId: 'c-1',
    month: 11,
    year: 2026,
    title: 'November',
    summary:
      'This period includes 12 content posts and 30 leads. 8 posts were published and 10 posts were approved. 4 leads were won, with a conversion rate of 13%.',
    metrics: {
      posts: { total: 12, published: 8, approved: 10 },
      leads: { total: 30, won: 4, conversionRate: 13, wonValue: 9000 },
    },
    recommendations: [
      'Review recurring client feedback to reduce content revision cycles.',
      'Improve follow-up speed and add clearer CTAs to increase lead conversion.',
      'Instagram is generating leads; continue testing educational content.',
    ],
    notes: 'Client is slow to pay',
    status: 'GENERATED',
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  it('rewrites the summary from post figures, with nothing about leads', () => {
    const summary = clientSummary(report.metrics);

    expect(summary).toBe(
      'This period includes 12 content posts. 8 posts were published and 10 posts were approved.',
    );
    expect(summary).not.toMatch(/lead|won|conversion/i);
  });

  it('keeps only the allowed metric groups', () => {
    expect(Object.keys(clientMetrics(report.metrics))).toEqual(['posts']);
  });

  it('drops every recommendation built from leads', () => {
    expect(clientRecommendations(report.recommendations)).toEqual([
      'Review recurring client feedback to reduce content revision cycles.',
    ]);
  });

  it('serializes nothing internal', () => {
    const view = clientReportView(report);
    const json = JSON.stringify(view);

    expect(view).not.toHaveProperty('notes');
    expect(json).not.toMatch(/lead|wonValue|conversion|slow to pay/i);
  });
});
