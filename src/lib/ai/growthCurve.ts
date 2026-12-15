// Gompertz growth-curve utilities for broiler batches.
// Broiler growth is sigmoidal, so a Gompertz curve fits far better than a
// straight line extrapolation for projecting future body weight.

export interface GrowthPoint {
  ageDays: number;
  weightKg: number;
}

export interface GompertzParams {
  /** Asymptote: mature body weight the flock trends toward (kg). */
  A: number;
  /** Displacement parameter controlling the offset of the curve. */
  b: number;
  /** Intrinsic growth rate. */
  k: number;
}

/** Gompertz growth function: W(t) = A * exp(-b * exp(-k * t)). */
export function gompertzWeight(ageDays: number, params: GompertzParams): number {
  return params.A * Math.exp(-params.b * Math.exp(-params.k * ageDays));
}

/**
 * Age (days) at which the fitted curve reaches a target weight.
 * Returns null when the target is unreachable for the given curve.
 */
export function ageAtWeight(targetKg: number, params: GompertzParams): number | null {
  if (targetKg <= 0 || params.A <= 0 || params.b <= 0 || params.k <= 0) return null;
  if (targetKg >= params.A) return null;
  const inner = -Math.log(targetKg / params.A) / params.b;
  if (inner <= 0 || inner >= 1) return null;
  return -Math.log(inner) / params.k;
}

function sumSquaredError(points: GrowthPoint[], params: GompertzParams): number {
  let total = 0;
  for (const point of points) {
    const predicted = gompertzWeight(point.ageDays, params);
    total += (predicted - point.weightKg) ** 2;
  }
  return total;
}

/**
 * Fit Gompertz parameters to observed growth points via coordinate descent.
 * Returns null when there are fewer than two usable points.
 */
export function fitGompertz(
  points: GrowthPoint[],
  initial?: Partial<GompertzParams>
): GompertzParams | null {
  const usable = points
    .filter((p) => p.ageDays > 0 && p.weightKg > 0)
    .sort((a, b) => a.ageDays - b.ageDays);

  if (usable.length < 2) return null;

  const maxObservedWeight = Math.max(...usable.map((p) => p.weightKg));

  let params: GompertzParams = {
    A: initial?.A ?? maxObservedWeight * 1.6,
    b: initial?.b ?? 4.0,
    k: initial?.k ?? 0.15,
  };
  if (params.A <= maxObservedWeight) params.A = maxObservedWeight * 1.2;

  const clamp = (value: number, min: number, max: number) =>
    Math.min(max, Math.max(min, value));

  let best = sumSquaredError(usable, params);
  let stepFactor = 0.5;
  let iterations = 0;

  while (stepFactor > 0.001 && iterations < 500) {
    let improved = false;
    for (const key of ['A', 'b', 'k'] as const) {
      for (const multiplier of [1 + stepFactor, 1 - stepFactor]) {
        const candidate: GompertzParams = {
          ...params,
          [key]: params[key] * multiplier,
        };
        candidate.A = clamp(candidate.A, maxObservedWeight, maxObservedWeight * 20);
        candidate.b = clamp(candidate.b, 0.1, 20);
        candidate.k = clamp(candidate.k, 0.005, 1);

        const score = sumSquaredError(usable, candidate);
        if (score < best - 1e-9) {
          best = score;
          params = candidate;
          improved = true;
        }
      }
    }
    if (!improved) stepFactor *= 0.5;
    iterations++;
  }

  return params;
}
