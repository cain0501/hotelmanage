/**
 * Public OAuth callback entry point. Deploy with --no-verify-jwt because the
 * supplier redirects the admin's browser here without a Supabase Authorization
 * header. The single-use high-entropy state row is the authorization boundary.
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { handleTravelChannelOAuthCallback } from './handler.ts';

const env = (name: string) => Deno.env.get(name);

Deno.serve((request) => {
  const supabaseUrl = env('SUPABASE_URL') || '';
  const serviceRoleKey = env('SUPABASE_SERVICE_ROLE_KEY') || '';
  if (!supabaseUrl || !serviceRoleKey) {
    return new Response('授权服务未配置', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
  }
  const adminClient = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });
  return handleTravelChannelOAuthCallback(request, {
    env,
    adminClient,
    fetchImpl: fetch,
  });
});
