/**
 * Local test-only replacement for the remote supabase-js import normally loaded
 * by the supabase/functions/ai-accounting/index.ts entrypoint. The Node
 * regression harness registers a module hook mapping the esm.sh URL here.
 */
export function createClient(url, key, options) {
  const factory = globalThis.__round6CreateSupabaseClient;
  if (typeof factory !== 'function') throw new Error('Round 6 supabase client factory is not configured');
  return factory({ url, key, options });
}
