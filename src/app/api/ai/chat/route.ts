import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createClientServiceRole } from '@/lib/supabase';
import { getServerUser } from '@/lib/serverAuth';
import { buildFarmSnapshot } from '@/lib/ai/farmSnapshot';
import {
  chatComplete,
  isLlmConfigured,
  LlmNotConfiguredError,
  type ChatMessage,
} from '@/lib/ai/llmClient';

/** How many prior messages to resend as context, keeping token usage bounded. */
const HISTORY_LIMIT = 6;

const chatSchema = z.object({
  message: z.string().min(1, 'Message is required').max(2000, 'Message is too long'),
  conversationId: z.string().uuid().nullish(),
});

function buildSystemPrompt(snapshot: unknown): string {
  return [
    'You are the assistant for a poultry (broiler) farm stock-management system.',
    "Answer the user's questions about the farm using ONLY the JSON data snapshot below.",
    'Rules:',
    '- If the answer is not present in the snapshot, say you do not have that data. Never invent numbers.',
    '- All monetary amounts are in Nigerian Naira (NGN). Be concise and practical.',
    '- Refer to batches by name. When you mention a risk, alert or recommendation, explain briefly why.',
    '- Today\'s data as of the snapshot timestamp; treat figures as current.',
    '- Write in clean plain text: short sentences and simple "- " bullet lines. Do not use markdown symbols such as asterisks, #, or backticks.',
    '',
    'FARM DATA SNAPSHOT (JSON):',
    JSON.stringify(snapshot),
  ].join('\n');
}

export async function POST(request: NextRequest) {
  try {
    const user = await getServerUser();
    if (!user) {
      return NextResponse.json({ error: 'Please sign in to use the assistant.' }, { status: 401 });
    }

    const body = await request.json();
    const { message, conversationId } = chatSchema.parse(body);

    if (!isLlmConfigured()) {
      return NextResponse.json(
        {
          error:
            'The AI assistant is not configured yet. Add LLM_API_KEY (and optionally LLM_PROVIDER / LLM_MODEL) to the environment.',
        },
        { status: 503 }
      );
    }

    const supabase = createClientServiceRole();

    // Resolve the conversation, creating it on the first message of a new chat.
    let convId = conversationId;
    if (convId) {
      const { data: existing } = await supabase
        .from('chat_conversations')
        .select('id')
        .eq('id', convId)
        .eq('user_id', user.id)
        .maybeSingle();
      if (!existing) {
        return NextResponse.json({ error: 'Conversation not found' }, { status: 404 });
      }
    } else {
      const { data: created, error: createError } = await supabase
        .from('chat_conversations')
        .insert({ user_id: user.id, title: message.trim().slice(0, 60) })
        .select('id')
        .single();
      if (createError || !created) {
        console.error('Failed to create conversation:', createError);
        return NextResponse.json({ error: 'Failed to start a conversation' }, { status: 500 });
      }
      convId = created.id;
    }

    // Bounded window of recent turns for context.
    const { data: prior } = await supabase
      .from('chat_messages')
      .select('role, content')
      .eq('conversation_id', convId)
      .order('created_at', { ascending: false })
      .limit(HISTORY_LIMIT);
    const history = (prior || [])
      .reverse()
      .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content }));

    const snapshot = await buildFarmSnapshot();
    const messages: ChatMessage[] = [
      { role: 'system', content: buildSystemPrompt(snapshot) },
      ...history,
      { role: 'user', content: message },
    ];

    const answer = await chatComplete(messages);

    // Persist the turn and bump the conversation so it sorts to the top.
    await supabase.from('chat_messages').insert([
      { conversation_id: convId, role: 'user', content: message },
      { conversation_id: convId, role: 'assistant', content: answer },
    ]);
    await supabase
      .from('chat_conversations')
      .update({ updated_at: new Date().toISOString() })
      .eq('id', convId);

    return NextResponse.json({ answer, conversationId: convId, generatedAt: snapshot.generatedAt });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: error.issues }, { status: 400 });
    }
    if (error instanceof LlmNotConfiguredError) {
      return NextResponse.json({ error: error.message }, { status: 503 });
    }
    console.error('AI chat error:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to answer the question' },
      { status: 500 }
    );
  }
}
