import { NextResponse } from 'next/server';
import { createClientServiceRole } from '@/lib/supabase';
import { getServerUser } from '@/lib/serverAuth';

/** List the signed-in user's chat conversations, most recently updated first. */
export async function GET() {
  const user = await getServerUser();
  if (!user) {
    return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  }

  const supabase = createClientServiceRole();
  const { data, error } = await supabase
    .from('chat_conversations')
    .select('id, title, updated_at')
    .eq('user_id', user.id)
    .order('updated_at', { ascending: false })
    .limit(50);

  if (error) {
    console.error('Failed to list conversations:', error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ conversations: data || [] });
}
