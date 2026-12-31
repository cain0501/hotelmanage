/**
 * Admin travel-channel management entry point.
 *
 * All request handling lives in ./handler.ts so the real authorization,
 * preference, connection-test and OAuth-start behavior can be exercised by
 * request-level tests with dependency injection.
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { handleAdminTravelChannels } from './handler.ts';

Deno.serve((request) => handleAdminTravelChannels(request, {
  env: (name) => Deno.env.get(name),
  createClient,
  fetchImpl: fetch,
}));
