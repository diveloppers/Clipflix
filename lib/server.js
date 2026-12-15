import { createClient } from '@supabase/supabase-js';

export function userClient(token) {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      global: { headers: { Authorization: 'Bearer ' + token } },
      auth: { persistSession: false, autoRefreshToken: false },
    }
  );
}

export function bearer(req) {
  return (req.headers.get('authorization') || '').replace(/^Bearer /i, '');
}
