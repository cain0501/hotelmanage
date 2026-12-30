import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.8';
import { createTravelProvider, isTravelProviderConfigured } from '../ai-accounting/travel-provider.ts';

const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, x-client-info, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'private, no-store',
};
const reply = (body: unknown, status = 200) => Response.json(body, {headers,status});
Deno.serve(async request => {
  if (request.method === 'OPTIONS') return new Response('ok',{headers});
  if (request.method !== 'POST') return reply({},405);
  const authorization=request.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) return reply({},401);
  const client=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_ANON_KEY')!,
    {global:{headers:{Authorization:authorization}}});
  const { data:{user} }=await client.auth.getUser();
  if(!user) return reply({},401);
  const access=await Promise.all(['ai.use','orders.view'].map(required_feature=>client.rpc('has_feature',{required_feature})));
  if(access.some(r=>r.error||r.data!==true)) return reply({},403);
  const body=await request.json().catch(()=>null);
  const city=String(body?.city||'').trim(), name=String(body?.name||'').trim(), id=String(body?.id||'').trim();
  if(!city || !name || city.length>80 || name.length>180 || (id && !/^[\w-]{1,90}$/.test(id))) return reply({},400);
  if(!isTravelProviderConfigured()) return reply({},503);
  try {
    const provider=createTravelProvider();
    const result=id ? await provider.getHotelStaticInfo(id) :
      await provider.searchHotels({destination:city+' '+name,placeType:'酒店',limit:6});
    if(!result.ok || !result.live || !result.data) return reply({},502);
    const rows=Array.isArray(result.data)?result.data:[result.data];
    const hotels=rows.slice(0,6).map(h=>({
      provider_id:h.providerHotelId, hotel_name:h.name, hotel_name_en:h.nameEn||'',
      city:h.city||'', address:h.address||'', stars:String(h.starRating||''),
      cover:h.imageUrl||h.images?.[0]||'',
    }));
    return reply({hotels});
  } catch { return reply({},502); }
});
