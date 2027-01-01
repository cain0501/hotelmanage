(function(){
  'use strict';
  if(window.__shayinTravelChannelsLoaded)return;
  window.__shayinTravelChannelsLoaded=true;

  const panel=document.getElementById('aiChannelPanel');
  if(!panel)return;

  const state={
    channels:[],
    drafts:new Map(),
    schemaReady:true,
    schemaMessage:'',
    loaded:false,
    loading:false,
    saving:false,
    testing:new Set(),
    trials:new Map(),
    authorizing:false,
    status:'',
    statusClass:'',
    statusHtml:'',
    lastError:'',
  };
  const CONNECTION_LABELS={
    connected:'已连接',
    configured_untested:'已配置 · 待测试',
    missing_credentials:'缺服务端密钥',
    missing_authorization:'未授权',
    paused:'服务暂停',
    not_implemented:'未实现',
    disabled:'未启用',
    test_failed:'连接测试失败',
  };
  const PRICING_LABELS={
    channel_reference:'渠道参考价',
    public_price:'公开价',
    channel_net:'渠道净价',
    points_award:'积分房',
    perks_rate:'高端权益价',
    identity_only:'酒店身份解析',
    natural_language_reference:'自然语言参考',
    unavailable:'不可用',
  };
  const CREDENTIAL_LABELS={none:'免 Key',api_key:'服务端 API Key',token:'服务端 Token',oauth:'OAuth 邮箱授权'};
  const KIND_LABELS={
    hotel:'酒店',
    flight:'机票',
    activity:'活动',
  };
  const CAPABILITY_TAGS={
    hotel_public_price:'公开住宿价',hotel_net_rate:'净价',hotel_award:'积分房',hotel_perks:'权益价',
    hotel_identity:'身份解析',hotel_nl_reference:'自然语言',flight_search:'机票',activity_search:'活动',
  };
  const SETUP_EXTRAS={
    rollinggo:[
      {name:'TRAVEL_PROVIDER',note:'值填 rollinggo'},
      {name:'TRAVEL_SEARCH_ENABLED',note:'值填 true'},
      {name:'ROLLINGGO_MCP_URL',optional:true,note:'可选；不填使用默认官方端点'},
    ],
    ctrip:[
      {name:'CTRIP_WENDAO_TOKEN_EXPIRES_AT',optional:true,note:'可选；ISO 日期或时间，用于到期提醒'},
    ],
  };

  const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const byId=id=>document.getElementById(id);
  const numberFormat=new Intl.NumberFormat('zh-CN',{maximumFractionDigits:2});

  function formatTime(value){
    if(!value)return '—';
    const date=new Date(value);
    if(Number.isNaN(date.getTime()))return String(value);
    return date.toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).replace(/\//g,'-');
  }
  function formatDateTime(value){
    if(!value)return '—';
    const date=new Date(value);
    if(Number.isNaN(date.getTime()))return String(value);
    return date.toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).replace(/\//g,'-');
  }
  function formatMoney(amount,currency){
    if(amount===null||amount===undefined||!Number.isFinite(Number(amount)))return '—';
    const symbols={CNY:'¥',USD:'US$',HKD:'HK$',JPY:'¥',EUR:'€',GBP:'£',SGD:'S$',THB:'฿',KRW:'₩',AUD:'A$'};
    const rounded=Math.round(Number(amount)*100)/100;
    const symbol=symbols[String(currency||'').toUpperCase()]||'';
    return `${symbol}${numberFormat.format(rounded)}${symbol?'':` ${String(currency||'').toUpperCase()}`}`.trim();
  }
  function formatNumber(value){
    if(value===null||value===undefined||!Number.isFinite(Number(value)))return '—';
    return numberFormat.format(Number(value));
  }
  function safeLink(value){
    try{
      const url=new URL(String(value||''));
      return url.protocol==='https:'||url.protocol==='http:'?url.toString():'';
    }catch{return '';}
  }
  function sessionStillValid(userId,epoch){
    return typeof isSessionCurrent==='function'
      ? isSessionCurrent(userId,epoch)
      : (currentUser?.id===userId);
  }
  function adminNow(){return Boolean(currentProfile&&currentProfile.role==='admin'&&currentUser&&supabaseClient);}
  function setStatus(message,kind=''){
    state.status=String(message||'');state.statusClass=kind||'';state.statusHtml='';
    const node=byId('travelChannelStatus');if(!node)return;
    node.textContent=state.status;node.className=`ai-status ai-channel-status ${state.statusClass}`.trim();
  }
  function setStatusHtml(html){
    state.statusHtml=String(html||'');state.status='';state.statusClass='';
    const node=byId('travelChannelStatus');if(!node)return;
    node.innerHTML=state.statusHtml;node.className='ai-status ai-channel-status';
  }
  function showListStatus(){
    const node=byId('travelChannelStatus');if(!node)return;
    if(state.statusHtml){node.innerHTML=state.statusHtml;node.className='ai-status ai-channel-status';}
    else{node.textContent=state.status;node.className=`ai-status ai-channel-status ${state.statusClass}`.trim();}
  }
  function clearChannelUI(){
    state.trials.clear();
    state.channels=[];state.drafts.clear();state.loaded=false;state.schemaReady=true;state.schemaMessage='';
    state.status='';state.statusClass='';state.statusHtml='';
    if(byId('travelChannelList'))byId('travelChannelList').innerHTML='';
    if(byId('travelChannelSummary'))byId('travelChannelSummary').innerHTML='';
    const notice=byId('travelChannelSchemaNotice');if(notice){notice.hidden=true;notice.textContent='';}
    showListStatus();updateDirty();
    const dialog=byId('channelSecretDialog');if(dialog&&dialog.open)dialog.close();
  }
  function channelById(id){return state.channels.find(channel=>channel.id===id);}
  function draftFor(channel){
    if(!state.drafts.has(channel.id))return {enabled:Boolean(channel.enabled),isDefault:Boolean(channel.isDefault)};
    return state.drafts.get(channel.id);
  }
  function effectiveEnabled(channel){return channel.available?Boolean(draftFor(channel).enabled):false;}
  function effectiveDefault(channel){
    if(!channel.available||channel.isHelper)return false;
    const draft=draftFor(channel);
    return Boolean(draft.enabled&&draft.isDefault);
  }
  function isDirty(){
    return dirtyCount()>0;
  }
  function dirtyCount(){
    let count=0;
    for(const channel of state.channels){
      if(!channel.available)continue;
      const draft=draftFor(channel);
      if(Boolean(draft.enabled)!==Boolean(channel.enabled)||Boolean(draft.isDefault)!==Boolean(channel.isDefault))count+=1;
    }
    return count;
  }
  function updateDirty(){
    const dirty=isDirty();
    const dirtyNode=byId('travelChannelDirty');
    if(dirtyNode){
      if(state.lastError){
        dirtyNode.textContent=state.lastError;
        dirtyNode.className='ai-channel-dirty is-error';
      }else{
        dirtyNode.textContent=dirty?`有 ${dirtyCount()} 个渠道设置未保存，请点右侧“保存渠道设置”后才会生效。`:'设置来自服务端当前状态。';
        dirtyNode.className=`ai-channel-dirty${dirty?' is-dirty':''}`;
      }
    }
    const button=byId('saveTravelChannels');
    if(button)button.disabled=!state.schemaReady||state.saving||!dirty||!adminNow();
    const refresh=byId('refreshTravelChannels');
    if(refresh)refresh.disabled=state.loading||!adminNow();
  }

  async function callAdmin(action,payload={}){
    if(!adminNow())throw new Error('仅管理员可以查看和管理旅行渠道');
    const {data:sessionData,error:sessionError}=await supabaseClient.auth.getSession();
    if(sessionError||!sessionData?.session?.access_token)throw new Error('登录状态已过期，请重新登录');
    let response;
    try{
      response=await fetch(`${SUPABASE_URL}/functions/v1/admin-travel-channels`,{
        method:'POST',
        headers:{Authorization:`Bearer ${sessionData.session.access_token}`,'Content-Type':'application/json'},
        body:JSON.stringify({action,...payload}),
      });
    }catch(error){
      throw new Error(`无法连接渠道管理接口：${error instanceof Error?error.message:'网络错误'}`);
    }
    const result=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(result.error||`渠道管理接口返回 HTTP ${response.status}（请确认已部署 admin-travel-channels）`);
    return result.data||{};
  }

  function applyServerData(data,{resetDrafts=false}={}){
    state.channels=Array.isArray(data.channels)?data.channels:[];
    state.schemaReady=data.schemaReady!==false;
    state.schemaMessage=String(data.schemaMessage||'');
    if(resetDrafts)state.drafts.clear();
    state.loaded=true;
    render();
  }

  function testSummary(channel){
    const test=channel.lastTest||{};
    if(test.status==='success'){
      return {text:`测试通过 · ${formatTime(test.checkedAt)}${Number.isFinite(Number(test.latencyMs))?` · ${test.latencyMs} ms`:''}`,className:'ok'};
    }
    if(test.status==='failed')return {text:`测试失败 · ${formatTime(test.checkedAt)}`,className:'alert'};
    return {text:'尚未测试',className:''};
  }
  function querySummary(channel){
    const query=channel.lastQuery||{};
    if(query.status==='success'){
      return {text:`查询成功 · ${formatTime(query.checkedAt)}${Number.isFinite(Number(query.latencyMs))?` · ${query.latencyMs} ms`:''}`,className:'ok'};
    }
    if(query.status==='failed')return {text:`查询失败 · ${formatTime(query.checkedAt)}${Number.isFinite(Number(query.latencyMs))?` · ${query.latencyMs} ms`:''}`,className:'alert'};
    return {text:'尚未通过 AI 查询',className:''};
  }
  function quotaSummary(channel){
    const quota=channel.quota;
    if(quota&&quota.remaining!==null&&quota.remaining!==undefined){
      const total=quota.total!==null&&quota.total!==undefined?` / ${formatNumber(quota.total)}`:'';
      return {text:`剩余 ${formatNumber(quota.remaining)}${total} ${quota.unit||''}`.trim(),className:'ok'};
    }
    if(quota&&quota.note)return {text:quota.note,className:''};
    if(channel.id==='directrate')return {text:'测试连接后读取（usage 免费）',className:''};
    return {text:'供应商未提供',className:''};
  }
  function expirySummary(channel){
    if(channel.credentialKind==='none')return {text:'免 Key',className:''};
    const expiry=channel.authExpiry||{};
    if(channel.authExpiresAt){
      const suffix=typeof expiry.daysRemaining==='number'
        ? expiry.status==='expired'?'（已过期）':expiry.status==='expiring_soon'?`（${expiry.daysRemaining} 天内到期）`:''
        : '';
      return {
        text:`${expiry.message||'授权有效期'} · ${formatDateTime(channel.authExpiresAt)}${suffix&&!expiry.message?` ${suffix}`:''}`.trim(),
        className:expiry.status==='expired'?'alert':expiry.status==='expiring_soon'?'warn':'ok',
      };
    }
    if(channel.credentialKind==='oauth')return {text:channel.credentialsConfigured?'有效期未返回':'尚未登录授权',className:channel.credentialsConfigured?'warn':''};
    if(channel.credentialKind==='token')return {text:'未提供有效期，建议补充到期配置',className:''};
    return {text:'由供应商管理',className:''};
  }
  function capabilitiesText(channel){
    const labels=(Array.isArray(channel.capabilities)?channel.capabilities:[])
      .map(cap=>CAPABILITY_TAGS[cap])
      .filter(Boolean);
    return labels.length?Array.from(new Set(labels)).join(' · '):'—';
  }
  function kindAndTags(channel){
    const tags=[`<span class="ai-channel-tag">${esc(KIND_LABELS[channel.kind]||'旅行')}</span>`];
    if(channel.isHelper)tags.push('<span class="ai-channel-tag helper">辅助渠道</span>');
    return tags.join('');
  }
  function renderChannelCard(channel){
    const enabled=effectiveEnabled(channel);
    const isDefault=effectiveDefault(channel);
    const connection=String(channel.connection||'not_implemented');
    const canToggle=channel.available===true;
    const defaultDisabled=!canToggle||!enabled||channel.isHelper;
    const testRunning=state.testing.has(channel.id);
    const test=testSummary(channel);
    const testLabel=channel.lastTest?.status==='success'?'通过':channel.lastTest?.status==='failed'?'失败':'尚未测试';
    const querySummaryValue=querySummary(channel);
    const quota=quotaSummary(channel);
    const expiry=expirySummary(channel);
    const dirty=draftFor(channel);
    const changed=canToggle&&(Boolean(dirty.enabled)!==Boolean(channel.enabled)||Boolean(dirty.isDefault)!==Boolean(channel.isDefault));
    const testNote=channel.lastTest&&channel.lastTest.status!=='never'?channel.lastTest.message:'';
    const testNoteClass=channel.lastTest?.status==='success'?'ok':channel.lastTest?.status==='failed'?'failed':'';
    const authUrl=safeLink(channel.setupUrl);
    const docsUrl=safeLink(channel.docsUrl);
    const actions=[];
    const canTest=channel.adapterImplemented===true&&(
        channel.credentialKind==='none'||channel.credentialsConfigured===true
    );
    if(canTest&&!(channel.id==='flybest'&&!channel.credentialsConfigured)){
      actions.push(`<button type="button" class="button quiet" data-channel-action="test" data-channel-id="${esc(channel.id)}" ${testRunning?'disabled':''}>${testRunning?'测试中…':'测试连接'}</button>`);
    }
    if(channel.manageable&&!channel.isHelper&&state.schemaReady){
      actions.push(`<button type="button" class="button quiet" data-channel-action="trial" data-channel-id="${esc(channel.id)}" ${testRunning?'disabled':''}>单次试查</button>`);
    }
    if(channel.id==='flybest'){
      actions.push(`<button type="button" class="button ${channel.credentialsConfigured?'quiet':'primary'}" data-channel-action="authorize" data-channel-id="flybest" ${state.authorizing?'disabled':''}>${state.authorizing?'准备授权…':channel.credentialsConfigured?'重新授权':'登录授权'}</button>`);
      if(channel.credentialsConfigured)actions.push('<button type="button" class="button danger" data-channel-action="disconnect" data-channel-id="flybest">解除授权</button>');
    }else if(channel.credentialKind!=='none'){
      actions.push(`<button type="button" class="button ${canToggle?'quiet':'primary'}" data-channel-action="config" data-channel-id="${esc(channel.id)}">${channel.credentialsConfigured?'配置 / 更换密钥':'配置密钥'}</button>`);
    }
    const metaTable=`<dl class="ai-channel-detail-grid">
      <div><dt>用途</dt><dd>${esc(PRICING_LABELS[channel.pricingNature]||'—')}${capabilitiesText(channel)!=='—'?` · ${esc(capabilitiesText(channel))}`:''}</dd></div>
      <div><dt>认证方式</dt><dd>${esc(CREDENTIAL_LABELS[channel.credentialKind]||'—')}${Array.isArray(channel.credentialEnvNames)&&channel.credentialEnvNames.length?` · <span class="mono">${esc(channel.credentialEnvNames.join('、'))}</span>`:''}</dd></div>
      <div><dt>最近测试</dt><dd class="${esc(test.className)}">${esc(test.text)}</dd></div>
      <div><dt>最近查询</dt><dd class="${esc(querySummaryValue.className)}">${esc(querySummaryValue.text)}</dd></div>
      <div><dt>最近成功查询</dt><dd class="${channel.lastQuery?.successAt?'ok':''}">${esc(channel.lastQuery?.successAt?formatTime(channel.lastQuery.successAt):'—')}</dd></div>
      <div><dt>剩余额度</dt><dd class="${esc(quota.className)}" title="${esc(quota.text)}">${esc(quota.text)}</dd></div>
      <div><dt>授权有效期</dt><dd class="${expiry.className}">${esc(expiry.text)}</dd></div>
      ${channel.testMayCharge===true?'<div><dt>测试费用</dt><dd class="warn">连接测试会发真实只读查询，可能计入供应商额度/费用</dd></div>':''}
    </dl>`;
    const notes=channel.lastTest?.checkedAt
      ? `<p class="ai-channel-test-note ${testNoteClass}">${esc(testNote||(testNoteClass==='ok'?'只读握手成功。':'最近一次连接测试未返回详细信息。'))}</p>`
      : '';
    const stateGrid=`<dl class="ai-channel-detail-grid ai-channel-state-grid">
      <div><dt>已配置</dt><dd class="${channel.available?'ok':''}">${channel.available?'已配置':'未配置'}</dd></div>
      <div><dt>测试结果</dt><dd class="${esc(test.className)}">${esc(testLabel)}</dd></div>
      <div><dt>启用</dt><dd class="${enabled?'ok':''}">${enabled?'已启用':'未启用'}</dd></div>
      <div><dt>默认参与</dt><dd class="${isDefault?'ok':''}">${isDefault?'默认参与':'不默认参与'}</dd></div>
    </dl>`;
    return `<article class="ai-channel-card" data-channel-card="${esc(channel.id)}" data-connection="${esc(connection)}">
      <div class="ai-channel-card-head">
        <div class="ai-channel-card-title"><h3>${esc(channel.serviceName||channel.label)}</h3>${kindAndTags(channel)}</div>
        <span class="ai-channel-connection ${esc(connection)}">${esc(CONNECTION_LABELS[connection]||connection)}</span>
      </div>
      <p class="ai-channel-reason">${esc(channel.reason||'')}</p>
      ${stateGrid}
      ${metaTable}
      ${notes}
      <div class="ai-channel-controls">
        <label class="ai-channel-switch ${canToggle?'':'is-disabled'}" title="${canToggle?'允许该渠道被查询；普通查价自动加入还需打开“默认参与比价”':'当前未满足启用条件'}">
          <input type="checkbox" data-channel-enabled="${esc(channel.id)}" ${enabled?'checked':''} ${canToggle?'':'disabled'} aria-label="启用 ${esc(channel.serviceName||channel.label)}" />
          <span class="track"></span><span>启用</span>
        </label>
        <label class="ai-channel-switch ${defaultDisabled?'is-disabled':''}" title="${channel.isHelper?'仅作酒店身份解析，不参与价格比较':defaultDisabled?'先打开“启用”':'普通查价自动加入该渠道'}">
          <input type="checkbox" data-channel-default="${esc(channel.id)}" ${isDefault?'checked':''} ${defaultDisabled?'disabled':''} aria-label="默认参与比价 ${esc(channel.serviceName||channel.label)}" />
          <span class="track"></span><span>${channel.isHelper?'仅辅助解析':'默认参与比价'}</span>
        </label>
      </div>
      <div class="ai-channel-actions">
        ${actions.join('')}
        <a class="ai-channel-link quiet" href="#" data-channel-action="details" data-channel-id="${esc(channel.id)}">接入说明</a>
      </div>
      ${trialPanel(channel.id)}
      <div class="ai-channel-docs">
        ${authUrl?`<a href="${esc(authUrl)}" target="_blank" rel="noopener noreferrer">官方入口 ↗</a>`:''}
        ${docsUrl&&docsUrl!==authUrl?`<a href="${esc(docsUrl)}" target="_blank" rel="noopener noreferrer">接口文档 ↗</a>`:''}
        ${channel.requirement?`<span title="${esc(channel.requirement)}"></span>`:''}
      </div>
    </article>`;
  }
  function render(){
    if(!adminNow())return;
    const list=byId('travelChannelList');
    if(!list)return;
    renderSummary();
    const notice=byId('travelChannelSchemaNotice');
    if(notice){
      notice.hidden=state.schemaReady;
      notice.textContent=state.schemaReady?'':(state.schemaMessage||'尚未应用旅行渠道迁移。');
    }
    showListStatus();
    if(!state.channels.length){
      list.innerHTML=`<div class="ai-channel-empty">${state.loading?'正在读取渠道状态…':'尚未读取到渠道。请点击右上角“刷新状态”。'}</div>`;
    }else{
      list.innerHTML=state.channels.map(renderChannelCard).join('');
    }
    updateDirty();
  }
  function renderSummary(){
    const node=byId('travelChannelSummary');if(!node)return;
    const channels=state.channels;
    if(!channels.length){node.innerHTML='';return;}
    const connected=channels.filter(channel=>channel.connection==='connected').length;
    const untested=channels.filter(channel=>channel.connection==='configured_untested').length;
    const blocked=channels.filter(channel=>['missing_credentials','missing_authorization','paused','not_implemented'].includes(channel.connection)).length;
    const failed=channels.filter(channel=>channel.connection==='test_failed').length;
    const enabled=channels.filter(channel=>effectiveEnabled(channel)).length;
    const defaults=channels.filter(channel=>effectiveDefault(channel)).length;
    const expirySoon=channels.filter(channel=>['expiring_soon','expired'].includes(channel.authExpiry?.status)).length;
    node.innerHTML=`
      <div class="ai-channel-kpi ${connected?'good':''}"><span>已连接</span><b>${connected}</b><small>${untested?`${untested} 个已配置待测试`:'全部已测试'}</small></div>
      <div class="ai-channel-kpi ${blocked?'warn':''}"><span>待配置 / 授权</span><b>${blocked}</b><small>${failed?`另有 ${failed} 个连接测试失败`:'缺密钥、授权、暂停或未实现'}</small></div>
      <div class="ai-channel-kpi"><span>当前启用</span><b>${enabled}</b><small>默认参与比价 ${defaults} 个</small></div>
      <div class="ai-channel-kpi ${expirySoon?'alert':''}"><span>授权提醒</span><b>${expirySoon}</b><small>${expirySoon?'已过期或 30 天内到期':'暂无即将到期的授权'}</small></div>`;
  }

  async function loadChannels({resetDrafts=true}={}){
    if(!adminNow())return;
    if(state.loading)return;
    if(!resetDrafts&&isDirty()){
      // Used by refresh button; the explicit caller decides about confirmation.
    }
    state.loading=true;
    updateDirty();
    if(!state.loaded){setStatus('正在读取渠道状态…');render();}
    const userId=currentUser?.id||'',epoch=typeof sessionEpoch==='number'?sessionEpoch:0;
    try{
      const data=await callAdmin('list');
      if(!sessionStillValid(userId,epoch)||!adminNow())return;
      state.drafts.clear();
      applyServerData(data,{resetDrafts:true});
      setStatus(state.schemaReady?'渠道状态已刷新。':'渠道状态已刷新，但配置表尚未迁移。',state.schemaReady?'success':'error');
    }catch(error){
      if(!sessionStillValid(userId,epoch)||!adminNow())return;
      setStatus(error instanceof Error?error.message:'读取渠道状态失败', 'error');
      if(!state.loaded)render();
    }finally{
      state.loading=false;
      updateDirty();
    }
  }

  async function refreshChannels(){
    if(!adminNow())return;
    if(isDirty()&&!window.confirm('有未保存的渠道设置，刷新会丢弃这些更改。继续刷新吗？'))return;
    await loadChannels({resetDrafts:true});
  }

  async function saveChannels(){
    if(!adminNow()||state.saving)return;
    if(!state.schemaReady){setStatus('请先执行数据库迁移，再保存渠道设置。','error');return;}
    const changes=state.channels.map(channel=>({
      id:channel.id,
      enabled:effectiveEnabled(channel),
      isDefault:channel.isHelper?false:effectiveDefault(channel),
    }));
    state.saving=true;state.lastError='';updateDirty();
    setStatus('正在保存渠道设置…');
    const userId=currentUser?.id||'',epoch=typeof sessionEpoch==='number'?sessionEpoch:0;
    try{
      const data=await callAdmin('save',{changes});
      if(!sessionStillValid(userId,epoch)||!adminNow())return;
      state.drafts.clear();
      applyServerData(data,{resetDrafts:true});
      state.lastError='';
      setStatus('渠道设置已保存，立即用于后续 AI 查询。','success');
    }catch(error){
      if(!sessionStillValid(userId,epoch)||!adminNow())return;
      state.lastError=error instanceof Error?error.message:'保存渠道设置失败';
      setStatus(state.lastError,'error');
    }finally{
      state.saving=false;updateDirty();
    }
  }

  function trialPanel(id){
    const item=state.trials.get(id);
    if(!item)return '';
    const lines=[];
    if(item.label)lines.push(esc(item.label));
    if(item.pending){
      lines.push('仅本次可能消耗渠道额度，不更改开关或默认比价。'+(id==='ctrip'?'携程问道可能产生费用。':''));
      lines.push(['cancel','confirm'].map((kind,i)=>`<button type="button" class="button quiet" data-channel-action="trial-${kind}" data-channel-id="${esc(id)}">${i?'确认查一次':'取消'}</button>`).join(' '));
    }else if(item.message)lines.push(esc(item.message));
    else{
      const offers=item.offers||[];
      const status={needs_input:'查询条件不足或需核对酒店',not_found:'未匹配到结果',error:'渠道请求失败',disabled:'渠道已关闭',unavailable:'渠道暂不可用'};
      lines.push(esc(status[item.status]||(offers.length?'返回 '+offers.length+' 条 · 仅供核对':'未返回报价')));
      const money=(v,c)=>esc(c||'币种未明')+' '+esc(v);
      for(const o of offers){
        const parts=[];
        if(o.sandbox)parts.push('沙盒数据');
        if(o.summary)parts.push('返回文字摘要');
        if(o.nightly!=null)parts.push(money(o.nightly,o.currency)+'/晚');
        if(o.total!=null)parts.push((o.estimated?'估算总价 ':'总价 ')+money(o.total,o.currency));
        if(o.from!=null)parts.push(money(o.from,o.currency)+' 起');
        if(o.points!=null)parts.push(esc(o.points)+' 积分');
        else if(o.nightlyPoints!=null)parts.push(esc(o.nightlyPoints)+' 积分/晚');
        if(o.copay!=null)parts.push('另付 '+money(o.copay,o.currency));
        if(id==='flybest'){
          if(o.commission!=null)parts.push('佣金 '+money(o.commission,o.commissionCurrency));
          if(o.rate!=null)parts.push('佣金率 '+esc(o.rate)+'%');
          if(o.estimateRate!=null)parts.push(esc(estimateNote(o.estimateRate,o.estimate,o.base,o.estimateCurrency)));
        }
        lines.push(parts.join(' · ')||'未识别价格');
      }
      if(item.errorCode)lines.push(esc(item.errorCode));
      if(id==='flybest'&&!offers.some(o=>o.commission!=null||o.rate!=null)){
        lines.push(!item.rateToolCalled?'未取得房价接口响应。':item.commissionField?'发现佣金字段，未解析出可核实的金额或比例。':item.commissionMentioned?'仅在文字中发现佣金提示。':'本次响应未发现佣金字段。');
      }
    }
    return `<div class="ai-trial" role="status">${lines.map(line=>'<div>'+line+'</div>').join('')}</div>`;
  }

  async function trialChannel(id,kind){
    if(!adminNow()||state.testing.has(id)||!channelById(id))return;
    const item=state.trials.get(id);
    if(kind==='trial-cancel'){state.trials.delete(id);render();return;}
    const confirm=kind==='trial-confirm';
    if(confirm&&!item?.pending)return;
    const userId=currentUser.id,epoch=typeof sessionEpoch==='number'?sessionEpoch:0;
    const valid=()=>sessionStillValid(userId,epoch)&&adminNow();
    state.testing.add(id);
    state.trials.set(id,{message:confirm?'正在查询，不会自动重试…':'正在读取试查样例…'});
    render();
    try{
      const result=confirm
        ?await callAdmin('trial',{channelId:id,confirmed:true,label:item.label})
        :await callAdmin('trial_preview',{channelId:id});
      if(valid())state.trials.set(id,confirm?{...result,label:item.label}:{label:result.label,pending:true});
    }catch{
      if(valid())state.trials.set(id,{message:confirm?'试查未完成，未自动重试。请核对渠道额度。':'样例不可用，请检查授权和渠道配置。'});
    }finally{
      state.testing.delete(id);
      if(valid())render();
    }
  }

  async function testChannel(id){
    if(!adminNow()||state.testing.has(id))return;
    const channel=channelById(id);if(!channel)return;
    if(channel.testMayCharge===true&&!window.confirm('该渠道的“测试连接”会发送一次真实只读查询，可能计入供应商额度或费用。是否继续？'))return;
    state.testing.add(id);render();
    const label=channel.serviceName||channel.label||id;
    setStatus(`正在测试「${label}」… 这一步会实际请求服务端只读接口。`);
    const userId=currentUser?.id||'',epoch=typeof sessionEpoch==='number'?sessionEpoch:0;
    try{
      const data=await callAdmin('test',{channelId:id});
      if(!sessionStillValid(userId,epoch)||!adminNow())return;
      applyServerData(data,{resetDrafts:false});
      const result=data.result||{};
      setStatus(`${label}：${result.message||(result.ok?'连接成功':'连接失败')}`,result.ok?'success':'error');
    }catch(error){
      if(!sessionStillValid(userId,epoch)||!adminNow())return;
      setStatus(`${label}：${error instanceof Error?error.message:'连接测试失败'}`,'error');
    }finally{
      state.testing.delete(id);render();
    }
  }

  async function startAuthorization(){
    if(!adminNow()||state.authorizing)return;
    state.authorizing=true;render();
    setStatus('正在准备 FlyBest OAuth 授权…');
    const userId=currentUser?.id||'',epoch=typeof sessionEpoch==='number'?sessionEpoch:0;
    try{
      const data=await callAdmin('auth_start',{channelId:'flybest'});
      if(!sessionStillValid(userId,epoch)||!adminNow())return;
      const url=safeLink(data.authorizationUrl);
      let parsed=null;
      try{parsed=new URL(url);}catch{}
      if(!parsed||parsed.protocol!=='https:'||parsed.hostname!=='ai.flybest.org')throw new Error('后端返回的授权地址不是 FlyBest 官方 HTTPS 地址，已拒绝打开');
      window.open(parsed.toString(),'_blank','noopener,noreferrer');
      setStatusHtml(`已尝试打开 FlyBest 授权窗口。请完成邮箱验证，完成后回到本页点击“刷新状态”。如果窗口没有打开，<a href="${esc(parsed.toString())}" target="_blank" rel="noopener noreferrer">点此打开 FlyBest 授权页 ↗</a>。授权凭据只保存在服务端。`);
    }catch(error){
      if(!sessionStillValid(userId,epoch)||!adminNow())return;
      setStatus(error instanceof Error?error.message:'无法启动 FlyBest 授权','error');
    }finally{
      state.authorizing=false;render();
    }
  }

  async function disconnectAuthorization(){
    if(!adminNow())return;
    if(!window.confirm('解除后将删除服务端保存的 FlyBest OAuth 令牌，权益价渠道会回到未授权状态。继续解除吗？'))return;
    setStatus('正在解除 FlyBest 授权…');
    const userId=currentUser?.id||'',epoch=typeof sessionEpoch==='number'?sessionEpoch:0;
    try{
      const data=await callAdmin('auth_disconnect',{channelId:'flybest'});
      if(!sessionStillValid(userId,epoch)||!adminNow())return;
      applyServerData(data,{resetDrafts:false});
      setStatus('已解除本系统保存的 FlyBest 授权。如需撤销供应商侧授权，请到 FlyBest 账户中处理。','success');
    }catch(error){
      if(!sessionStillValid(userId,epoch)||!adminNow())return;
      setStatus(error instanceof Error?error.message:'解除授权失败','error');
    }
  }

  function supabaseSecretsUrl(){
    try{
      const host=new URL(SUPABASE_URL).hostname;
      const ref=host.split('.')[0];
      if(ref&&/^[a-z0-9-]+$/i.test(ref))return `https://supabase.com/dashboard/project/${ref}/settings/functions`;
    }catch{}
    return '';
  }

  function openDetails(channelId){
    const channel=channelById(channelId);if(!channel)return;
    openSecretDialog(channel,{detailsOnly:true});
  }

  function openSecretDialog(channel,{detailsOnly=false}={}){
    const dialog=byId('channelSecretDialog');
    const title=byId('channelSecretTitle');
    const body=byId('channelSecretBody');
    const status=byId('channelSecretStatus');
    if(!dialog||!body)return;
    if(title)title.textContent=channel.serviceName||channel.label||'渠道说明';
    if(status){status.textContent='';status.className='ai-status';}
    const secrets=Array.isArray(channel.credentialEnvNames)?channel.credentialEnvNames:[];
    const extras=SETUP_EXTRAS[channel.id]||[];
    const secretRows=[...secrets.map(name=>({name})),...extras];
    const secretsMarkup=secretRows.length?`<div class="ai-channel-secret-list">${secretRows.map(item=>`<div class="ai-channel-secret-row"><code>${esc(item.name)}${item.note?` <small style="font-family:inherit;color:#8d8373">— ${esc(item.note)}</small>`:''}</code><button type="button" class="button quiet" data-channel-copy-secret="${esc(item.name)}">复制名称</button></div>`).join('')}</div>`:'';
    const supabaseUrl=safeLink(supabaseSecretsUrl());
    const setupUrl=safeLink(channel.setupUrl);
    const docsUrl=safeLink(channel.docsUrl);
    const heading=detailsOnly?'接入说明与配置位置':'配置服务端密钥';
    body.innerHTML=`
      <h4>${esc(heading)}</h4>
      ${channel.reason?`<p>${esc(channel.reason)}</p>`:''}
      ${channel.requirement?`<p><strong>接入要求：</strong>${esc(channel.requirement)}</p>`:''}
      ${secretsMarkup?`<p>请在 <strong>Supabase → Edge Functions → Secrets</strong> 中按下列 <strong>Name</strong> 保存。Value 只在 Supabase 后台粘贴，不要发到聊天、前端或 GitHub；本页面不会显示或接收密钥值。</p>${secretsMarkup}`:''}
      ${channel.id==='flybest'?'<p>FlyBest 使用 OAuth 邮箱验证，不需要把令牌或验证码粘贴到本系统。点击渠道卡片的“登录授权”，在 FlyBest 官方页面完成验证即可；访问令牌和刷新令牌保存在服务端专用表，浏览器不会收到。</p>':''}
      <div class="ai-channel-secret-actions">
        ${supabaseUrl?`<a class="primary" href="${esc(supabaseUrl)}" target="_blank" rel="noopener noreferrer">打开 Supabase Secrets ↗</a>`:''}
        ${setupUrl?`<a href="${esc(setupUrl)}" target="_blank" rel="noopener noreferrer">官方申请 / 配置入口 ↗</a>`:''}
        ${docsUrl&&docsUrl!==setupUrl?`<a href="${esc(docsUrl)}" target="_blank" rel="noopener noreferrer">接口文档 ↗</a>`:''}
      </div>
      <p style="color:#928878;font-size:11px">修改 Secrets 后回到本页点击“刷新状态”并“测试连接”。如果仍显示缺少凭据，请确认 Secret 名称、值没有多余引号或空格，并等待 Edge Function 重新加载配置。</p>`;
    if(!dialog.open)dialog.showModal();
  }

  async function copyText(value){
    const text=String(value||'');
    try{
      if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(text);return true;}
    }catch{}
    try{
      const input=document.createElement('textarea');input.value=text;input.style.position='fixed';input.style.opacity='0';document.body.appendChild(input);input.select();
      const ok=document.execCommand('copy');input.remove();return ok;
    }catch{return false;}
  }

  function clearDraftsFor(channel){
    const draft=state.drafts.get(channel.id);
    if(!draft)return;
    if(Boolean(draft.enabled)===Boolean(channel.enabled)&&Boolean(draft.isDefault)===Boolean(channel.isDefault))state.drafts.delete(channel.id);
  }
  function handleChannelChange(event){
    const target=event.target instanceof Element?event.target:null;if(!target)return;
    const enabledInput=target.closest('[data-channel-enabled]');
    if(enabledInput){
      const channel=channelById(enabledInput.dataset.channelEnabled);if(!channel||!channel.available)return;
      const current=draftFor(channel);
      const enabled=Boolean(enabledInput.checked);
      state.lastError='';
      state.drafts.set(channel.id,{enabled,isDefault:enabled?Boolean(current.isDefault):false});
      clearDraftsFor(channel);render();return;
    }
    const defaultInput=target.closest('[data-channel-default]');
    if(defaultInput){
      const channel=channelById(defaultInput.dataset.channelDefault);if(!channel||channel.isHelper)return;
      const current=draftFor(channel);
      state.lastError='';
      state.drafts.set(channel.id,{enabled:Boolean(current.enabled),isDefault:Boolean(defaultInput.checked)});
      clearDraftsFor(channel);updateDirty();return;
    }
  }
  function handleChannelClick(event){
    const target=event.target instanceof Element?event.target:null;if(!target)return;
    const priceQuote=target.closest('[data-travel-price-quote]');
    if(priceQuote){
      event.preventDefault();
      let quote=null;
      try{quote=JSON.parse(priceQuote.dataset.travelPriceQuote||'{}');}catch{}
      const conversationId=typeof assistantConversationId!=='undefined'?assistantConversationId:'';
      if(!quote||!currentUser||!conversationId||typeof travelCompareSelection==='undefined'||typeof startTravelQuote!=='function')return;
      const entry={...quote,account_id:currentUser.id,conversation_id:conversationId,selectedAt:new Date().toISOString(),price_locked:true};
      const key=`server-quote:${currentUser.id}:${conversationId}:${quote.channel_label||''}:${quote.room_name||''}:${quote.customer_total_price||''}:${quote.check_in||''}`;
      travelCompareSelection.set(key,entry);
      startTravelQuote(entry);
      const dialog=byId('travelQuoteDialog');
      if(dialog&&!dialog.open)dialog.showModal();
      return;
    }
    const action=target.closest('[data-channel-action]');
    if(action){
      const kind=action.dataset.channelAction||'';
      const id=action.dataset.channelId||'';
      if(kind==='details'){event.preventDefault();openDetails(id);return;}
      if(kind==='test'){event.preventDefault();testChannel(id);return;}
      if(['trial','trial-confirm','trial-cancel'].includes(kind)){event.preventDefault();trialChannel(id,kind);return;}
      if(kind==='config'){event.preventDefault();const channel=channelById(id);if(channel)openSecretDialog(channel);return;}
      if(kind==='authorize'){event.preventDefault();startAuthorization();return;}
      if(kind==='disconnect'){event.preventDefault();disconnectAuthorization();return;}
    }
    const copy=target.closest('[data-channel-copy-secret]');
    if(copy){
      event.preventDefault();
      copyText(copy.dataset.channelCopySecret||'').then(ok=>{
        const status=byId('channelSecretStatus');
        if(status){status.textContent=ok?'已复制 Secret 名称。密钥值不在此页面。':'复制失败，请手动选择名称复制。';status.className=ok?'ai-status success':'ai-status error';}
      });
      return;
    }
    if(target.closest('#refreshTravelChannels')){event.preventDefault();refreshChannels();return;}
    if(target.closest('#saveTravelChannels')){event.preventDefault();saveChannels();return;}
  }
  document.addEventListener('change',handleChannelChange);
  document.addEventListener('click',handleChannelClick);

  // ---------- multi-source travel result cards ----------
  const COMPARE_STATUS_LABELS={
    ok:'有报价',not_found:'查不到',needs_input:'缺输入',unavailable:'不可用',disabled:'已停用',
    error:'查询失败',not_applicable:'不适用',
  };
  function compareStatus(status){
    const key=String(status||'');
    return `<span class="travel-compare-status ${esc(key)}">${esc(COMPARE_STATUS_LABELS[key]||key||'未知')}</span>`;
  }
  function shortText(value,maxLength=160){
    const text=String(value||'').trim();
    return text.length>maxLength?`${text.slice(0,maxLength-1)}…`:text;
  }
  function channelLatency(row){
    const parts=[];
    if(Number.isFinite(Number(row.latency_ms))&&Number(row.latency_ms)>0)parts.push(`${Number(row.latency_ms)} ms`);
    if(row.retrieved_at)parts.push(formatTime(row.retrieved_at));
    return parts.join(' · ');
  }
  function compareChannelCell(row){
    const latency=channelLatency(row);
    return `<div class="travel-compare-channel"><strong>${esc(row.channel_label||row.channel_id)}</strong>${compareStatus(row.status)}${latency?`<small>${esc(latency)}</small>`:''}</div>`;
  }
  function emptyCompareRow(row,colSpan){
    return `<tr class="is-empty"><td data-label="渠道">${compareChannelCell(row)}</td><td colspan="${colSpan}" data-label="状态" class="travel-compare-empty-cell"><span class="travel-compare-empty-msg">${esc(row.message||'当前没有返回可用报价。')}</span></td></tr>`;
  }
  function taxLabel(offer){
    if(offer.tax_included===true)return '含税';
    if(offer.tax_included===false)return '未含税/到店另付';
    return '税费口径未标明';
  }
  function refundLabel(offer){
    if(offer.refundable===true)return offer.cancel_policy||'可退款（截止时间未返回）';
    if(offer.refundable===false)return offer.cancel_policy||'不可退款';
    return offer.cancel_policy||'未返回';
  }
  function offerPriceMain(offer){
    if(offer.price_kind==='points'){
      return `<span class="travel-compare-price points">${esc(formatNumber(offer.points_per_night))} 分<small>每晚${offer.award_type?` · ${esc(offer.award_type)}`:''}</small></span>`;
    }
    if(offer.price_kind==='reference_text')return '<span class="travel-compare-sub">见下方摘要</span>';
    const amount=offer.price_per_room_per_night??offer.price_per_night;
    if(!Number.isFinite(Number(amount))||Number(amount)<=0)return '<span class="travel-compare-sub">待核价</span>';
    return `<span class="travel-compare-price">${esc(formatMoney(amount,offer.currency))}<small>${esc(taxLabel(offer))}</small></span>`;
  }
  function offerPriceTotal(offer){
    if(offer.price_kind==='points'){
      const copay=offer.cash_copay>0?` + ${formatMoney(offer.cash_copay,offer.currency)}`: '';
      return `<span class="travel-compare-price points">${esc(formatNumber(offer.points_total))} 分${esc(copay)}<small>全程积分</small></span>`;
    }
    if(offer.price_kind==='reference_text')return '<span class="travel-compare-sub">—</span>';
    if(!(Number(offer.total_price)>0))return '<span class="travel-compare-sub">全程待核价</span>';
    return `<span class="travel-compare-price">${esc(formatMoney(offer.total_price,offer.currency))}<small>全程总价</small></span>`;
  }
  function offerMeal(offer){
    if(offer.price_kind==='points')return offer.award_type?`积分房 · ${offer.award_type}`:'积分房';
    if(offer.price_kind==='reference_text')return '自然语言摘要';
    if(offer.price_kind==='perks'){
      const perks=Array.isArray(offer.perks)?offer.perks:[];
      return [offer.meal_plan,...perks].filter(Boolean).join(' · ')||'权益房';
    }
    return offer.meal_plan||'未返回';
  }
  function commissionMoney(amount,currency){
    if(!Number.isFinite(Number(amount)))return '佣金未提供';
    return currency?formatMoney(amount,currency):`${formatNumber(amount)}（币种未提供）`;
  }
  function offerPricingNote(offer){
    const parts=[];
    if(offer.price_basis==='channel_reference')parts.push('渠道参考价');
    else if(offer.price_basis==='public_price')parts.push('公开价');
    else if(offer.price_basis==='net_estimate'){
      parts.push(offer.net_known===true&&typeof offer.net_total==='number'?`净价成本 ${formatMoney(offer.net_total,offer.currency)}`:'净价待核，未推算对客价');
      parts.push('净价采购');
    }else if(offer.price_basis==='perks_rate'){
      parts.push('权益价');
    }else if(offer.price_basis==='points_award')parts.push('积分估值，仅内部参考');
    else if(offer.price_basis==='natural_language_reference')parts.push('自然语言参考摘要');
    return parts.join(' · ');
  }
  function estimateNote(rate,amount,base,currency){
    return typeof amount==='number'
      ?`预估 ${commissionMoney(amount,currency)}（税前房费 ${commissionMoney(base,currency)} × ${rate}%）`
      :`按税前房费 × ${rate}% 预估，待核税前房费`;
  }
  function commissionCell(row,offer){
    if(row.channel_id==='flybest'){
      if(offer.commission_known===true&&typeof offer.commission_amount==='number')return commissionMoney(offer.commission_amount,offer.commission_currency);
      if(typeof offer.commission_rate_percent==='number')return `比例 ${offer.commission_rate_percent}%`;
      if(offer.commission_estimate_percent!=null)return estimateNote(offer.commission_estimate_percent,offer.commission_estimate,offer.commission_pretax_total,offer.commission_estimate_currency);
      return '佣金未提供';
    }
    return '未知（未配置规则）';
  }
  function offerOptionHtml(offer,internalRow){
    const price=offer.price_kind==='points'
      ? `${formatNumber(offer.points_per_night)} 分/晚`
      : offer.price_kind==='reference_text'
        ? '自然语言摘要'
        : (offer.price_per_room_per_night??offer.price_per_night)
          ? `${formatMoney(offer.price_per_room_per_night??offer.price_per_night,offer.currency)}/晚`
          : '待核价';
    const lines=[
      offer.room_name||'方案',
      internalRow?.channel_id==='flybest'?'预计佣金 '+commissionCell(internalRow,offer):'',
      offer.bed_type?`床型 ${offer.bed_type}`:'',
      offer.meal_plan||'',
      offer.cancel_policy||'',
      Number(offer.total_price)>0?`全程 ${formatMoney(offer.total_price,offer.currency)}`:'',
    ].filter(Boolean);
    return `<div class="travel-compare-option"><b>${esc(price)} · ${esc(offer.room_name||'方案')}</b><span>${esc(lines.join(' · '))}</span>${offer.price_note?`<em>${esc(shortText(offer.price_note,180))}</em>`:''}</div>`;
  }
  function channelModeLabel(mode){
    if(mode==='requested')return '用户指定渠道';
    if(mode==='all')return '全部可用渠道';
    return '默认比价渠道';
  }
  function compareBoardHead(title,subtitle,result){
    const mode=result.customer_pricing?'对客参考':'只读参考';
    return `<div class="travel-board-head"><div><strong>奢隐 · ${esc(title)}</strong><span>${esc(subtitle)}</span></div><span class="travel-live">${esc(mode)} · ${esc(formatTime(result.retrieved_at))}</span></div>`;
  }
  function notesHtml(notes){
    const list=Array.isArray(notes)?notes.filter(Boolean):[];
    return list.length?`<ul class="travel-compare-notes">${list.map(note=>`<li>${esc(note)}</li>`).join('')}</ul>`:'';
  }
  function renderHotelChannelComparison(result){
    const query=result.query||{};
    const rows=Array.isArray(result.rows)?result.rows:[];
    const groups=Array.isArray(result.comparable_groups)?result.comparable_groups:[];
    const customerView=result.customer_pricing===true;
    const title='多源酒店参考价';
    const subtitle=[
      query.hotel_name,
      query.check_in&&query.check_out?`${query.check_in} → ${query.check_out}`:'',
      query.nights?`${query.nights} 晚 × ${query.rooms||1} 间`:'',
      query.adults_per_room?`每间 ${query.adults_per_room} 位成人${query.children?` + ${query.children} 位儿童`:''}`:'',
      query.currency,
    ].filter(Boolean).join(' · ');
    const meta=[
      `<span>酒店：<b>${esc(query.hotel_name||'')}</b>${query.city?` · ${esc(query.city)}`:''}</span>`,
      `<span>入住：<b>${esc(query.check_in||'')}</b> ｜ 离店：<b>${esc(query.check_out||'')}</b></span>`,
      `<span>房型条件：<b>${esc(query.rooms||1)} 间</b> · <b>${esc(query.nights||1)} 晚</b> · 每间 <b>${esc(query.adults_per_room||2)}</b> 成人${query.children?` · <b>${esc(query.children)}</b> 儿童`:''}</span>`,
      `<span>渠道范围：<b>${esc(query.channels_mode?channelModeLabel(query.channels_mode):'对客参考')}</b> · 币种 <b>${esc(query.currency||'')}</b></span>`,
    ].join('');
    const rule=groups.length
      ? `已找到 ${groups.length} 组房型、床型、餐食、取消、税费和币种完全一致的报价；只在组内比较最低价。其他渠道仅并列展示各自条件，不纳入最低价结论。`
      : '未找到跨渠道房型、床型、餐食、取消、税费和币种完全一致的报价组；以下只并列核对条件和价格，不宣称“全网最低”或“更便宜”。';
    const tableRows=[];
    const references=[];
    for(const row of rows){
      const offers=Array.isArray(row.offers)?row.offers:[];
      if(!offers.length){tableRows.push(emptyCompareRow(row,customerView?5:6));continue;}
      const primary=offers[0];
      if(primary.reference_text)references.push({label:row.channel_label,text:primary.reference_text});
      const extras=offers.slice(1);
      const details=extras.length?`<details class="travel-compare-details"><summary>查看其余 ${extras.length} 个方案</summary><div class="travel-compare-options">${extras.map(o=>offerOptionHtml(o,customerView?null:row)).join('')}</div></details>`:'';
      const sandbox=primary.is_sandbox?'沙盒价格，不承诺真实可订':'';
      const pricingNote=customerView?'':offerPricingNote(primary);
      const allRoomsNote=!customerView&&Number(query.rooms||1)>1&&typeof primary.price_all_rooms_night_price==='number'?`全部房间每晚 ${formatMoney(primary.price_all_rooms_night_price,primary.currency)}`:'';
      const notes=[primary.bed_type?`床型 ${primary.bed_type}`:'',pricingNote,allRoomsNote,sandbox,primary.price_note?shortText(primary.price_note,180):''].filter(Boolean).join(' · ');
      tableRows.push(`<tr class="is-primary">
        <td data-label="渠道">${compareChannelCell(row)}</td>
        <td data-label="房型 / 方案" class="travel-compare-room"><b>${esc(primary.room_name||'房型未返回')}</b>${notes?`<small>${esc(notes)}</small>`:''}${details}</td>
        <td data-label="餐食 / 权益">${esc(offerMeal(primary))}</td>
        <td data-label="均价 / 晚" class="travel-compare-price-cell">${offerPriceMain(primary)}</td>
        <td data-label="全程预估" class="travel-compare-total-cell">${offerPriceTotal(primary)}</td>
        <td data-label="取消规则">${esc(refundLabel(primary))}</td>
        ${customerView?'':`<td data-label="预计佣金">${esc(commissionCell(row,primary))}</td>`}
      </tr>`);
    }
    const table=tableRows.length?`<div class="travel-compare-table-box"><table class="travel-compare-table"><thead><tr><th>渠道</th><th>房型 / 方案</th><th>餐食 / 权益</th><th>均价 / 晚</th><th>全程预估</th><th>取消规则</th>${customerView?'':'<th>预计佣金</th>'}</tr></thead><tbody>${tableRows.join('')}</tbody></table></div>`:'';
    const groupHtml=groups.length?`<div class="travel-compare-groups"><strong>可直接比较的条件组</strong>${groups.map(group=>{
      const offers=Array.isArray(group.offers)?group.offers:[];
      return `<div class="travel-compare-group"><div class="travel-compare-group-head"><b>组内最低 ${esc(formatMoney(group.lowest_price_per_night,group.currency))}/晚</b><span>${esc(offers.length)} 个条件一致报价</span></div><p>${offers.map(offer=>`${esc(offer.channel_label||offer.channel_id)}：${esc(formatMoney(offer.price_per_night,group.currency))}/晚 · ${esc(offer.room_name||'')} · ${esc(offer.meal_plan||'')}`).join('<br>')}</p><small>${esc(group.basis||'')}</small></div>`;
    }).join('')}</div>`:'';
    const referenceHtml=references.length?references.map(item=>`<div class="travel-compare-reference"><b>${esc(item.label)} · 自然语言摘要</b>${esc(item.text)}</div>`).join(''):'';
    const quotes=!customerView&&Array.isArray(result.customer_quotes)?result.customer_quotes.filter(quote=>quote&&quote.price_locked===true&&Number(quote.customer_total_price)>0):[];
    const canQuote=quotes.length>0&&typeof canFeature==='function'&&canFeature('travel.raw_price')&&canFeature('orders.view');
    const quoteHtml=canQuote?`<div class="travel-compare-quotes"><strong>生成客户报价（按普通用户规则）</strong><p>客户报价只使用服务端生成的对客总价，不包含佣金、内部渠道或原价。</p><div class="travel-compare-quote-actions">${quotes.slice(0,8).map(quote=>`<button type="button" class="travel-compare-btn" data-travel-price-quote="${esc(JSON.stringify(quote))}">${esc(quote.channel_label||'渠道')} · ${esc(quote.room_name||'房型')} · ${esc(formatMoney(quote.customer_total_price,quote.currency))}</button>`).join('')}</div></div>`:'';
    const empty=rows.length?'':`<div class="travel-compare-empty">${customerView?'当前没有可用的对客酒店报价渠道。':'当前没有可用且启用的默认渠道。请在“设置 → AI 渠道管理”中启用渠道，或在提问时明确指定渠道。'}</div>`;
    return `<section class="travel-compare-board" aria-label="多源酒店参考价">
      ${compareBoardHead(title,subtitle,result)}
      <div class="travel-compare-meta">${meta}</div>
      <p class="travel-compare-rule ${groups.length?'':'honest'}">${esc(rule)}</p>
      ${empty}
      ${table}
      ${groupHtml}
      ${referenceHtml}
      ${quoteHtml}
      ${notesHtml(result.notes)}
      <p class="travel-compare-foot"><span>只读参考：不锁价、不预订、不支付，也不写入订单、GMV、成本或收款。</span>${customerView?'':'<span>预计佣金未知时不填零。</span>'}</p>
    </section>`;
  }
  function formatDurationSeconds(seconds){
    const total=Number(seconds);
    if(!Number.isFinite(total)||total<=0)return '';
    const hours=Math.floor(total/3600),minutes=Math.round((total%3600)/60);
    return `${hours?`${hours} 小时 `:''}${minutes?`${minutes} 分钟`:''}`.trim();
  }
  function flightStops(stops){
    if(stops===null||stops===undefined||!Number.isFinite(Number(stops)))return '经停未返回';
    const count=Number(stops);
    return count<=0?'直飞':`经停 ${count} 次`;
  }
  function baggageLabel(baggage){
    if(!baggage||typeof baggage!=='object')return '未返回';
    const parts=[
      Number.isFinite(Number(baggage.checkedBag))?`托运 ${Number(baggage.checkedBag)} 件`:'',
      Number.isFinite(Number(baggage.cabinBag))?`手提 ${Number(baggage.cabinBag)} 件`:'',
      Number.isFinite(Number(baggage.personalItem))?`个人物品 ${Number(baggage.personalItem)} 件`:'',
    ].filter(Boolean);
    return parts.length?parts.join(' · '):'未返回';
  }
  function flightTypeLabel(value){
    if(/round|return/i.test(String(value||'')))return '往返';
    if(/oneway|one_way|single/i.test(String(value||'')))return '单程';
    return value?String(value):'行程类型未返回';
  }
  function flightTimeCell(itinerary){
    const depart=String(itinerary.departure_time||'—').replace('T',' ').slice(0,16);
    const arrive=String(itinerary.arrival_time||'—').replace('T',' ').slice(0,16);
    const ret=itinerary.return_departure_time?`<small>返程 ${esc(String(itinerary.return_departure_time).replace('T',' ').slice(0,16))} → ${esc(String(itinerary.return_arrival_time||'—').replace('T',' ').slice(0,16))}</small>`:'';
    return `${esc(depart)} → ${esc(arrive)}${ret}`;
  }
  function renderFlightChannelComparison(result){
    const query=result.query||{};
    const rows=Array.isArray(result.rows)?result.rows:[];
    const subtitle=[
      `${query.origin||''} → ${query.destination||''}`,
      query.return_date?`${query.departure_date||''} → ${query.return_date}`:`${query.departure_date||''} 出发`,
      query.currency,
    ].filter(Boolean).join(' · ');
    const meta=[
      `<span>航线：<b>${esc(query.origin||'')} → ${esc(query.destination||'')}</b></span>`,
      `<span>日期：<b>${esc(query.departure_date||'')}</b>${query.return_date?` ｜ 返程 <b>${esc(query.return_date)}</b>`:''}</span>`,
      `<span>乘客：<b>${esc(query.adults||1)}</b> 成人${query.children?` · <b>${esc(query.children)}</b> 儿童`:''}${query.infants?` · <b>${esc(query.infants)}</b> 婴儿`:''}</span>`,
      `<span>舱位：<b>${esc(query.cabin_class||'economy')}</b> · 币种 <b>${esc(query.currency||'')}</b> · 渠道范围：<b>${esc(query.channels_mode?channelModeLabel(query.channels_mode):'对客参考')}</b></span>`,
    ].join('');
    const tableRows=[];
    let truncated=false;
    for(const row of rows){
      const itineraries=Array.isArray(row.itineraries)?row.itineraries:[];
      if(!itineraries.length){tableRows.push(emptyCompareRow(row,6));continue;}
      const visible=itineraries.slice(0,5);
      if(itineraries.length>visible.length)truncated=true;
      visible.forEach((item,index)=>{
        const channel=index===0?compareChannelCell(row):`<span class="travel-compare-sub">同一渠道</span>`;
        const flightTitle=item.title||[item.airline,item.origin&&item.destination?`${item.origin} → ${item.destination}`:''].filter(Boolean).join(' · ');
        const numbers=Array.isArray(item.flight_numbers)&&item.flight_numbers.length?`<small>航班 ${esc(item.flight_numbers.join(' / '))}</small>`:'';
        const conditions=[
          flightTypeLabel(item.trip_type),
          item.cabin_class?String(item.cabin_class):'',
          item.price_note?shortText(item.price_note,150):'',
        ].filter(Boolean).join(' · ');
        tableRows.push(`<tr class="is-primary">
          <td data-label="渠道">${channel}</td>
          <td data-label="航班" class="travel-compare-room"><b>${esc(flightTitle||'航班')}</b>${numbers}</td>
          <td data-label="时刻">${flightTimeCell(item)}</td>
          <td data-label="时长 / 经停">${esc(formatDurationSeconds(item.duration_seconds)||item.duration_text||'未返回')}<small class="travel-compare-sub">${esc(flightStops(item.stops))}</small></td>
          <td data-label="行李">${esc(baggageLabel(item.baggage))}</td>
          <td data-label="价格" class="travel-compare-price-cell"><span class="travel-compare-price">${esc(formatMoney(item.price,item.currency))}<small>${item.is_customer_price?'对客参考价':'现金票价'}</small></span></td>
          <td data-label="条件">${esc(conditions)}</td>
        </tr>`);
      });
    }
    const table=tableRows.length?`<div class="travel-compare-table-box"><table class="travel-compare-table"><thead><tr><th>渠道</th><th>航班</th><th>时刻</th><th>时长 / 经停</th><th>行李</th><th>价格</th><th>条件</th></tr></thead><tbody>${tableRows.join('')}</tbody></table></div>`:'';
    const empty=rows.length?'':`<div class="travel-compare-empty">当前没有可用且启用的机票渠道。可在“设置 → AI 渠道管理”中启用，或在提问时明确指定渠道。</div>`;
    const truncatedNote=truncated?'<p class="travel-compare-rule honest">部分渠道还有更多行程未展开，可继续缩小日期、舱位或航司范围让 AI 筛选。</p>':'';
    return `<section class="travel-compare-board" aria-label="多源机票参考价">
      ${compareBoardHead('多源机票参考价',subtitle,result)}
      <div class="travel-compare-meta">${meta}</div>
      <p class="travel-compare-rule honest">机票不是同质商品：航司、时刻、经停、行李和退改条件不同，不能只凭最低价判断更优。</p>
      ${empty}
      ${table}
      ${truncatedNote}
      ${notesHtml(result.notes)}
      <p class="travel-compare-foot"><span>只读现金价：不占位、不出票、不支付，也不写入订单、GMV 或收款。</span><span>币种不同时不可直接比较。</span></p>
    </section>`;
  }
  function renderActivityChannelComparison(result){
    const query=result.query||{};
    const rows=Array.isArray(result.rows)?result.rows:[];
    const subtitle=[query.search_term,query.start_date?`${query.start_date}${query.end_date&&query.end_date!==query.start_date?` → ${query.end_date}`:''}`:'',query.currency].filter(Boolean).join(' · ');
    const meta=[
      `<span>活动：<b>${esc(query.search_term||'')}</b></span>`,
      `<span>日期：<b>${esc(query.start_date||'')}</b>${query.end_date&&query.end_date!==query.start_date?` → <b>${esc(query.end_date)}</b>`:''}</span>`,
      `<span>币种：<b>${esc(query.currency||'')}</b> · 内容语言：<b>${esc(query.locale||'')}</b> · 渠道范围：<b>${esc(query.channels_mode?channelModeLabel(query.channels_mode):'对客参考')}</b></span>`,
    ].join('');
    const tableRows=[];
    let truncated=false;
    for(const row of rows){
      const experiences=Array.isArray(row.experiences)?row.experiences:[];
      if(!experiences.length){tableRows.push(emptyCompareRow(row,6));continue;}
      const visible=experiences.slice(0,5);
      if(experiences.length>visible.length)truncated=true;
      visible.forEach((item,index)=>{
        const channel=index===0?compareChannelCell(row):'<span class="travel-compare-sub">同一渠道</span>';
        const rating=item.rating?`${Number(item.rating).toFixed(1)}${item.review_count?` · ${Number(item.review_count)} 条评价`:''}`:'未返回';
        const duration=Number.isFinite(Number(item.duration_minutes))?`${Number(item.duration_minutes)} 分钟`:'未返回';
        const cancellation=item.free_cancellation===true?'可免费取消':item.free_cancellation===false?'未提供免费取消':'未返回';
        tableRows.push(`<tr class="is-primary">
          <td data-label="渠道">${channel}</td>
          <td data-label="活动" class="travel-compare-room"><b>${esc(item.title)}</b><small>${esc([item.category,item.code].filter(Boolean).join(' · '))}</small></td>
          <td data-label="时长">${esc(duration)}</td>
          <td data-label="评分">${esc(rating)}</td>
          <td data-label="免费取消">${esc(cancellation)}</td>
          <td data-label="起价 / 人" class="travel-compare-price-cell"><span class="travel-compare-price">${esc(formatMoney(item.from_price,item.currency))}<small>每人起价</small></span></td>
          <td data-label="条件">${esc(item.price_note?shortText(item.price_note,160):'')}</td>
        </tr>`);
      });
    }
    const table=tableRows.length?`<div class="travel-compare-table-box"><table class="travel-compare-table"><thead><tr><th>渠道</th><th>活动</th><th>时长</th><th>评分</th><th>免费取消</th><th>起价 / 人</th><th>条件</th></tr></thead><tbody>${tableRows.join('')}</tbody></table></div>`:'';
    const empty=rows.length?'':`<div class="travel-compare-empty">当前没有可用且启用的活动渠道。可在“设置 → AI 渠道管理”中启用，或在提问时明确指定渠道。</div>`;
    const truncatedNote=truncated?'<p class="travel-compare-rule honest">部分渠道还有更多活动未展开，可继续缩小目的地、日期或活动类型让 AI 筛选。</p>':'';
    return `<section class="travel-compare-board" aria-label="活动参考价">
      ${compareBoardHead('多源活动参考价',subtitle,result)}
      <div class="travel-compare-meta">${meta}</div>
      <p class="travel-compare-rule honest">活动内容、时长、人数和取消条款不同，起价仅作参考，不能直接判定同条件最低。</p>
      ${empty}
      ${table}
      ${truncatedNote}
      ${notesHtml(result.notes)}
      <p class="travel-compare-foot"><span>只读活动起价：不预订、不占位、不支付。</span><span>起价通常为每人起价，最终以活动页为准。</span></p>
    </section>`;
  }

  const LEGACY_TRAVEL_KINDS=new Set(['hotel_reference_search','hotel_rate_plans','hotel_static_info','hotel_search_tags']);
  const CHANNEL_COMPARE_KINDS=['hotel_channel_comparison','flight_channel_comparison','activity_channel_comparison'];
  const CUSTOMER_TRAVEL_LABELS={rollinggo:'奢隐',trivago:'海外公开价',flybest:'高端权益价',ctrip:'携程问道'};
  const CUSTOMER_LEGACY_LABELS={
    '主渠道':'奢隐','奢隐主渠道':'奢隐','公开住宿价渠道一':'海外公开价','净价渠道':'海外优惠价','权益价渠道二':'高端权益价','独立授权渠道一':'携程问道',
    'Rolling\u0047o':'奢隐','\u9053\u65c5':'奢隐','Trivago':'海外公开价','Fly\u0042est':'高端权益价','\u643a\u7a0b\u95ee\u9053':'携程问道',
  };
  const CUSTOMER_CARD_UNSAFE=/(commission|佣金|返佣|返利|返点|抽成|抽佣|扣佣|净价|采购价|底价|成本|利润|渠道价|代理价|同行价|批发价|内部价|供应商|内部使用|confidential|internal\s*use|supplier|net\s*rate|net\s*price|agent\s*rate|wholesale|b2b|\bcost\b|\bprofit\b|\bmargin\b|\bmarkup\b)/i;
  const CUSTOMER_CARD_BRAND=/(Rolling\u0047o|\u9053\u65c5|Trivago|Skiplagged|LiteAPI|Nuit\u00e9e|Nuitee|Fly\u0042est|Directrate|\u643a\u7a0b\u95ee\u9053|Trip\.com|Expedia|Booking\.com|Agoda|Sabre|MyTour|SVAMI|Virtuoso)/i;
  const CUSTOMER_CARD_PERCENT=/%|\bpercent\b/i;
  function customerCardUnsafe(value,allowPercent=false){
    const text=String(value??'').normalize('NFKC');
    return CUSTOMER_CARD_UNSAFE.test(text)||CUSTOMER_CARD_BRAND.test(text)||(!allowPercent&&CUSTOMER_CARD_PERCENT.test(text));
  }
  function customerCardText(value,fallback,allowPercent=false){
    const text=String(value??'').replace(/\s+/g,' ').trim();
    return !text||customerCardUnsafe(text,allowPercent)?fallback:text.slice(0,240);
  }
  function sanitizeCustomerOfferText(offer){
    const copy={...offer};
    delete copy.channel_id;
    copy.room_name=customerCardText(copy.room_name,'房型信息待核实');
    if(copy.bed_type)copy.bed_type=customerCardText(copy.bed_type,'床型待核实');
    if(copy.meal_plan)copy.meal_plan=customerCardText(copy.meal_plan,'餐食以确认单为准');
    if(copy.cancel_policy)copy.cancel_policy=customerCardText(copy.cancel_policy,'取消条款以确认单为准',true);
    if(Array.isArray(copy.perks))copy.perks=copy.perks.map(item=>String(item??'').trim()).filter(Boolean).filter(item=>!customerCardUnsafe(item)).slice(0,12);
    if(copy.price_note)copy.price_note=customerCardText(copy.price_note,'对客参考价，最终以奢隐确认为准；不含订单、GMV 或收款含义。');
    return copy;
  }
  function sanitizeCustomerRateText(rate){
    const copy={...rate};
    copy.room_name=customerCardText(copy.room_name,'房型信息待核实');
    if(copy.rate_plan_name)copy.rate_plan_name=customerCardText(copy.rate_plan_name,'套餐信息待核实');
    if(copy.bed_type)copy.bed_type=customerCardText(copy.bed_type,'床型待核实');
    if(copy.meal_plan)copy.meal_plan=customerCardText(copy.meal_plan,'餐食以确认单为准');
    if(copy.cancel_policy)copy.cancel_policy=customerCardText(copy.cancel_policy,'取消条款以确认单为准',true);
    return copy;
  }
  function customerVisibleChannelLabel(row){
    const id=String(row?.channel_id||'');
    if(id==='directrate')return null;
    if(CUSTOMER_TRAVEL_LABELS[id])return CUSTOMER_TRAVEL_LABELS[id];
    const label=String(row?.channel_label||'');
    if(label==='积分渠道'||/^Directrate$/i.test(label))return null;
    return Object.prototype.hasOwnProperty.call(CUSTOMER_LEGACY_LABELS,label)?CUSTOMER_LEGACY_LABELS[label]:label;
  }
  // Server results are already mapped. This display-only normalization keeps
  // old customer-safe history on the latest public names and removes any
  // legacy Directrate row without re-pricing anything.
  function normalizeCustomerTravelResult(result){
    if(!result||result.customer_pricing!==true)return result;
    const pointsAllowed=typeof currentProfile!=='undefined'&&currentProfile?.role==='vip';
    if(result.channel_id==='directrate'||result.channel_label==='积分渠道')return null;
    const copy={...result};
    if(typeof result.channel_label==='string'){
      const label=customerVisibleChannelLabel(result);
      if(label===null)return null;
      copy.channel_label=label;
    }
    copy.rows=(Array.isArray(result.rows)?result.rows:[]).map(row=>{
      const label=customerVisibleChannelLabel(row);
      if(label===null)return null;
      const next={...row,channel_label:label};
      delete next.channel_id;
      const originalOffers=Array.isArray(row.offers)?row.offers:[];
      if(Array.isArray(next.offers))next.offers=next.offers.map(sanitizeCustomerOfferText);
      if(!pointsAllowed&&Array.isArray(next.offers)){
        for(const offer of next.offers){
          for(const field of ['commission_estimate','commission_estimate_percent','commission_estimate_currency','commission_estimate_note','commission_estimate_cny','commission_pretax_total','commission_pretax_total_cny']) delete offer[field];
        }
        next.offers=next.offers.filter(offer=>offer?.price_kind!=='points');
        if(originalOffers.length&&originalOffers.every(offer=>offer?.price_kind==='points'))return null;
      }
      if(Array.isArray(next.itineraries))next.itineraries=next.itineraries.map(item=>item&&typeof item==='object'?{...item,...(item.price_note?{price_note:customerCardText(item.price_note,'以最终确认为准。')}:{})}:item);
      if(Array.isArray(next.experiences))next.experiences=next.experiences.map(item=>item&&typeof item==='object'?{...item,...(item.price_note?{price_note:customerCardText(item.price_note,'以最终活动页为准。')}:{})}:item);
      return next;
    }).filter(Boolean);
    if(Array.isArray(result.comparable_groups)){
      copy.comparable_groups=result.comparable_groups.map(group=>{
        const rawOffers=Array.isArray(group.offers)?group.offers:[];
        const offers=rawOffers.map(offer=>{
          const label=customerVisibleChannelLabel(offer);
          return label===null?null:{...offer,channel_label:label};
        }).filter(Boolean);
        // If a hidden channel was part of a group, its advertised lowest may
        // have come from that channel. Drop the whole group instead of making
        // a possibly wrong lowest-price claim from the remaining offers.
        if(offers.length!==rawOffers.length)return null;
        return offers.length?{...group,offers:offers.map(sanitizeCustomerOfferText)}:null;
      }).filter(Boolean);
    }
    if(Array.isArray(result.rates)){
      copy.rates=result.rates.map(rate=>rate&&typeof rate==='object'?sanitizeCustomerRateText(rate):rate);
    }
    return copy;
  }
  if(typeof window.renderAssistantTravelResults==='function'){
    const previousRenderTravel=window.renderAssistantTravelResults;
    window.renderAssistantTravelResults=function(results){
      if(!Array.isArray(results)||!results.length)return '';
      const normalizedResults=results.map(normalizeCustomerTravelResult).filter(Boolean);
      const redacted=normalizedResults.filter(item=>item&&item.redacted===true);
      const inactive=normalizedResults.filter(item=>item&&item.redacted!==true);
      const legacy=inactive.filter(item=>item&&typeof item==='object'&&LEGACY_TRAVEL_KINDS.has(String(item.kind||'')));
      const legacyHtml=legacy.length?previousRenderTravel(legacy):'';
      const latest=new Map();
      for(const item of inactive){
        if(!item||typeof item!=='object')continue;
        const kind=String(item.kind||'');
        if(CHANNEL_COMPARE_KINDS.includes(kind))latest.set(kind,item);
      }
      const parts=[];
      if(latest.has('hotel_channel_comparison'))parts.push(renderHotelChannelComparison(latest.get('hotel_channel_comparison')));
      if(latest.has('flight_channel_comparison'))parts.push(renderFlightChannelComparison(latest.get('flight_channel_comparison')));
      if(latest.has('activity_channel_comparison'))parts.push(renderActivityChannelComparison(latest.get('activity_channel_comparison')));
      const channelHtml=parts.length?`<div class="assistant-travel assistant-travel-channels" aria-label="旅行多渠道比价">${parts.join('')}</div>`:'';
      const redactedHtml=redacted.length?`<div class="travel-compare-empty">历史旅行报价已隐藏，请按当前账号权限重新查询。</div>`:'';
      return `${legacyHtml}${redactedHtml}${channelHtml}`;
    };
  }

  // Wrap existing view/permission hooks without modifying app.js.
  if(typeof window.showView==='function'){
    const previousShowView=window.showView;
    window.showView=function(view){
      const result=previousShowView.apply(this,arguments);
      if(view==='settings'&&currentProfile?.role==='admin'&&!state.loaded&&!state.loading)loadChannels();
      return result;
    };
  }
  if(typeof window.applyFeatureVisibility==='function'){
    const previousApplyFeatureVisibility=window.applyFeatureVisibility;
    window.applyFeatureVisibility=function(){
      const result=previousApplyFeatureVisibility.apply(this,arguments);
      if(currentProfile?.role==='admin'){
        if(typeof activeView==='string'&&activeView==='settings'&&!state.loaded&&!state.loading)loadChannels();
      }else if(state.channels.length||state.loaded){
        clearChannelUI();
      }
      return result;
    };
  }
  if(adminNow()&&typeof activeView==='string'&&activeView==='settings')loadChannels();
})();
