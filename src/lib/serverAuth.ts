import { cookies } from 'next/headers';
import { createServerClient } from '@supabase/ssr';

/**
 * Resolve the signed-in user from the Supabase session cookie, or null.
 * Used by API routes (which the middleware intentionally skips) to scope
 * per-user data such as the AI assistant's chat history.
 */
export async function getServerUser() {
  const cookieStore = await cookies();
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        get(name: string) {
          return cookieStore.get(name)?.value;
        },
        set() {
          // Read-only in route handlers.
        },
        remove() {
          // Read-only in route handlers.
        },
      },
    }
  );

  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user;
}
