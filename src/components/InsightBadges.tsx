'use client';

import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { AlertTriangle, TrendingUp, DollarSign, Activity, CalendarClock, CreditCard, ChevronDown, ChevronUp } from 'lucide-react';

type Variant = 'default' | 'secondary' | 'success' | 'danger';

function formatLabel(type: string): string {
  return type.replace(/_/g, ' ').replace(/\b\w/g, (l: string) => l.toUpperCase());
}

function getInsightStyle(insight: any): { variant: Variant; icon: ReactNode } {
  const v = insight.insight_value || {};
  let variant: Variant = 'secondary';
  let icon: ReactNode = null;
  switch (insight.insight_type) {
    case 'feed_prediction':
      if (v.feedWillRunOutInDays != null && v.feedWillRunOutInDays <= 7) {
        variant = 'danger';
        icon = <AlertTriangle className="h-3 w-3 mr-1" />;
      }
      break;
    case 'growth_projection':
      variant = 'default';
      icon = <TrendingUp className="h-3 w-3 mr-1" />;
      break;
    case 'pricing_suggestion':
      icon = <DollarSign className="h-3 w-3 mr-1" />;
      break;
    case 'order_profitability':
      if (v.isLowMargin) {
        variant = 'danger';
        icon = <AlertTriangle className="h-3 w-3 mr-1" />;
      } else if (v.isHighMargin) {
        variant = 'default';
        icon = <TrendingUp className="h-3 w-3 mr-1" />;
      }
      break;
    case 'feed_conversion':
      if (v.status === 'poor') {
        variant = 'danger';
        icon = <AlertTriangle className="h-3 w-3 mr-1" />;
      } else if (v.status === 'good') {
        variant = 'default';
        icon = <TrendingUp className="h-3 w-3 mr-1" />;
      }
      break;
    case 'mortality_alert':
      icon = <Activity className="h-3 w-3 mr-1" />;
      variant = v.status === 'alert' ? 'danger' : v.status === 'watch' ? 'secondary' : 'success';
      break;
    case 'harvest_timing':
      icon = <CalendarClock className="h-3 w-3 mr-1" />;
      variant = v.recommendation === 'sell_now' ? 'default' : 'secondary';
      break;
    case 'credit_risk':
      icon = <CreditCard className="h-3 w-3 mr-1" />;
      variant = v.riskLevel === 'high' ? 'danger' : v.riskLevel === 'medium' ? 'secondary' : 'success';
      break;
  }
  return { variant, icon };
}

/** Full human-readable description shown on hover (the insight's own message). */
function getInsightTitle(insight: any): string {
  const label = formatLabel(insight.insight_type || '');
  const v = insight.insight_value || {};
  if (typeof v.insightMessage === 'string' && v.insightMessage.trim()) {
    return v.insightMessage;
  }
  const extra: string[] = [];
  if (v.status) extra.push(`Status: ${v.status}`);
  if (v.riskLevel) extra.push(`Risk: ${v.riskLevel}`);
  if (v.recommendation) extra.push(`Recommendation: ${v.recommendation}`);
  if (v.feedWillRunOutInDays != null) extra.push(`Runs out in ${v.feedWillRunOutInDays} day(s)`);
  if (v.isLowMargin) extra.push('Low margin');
  if (v.isHighMargin) extra.push('High margin');
  return extra.length ? `${label} — ${extra.join(' · ')}` : label;
}

/** Short, concrete value surfaced on the badge itself (not just the type name). */
function getInsightSnippet(insight: any): string {
  const v = insight.insight_value || {};
  switch (insight.insight_type) {
    case 'feed_prediction':
      return v.feedWillRunOutInDays != null ? `${v.feedWillRunOutInDays}d feed left` : 'Feed ok';
    case 'growth_projection':
      return v.projectedWeightIn7Days != null
        ? `${Number(v.projectedWeightIn7Days).toFixed(2)}kg in 7d`
        : 'Growth';
    case 'pricing_suggestion':
      return v.suggestedUnitPrice != null
        ? `₦${Number(v.suggestedUnitPrice).toFixed(0)}/kg`
        : 'Pricing';
    case 'order_profitability':
      return v.marginPercent != null ? `${Number(v.marginPercent).toFixed(1)}% margin` : 'Margin';
    case 'feed_conversion':
      return v.feedConversionRatio != null
        ? `FCR ${Number(v.feedConversionRatio).toFixed(2)}`
        : 'FCR';
    case 'mortality_alert':
      return v.latestDailyRatePercent != null
        ? `${Number(v.latestDailyRatePercent).toFixed(2)}% today`
        : 'Mortality';
    case 'harvest_timing':
      if (v.recommendation === 'sell_now') return 'Sell now';
      return v.daysToOptimal != null ? `Hold ${v.daysToOptimal}d` : 'Timing';
    case 'credit_risk':
      return v.riskLevel ? `${formatLabel(v.riskLevel)} risk` : 'Risk';
    default:
      return formatLabel(insight.insight_type || '');
  }
}

interface InsightBadgeProps {
  batchId?: string;
  orderId?: string;
}

export default function InsightBadges({ batchId, orderId }: InsightBadgeProps) {
  const [insights, setInsights] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const fetchInsights = async () => {
      try {
        setLoading(true);
        let url = '/api/ai/recalculate';
        
        if (batchId) {
          url = `/api/ai/batch/${batchId}`;
        } else if (orderId) {
          url = `/api/ai/order/${orderId}`;
        }
        
        const response = await fetch(url);
        if (response.ok) {
          const data = await response.json();
          setInsights(data.insights || []);
        }
      } catch (error) {
        console.error('Error fetching insights:', error);
      } finally {
        setLoading(false);
      }
    };

    if (batchId || orderId) {
      fetchInsights();
    }
  }, [batchId, orderId]);

  useEffect(() => {
    if (!expanded) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setExpanded(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExpanded(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [expanded]);

  if (loading) {
    return (
      <div className="flex flex-wrap gap-1">
        <Badge variant="secondary" className="h-5">Loading...</Badge>
      </div>
    );
  }

  if (!insights.length) {
    return null;
  }

  const dangerCount = insights.filter((i) => getInsightStyle(i).variant === 'danger').length;

  return (
    <div className="relative" ref={containerRef}>
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        title={insights.map(getInsightTitle).join('\n')}
        className="inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-medium bg-gray-100 text-gray-800 dark:bg-slate-600 dark:text-slate-100 hover:bg-gray-200 dark:hover:bg-slate-500 transition-colors"
      >
        {dangerCount > 0 && <AlertTriangle className="h-3 w-3" />}
        {insights.length} insight{insights.length > 1 ? 's' : ''}
        {expanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
      </button>

      {expanded && (
        <div className="mt-1 flex flex-col gap-1 w-full">
          {insights.map((insight) => {
            const { variant, icon } = getInsightStyle(insight);
            return (
              <Badge
                key={insight.id}
                variant={variant}
                className="h-5 text-xs justify-start w-full"
                title={getInsightTitle(insight)}
              >
                {icon}
                <span className="truncate flex-1 text-left min-w-0">
                  {formatLabel(insight.insight_type)} · {getInsightSnippet(insight)}
                </span>
              </Badge>
            );
          })}
        </div>
      )}
    </div>
  );
}
