import { createClientServiceRole } from '@/lib/supabase';
import { calculateFeedPrediction } from './feedPrediction';
import { calculateGrowthProjection } from './growthProjection';
import { calculatePricingSuggestion } from './pricingSuggestion';
import { calculateOrderProfitability } from './orderProfitability';
import { calculateFeedConversion } from './feedConversion';
import { calculateMortalityAlert } from './mortalityAlert';
import { calculateHarvestTiming } from './harvestTiming';
import { calculateCreditRisk } from './creditRisk';

export interface AIInsight {
  id?: string;
  related_batch_id?: string | null;
  insight_type: string;
  insight_value: any;
  created_at?: string;
}

/**
 * Run an async task over a list of items, keeping at most `limit` tasks in
 * flight at once.
 */
async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  task: (item: T) => Promise<void>
): Promise<void> {
  if (items.length === 0) return;

  let cursor = 0;
  const workerCount = Math.min(Math.max(1, limit), items.length);

  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < items.length) {
      const current = items[cursor++];
      await task(current);
    }
  });

  await Promise.all(workers);
}

/**
 * Recalculate all AI insights for all batches and orders
 */
export async function recalculateAllInsights(): Promise<{ success: boolean; message: string }> {
  try {
    const supabase = createClientServiceRole();
    
    // Get all active batches
    const { data: batches, error: batchesError } = await supabase
      .from('batches')
      .select('id')
      .eq('is_deleted', false)
      .neq('status', 'CLOSED');
    
    if (batchesError) {
      throw new Error(`Error fetching batches: ${batchesError.message}`);
    }
    
    // Get all orders
    const { data: orders, error: ordersError } = await supabase
      .from('orders')
      .select('id')
      .eq('is_deleted', false);
    
    if (ordersError) {
      throw new Error(`Error fetching orders: ${ordersError.message}`);
    }
    
    // Process every batch and order with bounded concurrency so a large farm
    // does not run the whole recalculation one record at a time (while still
    // avoiding an unbounded stampede of database requests).
    await runWithConcurrency(
      batches.map((b: { id: string }) => b.id),
      5,
      processBatchInsights
    );
    await runWithConcurrency(
      orders.map((o: { id: string }) => o.id),
      5,
      processOrderInsights
    );
    
    return { success: true, message: `Processed insights for ${batches.length} batches and ${orders.length} orders` };
  } catch (error) {
    console.error('Error recalculating all insights:', error);
    return { success: false, message: `Error: ${error instanceof Error ? error.message : 'Unknown error'}` };
  }
}

/**
 * Process AI insights for a specific batch
 */
export async function processBatchInsights(batchId: string): Promise<void> {
  try {
    // Calculate all batch-related insights
    const feedPrediction = await calculateFeedPrediction(batchId);
    const growthProjection = await calculateGrowthProjection(batchId);
    const pricingSuggestion = await calculatePricingSuggestion(batchId);
    const feedConversion = await calculateFeedConversion(batchId);
    const mortalityAlert = await calculateMortalityAlert(batchId);
    const harvestTiming = await calculateHarvestTiming(batchId);
    
    // Save insights to database
    const insightsToSave: AIInsight[] = [];
    
    if (feedPrediction) {
      insightsToSave.push({
        related_batch_id: batchId,
        insight_type: 'feed_prediction',
        insight_value: feedPrediction
      });
    }
    
    if (growthProjection) {
      insightsToSave.push({
        related_batch_id: batchId,
        insight_type: 'growth_projection',
        insight_value: growthProjection
      });
    }
    
    if (pricingSuggestion) {
      insightsToSave.push({
        related_batch_id: batchId,
        insight_type: 'pricing_suggestion',
        insight_value: pricingSuggestion
      });
    }
    
    if (feedConversion) {
      insightsToSave.push({
        related_batch_id: batchId,
        insight_type: 'feed_conversion',
        insight_value: feedConversion
      });
    }
    
    if (mortalityAlert) {
      insightsToSave.push({
        related_batch_id: batchId,
        insight_type: 'mortality_alert',
        insight_value: mortalityAlert
      });
    }
    
    if (harvestTiming) {
      insightsToSave.push({
        related_batch_id: batchId,
        insight_type: 'harvest_timing',
        insight_value: harvestTiming
      });
    }
    
    // Save insights to database
    if (insightsToSave.length > 0) {
      const supabase = createClientServiceRole();
      
      // Delete existing insights for this batch
      await supabase
        .from('ai_insights')
        .delete()
        .eq('related_batch_id', batchId);
      
      // Insert new insights
      const { error } = await supabase
        .from('ai_insights')
        .insert(insightsToSave);
      
      if (error) {
        console.error('Error saving batch insights:', error);
      }
    }
  } catch (error) {
    console.error(`Error processing batch insights for ${batchId}:`, error);
  }
}

/**
 * Process AI insights for a specific order.
 *
 * Order insights are keyed by the order id stored inside `insight_value`
 * (there is no order column on `ai_insights`). Previously they were keyed by
 * `related_batch_id`, so two orders sharing a batch — or both having no batch —
 * would overwrite each other. A single delete + a single bulk insert also
 * replaces the previous per-type round trips.
 */
export async function processOrderInsights(orderId: string): Promise<void> {
  try {
    const orderProfitability = await calculateOrderProfitability(orderId);
    const creditRisk = await calculateCreditRisk(orderId);

    const insightsToSave: AIInsight[] = [];

    if (orderProfitability) {
      insightsToSave.push({
        related_batch_id: orderProfitability.batchId,
        insight_type: 'order_profitability',
        insight_value: orderProfitability
      });
    }

    if (creditRisk) {
      insightsToSave.push({
        related_batch_id: creditRisk.batchId,
        insight_type: 'credit_risk',
        insight_value: creditRisk
      });
    }

    if (insightsToSave.length === 0) return;

    const supabase = createClientServiceRole();

    // Clear this order's previous insights by matching the order id embedded
    // in the JSON payload, so sibling orders are left untouched.
    const { error: deleteError } = await supabase
      .from('ai_insights')
      .delete()
      .in('insight_type', ['order_profitability', 'credit_risk'])
      .filter('insight_value->>orderId', 'eq', orderId);

    if (deleteError) {
      console.error('Error clearing order insights:', deleteError);
    }

    const { error } = await supabase.from('ai_insights').insert(insightsToSave);

    if (error) {
      console.error('Error saving order insights:', error);
    }
  } catch (error) {
    console.error(`Error processing order insights for ${orderId}:`, error);
  }
}

/**
 * Get top insights for dashboard display
 */
export async function getTopInsights(limit: number = 3): Promise<AIInsight[]> {
  try {
    const supabase = createClientServiceRole();
    
    const { data: insights, error } = await supabase
      .from('ai_insights')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(limit);
    
    if (error) {
      throw new Error(`Error fetching insights: ${error.message}`);
    }
    
    return insights || [];
  } catch (error) {
    console.error('Error getting top insights:', error);
    return [];
  }
}

/**
 * Get insights for a specific batch
 */
export async function getBatchInsights(batchId: string): Promise<AIInsight[]> {
  try {
    const supabase = createClientServiceRole();
    
    const { data: insights, error } = await supabase
      .from('ai_insights')
      .select('*')
      .eq('related_batch_id', batchId)
      .order('created_at', { ascending: false });
    
    if (error) {
      throw new Error(`Error fetching batch insights: ${error.message}`);
    }
    
    return insights || [];
  } catch (error) {
    console.error(`Error getting insights for batch ${batchId}:`, error);
    return [];
  }
}