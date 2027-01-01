import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { handleExchangeRates } from './handler.ts';

Deno.serve(request => handleExchangeRates(request, {
  env: name => Deno.env.get(name),
  createClient,
  fetchImpl: fetch,
}));
