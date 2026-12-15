import { createClientServiceRole } from '@/lib/supabase';
import { AVIAGEN_AA_INTAKE_OBJ } from '@/utils/calculations';
import { fitGompertz, gompertzWeight, type GompertzParams, type GrowthPoint } from './growthCurve';

/** Fallback live-weight price (₦/kg) used only when no sales data exists. */
export const DEFAULT_LIVE_PRICE_PER_KG = 2500;
/** Fallback feed cost (₦/kg) used only when no purchase data exists. */
export const DEFAULT_FEED_COST_PER_KG = 800;
/** How far ahead the optimiser will look for a better sale date. */
export const MAX_PROJECTION_DAYS = 90;

export interface HarvestOptimizationInput {
  currentAgeInDays: number;
  currentAvgWeightKg: number;
  params: GompertzParams | null;
  sellingPricePerKg: number;
  feedCostPerKg: number;
}

export interface HarvestOptimization {
  optimalAgeInDays: number | null;
  optimalAvgWeightKg: number | null;
  daysToOptimal: number | null;
  marginalProfitPerBirdPerDay: number | null;
}

/**
 * Find the profit-maximising sale day.
 *
 * Each extra day the flock stays on feed it converts feed into weight. That
 * trade is only worth it while the marginal value of the added weight exceeds
 * the marginal cost of the feed the birds eat. Because broiler growth slows
 * near the asymptote while intake plateaus, this marginal profit turns
 * negative at some point: the day the cumulative marginal profit peaks is the
 * optimal harvest day.
 */
export function optimizeHarvestTiming(input: HarvestOptimizationInput): HarvestOptimization {
  const { currentAgeInDays, currentAvgWeightKg, params, sellingPricePerKg, feedCostPerKg } = input;

  if (!params || currentAvgWeightKg <= 0 || sellingPricePerKg <= 0 || feedCostPerKg <= 0) {
    return {
      optimalAgeInDays: null,
      optimalAvgWeightKg: null,
      daysToOptimal: null,
      marginalProfitPerBirdPerDay: null,
    };
  }

  let prevWeight = currentAvgWeightKg;
  let cumulativeProfit = 0;
  let bestProfit = 0;
  let bestDay: number | null = null;
  let bestWeight: number | null = null;
  let marginalProfitPerBirdPerDay: number | null = null;

  const endDay = currentAgeInDays + MAX_PROJECTION_DAYS;

  for (let day = currentAgeInDays + 1; day <= endDay; day++) {
    const weight = gompertzWeight(day, params);
    const gainKg = Math.max(0, weight - prevWeight);
    const intakeG = AVIAGEN_AA_INTAKE_OBJ[Math.min(day, AVIAGEN_AA_INTAKE_OBJ.length - 1)];
    const marginal = gainKg * sellingPricePerKg - (intakeG / 1000) * feedCostPerKg;

    if (marginalProfitPerBirdPerDay === null) marginalProfitPerBirdPerDay = marginal;

    cumulativeProfit += marginal;
    if (cumulativeProfit > bestProfit) {
      bestProfit = cumulativeProfit;
      bestDay = day;
      bestWeight = weight;
    }

    prevWeight = weight;
  }

  // No profitable hold window: selling now is optimal.
  if (bestDay === null) {
    bestDay = currentAgeInDays;
    bestWeight = currentAvgWeightKg;
  }

  return {
    optimalAgeInDays: bestDay,
    optimalAvgWeightKg: bestWeight,
    daysToOptimal: bestDay - currentAgeInDays,
    marginalProfitPerBirdPerDay,
  };
}

export interface HarvestTimingInsight {
  batchId: string;
  currentAgeInDays: number;
  currentAvgWeightKg: number;
  currentLive: number;
  sellingPricePerKg: number;
  feedCostPerKg: number;
  priceSource: 'processing' | 'default';
  costSource: 'purchases' | 'default';
  optimalAgeInDays: number | null;
  daysToOptimal: number | null;
  optimalAvgWeightKg: number | null;
  marginalProfitPerBirdPerDay: number | null;
  recommendation: 'sell_now' | 'hold' | 'monitor';
  confidence: 'high' | 'medium' | 'low';
  insightMessage: string;
}

function daysBetween(fromIso: string, toIso: string): number {
  const from = new Date(fromIso).getTime();
  const to = new Date(toIso).getTime();
  if (Number.isNaN(from) || Number.isNaN(to)) return 0;
  return Math.max(0, Math.floor((to - from) / (1000 * 60 * 60 * 24)));
}

async function resolveSellingPricePerKg(
  supabase: ReturnType<typeof createClientServiceRole>,
  batchId: string
): Promise<{ price: number; source: 'processing' | 'default' }> {
  const { data: outputs } = await supabase
    .from('processing_outputs')
    .select('price')
    .eq('batch_id', batchId);

  const prices = (outputs || []).map((o: any) => o.price).filter((p: any) => typeof p === 'number' && p > 0);
  if (prices.length > 0) {
    const avg = prices.reduce((sum: number, p: number) => sum + p, 0) / prices.length;
    return { price: avg, source: 'processing' };
  }

  return { price: DEFAULT_LIVE_PRICE_PER_KG, source: 'default' };
}

async function resolveFeedCostPerKg(
  supabase: ReturnType<typeof createClientServiceRole>,
  batchId: string
): Promise<{ cost: number; source: 'purchases' | 'default' }> {
  const { data: purchases } = await supabase
    .from('feed_purchases')
    .select('kg, total_cost, is_deleted')
    .eq('batch_id', batchId);

  const valid = (purchases || []).filter((p: any) => !p.is_deleted);
  const totalKg = valid.reduce((sum: number, p: any) => sum + (parseFloat(p.kg) || 0), 0);
  const totalCost = valid.reduce((sum: number, p: any) => sum + (parseFloat(p.total_cost) || 0), 0);

  if (totalKg > 0 && totalCost > 0) {
    return { cost: totalCost / totalKg, source: 'purchases' };
  }

  return { cost: DEFAULT_FEED_COST_PER_KG, source: 'default' };
}

/**
 * Project the flock growth curve and work out the most profitable sale day,
 * combining the fitted Gompertz weight curve with feed cost and market price.
 */
export async function calculateHarvestTiming(
  batchId: string
): Promise<HarvestTimingInsight | null> {
  try {
    const supabase = createClientServiceRole();

    const { data: batch, error: batchError } = await supabase
      .from('batches')
      .select('id, current_live, total_weight_kg, initial_chick_count, start_date, created_at')
      .eq('id', batchId)
      .single();

    if (batchError || !batch) {
      console.error('Error fetching batch for harvest timing:', batchError);
      return null;
    }

    const startDate: string = batch.start_date || batch.created_at;
    const currentLive = batch.current_live || 0;
    const totalWeightKg = batch.total_weight_kg || 0;
    const currentAgeInDays = startDate ? daysBetween(startDate, new Date().toISOString()) : 0;
    const currentAvgWeightKg = currentLive > 0 ? totalWeightKg / currentLive : 0;

    const { data: weighings } = await supabase
      .from('weighings')
      .select('taken_at, avg_weight_kg')
      .eq('batch_id', batchId)
      .order('taken_at', { ascending: true });

    const points: GrowthPoint[] = [];
    for (const w of weighings || []) {
      if (!w.taken_at || !w.avg_weight_kg) continue;
      points.push({ ageDays: daysBetween(startDate, w.taken_at), weightKg: w.avg_weight_kg });
    }
    if (currentAvgWeightKg > 0) {
      points.push({ ageDays: currentAgeInDays, weightKg: currentAvgWeightKg });
    }

    const params = fitGompertz(points);

    const { price: sellingPricePerKg, source: priceSource } = await resolveSellingPricePerKg(
      supabase,
      batchId
    );
    const { cost: feedCostPerKg, source: costSource } = await resolveFeedCostPerKg(supabase, batchId);

    const optimization = optimizeHarvestTiming({
      currentAgeInDays,
      currentAvgWeightKg,
      params,
      sellingPricePerKg,
      feedCostPerKg,
    });

    let recommendation: HarvestTimingInsight['recommendation'];
    if (optimization.daysToOptimal === null || optimization.marginalProfitPerBirdPerDay === null) {
      recommendation = 'monitor';
    } else if (optimization.marginalProfitPerBirdPerDay <= 0 || optimization.daysToOptimal <= 3) {
      recommendation = 'sell_now';
    } else if (optimization.daysToOptimal <= 14) {
      recommendation = 'hold';
    } else {
      recommendation = 'monitor';
    }

    let confidence: HarvestTimingInsight['confidence'];
    if (params && priceSource === 'processing' && costSource === 'purchases') {
      confidence = 'high';
    } else if (params) {
      confidence = 'medium';
    } else {
      confidence = 'low';
    }

    let insightMessage: string;
    if (optimization.daysToOptimal === null) {
      insightMessage = 'Insufficient growth data to estimate a harvest date.';
    } else if (recommendation === 'sell_now') {
      insightMessage =
        `Sell now: marginal profit ${formatMoney(optimization.marginalProfitPerBirdPerDay)}/bird/day. ` +
        `At ${currentAvgWeightKg.toFixed(2)}kg/bird the flock has reached its most profitable point.`;
    } else {
      insightMessage =
        `Hold ~${optimization.daysToOptimal} day(s): optimal around day ${optimization.optimalAgeInDays} ` +
        `(${(optimization.optimalAvgWeightKg || 0).toFixed(2)}kg/bird). ` +
        `Marginal profit ${formatMoney(optimization.marginalProfitPerBirdPerDay)}/bird/day.`;
      if (priceSource === 'default' || costSource === 'default') {
        insightMessage += ' Estimate uses default prices — set real sale/feed prices for accuracy.';
      }
    }

    return {
      batchId,
      currentAgeInDays,
      currentAvgWeightKg,
      currentLive,
      sellingPricePerKg,
      feedCostPerKg,
      priceSource,
      costSource,
      optimalAgeInDays: optimization.optimalAgeInDays,
      daysToOptimal: optimization.daysToOptimal,
      optimalAvgWeightKg: optimization.optimalAvgWeightKg,
      marginalProfitPerBirdPerDay: optimization.marginalProfitPerBirdPerDay,
      recommendation,
      confidence,
      insightMessage,
    };
  } catch (error) {
    console.error('Error calculating harvest timing:', error);
    return null;
  }
}

function formatMoney(value: number | null): string {
  if (value === null || Number.isNaN(value)) return '₦0.00';
  return `₦${value.toFixed(2)}`;
}
