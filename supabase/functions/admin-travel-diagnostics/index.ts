import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { handleAdminTravelDiagnostics } from './handler.ts';

Deno.serve((request) => handleAdminTravelDiagnostics(request, {
  env: (name) => Deno.env.get(name),
  createClient,
  fetchImpl: fetch,
}));
