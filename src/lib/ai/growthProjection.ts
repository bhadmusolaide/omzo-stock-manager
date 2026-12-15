import { createClientServiceRole } from '@/lib/supabase';
import { AVIAGEN_AA_WEEKLY_WEIGHT_KG } from '@/utils/calculations';
import {
  ageAtWeight,
  fitGompertz,
  gompertzWeight,
  type GrowthPoint,
} from './growthCurve';

export interface GrowthProjectionInsight {
  batchId: string;
  currentLive: number;
  currentAgeInDays: number;
  currentAvgWeightKg: number;
  totalWeightKg: number;
  avgDailyWeightGain: number;
  projectedWeightIn7Days: number;
  projectedTotalWeightIn7Days: number;
  targetMarketWeightKg: number;
  ageAtMarketWeightDays: number | null;
  daysToMarketWeight: number | null;
  sampleCount: number;
  confidence: 'high' | 'medium' | 'low';
  insightMessage: string;
}

/** Target live market weight used to estimate a harvest date. */
export const TARGET_MARKET_WEIGHT_KG = 2.5;

const TARGET_WEIGHT_KEYS = Object.keys(AVIAGEN_AA_WEEKLY_WEIGHT_KG)
  .map(Number)
  .sort((a, b) => a - b);

/** Breed-standard body weight (kg) for a given age, linearly interpolated. */
function targetWeightAtAge(ageDays: number): number {
  const keys = TARGET_WEIGHT_KEYS;
  if (keys.length === 0) return 0;
  if (ageDays <= keys[0]) return AVIAGEN_AA_WEEKLY_WEIGHT_KG[keys[0]];
  if (ageDays >= keys[keys.length - 1]) {
    const last = keys[keys.length - 1];
    const prev = keys[keys.length - 2] ?? last - 1;
    const slope =
      (AVIAGEN_AA_WEEKLY_WEIGHT_KG[last] - AVIAGEN_AA_WEEKLY_WEIGHT_KG[prev]) / (last - prev);
    return Math.max(0, AVIAGEN_AA_WEEKLY_WEIGHT_KG[last] + slope * (ageDays - last));
  }
  for (let i = 0; i < keys.length - 1; i++) {
    const lo = keys[i];
    const hi = keys[i + 1];
    if (ageDays >= lo && ageDays <= hi) {
      const t = (ageDays - lo) / (hi - lo);
      return AVIAGEN_AA_WEEKLY_WEIGHT_KG[lo] * (1 - t) + AVIAGEN_AA_WEEKLY_WEIGHT_KG[hi] * t;
    }
  }
  return AVIAGEN_AA_WEEKLY_WEIGHT_KG[keys[keys.length - 1]];
}

/** Age at which the breed-standard curve reaches a target weight. */
function estimateTargetAgeAtWeight(targetKg: number): number | null {
  let prevAge = 0;
  let prevWeight = targetWeightAtAge(0);
  for (let age = 1; age <= 120; age++) {
    const weight = targetWeightAtAge(age);
    if (prevWeight < targetKg && weight >= targetKg) {
      const t = (targetKg - prevWeight) / (weight - prevWeight);
      return prevAge + t;
    }
    prevAge = age;
    prevWeight = weight;
  }
  return null;
}

function daysBetween(fromIso: string, toIso: string): number {
  const from = new Date(fromIso).getTime();
  const to = new Date(toIso).getTime();
  if (Number.isNaN(from) || Number.isNaN(to)) return 0;
  return Math.max(0, Math.floor((to - from) / (1000 * 60 * 60 * 24)));
}

/**
 * Project batch growth using a Gompertz curve fitted to weighing samples.
 * Falls back to the breed-standard target curve (scaled by observed
 * performance) when there are too few samples to fit.
 */
export async function calculateGrowthProjection(
  batchId: string
): Promise<GrowthProjectionInsight | null> {
  try {
    const supabase = createClientServiceRole();

    // Get batch details
    const { data: batch, error: batchError } = await supabase
      .from('batches')
      .select('id, current_live, total_weight_kg, initial_chick_count, start_date, created_at')
      .eq('id', batchId)
      .single();

    if (batchError || !batch) {
      console.error('Error fetching batch for growth projection:', batchError);
      return null;
    }

    const startDate: string = batch.start_date || batch.created_at;
    const currentLive = batch.current_live || 0;
    const totalWeightKg = batch.total_weight_kg || 0;
    const nowIso = new Date().toISOString();
    const currentAgeInDays = startDate ? daysBetween(startDate, nowIso) : 0;
    const currentAvgWeightKg = currentLive > 0 ? totalWeightKg / currentLive : 0;

    // Fetch weighing samples for this batch
    const { data: weighings, error: weighingsError } = await supabase
      .from('weighings')
      .select('taken_at, avg_weight_kg')
      .eq('batch_id', batchId)
      .order('taken_at', { ascending: true });

    if (weighingsError) {
      console.warn('Could not fetch weighings for growth projection:', weighingsError);
    }

    const points: GrowthPoint[] = [];
    for (const w of weighings || []) {
      if (!w.taken_at || !w.avg_weight_kg) continue;
      points.push({
        ageDays: daysBetween(startDate, w.taken_at),
        weightKg: w.avg_weight_kg,
      });
    }

    // Add the authoritative current average weight as an anchor point
    if (currentAvgWeightKg > 0) {
      points.push({ ageDays: currentAgeInDays, weightKg: currentAvgWeightKg });
    }

    const fitted = fitGompertz(points);

    let projectedWeightIn7Days: number;
    let ageAtMarketWeightDays: number | null;
    let confidence: 'high' | 'medium' | 'low';

    if (fitted) {
      projectedWeightIn7Days = gompertzWeight(currentAgeInDays + 7, fitted);
      ageAtMarketWeightDays = ageAtWeight(TARGET_MARKET_WEIGHT_KG, fitted);
      confidence = points.length >= 3 ? 'high' : 'medium';
    } else {
      // Fallback: scale the standard breed target curve by observed performance
      const targetNow = targetWeightAtAge(currentAgeInDays);
      const performanceFactor =
        targetNow > 0 && currentAvgWeightKg > 0 ? currentAvgWeightKg / targetNow : 1;
      projectedWeightIn7Days = targetWeightAtAge(currentAgeInDays + 7) * performanceFactor;
      ageAtMarketWeightDays = estimateTargetAgeAtWeight(TARGET_MARKET_WEIGHT_KG);
      confidence = 'low';
    }

    const projectedTotalWeightIn7Days = projectedWeightIn7Days * currentLive;
    const avgDailyWeightGain = (projectedWeightIn7Days - currentAvgWeightKg) / 7;
    const daysToMarketWeight =
      ageAtMarketWeightDays !== null
        ? Math.max(0, Math.round(ageAtMarketWeightDays - currentAgeInDays))
        : null;

    // Generate insight message
    let insightMessage: string;
    if (projectedWeightIn7Days > 0) {
      const gainGrams = avgDailyWeightGain * 1000;
      insightMessage =
        `Avg daily gain ~${gainGrams.toFixed(1)}g/bird. ` +
        `Projected weight in 7 days: ${projectedWeightIn7Days.toFixed(2)}kg/bird ` +
        `(${projectedTotalWeightIn7Days.toFixed(1)}kg total).`;
      if (daysToMarketWeight !== null) {
        insightMessage += ` ~${daysToMarketWeight} days to ${TARGET_MARKET_WEIGHT_KG}kg market weight.`;
      }
    } else {
      insightMessage = 'Insufficient data for growth projection';
    }

    return {
      batchId,
      currentLive,
      currentAgeInDays,
      currentAvgWeightKg,
      totalWeightKg,
      avgDailyWeightGain,
      projectedWeightIn7Days,
      projectedTotalWeightIn7Days,
      targetMarketWeightKg: TARGET_MARKET_WEIGHT_KG,
      ageAtMarketWeightDays:
        ageAtMarketWeightDays !== null ? Math.round(ageAtMarketWeightDays) : null,
      daysToMarketWeight,
      sampleCount: points.length,
      confidence,
      insightMessage,
    };
  } catch (error) {
    console.error('Error calculating growth projection:', error);
    return null;
  }
}
