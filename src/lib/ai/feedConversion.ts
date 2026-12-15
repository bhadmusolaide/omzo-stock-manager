import { createClientServiceRole } from '@/lib/supabase';
import { calculateFCR } from '@/utils/calculations';

export interface FeedConversionInsight {
  batchId: string;
  totalFeedConsumedKg: number;
  totalWeightGainKg: number;
  feedConversionRatio: number;
  targetFcr: number;
  status: 'good' | 'average' | 'poor' | 'unknown';
  insightMessage: string;
}

/** Typical broiler feed-conversion benchmark by market age. */
export const TARGET_FCR = 1.6;
const DAY_OLD_CHICK_WEIGHT_KG = 0.042;

function classify(fcr: number): 'good' | 'average' | 'poor' | 'unknown' {
  if (fcr <= 0) return 'unknown';
  if (fcr <= 1.7) return 'good';
  if (fcr <= 2.0) return 'average';
  return 'poor';
}

/**
 * Calculate the Feed Conversion Ratio (FCR) for a batch:
 * total feed consumed divided by total live weight gained.
 * A lower FCR means the flock is converting feed to meat more efficiently.
 */
export async function calculateFeedConversion(
  batchId: string
): Promise<FeedConversionInsight | null> {
  try {
    const supabase = createClientServiceRole();

    const { data: batch, error: batchError } = await supabase
      .from('batches')
      .select(`
        id,
        current_live,
        initial_chick_count,
        total_weight_kg,
        feed_usages (kg, is_deleted)
      `)
      .eq('id', batchId)
      .single();

    if (batchError || !batch) {
      console.error('Error fetching batch for feed conversion:', batchError);
      return null;
    }

    const totalFeedConsumedKg = (batch.feed_usages || [])
      .filter((u: any) => !u.is_deleted)
      .reduce((sum: number, u: any) => sum + (u.kg || 0), 0);

    const initialBirds = batch.initial_chick_count || batch.current_live || 0;
    const initialWeightKg = DAY_OLD_CHICK_WEIGHT_KG * initialBirds;
    const totalWeightGainKg = Math.max(0, (batch.total_weight_kg || 0) - initialWeightKg);

    const feedConversionRatio = calculateFCR(totalFeedConsumedKg, totalWeightGainKg);
    const status = classify(feedConversionRatio);

    let insightMessage: string;
    switch (status) {
      case 'good':
        insightMessage = `FCR ${feedConversionRatio.toFixed(2)} — efficient (target ${TARGET_FCR}).`;
        break;
      case 'average':
        insightMessage = `FCR ${feedConversionRatio.toFixed(2)} — acceptable but above target ${TARGET_FCR}.`;
        break;
      case 'poor':
        insightMessage = `FCR ${feedConversionRatio.toFixed(2)} — poor, above target ${TARGET_FCR}. Review feed quality and health.`;
        break;
      default:
        insightMessage = 'Insufficient data for FCR calculation';
    }

    return {
      batchId,
      totalFeedConsumedKg,
      totalWeightGainKg,
      feedConversionRatio,
      targetFcr: TARGET_FCR,
      status,
      insightMessage,
    };
  } catch (error) {
    console.error('Error calculating feed conversion:', error);
    return null;
  }
}
