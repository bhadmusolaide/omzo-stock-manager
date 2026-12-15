import {
  ageAtWeight,
  fitGompertz,
  gompertzWeight,
  type GrowthPoint,
} from '../growthCurve';

// Broiler-like curve: ~0.04kg at day 0 and ~2.5kg around day 35.
const TRUE_PARAMS = { A: 4.5, b: 4.7, k: 0.059 };

function sampleFromTrueCurve(ages: number[]): GrowthPoint[] {
  return ages.map((ageDays) => ({
    ageDays,
    weightKg: gompertzWeight(ageDays, TRUE_PARAMS),
  }));
}

describe('gompertzWeight', () => {
  it('returns A * exp(-b) at day 0', () => {
    const expected = TRUE_PARAMS.A * Math.exp(-TRUE_PARAMS.b);
    expect(gompertzWeight(0, TRUE_PARAMS)).toBeCloseTo(expected, 6);
  });

  it('is monotonically increasing and bounded by the asymptote', () => {
    let previous = -Infinity;
    for (let day = 0; day <= 60; day += 5) {
      const weight = gompertzWeight(day, TRUE_PARAMS);
      expect(weight).toBeGreaterThan(previous);
      previous = weight;
    }
    expect(gompertzWeight(365, TRUE_PARAMS)).toBeLessThanOrEqual(TRUE_PARAMS.A);
  });
});

describe('ageAtWeight', () => {
  it('inverts gompertzWeight', () => {
    const target = 2.5;
    const age = ageAtWeight(target, TRUE_PARAMS);
    expect(age).not.toBeNull();
    expect(gompertzWeight(age as number, TRUE_PARAMS)).toBeCloseTo(target, 4);
  });

  it('returns null for unreachable or invalid targets', () => {
    expect(ageAtWeight(TRUE_PARAMS.A + 1, TRUE_PARAMS)).toBeNull();
    expect(ageAtWeight(0, TRUE_PARAMS)).toBeNull();
    expect(ageAtWeight(2.5, { A: 0, b: 1, k: 1 })).toBeNull();
  });
});

describe('fitGompertz', () => {
  it('returns null when there are fewer than two usable points', () => {
    expect(fitGompertz([])).toBeNull();
    expect(fitGompertz([{ ageDays: 7, weightKg: 0.2 }])).toBeNull();
    // Non-positive age or weight points are filtered out
    expect(
      fitGompertz([
        { ageDays: 0, weightKg: 0.04 },
        { ageDays: 0, weightKg: 0.04 },
      ])
    ).toBeNull();
  });

  it('fits exact Gompertz data with low error', () => {
    const data = sampleFromTrueCurve([7, 14, 21, 28, 35, 42]);
    const fitted = fitGompertz(data);
    expect(fitted).not.toBeNull();
    const params = fitted as { A: number; b: number; k: number };

    // The fitted asymptote must sit above the largest observation
    const maxObserved = Math.max(...data.map((p) => p.weightKg));
    expect(params.A).toBeGreaterThan(maxObserved);

    // Predictions should track the true curve closely
    for (const point of data) {
      const predicted = gompertzWeight(point.ageDays, params);
      expect(Math.abs(predicted - point.weightKg)).toBeLessThan(0.05);
    }
  });

  it('recovers the market-weight age within a small margin', () => {
    const data = sampleFromTrueCurve([7, 14, 21, 28, 35, 42]);
    const fitted = fitGompertz(data);
    expect(fitted).not.toBeNull();

    const trueAge = ageAtWeight(2.5, TRUE_PARAMS) as number;
    const fittedAge = ageAtWeight(2.5, fitted as { A: number; b: number; k: number });
    expect(fittedAge).not.toBeNull();
    expect(Math.abs((fittedAge as number) - trueAge)).toBeLessThan(2);
  });

  it('handles unsorted input without throwing', () => {
    const data: GrowthPoint[] = [
      { ageDays: 28, weightKg: 1.5 },
      { ageDays: 7, weightKg: 0.2 },
      { ageDays: 14, weightKg: 0.5 },
    ];
    expect(() => fitGompertz(data)).not.toThrow();
    expect(fitGompertz(data)).not.toBeNull();
  });
});
