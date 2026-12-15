import { NextRequest, NextResponse } from 'next/server';
import { createClientServiceRole } from '@/lib/supabase';
import { getServerUser } from '@/lib/serverAuth';

type Params = { params: Promise<{ id: string }> };

/** Load a single conversation's messages (ownership-checked). */
export async function GET(_request: NextRequest, { params }: Params) {
  const user = await getServerUser();
  if (!user) {
    return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  }
  const { id } = await params;
  const supabase = createClientServiceRole();

  const { data: conversation, error: conversationError } = await supabase
    .from('chat_conversations')
    .select('id, title')
    .eq('id', id)
    .eq('user_id', user.id)
    .maybeSingle();

  if (conversationError) {
    console.error('Failed to load conversation:', conversationError);
    return NextResponse.json({ error: conversationError.message }, { status: 500 });
  }
  if (!conversation) {
    return NextResponse.json({ error: 'Conversation not found' }, { status: 404 });
  }

  const { data: messages, error } = await supabase
    .from('chat_messages')
    .select('role, content, created_at')
    .eq('conversation_id', id)
    .order('created_at', { ascending: true });

  if (error) {
    console.error('Failed to load messages:', error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ conversation, messages: messages || [] });
}

/** Delete a conversation (messages cascade). */
export async function DELETE(_request: NextRequest, { params }: Params) {
  const user = await getServerUser();
  if (!user) {
    return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  }
  const { id } = await params;
  const supabase = createClientServiceRole();

  const { error } = await supabase
    .from('chat_conversations')
    .delete()
    .eq('id', id)
    .eq('user_id', user.id);

  if (error) {
    console.error('Failed to delete conversation:', error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ ok: true });
}
