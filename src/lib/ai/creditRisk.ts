import { createClientServiceRole } from '@/lib/supabase';

export interface CreditRiskOrderInput {
  totalAmount: number;
  amountPaid: number;
  balanceDue: number;
  paymentStatus: string;
  orderDate: string;
}

export interface CustomerPaymentHistory {
  priorOrdersCount: number;
  priorAvgDaysToPay: number | null;
  priorOverdueCount: number;
}

export interface CreditRiskAnalysis {
  riskScore: number;
  riskLevel: 'low' | 'medium' | 'high';
  isAtRisk: boolean;
  daysOutstanding: number;
  paymentRatio: number;
}

const HIGH_RISK_THRESHOLD = 60;
const MEDIUM_RISK_THRESHOLD = 35;
const OVERDUE_DAYS = 30;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function daysSince(dateIso: string, now: Date): number {
  const time = new Date(dateIso).getTime();
  if (Number.isNaN(time)) return 0;
  return Math.max(0, Math.floor((now.getTime() - time) / (1000 * 60 * 60 * 24)));
}

/**
 * Score how likely an outstanding order is to be paid late.
 *
 * The score blends three signals:
 *  - how long the balance has been unpaid,
 *  - how little of the order has been paid so far,
 *  - the customer's own track record (average days-to-pay and past overdues).
 * Paid orders carry no risk.
 */
export function computeCreditRisk(
  order: CreditRiskOrderInput,
  history: CustomerPaymentHistory,
  now: Date = new Date()
): CreditRiskAnalysis {
  const daysOutstanding = daysSince(order.orderDate, now);
  const totalAmount = order.totalAmount || 0;
  const paymentRatio = totalAmount > 0 ? clamp((order.amountPaid || 0) / totalAmount, 0, 1) : 0;

  if ((order.balanceDue || 0) <= 0) {
    return { riskScore: 0, riskLevel: 'low', isAtRisk: false, daysOutstanding, paymentRatio };
  }

  const ageScore = clamp(daysOutstanding / 60, 0, 1) * 50;
  const unpaidScore = (1 - paymentRatio) * 30;

  const historyBase =
    history.priorAvgDaysToPay !== null ? clamp(history.priorAvgDaysToPay / 45, 0, 1) * 15 : 7.5;
  const overdueBump = (clamp(history.priorOverdueCount, 0, 3) / 3) * 5;
  const historyScore = clamp(historyBase + overdueBump, 0, 20);

  const riskScore = clamp(Math.round(ageScore + unpaidScore + historyScore), 0, 100);
  const riskLevel: CreditRiskAnalysis['riskLevel'] =
    riskScore >= HIGH_RISK_THRESHOLD ? 'high' : riskScore >= MEDIUM_RISK_THRESHOLD ? 'medium' : 'low';

  return {
    riskScore,
    riskLevel,
    isAtRisk: riskLevel !== 'low',
    daysOutstanding,
    paymentRatio,
  };
}

export interface CreditRiskInsight {
  orderId: string;
  batchId: string | null;
  customerName: string;
  totalAmount: number;
  balanceDue: number;
  paymentRatio: number;
  daysOutstanding: number;
  riskScore: number;
  riskLevel: 'low' | 'medium' | 'high';
  isAtRisk: boolean;
  projectedDaysToPay: number | null;
  priorOrdersCount: number;
  priorAvgDaysToPay: number | null;
  priorOverdueCount: number;
  insightMessage: string;
}

/**
 * Assess the collection risk of a single order, using the customer's past
 * orders (matched by name) to personalise the score.
 */
export async function calculateCreditRisk(orderId: string): Promise<CreditRiskInsight | null> {
  try {
    const supabase = createClientServiceRole();

    const { data: order, error: orderError } = await supabase
      .from('orders')
      .select(
        'id, order_number, customer_name, order_date, total_amount, amount_paid, balance_due, payment_status, linked_batch_id, updated_at'
      )
      .eq('id', orderId)
      .single();

    if (orderError || !order) {
      console.error('Error fetching order for credit risk:', orderError);
      return null;
    }

    const { data: customerOrders, error: historyError } = await supabase
      .from('orders')
      .select('id, order_date, updated_at, total_amount, balance_due, payment_status')
      .eq('customer_name', order.customer_name)
      .eq('is_deleted', false)
      .neq('id', orderId);

    if (historyError) {
      console.warn('Could not fetch customer history for credit risk:', historyError);
    }

    const now = new Date();
    const prior = customerOrders || [];

    const paidOrders = prior.filter((o: any) => o.payment_status === 'PAID');
    const daysToPayValues = paidOrders
      .map((o: any) => daysSince(o.order_date, new Date(o.updated_at)))
      .filter((d: number) => d > 0);

    const priorAvgDaysToPay =
      daysToPayValues.length > 0
        ? daysToPayValues.reduce((sum: number, d: number) => sum + d, 0) / daysToPayValues.length
        : null;

    const priorOverdueCount = prior.filter(
      (o: any) => (o.balance_due || 0) > 0 && daysSince(o.order_date, now) > OVERDUE_DAYS
    ).length;

    const history: CustomerPaymentHistory = {
      priorOrdersCount: prior.length,
      priorAvgDaysToPay,
      priorOverdueCount,
    };

    const analysis = computeCreditRisk(
      {
        totalAmount: order.total_amount || 0,
        amountPaid: order.amount_paid || 0,
        balanceDue: order.balance_due || 0,
        paymentStatus: order.payment_status,
        orderDate: order.order_date,
      },
      history,
      now
    );

    const projectedDaysToPay =
      (order.balance_due || 0) <= 0
        ? null
        : priorAvgDaysToPay !== null
          ? Math.max(analysis.daysOutstanding, Math.round(priorAvgDaysToPay))
          : analysis.daysOutstanding + 14;

    let insightMessage: string;
    if ((order.balance_due || 0) <= 0) {
      insightMessage = `${order.customer_name} is fully paid.`;
    } else if (analysis.riskLevel === 'high') {
      insightMessage =
        `High collection risk: ₦${(order.balance_due || 0).toFixed(2)} outstanding for ` +
        `${analysis.daysOutstanding} day(s) (${(analysis.paymentRatio * 100).toFixed(0)}% paid). ` +
        `Contact ${order.customer_name} to recover payment.`;
    } else if (analysis.riskLevel === 'medium') {
      insightMessage =
        `Medium collection risk: ₦${(order.balance_due || 0).toFixed(2)} outstanding for ` +
        `${analysis.daysOutstanding} day(s). Follow up with ${order.customer_name}.`;
    } else {
      insightMessage =
        `Low collection risk: ₦${(order.balance_due || 0).toFixed(2)} outstanding, ` +
        `${analysis.daysOutstanding} day(s) old.`;
    }

    return {
      orderId: order.id,
      batchId: order.linked_batch_id ?? null,
      customerName: order.customer_name,
      totalAmount: order.total_amount || 0,
      balanceDue: order.balance_due || 0,
      paymentRatio: analysis.paymentRatio,
      daysOutstanding: analysis.daysOutstanding,
      riskScore: analysis.riskScore,
      riskLevel: analysis.riskLevel,
      isAtRisk: analysis.isAtRisk,
      projectedDaysToPay,
      priorOrdersCount: history.priorOrdersCount,
      priorAvgDaysToPay,
      priorOverdueCount: history.priorOverdueCount,
      insightMessage,
    };
  } catch (error) {
    console.error('Error calculating credit risk:', error);
    return null;
  }
}
