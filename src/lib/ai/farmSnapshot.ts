import { createClientServiceRole } from '@/lib/supabase';
import { getBatchAgeInDays } from '@/utils/calculations';

/**
 * A compact, read-only snapshot of the farm used to ground the natural-language
 * assistant. Because every fact the assistant is allowed to state lives here,
 * the LLM answers from real computed data instead of guessing.
 */
export interface FarmSnapshot {
  generatedAt: string;
  currency: string;
  overview: {
    activeBatchCount: number;
    totalIncome: number;
    totalExpenses: number;
    overallProfit: number;
    mortalityRatePercent: number;
    outstandingOrderBalance: number;
  };
  batches: Array<{
    id: string;
    name: string;
    status: string;
    ageDays: number;
    initialBirds: number;
    currentLive: number;
    totalMortality: number;
    mortalityPercent: number;
    revenue: number;
    expenses: number;
    balanceDue: number;
    /** Per insight type, only the human-readable message (keeps tokens low). */
    insights: Record<string, string>;
  }>;
  riskyOrders: Array<{
    orderId: string;
    customerName: string;
    balanceDue: number;
    daysOutstanding: number;
    riskLevel: string;
    riskScore: number;
    summary: string;
  }>;
}

function num(value: unknown): number {
  const parsed = typeof value === 'number' ? value : parseFloat(String(value ?? 0));
  return Number.isFinite(parsed) ? parsed : 0;
}

function round(value: number, decimals = 2): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export async function buildFarmSnapshot(): Promise<FarmSnapshot> {
  const supabase = createClientServiceRole();

  const [batchesResult, insightsResult] = await Promise.all([
    supabase
      .from('batches')
      .select(
        `
        id,
        name,
        status,
        start_date,
        current_live,
        initial_chick_count,
        doc_purchased_count,
        doc_free_count,
        total_mortality,
        feed_purchases (kg, total_cost, is_deleted),
        orders (total_amount, balance_due, payment_status),
        transactions (type, amount)
      `
      )
      .eq('is_deleted', false),
    supabase.from('ai_insights').select('related_batch_id, insight_type, insight_value'),
  ]);

  if (batchesResult.error) {
    throw new Error(`Error fetching batches for snapshot: ${batchesResult.error.message}`);
  }
  if (insightsResult.error) {
    throw new Error(`Error fetching insights for snapshot: ${insightsResult.error.message}`);
  }

  const batches = batchesResult.data || [];
  const insights = insightsResult.data || [];

  // Group insights by batch so each batch summary can carry its computed signals.
  // Only the human-readable message per insight type is kept: the raw numeric
  // blobs (with repeated batch ids and verbose floats) were ~82% of the per-turn
  // token cost, and the message carries the same actionable meaning.
  const insightsByBatch = new Map<string, Record<string, string>>();
  const riskyOrders: FarmSnapshot['riskyOrders'] = [];

  for (const insight of insights) {
    const value: any = insight.insight_value || {};

    if (insight.related_batch_id) {
      const bucket = insightsByBatch.get(insight.related_batch_id) || {};
      if (typeof value.insightMessage === 'string') {
        bucket[insight.insight_type] = value.insightMessage;
      }
      insightsByBatch.set(insight.related_batch_id, bucket);
    }

    if (insight.insight_type === 'credit_risk') {
      if (value.isAtRisk) {
        riskyOrders.push({
          orderId: value.orderId,
          customerName: value.customerName,
          balanceDue: round(num(value.balanceDue)),
          daysOutstanding: num(value.daysOutstanding),
          riskLevel: value.riskLevel,
          riskScore: num(value.riskScore),
          summary: value.insightMessage,
        });
      }
    }
  }

  riskyOrders.sort((a, b) => b.riskScore - a.riskScore);

  let totalIncome = 0;
  let totalExpenses = 0;
  let totalBirds = 0;
  let totalMortality = 0;
  let outstandingOrderBalance = 0;

  const batchSummaries = batches.map((b: any) => {
    const revenue = (b.orders || []).reduce(
      (sum: number, o: any) => sum + num(o.total_amount),
      0
    );
    const expenses = (b.transactions || [])
      .filter((t: any) => t.type === 'DEBIT')
      .reduce((sum: number, t: any) => sum + num(t.amount), 0);
    const balanceDue = (b.orders || [])
      .filter((o: any) => o.payment_status !== 'PAID')
      .reduce((sum: number, o: any) => sum + num(o.balance_due), 0);

    const initialBirds = (b.doc_purchased_count || 0) + (b.doc_free_count || 0);
    const mortality = b.total_mortality || 0;

    totalIncome += revenue;
    totalExpenses += expenses;
    totalBirds += initialBirds;
    totalMortality += mortality;
    outstandingOrderBalance += balanceDue;

    return {
      id: b.id,
      name: b.name,
      status: b.status,
      ageDays: getBatchAgeInDays(b.start_date),
      initialBirds,
      currentLive: b.current_live || 0,
      totalMortality: mortality,
      mortalityPercent: initialBirds > 0 ? round((mortality / initialBirds) * 100) : 0,
      revenue: round(revenue),
      expenses: round(expenses),
      balanceDue: round(balanceDue),
      insights: insightsByBatch.get(b.id) || {},
    };
  });

  return {
    generatedAt: new Date().toISOString(),
    currency: 'NGN',
    overview: {
      activeBatchCount: batches.filter((b: any) => b.status !== 'CLOSED').length,
      totalIncome: round(totalIncome),
      totalExpenses: round(totalExpenses),
      overallProfit: round(totalIncome - totalExpenses),
      mortalityRatePercent: totalBirds > 0 ? round((totalMortality / totalBirds) * 100) : 0,
      outstandingOrderBalance: round(outstandingOrderBalance),
    },
    batches: batchSummaries,
    riskyOrders: riskyOrders.slice(0, 10),
  };
}
