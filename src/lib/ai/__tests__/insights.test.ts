import { analyzeMortality } from '../mortalityAlert';
import { optimizeHarvestTiming } from '../harvestTiming';
import { computeCreditRisk } from '../creditRisk';
import { gompertzWeight } from '../growthCurve';

// These modules import the Supabase client at load time; stub it so the pure
// analysers can be tested without environment variables or network access.
jest.mock('@/lib/supabase', () => ({
  createClientServiceRole: jest.fn(() => ({
    from: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    eq: jest.fn().mockReturnThis(),
    neq: jest.fn().mockReturnThis(),
    order: jest.fn().mockReturnThis(),
    single: jest.fn().mockResolvedValue({ data: null, error: null }),
  })),
}));

describe('analyzeMortality', () => {
  it('treats a flat, low mortality series as normal', () => {
    const records = Array.from({ length: 7 }, (_, i) => ({
      date: `2026-01-${String(i + 1).padStart(2, '0')}`,
      count: 1,
    }));
    const result = analyzeMortality(records, 1000);
    expect(result.sampleDays).toBe(7);
    expect(result.status).toBe('normal');
    expect(result.isSpike).toBe(false);
    expect(result.spikeDate).toBeNull();
  });

  it('flags a spike on the latest day as an alert', () => {
    const records = [
      { date: '2026-01-01', count: 1 },
      { date: '2026-01-02', count: 1 },
      { date: '2026-01-03', count: 1 },
      { date: '2026-01-04', count: 1 },
      { date: '2026-01-05', count: 1 },
      { date: '2026-01-06', count: 5 },
    ];
    const result = analyzeMortality(records, 1000);
    expect(result.status).toBe('alert');
    expect(result.isSpike).toBe(true);
    expect(result.spikeDate).toBe('2026-01-06');
  });

  it('does not alert with fewer than three days of data', () => {
    const records = [
      { date: '2026-01-01', count: 1 },
      { date: '2026-01-02', count: 10 },
    ];
    const result = analyzeMortality(records, 1000);
    expect(result.status).toBe('normal');
    expect(result.isSpike).toBe(false);
  });

  it('computes cumulative mortality percentage against initial birds', () => {
    const records = [
      { date: '2026-01-01', count: 5 },
      { date: '2026-01-02', count: 5 },
    ];
    const result = analyzeMortality(records, 1000);
    expect(result.totalMortality).toBe(10);
    expect(result.cumulativeRatePercent).toBeCloseTo(1, 5);
  });

  it('returns a safe result when there are no records', () => {
    const result = analyzeMortality([], 1000);
    expect(result.sampleDays).toBe(0);
    expect(result.status).toBe('normal');
    expect(result.cumulativeRatePercent).toBe(0);
  });
});

describe('optimizeHarvestTiming', () => {
  const params = { A: 4, b: 4, k: 0.15 };

  it('returns nulls when no curve is available', () => {
    const result = optimizeHarvestTiming({
      currentAgeInDays: 21,
      currentAvgWeightKg: 1.0,
      params: null,
      sellingPricePerKg: 2500,
      feedCostPerKg: 800,
    });
    expect(result.daysToOptimal).toBeNull();
    expect(result.optimalAgeInDays).toBeNull();
    expect(result.marginalProfitPerBirdPerDay).toBeNull();
  });

  it('projects a future optimal day when feeding is still profitable', () => {
    const currentAgeInDays = 21;
    const currentAvgWeightKg = gompertzWeight(currentAgeInDays, params);
    const result = optimizeHarvestTiming({
      currentAgeInDays,
      currentAvgWeightKg,
      params,
      sellingPricePerKg: 2500,
      feedCostPerKg: 800,
    });
    expect(result.daysToOptimal).not.toBeNull();
    expect(result.daysToOptimal as number).toBeGreaterThan(0);
    expect(result.optimalAgeInDays as number).toBeGreaterThan(currentAgeInDays);
    expect(result.marginalProfitPerBirdPerDay as number).toBeGreaterThan(0);
  });

  it('recommends selling now when marginal profit is negative', () => {
    const currentAgeInDays = 21;
    const currentAvgWeightKg = gompertzWeight(currentAgeInDays, params);
    const result = optimizeHarvestTiming({
      currentAgeInDays,
      currentAvgWeightKg,
      params,
      sellingPricePerKg: 1,
      feedCostPerKg: 100000,
    });
    expect(result.daysToOptimal).toBe(0);
    expect(result.optimalAgeInDays).toBe(currentAgeInDays);
    expect(result.marginalProfitPerBirdPerDay as number).toBeLessThan(0);
  });
});

describe('computeCreditRisk', () => {
  const now = new Date('2026-06-01T00:00:00Z');
  const emptyHistory = { priorOrdersCount: 0, priorAvgDaysToPay: null, priorOverdueCount: 0 };

  it('assigns no risk to a fully paid order', () => {
    const result = computeCreditRisk(
      { totalAmount: 10000, amountPaid: 10000, balanceDue: 0, paymentStatus: 'PAID', orderDate: '2026-05-01' },
      emptyHistory,
      now
    );
    expect(result.riskScore).toBe(0);
    expect(result.riskLevel).toBe('low');
    expect(result.isAtRisk).toBe(false);
  });

  it('keeps a fresh, mostly-paid order at low risk', () => {
    const result = computeCreditRisk(
      { totalAmount: 10000, amountPaid: 8000, balanceDue: 2000, paymentStatus: 'PARTIAL', orderDate: '2026-06-01' },
      emptyHistory,
      now
    );
    expect(result.riskLevel).toBe('low');
    expect(result.isAtRisk).toBe(false);
    expect(result.daysOutstanding).toBe(0);
    expect(result.paymentRatio).toBeCloseTo(0.8, 5);
  });

  it('raises a long-unpaid order with a poor customer history to high risk', () => {
    const result = computeCreditRisk(
      { totalAmount: 10000, amountPaid: 0, balanceDue: 10000, paymentStatus: 'PENDING', orderDate: '2026-03-03' },
      { priorOrdersCount: 5, priorAvgDaysToPay: 40, priorOverdueCount: 2 },
      now
    );
    expect(result.daysOutstanding).toBe(90);
    expect(result.riskLevel).toBe('high');
    expect(result.isAtRisk).toBe(true);
    expect(result.riskScore).toBeGreaterThanOrEqual(60);
  });
});
