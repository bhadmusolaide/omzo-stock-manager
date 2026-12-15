import { createClientServiceRole } from '@/lib/supabase';
import { AVIAGEN_AA_INTAKE_OBJ, getBatchAgeInDays } from '@/utils/calculations';

export interface FeedPredictionInsight {
  batchId: string;
  currentLive: number;
  currentAgeInDays: number;
  /** Predicted feed consumption per bird per day (kg). */
  avgFeedPerBirdPerDayKg: number;
  /** Breed-standard target intake for the batch age (g/bird/day). */
  intakeG: number;
  /** Observed average daily consumption from recorded feed usage (kg/day). */
  observedDailyKg: number;
  /** Ratio of observed to expected consumption used to calibrate the curve. */
  calibrationFactor: number;
  remainingFeedKg: number;
  remainingDays: number;
  /** Predicted feed needed per day for the whole flock (kg). */
  predictedFeedNeeded: number;
  feedWillRunOutInDays: number | null;
  confidence: 'high' | 'medium' | 'low';
  insightMessage: string;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Predict feed run-out for a batch.
 *
 * Instead of a flat per-bird constant, this uses the age-based breed intake
 * curve (Aviagen Arbor Acres) and calibrates it against the batch's own
 * recorded feed usage so predictions adapt to real on-farm conditions.
 */
export async function calculateFeedPrediction(
  batchId: string
): Promise<FeedPredictionInsight | null> {
  try {
    const supabase = createClientServiceRole();

    // Get batch details
    const { data: batch, error: batchError } = await supabase
      .from('batches')
      .select(`
        id,
        current_live,
        start_date,
        created_at,
        feed_purchases (kg, is_deleted),
        feed_usages (kg, date, is_deleted)
      `)
      .eq('id', batchId)
      .single();

    if (batchError || !batch) {
      console.error('Error fetching batch for feed prediction:', batchError);
      return null;
    }

    // Calculate total feed purchased / used (ignoring soft-deleted rows)
    const totalFeedPurchased = (batch.feed_purchases || [])
      .filter((f: any) => !f.is_deleted)
      .reduce((sum: number, f: any) => sum + (f.kg || 0), 0);

    const totalFeedUsed = (batch.feed_usages || [])
      .filter((u: any) => !u.is_deleted)
      .reduce((sum: number, u: any) => sum + (u.kg || 0), 0);

    const remainingFeedKg = totalFeedPurchased - totalFeedUsed;

    // Breed-standard intake for the batch age (g/bird/day)
    const currentLive = batch.current_live || 0;
    const currentAgeInDays = getBatchAgeInDays(batch.start_date || batch.created_at);
    const lookupAge = Math.min(currentAgeInDays, AVIAGEN_AA_INTAKE_OBJ.length - 1);
    const intakeG = AVIAGEN_AA_INTAKE_OBJ[lookupAge] || 0;

    // Expected daily consumption from the breed curve
    const expectedDailyFromCurve = (currentLive * intakeG) / 1000;

    // Observed average daily consumption for this batch
    const observedDailyKg = currentAgeInDays > 0 ? totalFeedUsed / currentAgeInDays : 0;

    // Calibrate the curve to observed consumption (bounded to stay sane)
    const calibrationFactor =
      expectedDailyFromCurve > 0 && observedDailyKg > 0
        ? clamp(observedDailyKg / expectedDailyFromCurve, 0.5, 1.5)
        : 1;

    const predictedFeedNeeded = expectedDailyFromCurve * calibrationFactor;
    const avgFeedPerBirdPerDayKg = (intakeG / 1000) * calibrationFactor;

    let remainingDays = 0;
    let feedWillRunOutInDays: number | null = null;
    if (predictedFeedNeeded > 0) {
      remainingDays = remainingFeedKg / predictedFeedNeeded;
      feedWillRunOutInDays = Math.floor(remainingDays);
    }

    // Confidence based on how much observed data we could calibrate against
    let confidence: 'high' | 'medium' | 'low';
    if (observedDailyKg > 0) {
      confidence =
        currentAgeInDays >= 7 && Math.abs(calibrationFactor - 1) <= 0.25 ? 'high' : 'medium';
    } else {
      confidence = 'low';
    }

    // Generate insight message
    let insightMessage: string;
    if (feedWillRunOutInDays !== null) {
      if (feedWillRunOutInDays <= 3) {
        insightMessage = `Critical: Feed will run out in ${feedWillRunOutInDays} days`;
      } else if (feedWillRunOutInDays <= 7) {
        insightMessage = `Warning: Feed will run out in ${feedWillRunOutInDays} days`;
      } else {
        insightMessage = `Feed will last for approximately ${Math.floor(remainingDays)} days`;
      }
      insightMessage += ` (~${predictedFeedNeeded.toFixed(1)}kg/day, age ${currentAgeInDays}d).`;
    } else {
      insightMessage = 'Insufficient data for feed prediction';
    }

    return {
      batchId,
      currentLive,
      currentAgeInDays,
      avgFeedPerBirdPerDayKg,
      intakeG,
      observedDailyKg,
      calibrationFactor,
      remainingFeedKg,
      remainingDays,
      predictedFeedNeeded,
      feedWillRunOutInDays,
      confidence,
      insightMessage,
    };
  } catch (error) {
    console.error('Error calculating feed prediction:', error);
    return null;
  }
}
