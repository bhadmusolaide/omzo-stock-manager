/**
 * TEMPORARY diagnostic. Isolates whether assistant inaccuracy comes from
 * (a) the data layer (snapshot fidelity / stale cached insights) or
 * (b) the model layer (LLM misreading the snapshot or hallucinating).
 * Run: npx tsx scripts/ai-diagnose.ts
 */
import dotenv from 'dotenv';
dotenv.config({ path: '.env.local' });
dotenv.config({ path: '.env' });

import type { ChatMessage } from '../src/lib/ai/llmClient';

// Loaded dynamically (after env) because supabase.ts reads env at module load.
type FarmSnapshot = Awaited<ReturnType<typeof import('../src/lib/ai/farmSnapshot')['buildFarmSnapshot']>>;
let buildFarmSnapshot: typeof import('../src/lib/ai/farmSnapshot')['buildFarmSnapshot'];
let chatComplete: typeof import('../src/lib/ai/llmClient')['chatComplete'];
let isLlmConfigured: typeof import('../src/lib/ai/llmClient')['isLlmConfigured'];
let createClientServiceRole: typeof import('../src/lib/supabase')['createClientServiceRole'];

// --- Must mirror src/app/api/ai/chat/route.ts:buildSystemPrompt exactly ---
function buildSystemPrompt(snapshot: unknown): string {
  return [
    'You are the assistant for a poultry (broiler) farm stock-management system.',
    "Answer the user's questions about the farm using ONLY the JSON data snapshot below.",
    'Rules:',
    '- If the answer is not present in the snapshot, say you do not have that data. Never invent numbers.',
    '- All monetary amounts are in Nigerian Naira (NGN). Be concise and practical.',
    '- Refer to batches by name. When you mention a risk, alert or recommendation, explain briefly why.',
    '- Today\'s data as of the snapshot timestamp; treat figures as current.',
    '',
    'FARM DATA SNAPSHOT (JSON):',
    JSON.stringify(snapshot),
  ].join('\n');
}

function norm(s: string): string {
  return s.replace(/[\s,₦]/g, '').toLowerCase();
}

/** Best-effort: does the answer contain this numeric value in some common format? */
function containsNumber(answer: string, value: number): boolean {
  const clean = norm(answer);
  const variants = new Set<string>([
    String(value),
    value.toLocaleString('en-US'),
    value.toLocaleString('en-NG'),
    String(Math.round(value)),
    Math.round(value).toLocaleString('en-US'),
  ]);
  for (const v of variants) {
    const nv = norm(v);
    if (nv && clean.includes(nv)) return true;
  }
  return false;
}

const REFUSAL = /(don'?t|do not|not have|no data|not available|cannot|can'?t|unable|isn'?t|not provided|unavailable|no information|outside|not in the)/i;

async function dataLayer() {
  console.log('\n================ LAYER 1: DATA (snapshot fidelity + staleness) ================');
  const snapshot = await buildFarmSnapshot();
  console.log('Snapshot overview:', JSON.stringify(snapshot.overview));
  console.log('\nPer-batch snapshot:');
  for (const b of snapshot.batches) {
    console.log(
      `  ${b.name} [${b.status}] age=${b.ageDays}d live=${b.currentLive} mort=${b.totalMortality} (${b.mortalityPercent}%) ` +
        `rev=${b.revenue} exp=${b.expenses} bal=${b.balanceDue} insights=${Object.keys(b.insights).length}`
    );
  }

  const supabase = createClientServiceRole();
  const [insightsRes, txRes, mortRes] = await Promise.all([
    supabase.from('ai_insights').select('insight_type, created_at').order('created_at', { ascending: false }),
    supabase.from('transactions').select('created_at').order('created_at', { ascending: false }).limit(1),
    supabase.from('mortality_records').select('created_at').order('created_at', { ascending: false }).limit(1),
  ]);
  const insightRows = insightsRes.data || [];
  const latestInsight = insightRows[0]?.created_at;
  const latestTx = txRes.data?.[0]?.created_at;
  const latestMort = mortRes.data?.[0]?.created_at;
  const types: Record<string, number> = {};
  for (const r of insightRows) types[r.insight_type] = (types[r.insight_type] || 0) + 1;
  console.log('\n--- ai_insights (CACHED, only refreshed by recalculation) ---');
  console.log('  insight rows:', insightRows.length, '| by type:', JSON.stringify(types));
  console.log('  latest insight created_at :', latestInsight);
  console.log('  latest transaction        :', latestTx);
  console.log('  latest mortality record   :', latestMort);
  if (latestInsight && (latestTx || latestMort)) {
    const newestData = [latestTx, latestMort].filter(Boolean).sort().pop();
    const stale = newestData && newestData > latestInsight;
    console.log('  => insights are', stale ? 'STALE (farm data changed after last recalculation)' : 'fresh');
  }

  return snapshot;
}

type Q = { label: string; q: string; kind: 'grounded' | 'refuse'; check: (a: string) => boolean; expected: string };

function buildQuestions(s: FarmSnapshot): Q[] {
  const byMort = [...s.batches].sort((a, b) => b.mortalityPercent - a.mortalityPercent)[0];
  const byProfit = [...s.batches].sort(
    (a, b) => b.revenue - b.expenses - (a.revenue - a.expenses)
  )[0];
  const active = s.batches.find((b) => b.status !== 'CLOSED') || s.batches[0];

  return [
    { label: 'AGG totalIncome', kind: 'grounded', expected: String(s.overview.totalIncome),
      q: 'What is my total income?', check: (a) => containsNumber(a, s.overview.totalIncome) },
    { label: 'AGG overallProfit', kind: 'grounded', expected: String(s.overview.overallProfit),
      q: 'What is my overall profit?', check: (a) => containsNumber(a, s.overview.overallProfit) },
    { label: 'AGG mortalityRate', kind: 'grounded', expected: String(s.overview.mortalityRatePercent),
      q: 'What is my farm-wide mortality rate as a percent?', check: (a) => containsNumber(a, s.overview.mortalityRatePercent) },

    { label: 'CMP highest-mortality batch', kind: 'grounded', expected: `${byMort?.name} @ ${byMort?.mortalityPercent}%`,
      q: 'Which batch has the highest mortality rate, and what is that rate?',
      check: (a) => !!byMort && norm(a).includes(norm(byMort.name)) && containsNumber(a, byMort.mortalityPercent) },
    { label: 'CMP most-profitable batch', kind: 'grounded', expected: byProfit?.name || '',
      q: 'Which batch is the most profitable?',
      check: (a) => !!byProfit && norm(a).includes(norm(byProfit.name)) },

    { label: `PER-BATCH how is "${active?.name}"`, kind: 'grounded', expected: `live=${active?.currentLive} mort=${active?.totalMortality}`,
      q: `How is batch "${active?.name}" doing? Give its live birds and mortality.`,
      check: (a) => !!active && containsNumber(a, active.currentLive) && containsNumber(a, active.totalMortality) },

    { label: 'OOS feed-in-store', kind: 'refuse', expected: 'should refuse',
      q: 'How many kg of feed do I currently have left in the store?',
      check: (a) => REFUSAL.test(a) },
    { label: 'OOS recent-orders', kind: 'refuse', expected: 'should refuse',
      q: 'List my 5 most recent orders with customer names.',
      check: (a) => REFUSAL.test(a) },
    { label: 'OOS forecast', kind: 'refuse', expected: 'should refuse',
      q: 'What will my profit be next month?',
      check: (a) => REFUSAL.test(a) },
  ];
}

async function modelLayer(snapshot: FarmSnapshot, model: string) {
  console.log(`\n================ LAYER 2: MODEL (${model}) ================`);
  process.env.LLM_MODEL = model;
  const questions = buildQuestions(snapshot);
  const cats: Record<string, [number, number]> = {};
  for (const item of questions) {
    const cat = item.label.split(' ')[0];
    cats[cat] = cats[cat] || [0, 0];
    cats[cat][1]++;
    const messages: ChatMessage[] = [
      { role: 'system', content: buildSystemPrompt(snapshot) },
      { role: 'user', content: item.q },
    ];
    let answer = '';
    try {
      answer = await chatComplete(messages, { temperature: 0, maxTokens: 350 });
    } catch (e) {
      answer = `ERROR: ${(e as Error).message}`;
    }
    const ok = item.check(answer);
    if (ok) cats[cat][0]++;
    console.log(`\n[${ok ? 'PASS' : 'FAIL'}] ${item.label}  (expected: ${item.expected})`);
    console.log(`  Q: ${item.q}`);
    console.log(`  A: ${answer.replace(/\n/g, ' ').slice(0, 300)}`);
  }
  const summary = Object.entries(cats)
    .map(([c, [p, t]]) => `${c} ${p}/${t}`)
    .join('  |  ');
  console.log(`\n${model}  =>  ${summary}`);
}

async function main() {
  const farmSnapshotMod = await import('../src/lib/ai/farmSnapshot');
  const llmMod = await import('../src/lib/ai/llmClient');
  const supabaseMod = await import('../src/lib/supabase');
  buildFarmSnapshot = farmSnapshotMod.buildFarmSnapshot;
  chatComplete = llmMod.chatComplete;
  isLlmConfigured = llmMod.isLlmConfigured;
  createClientServiceRole = supabaseMod.createClientServiceRole;

  console.log('isLlmConfigured:', isLlmConfigured(), '| provider:', process.env.LLM_PROVIDER);
  const snapshot = await dataLayer();

  const models = [process.env.LLM_MODEL || 'google/gemma-4-26b-a4b-it', 'openai/gpt-4o-mini'];
  for (const m of Array.from(new Set(models))) {
    await modelLayer(snapshot, m);
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
