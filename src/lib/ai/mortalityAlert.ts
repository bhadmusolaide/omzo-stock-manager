import { createClientServiceRole } from '@/lib/supabase';
import { getPhaseForDay } from '@/lib/healthSchedule';

export interface MortalityRecordInput {
  date: string;
  count: number;
}

export interface MortalityAnalysis {
  sampleDays: number;
  totalMortality: number;
  cumulativeRatePercent: number;
  latestDailyRatePercent: number;
  baselineRatePercent: number;
  upperControlLimitPercent: number;
  ewmaRatePercent: number;
  status: 'normal' | 'watch' | 'alert';
  isSpike: boolean;
  spikeDate: string | null;
}

const EWMA_LAMBDA = 0.3;
const CONTROL_MULTIPLIER = 3;
/** Minimum absolute bump (percentage points) above baseline for a spike. */
const MEANINGFUL_RISE_PERCENT = 0.02;

function daysBetween(fromIso: string, toIso: string): number {
  const from = new Date(fromIso).getTime();
  const to = new Date(toIso).getTime();
  if (Number.isNaN(from) || Number.isNaN(to)) return 0;
  return Math.max(0, Math.floor((to - from) / (1000 * 60 * 60 * 24)));
}

/**
 * Detect abnormal daily mortality using an EWMA control chart.
 *
 * Daily mortality is expressed as a percentage of the birds alive at the
 * start of each day. An exponentially weighted moving average (EWMA) smooths
 * day-to-day noise so a sustained rise in mortality is flagged even when the
 * individual daily counts look small. An alert fires when the EWMA (or the
 * latest day) breaches the upper control limit, mean + L * sigma * sqrt(lambda/(2-lambda)).
 */
export function analyzeMortality(
  records: MortalityRecordInput[],
  initialBirds: number,
  options?: { lambda?: number; controlMultiplier?: number }
): MortalityAnalysis {
  const lambda = options?.lambda ?? EWMA_LAMBDA;
  const controlMultiplier = options?.controlMultiplier ?? CONTROL_MULTIPLIER;

  const sorted = [...records]
    .filter((r) => r && typeof r.count === 'number')
    .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

  const dailyRates: number[] = [];
  let cumulative = 0;

  for (const record of sorted) {
    const liveBefore = Math.max(0, initialBirds - cumulative);
    dailyRates.push(liveBefore > 0 ? (record.count / liveBefore) * 100 : 0);
    cumulative += record.count;
  }

  const sampleDays = dailyRates.length;
  const totalMortality = cumulative;
  const cumulativeRatePercent = initialBirds > 0 ? (totalMortality / initialBirds) * 100 : 0;

  const baselineRatePercent =
    sampleDays > 0 ? dailyRates.reduce((sum, r) => sum + r, 0) / sampleDays : 0;

  const variance =
    sampleDays > 0
      ? dailyRates.reduce((sum, r) => sum + (r - baselineRatePercent) ** 2, 0) / sampleDays
      : 0;
  const stdDev = Math.sqrt(variance);

  let ewmaRatePercent = sampleDays > 0 ? dailyRates[0] : 0;
  for (let i = 1; i < sampleDays; i++) {
    ewmaRatePercent = lambda * dailyRates[i] + (1 - lambda) * ewmaRatePercent;
  }

  const smoothingFactor = Math.sqrt(lambda / (2 - lambda));
  const upperControlLimitPercent = baselineRatePercent + controlMultiplier * stdDev * smoothingFactor;

  const latestDailyRatePercent = sampleDays > 0 ? dailyRates[sampleDays - 1] : 0;

  // A breach of the control limit alone is not enough: a flat daily count still
  // drifts upward as a rate because the flock shrinks. Require the latest day
  // to also be a meaningful rise (50% above baseline, or a clean absolute bump).
  const statisticalBreach =
    ewmaRatePercent > upperControlLimitPercent || latestDailyRatePercent > upperControlLimitPercent;
  const meaningfulRise =
    latestDailyRatePercent >
    Math.max(baselineRatePercent * 1.5, baselineRatePercent + MEANINGFUL_RISE_PERCENT);

  const isSpike = sampleDays >= 3 && statisticalBreach && meaningfulRise;

  let status: MortalityAnalysis['status'] = 'normal';
  if (sampleDays >= 3) {
    if (isSpike) {
      status = 'alert';
    } else if (latestDailyRatePercent > baselineRatePercent * 1.5 && latestDailyRatePercent > 0) {
      status = 'watch';
    }
  }

  return {
    sampleDays,
    totalMortality,
    cumulativeRatePercent,
    latestDailyRatePercent,
    baselineRatePercent,
    upperControlLimitPercent,
    ewmaRatePercent,
    status,
    isSpike,
    spikeDate: isSpike ? sorted[sorted.length - 1].date : null,
  };
}

export interface MortalityAlertInsight {
  batchId: string;
  ageInDays: number;
  sampleDays: number;
  totalMortality: number;
  cumulativeMortalityPercent: number;
  latestDailyRatePercent: number;
  baselineDailyRatePercent: number;
  upperControlLimitPercent: number;
  ewmaPercent: number;
  status: 'normal' | 'watch' | 'alert';
  isSpike: boolean;
  spikeDate: string | null;
  associatedMedication: string | null;
  confidence: 'high' | 'medium' | 'low';
  insightMessage: string;
}

/**
 * Load a batch's mortality records and flag any abnormal rise, correlating
 * the onset with the scheduled medication programme.
 */
export async function calculateMortalityAlert(
  batchId: string
): Promise<MortalityAlertInsight | null> {
  try {
    const supabase = createClientServiceRole();

    const { data: batch, error: batchError } = await supabase
      .from('batches')
      .select('id, initial_chick_count, current_live, start_date, total_mortality')
      .eq('id', batchId)
      .single();

    if (batchError || !batch) {
      console.error('Error fetching batch for mortality alert:', batchError);
      return null;
    }

    const { data: records, error: recordsError } = await supabase
      .from('mortality_records')
      .select('date, count')
      .eq('batch_id', batchId)
      .order('date', { ascending: true });

    if (recordsError) {
      console.error('Error fetching mortality records:', recordsError);
      return null;
    }

    if (!records || records.length === 0) {
      return null;
    }

    const initialBirds = batch.initial_chick_count || batch.current_live || 0;
    const analysis = analyzeMortality(
      records.map((r: any) => ({ date: r.date, count: r.count || 0 })),
      initialBirds
    );

    const ageInDays = batch.start_date ? daysBetween(batch.start_date, new Date().toISOString()) : 0;

    let associatedMedication: string | null = null;
    if (analysis.spikeDate && batch.start_date) {
      const spikeAge = daysBetween(batch.start_date, analysis.spikeDate);
      const phase = getPhaseForDay(spikeAge);
      if (phase) associatedMedication = phase.label;
    }

    const confidence: MortalityAlertInsight['confidence'] =
      analysis.sampleDays >= 7 ? 'high' : analysis.sampleDays >= 4 ? 'medium' : 'low';

    let insightMessage: string;
    if (analysis.status === 'alert') {
      insightMessage =
        `Mortality spike: ${analysis.latestDailyRatePercent.toFixed(2)}% today ` +
        `(baseline ${analysis.baselineRatePercent.toFixed(2)}%, limit ${analysis.upperControlLimitPercent.toFixed(2)}%). ` +
        `Cumulative ${analysis.cumulativeRatePercent.toFixed(2)}%.`;
      if (associatedMedication) {
        insightMessage += ` Onset during "${associatedMedication}" phase.`;
      }
      insightMessage += ' Investigate flock health.';
    } else if (analysis.status === 'watch') {
      insightMessage =
        `Mortality trending up: ${analysis.latestDailyRatePercent.toFixed(2)}% today ` +
        `vs ${analysis.baselineRatePercent.toFixed(2)}% baseline. Monitor closely.`;
    } else {
      insightMessage =
        `Mortality normal: ${analysis.latestDailyRatePercent.toFixed(2)}% today, ` +
        `cumulative ${analysis.cumulativeRatePercent.toFixed(2)}%.`;
    }

    return {
      batchId,
      ageInDays,
      sampleDays: analysis.sampleDays,
      totalMortality: analysis.totalMortality,
      cumulativeMortalityPercent: analysis.cumulativeRatePercent,
      latestDailyRatePercent: analysis.latestDailyRatePercent,
      baselineDailyRatePercent: analysis.baselineRatePercent,
      upperControlLimitPercent: analysis.upperControlLimitPercent,
      ewmaPercent: analysis.ewmaRatePercent,
      status: analysis.status,
      isSpike: analysis.isSpike,
      spikeDate: analysis.spikeDate,
      associatedMedication,
      confidence,
      insightMessage,
    };
  } catch (error) {
    console.error('Error calculating mortality alert:', error);
    return null;
  }
}
