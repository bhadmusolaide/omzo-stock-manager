import { NextRequest, NextResponse } from 'next/server';
import { createClientServiceRole } from '@/lib/supabase';
import { processBatchInsights } from '@/lib/ai/aiService';
import { z } from 'zod';

const createMortalitySchema = z.object({
  date: z.string().refine((date) => !isNaN(Date.parse(date)), 'Invalid date').optional(),
  count: z.number().int().min(0, 'Count cannot be negative'),
  notes: z.string().optional(),
});

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const supabase = createClientServiceRole();

    const { data: records, error } = await supabase
      .from('mortality_records')
      .select('*')
      .eq('batch_id', id)
      .order('date', { ascending: false });

    if (error) throw error;

    const transformed = (records || []).map((r) => ({
      id: r.id,
      batchId: r.batch_id,
      date: r.date,
      count: r.count,
      notes: r.notes,
      createdAt: r.created_at,
    }));

    return NextResponse.json({ records: transformed });
  } catch (error) {
    console.error('Error fetching mortality records:', error);
    return NextResponse.json({ error: 'Failed to fetch mortality records' }, { status: 500 });
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const body = await request.json();
    const validatedData = createMortalitySchema.parse(body);

    const supabase = createClientServiceRole();

    // Verify batch exists
    const { data: batch, error: batchError } = await supabase
      .from('batches')
      .select('id, initial_chick_count')
      .eq('id', id)
      .eq('is_deleted', false)
      .maybeSingle();

    if (batchError) throw batchError;
    if (!batch) {
      return NextResponse.json({ error: 'Batch not found' }, { status: 404 });
    }

    const recordDate = validatedData.date
      ? new Date(validatedData.date).toISOString()
      : new Date().toISOString();

    const { data: record, error } = await supabase
      .from('mortality_records')
      .insert({
        batch_id: id,
        date: recordDate,
        count: validatedData.count,
        notes: validatedData.notes ?? null,
        created_at: new Date().toISOString(),
      })
      .select()
      .single();

    if (error) throw error;

    // Recompute the batch totals from the recorded mortality so the derived
    // live count stays consistent with the log.
    const { data: allRecords } = await supabase
      .from('mortality_records')
      .select('count')
      .eq('batch_id', id);
    const totalMortality = (allRecords || []).reduce((sum, r) => sum + (r.count || 0), 0);

    const { data: processingData } = await supabase
      .from('processing_events')
      .select('live_birds_processed')
      .eq('batch_id', id);
    const totalProcessed = (processingData || []).reduce(
      (sum, e) => sum + (e.live_birds_processed || 0),
      0
    );

    const initialCount = batch.initial_chick_count || 0;
    const currentLive = Math.max(0, initialCount - totalMortality - totalProcessed);

    await supabase
      .from('batches')
      .update({
        total_mortality: totalMortality,
        current_live: currentLive,
        updated_at: new Date().toISOString(),
      })
      .eq('id', id);

    // Refresh the batch insights so the mortality early-warning reflects the
    // newly recorded data.
    await processBatchInsights(id);

    return NextResponse.json(
      {
        record: {
          id: record.id,
          batchId: record.batch_id,
          date: record.date,
          count: record.count,
          notes: record.notes,
          createdAt: record.created_at,
        },
        batch: {
          id,
          totalMortality,
          currentLive,
        },
      },
      { status: 201 }
    );
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: error.issues }, { status: 400 });
    }
    console.error('Error recording mortality:', error);
    return NextResponse.json({ error: 'Failed to record mortality' }, { status: 500 });
  }
}
