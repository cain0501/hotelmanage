// Identity is scoped to the signed-in account. Remote covers live only in memory.
const hotels = (() => {
  const norm=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/\s+/g,'');
  const city=s=>norm(s).replace(/市$/,'');
  const key=o=>JSON.stringify([city(o.location),norm(o.supplier)]);
  const records=new Map(), aliases=new Map(), covers=new Map(), results=new Map(), jobs=new Map(), coverTries=new Map(), brokenImages=new Map();
  let epoch=0, loading, offline=false, selected='', queue=Promise.resolve();
  function reset(){
    epoch++; loading=null; offline=false; selected='';queue=Promise.resolve();
    for(const map of [records,aliases,covers,results,jobs,coverTries,brokenImages])map.clear();
    byId('hotelList').replaceChildren();
    byId('hotelSearch').value='';
    byId('hotelEditor').close();
    byId('hotelForm').reset();
    byId('hotelCandidates').replaceChildren();
  }
  function index(){
    aliases.clear();
    for(const r of records.values()){
      for(const name of [r.hotel_name,r.hotel_name_en,...r.aliases]){
        if(!name)continue;
        const k=key({location:r.city,supplier:name});
        if(!aliases.has(k))aliases.set(k,r);
        else if(aliases.get(k)?.match_key!==r.match_key)aliases.set(k,null);
      }
    }
  }
  const match=o=>records.get(key(o))||aliases.get(key(o));
  function load(){
    if(!currentUser||!canFeature('orders.view'))return Promise.resolve();
    if(loading)return loading;
    const token=epoch,owner=currentUser.id;
    loading=(async()=>{
      const data=[];
      for(let from=0;;){
        const r=await supabaseClient.from('hotel_profiles').select('*').eq('user_id',owner)
          .order('match_key').range(from,from+199);
        if(epoch!==token)return;
        if(r.error||!Array.isArray(r.data))throw Error();
        if(!r.data.length)break;
        data.push(...r.data);from+=r.data.length;
        if(r.data.length<200)break;
      }
      data.forEach(r=>records.set(r.match_key,r));
      index();offline=false;
      if(data.length)refresh();
    })().catch(()=>{if(epoch===token){offline=true;loading=null;if(activeView==='hotels')render();}});
    return loading;
  }
  function refresh(){
    viewRender.invalidate();
    if(['hotels','home','calendar'].includes(activeView))renderViewIfStale();
  }
  const imageBroken=url=>{
    if(!url)return false;
    const entry=brokenImages.get(url);
    if(!entry)return false;
    if(entry.until<=Date.now()){brokenImages.delete(url);return false;}
    return true;
  };
  function cover(o){
    const r=match(o);
    const manual=r?.manual_cover&&(!r.cover_until||r.cover_until>=chinaToday())?r.manual_cover:'';
    const remote=covers.get(r?.provider_id);
    const validManual=manual&&!imageBroken(manual)?manual:'';
    const validRemote=remote&&remote.until>Date.now()&&!imageBroken(remote.url)?remote.url:'';
    const src=validManual||validRemote;
    const source=validManual?'manual':validRemote?'supplier':'';
    const providerId=escapeHtml(String(r?.provider_id||''));
    return '<span class="j-cover" aria-hidden="true">'+(src&&/^https:\/\//i.test(src)?
      `<img alt="" loading="lazy" referrerpolicy="no-referrer" data-cover-provider="${providerId}" data-cover-source="${source}" src="${escapeHtml(src)}">`:'')+'</span>';
  }
  document.addEventListener('error',e=>{
    const image=e.target;
    if(!image.matches?.('.j-cover img'))return;
    const url=image.getAttribute('src')||'',providerId=image.dataset.coverProvider||'',source=image.dataset.coverSource||'';
    image.remove();
    if(!url)return;
    brokenImages.set(url,{until:Date.now()+60000,providerId,source});
    if(providerId&&source==='supplier'){
      const cached=covers.get(providerId);
      if(cached?.url===url)covers.delete(providerId);
      coverTries.set(providerId,Date.now());
    }
    refresh();
    if(activeView==='hotels'&&providerId){
      const related=orders.filter(order=>match(order)?.provider_id&&String(match(order).provider_id)===String(providerId));
      if(related.length)ensureCovers(related);
    }
  },true);
  function groups(){
    const map=new Map();
    for(const o of orders){
      if(o.type!=='hotel'||!o.supplier)continue;
      const k=key(o);
      if(!map.has(k))map.set(k,{o,n:0,total:0,profit:0});
      const g=map.get(k);
      if(!isFailedOrder(o)){g.n++;g.total+=Number(o.gmv||0);g.profit+=profit(o);}
    }
    return [...map.values()].sort((a,b)=>b.n-a.n);
  }
  function render(){
    if(!canFeature('orders.view'))return;
    const q=norm(byId('hotelSearch').value);
    const rows=groups().filter(({o})=>norm([o.location,o.supplier,match(o)?.hotel_name_en,...(match(o)?.aliases||[])].join(' ')).includes(q));
    byId('hotelMessage').textContent=offline?'资料暂不可用，订单仍可正常操作。':rows.length+' 家酒店 · 成交统计仅含有效历史订单';
    byId('hotelLookup').hidden=!canFeature('ai.use');
    byId('hotelList').innerHTML=rows.map(({o,n,total,profit})=>{
      const r=match(o),k=key(o);
      const state=jobs.has(k)?'查询中':results.get(k)?.length?'待确认':r?.provider_id?'已关联':r?'手动资料':results.has(k)?'待核对':'未匹配';
      return `<button class="hotel-tile" data-hotel="${escapeHtml(k)}">${cover(o)}
        <span><small>${escapeHtml(o.location||'未填城市')}　·　${state}</small>
        <strong>${escapeHtml(o.supplier)}</strong><small>${escapeHtml(r?.address||r?.hotel_name_en||'暂无已确认地址')}</small></span>
        <span>${n} 笔　${compactCurrency(total)}<small>${canFeature('dashboard.view')?'历史利润 '+compactCurrency(profit):'历史成交'}</small></span></button>`;
    }).join('')||'<p class="j-empty">没有符合条件的酒店</p>';
  }
  function lookup(o,force=false){
    const k=key(o),token=epoch;
    if(!o.location||!o.supplier||!canFeature('ai.use')||!canFeature('orders.view'))return Promise.resolve();
    if(jobs.has(k))return jobs.get(k);
    const task=queue.then(async()=>{
      if(token!==epoch)return;
      await load();
      if(token!==epoch||offline)return;
      const r=match(o);
      if(force===true&&r?.provider_id)coverTries.delete(r.provider_id);
      if(!force&&(r?.provider_id||r?.manual_cover||results.has(k)))return;
      const {data,error}=await supabaseClient.functions.invoke('hotel-catalog',{
        body:{city:o.location,name:o.supplier,id:force==='name'?'':r?.provider_id||''},signal:AbortSignal.timeout(15000)});
      if(token!==epoch)return;
      if(error||!Array.isArray(data?.hotels))throw Error();
      const candidates=data.hotels.filter(h=>h.provider_id&&h.hotel_name);
      if(r?.provider_id && candidates.length===1 && candidates[0].provider_id===r.provider_id){
        rememberImage(candidates[0]);refresh();
      }else results.set(k,candidates);
    }).catch(()=>{if(token===epoch)results.set(k,[]);}).finally(()=>{
      if(token!==epoch)return;
      jobs.delete(k);
      if(selected===k)showCandidates(o);
      if(activeView==='hotels'&&!jobs.size)render();
    });
    jobs.set(k,task);queue=task;
    return task;
  }
  function rememberImage(h,source='rollinggo'){
    const url=travelSafeImageUrl(h.cover);
    if(url)covers.set(h.provider_id,{url,until:Date.now()+30*60*1000,source,updatedAt:new Date().toISOString()});
  }
  function ensureCovers(rows){
    if(!canFeature('ai.use')||offline||!currentUser)return;
    const visible=new Map();
    for(const o of rows){
      if(!o||o.type!=='hotel'||!o.location||!o.supplier)continue;
      const r=match(o);if(!r?.provider_id)continue;
      const manualRaw=r.manual_cover&&(!r.cover_until||r.cover_until>=chinaToday())?r.manual_cover:'';
      const manual=manualRaw&&!imageBroken(manualRaw)?manualRaw:'';
      if(manual)continue;
      const cached=covers.get(r.provider_id);
      if(cached&&cached.until>Date.now()&&!imageBroken(cached.url))continue;
      const lastTry=coverTries.get(r.provider_id)||0;
      if(Date.now()-lastTry<60000)continue;
      coverTries.set(r.provider_id,Date.now());
      visible.set(r.provider_id,o);
    }
    if(!visible.size)return;
    const token=epoch;
    for(const o of visible.values()){
      queue=queue.then(async()=>{
        if(token!==epoch||offline||!currentUser)return;
        const r=match(o);if(!r?.provider_id)return;
        const cached=covers.get(r.provider_id);
        if(cached&&cached.until>Date.now()&&!imageBroken(cached.url))return;
        try{
          const {data,error}=await supabaseClient.functions.invoke('hotel-catalog',{
            body:{city:o.location,name:o.supplier,id:r.provider_id},signal:AbortSignal.timeout(15000),
          });
          if(token!==epoch||error||!Array.isArray(data?.hotels))return;
          const candidate=data.hotels.find(h=>String(h.provider_id)===String(r.provider_id));
          if(!candidate)return;
          rememberImage(candidate);
          refresh();
        }catch{}
      }).catch(()=>{});
    }
  }
  function enqueue(rows){
    for(const o of rows)if(o.type==='hotel')void lookup(o);
  }
  function showCandidates(o){
    const k=key(o),list=results.get(k);
    byId('hotelCandidates').innerHTML=jobs.has(k)?'正在查询酒店资料…':!list?'':!list.length?
      '暂未取得资料，可填写后手动保存。':list.map((h,i)=>
      `<button type="button" data-candidate="${i}">${escapeHtml(h.hotel_name)} · ${escapeHtml(h.city||'城市待核实')}<small>${escapeHtml(h.address||'地址待核实')}</small></button>`).join('');
  }
  function fill(h){
    const fields=byId('hotelForm').elements;
    for(const f of ['hotel_name','hotel_name_en','address','stars','provider_id'])fields[f].value=h?.[f]||'';
  }
  function edit(o){
    selected=key(o);
    const r=match(o),form=byId('hotelForm');
    form.reset();fill(r||{hotel_name:o.supplier});
    byId('hotelTitle').textContent=[o.location,o.supplier].filter(Boolean).join(' · ');
    for(const f of ['manual_cover','cover_until'])form.elements[f].value=r?.[f]||'';
    form.elements.aliases.value=(r?.aliases||[]).join('，');
    byId('hotelSave').hidden=!canFeature('orders.edit')||offline||!o.location;
    byId('hotelQuery').hidden=!canFeature('ai.use')||!o.location;
    byId('hotelFeedback').textContent=!o.location?'请先在订单中补充城市。':r?'资料更新于 '+r.updated_at.slice(0,10):'请选择一致的酒店，核对地址后保存。';
    showCandidates(o);byId('hotelEditor').showModal();
  }
  const chosen=()=>orders.find(o=>o.type==='hotel'&&key(o)===selected);
  function bind(){
    byId('hotelSearch').oninput=render;
    byId('hotelLookup').onclick=()=>{enqueue(groups().map(g=>g.o));render();};
    byId('hotelEditor').onclose=()=>{selected='';};
    byId('hotelQuery').onclick=()=>{
      const o=chosen();if(!o)return;
      const clean={...o};
      const current=match(o);
      if(current?.provider_id && !byId('hotelForm').elements.provider_id.value){
        results.delete(selected);
        // Search by name again without altering the saved match.
        lookup(clean,'name');
      }else lookup(clean,true);
      showCandidates(o);
    };
    byId('hotelList').onclick=async e=>{
      const b=e.target.closest('[data-hotel]');if(!b)return;
      const token=epoch;await load();if(token!==epoch)return;
      const o=orders.find(o=>o.type==='hotel'&&key(o)===b.dataset.hotel);if(o)edit(o);
    };
    byId('hotelCandidates').onclick=e=>{
      const b=e.target.closest('[data-candidate]');if(!b)return;
      const h=results.get(selected)[b.dataset.candidate];
      if(h.city&&city(h.city)!==city(chosen()?.location)){
        byId('hotelFeedback').textContent='城市不一致，不能关联。';return;
      }
      fill(h);rememberImage(h);
      byId('hotelFeedback').textContent='请核对名称、城市和地址，确认后保存。';
    };
    byId('hotelForm').onsubmit=async e=>{
      e.preventDefault();
      const o=chosen(),token=epoch,k=selected;
      if(!o?.location||!canFeature('orders.edit')||!canFeature('orders.view'))return;
      const data=Object.fromEntries(new FormData(e.target));
      const msg=byId('hotelFeedback');
      const old=match(o);
      if(data.manual_cover && (!/^https:\/\//i.test(data.manual_cover) || (data.manual_cover!==old?.manual_cover&&!byId('coverRights').checked))){
        msg.textContent='请使用 HTTPS 图片链接并确认授权。';return;
      }
      if(data.cover_until && data.cover_until<chinaToday()){msg.textContent='图片授权已过期，请更新或清除。';return;}
      const row={...data,user_id:currentUser.id,city:o.location,match_key:k,
        aliases:data.aliases.split(/[,，]/).map(s=>s.trim()).filter(Boolean),cover_until:data.cover_until||null,updated_at:new Date().toISOString()};
      byId('hotelSave').disabled=true;
      try{
        const {error}=await supabaseClient.from('hotel_profiles').upsert(row,{onConflict:'user_id,match_key'});
        if(token!==epoch)return;
        if(error)throw error;
        records.set(k,row);results.delete(k);index();refresh();
        if(selected===k)byId('hotelEditor').close();
      }catch{if(token===epoch)msg.textContent='保存未完成，请检查连接和权限后重试。';}
      finally{byId('hotelSave').disabled=false;}
    };
  }
  return {load,reset,render,cover,enqueue,bind,ensureCovers};
})();
