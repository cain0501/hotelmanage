// The journal reads the current session only. The existing forms own all writes.
const journal = (() => {
  const el = id => document.getElementById(id);
  const safe = value => escapeHtml(String(value ?? ''));
  const shift = (day, n) => new Date(Date.parse(day+'T00:00:00Z') + n*86400000).toISOString().slice(0,10);
  const weekday = day => '周'+'日一二三四五六'[new Date(day+'T00:00:00Z').getUTCDay()];
  const short = day => day.slice(5).replace('-', '/');
  const arrivals = () => orders.filter(o => o.type==='hotel' && /^\d{4}-\d{2}-\d{2}$/.test(o.serviceDate) && Number.isFinite(Date.parse(o.serviceDate)) && !isFailedOrder(o))
    .sort((a,b) => a.serviceDate.localeCompare(b.serviceDate));
  const pending = o => ['booked','confirming','pending'].includes(o.status);
  let selected, first, lastDate, expanded = false;
  const menu = open => {
    el('journalMenu').hidden = !open;
    for (const id of ['journalToggle','journalAccount']) el(id).setAttribute('aria-expanded',String(open));
  };
  function permissions() {
    el('cashMore').hidden=!canFeature('other_income.manage');
    el('journalAccount').textContent = currentUser?.email?.[0]?.toUpperCase() || '奢';
    el('askJournal').hidden = !canFeature('ai.use');
    if(el('askJournal').hidden) el('aiView').classList.remove('journal-docked');
    el('migrateLocalData').hidden = !canFeature('orders.import');
    el('journalLogo').disabled = !canFeature('dashboard.view');
  }
  function reset() {
    priorRateMessages.clear();
    setReadingMode(false);
    el('aiView').classList.remove('rate-results');
    hotels.reset();
    operations.reset();
    selected = first = lastDate = undefined;
    expanded = false;
    menu(false);
    el('aiView').classList.remove('journal-docked');
    el('homeView').replaceChildren();
    el('aiAccountingText').value='';
    el('journalPrompts').replaceChildren();
    el('calendarView').replaceChildren();
    el('askJournal').hidden = true;
    el('appShell').dataset.page = 'home';
    el('homeView').textContent='正在读取预订…';
    document.querySelectorAll('.view').forEach(v => v.classList.toggle('active',v.id==='homeView'));
    activeView = 'home';
  }
  function navigate(view) {
    menu(false);
    el('aiView').classList.remove('journal-docked');
    el('appShell').dataset.page = view;
    if(view==='ai') prompts(view);
    if (view==='home' || view==='calendar') {
      if (lastDate && lastDate!==chinaToday()) {
        selected = first = undefined;
        viewRender.invalidate();
      }
      lastDate = chinaToday();
    }
  }
  function button(text,attr) { return `<button ${attr}>${text}</button>`; }
  function create(day) {
    return canFeature('orders.edit') ? button(orders.length?'＋ 新增预订':'＋ 新增首笔预订',`data-reserve="${day}"`) : '';
  }
  function row(o,card=false) {
    const name = safe(o.customer || o.guestNames || '未填客户');
    const date = safe(short(o.serviceDate));
    const status = pending(o)?statusText(o):customerReceivable(o)?'待收款':statusText(o);
    return `<button class="j-booking ${card?'j-card':''}" data-detail="${safe(o.id)}">
      ${hotels.cover(o)}
      <span class="j-copy"><small>${name}　/　${safe(o.product || o.location || '酒店预订')}</small>
      <strong>${safe(o.supplier || '未填酒店')}</strong>
      <small>${date}${o.checkOutDate?' — '+safe(short(o.checkOutDate)):''}${o.nights?'　·　'+safe(o.nights)+' 晚':''}</small></span>
      <span class="j-price"><em>${status}</em><b>${compactCurrency(o.gmv||0)} ›</b></span></button>`;
  }
  function week(start,list) {
    const counts = new Map();
    for(const o of list) counts.set(o.serviceDate,(counts.get(o.serviceDate)||0)+1);
    return '<div class="j-week">'+Array.from({length:7},(_,i)=>{
      const day=shift(start,i);
      return button(`<small>${day===chinaToday()?'今天':weekday(day)}</small><b>${short(day)}</b><span>${counts.get(day)||'·'}</span>`,
        `data-day="${day}" aria-pressed="${day===(activeView==='calendar'?selected:chinaToday())}"`);
    }).join('')+'</div>';
  }
  function previewHtml(preview) {
    const today = chinaToday(), rows = preview.orders || [];
    const failed = Boolean(preview.error) || el('cloudStatus').classList.contains('sync-error');
    const now = rows.filter(o => o.serviceDate === today);
    const next = rows.filter(o => o.serviceDate > today && o.serviceDate <= shift(today,7));
    const main = now.length ? now : next.slice(0,4);
    const todos = rows.filter(o => pending(o) || customerReceivable(o)).slice(0,4);
    const heading = now.length ? '今日有 '+now.length+' 笔入住' : next.length ? '下一次抵达 · '+short(next[0].serviceDate) : '正在核对完整预订';
    const card = o => `<div class="j-booking j-card j-preview-card" aria-disabled="true">${hotels.cover(o)}
      <span class="j-copy"><small>${safe(o.customer || o.guestNames || '未填客户')}　/　${safe(o.product || o.location || '酒店预订')}</small>
      <strong>${safe(o.supplier || '未填酒店')}</strong>
      <small>${safe(short(o.serviceDate))}${o.checkOutDate?' — '+safe(short(o.checkOutDate)):''}${o.nights?'　·　'+safe(o.nights)+' 晚':''}</small></span>
      <span class="j-price"><em>${pending(o)?'待确认':customerReceivable(o)?'待收款':statusText(o)}</em></span></div>`;
    const todo = o => `<div class="j-task j-preview-task">
      <span>${safe(o.customer || '未填客户')} · ${pending(o)?'预订待确认':'跟进尾款'}<small>${safe(o.supplier)}</small></span>
      <b>${safe(o.serviceDate)}</b></div>`;
    const metric = (label, note) => `<div class="j-preview-metric"><span>${label}</span><b>加载中…</b><small>${note}</small></div>`;
    return `<div class="j-preview-note" role="status"><b>${failed?'近期预订先览暂时不可用':'正在核对完整经营数据'}</b>
      <span>${failed?safe(preview.error || '连接失败')+'，可重新加载。'+button('重新加载','data-reload'):'以下为近七天入住先览，经营汇总和待办仍在加载。'} 此区域仅用于优先查看，不参与保存、查重、资金计算或导出。</span></div>
      <div class="j-hero"><small>SHAYIN　 /　 DAILY JOURNAL　　 ${short(today)} · ${weekday(today)}</small>
      <h1>${heading}</h1><p>近期入住先览 · 完整数据就绪后自动替换</p></div>
      <div class="j-metrics j-preview-metrics">
        ${metric('订单销售额','完整口径核对中')}${metric('订单利润','完整口径核对中')}
        ${metric('客户待收','完整口径核对中')}${metric('今日入住','完整口径核对中')}</div>
      <div class="j-columns"><div><div class="j-head"><h2>${now.length?'今日抵达':next.length?'未来七天入住':'近七天暂无入住'}</h2></div>
      <div class="j-list ${main.length>0&&main.length<=4?'j-cards':''}">${main.map(card).join('')||'<p class="j-empty">正在核对完整预订…</p>'}</div></div>
      <div><div class="j-head"><h2>待办先览</h2></div><div class="j-list">${todos.map(todo).join('')||'<p class="j-empty">完整待办核对中…</p>'}</div></div></div>`;
  }
  function loading(target) {
    if (cloudReady) return false;
    const preview = firstScreenPreview && currentUser && firstScreenPreview.userId === currentUser.id && firstScreenPreview.epoch === sessionEpoch ? firstScreenPreview : null;
    if (preview) {
      target.innerHTML = previewHtml(preview);
      hotels.ensureCovers(preview.orders || []);
      return true;
    }
    target.innerHTML = '<div class="j-empty" role="status">'+(el('cloudStatus').classList.contains('sync-error')?
      '云端数据读取失败。'+button('重新加载','data-reload'):'正在读取预订…')+'</div>';
    return true;
  }
  function renderCalendar() {
    const target=el('calendarView');
    if(loading(target) || !canFeature('orders.view')) return;
    lastDate=chinaToday();
    selected ||= lastDate;
    first ||= selected;
    target.dataset.selected=selected;
    const all=arrivals(), day=all.filter(o=>o.serviceDate===selected);
    target.innerHTML=`<div class="j-head"><h1>入住日历</h1><div>
      ${button('‹ 上周','data-week="-7"')}${button('今天','data-day="'+chinaToday()+'"')}${button('下周 ›','data-week="7"')}</div></div>
      ${week(first,all)}<div class="j-head"><h2>${selected}　${weekday(selected)} · ${day.length} 笔</h2>${create(selected)}</div>
      <div class="j-list">${day.map(o=>row(o)).join('')||'<p class="j-empty">当日暂无入住安排</p>'}</div>`;
    hotels.ensureCovers(day);
  }
  function renderHome() {
    const target=el('homeView');
    if(loading(target) || !canFeature('dashboard.view')) return;
    const today=chinaToday(), allowed=canFeature('orders.view'), ai=canFeature('ai.use');
    lastDate=today;
    const all=allowed?arrivals():[];
    const now=all.filter(o=>o.serviceDate===today), future=all.filter(o=>o.serviceDate>today);
    const next=future.filter(o=>o.serviceDate<=shift(today,7));
    const snapshot=dashboardCore.dashboardSnapshot({orders,window:null});
    const sales=snapshot.orders.reduce((sum,o)=>sum+Number(o.gmv||0),0);
    const tasks=allowed?snapshot.orders.filter(o=>!isFailedOrder(o)&&(pending(o)||customerReceivable(o)))
      .sort((a,b)=>String(a.serviceDate||'9999').localeCompare(String(b.serviceDate||'9999'))):[];
    const heading=!allowed?'今日经营概览':now.length?'今日有 '+now.length+' 笔入住':next.length?'下一次抵达 · '+short(next[0].serviceDate):orders.length?'今天暂无入住':'开启第一段旅程';
    const report=button('经营报表　→','data-go="dashboard"');
    const metric=(label,value,note,attr='data-report')=>button(`<span>${label}　›</span><b>${value}</b><small>${note}</small>`,attr);
    const main=now.length?now:next.length?next:future.slice(0,1);
    const group=(title,rows,cards)=>`<div class="j-head"><h2>${title}</h2>${button('查看日历　→','data-day="'+safe(rows[0]?.serviceDate||today)+'"')}</div>
      <div class="j-list ${cards?'j-cards':''}">${rows.map(o=>row(o,cards)).join('')||'<p class="j-empty">暂无后续预订</p>'}</div>`;
    const brief=tasks.length?`${tasks.filter(pending).length} 笔预订待确认，${snapshot.receivableOrders.length} 笔待收款，共 ${compactCurrency(snapshot.receivable)}`:'暂无待跟进的预订或收款';
    target.innerHTML=`<div class="j-hero">
      <small>SHAYIN　 /　 DAILY JOURNAL　　 ${short(today)} · ${weekday(today)}</small>
      <h1>${heading}</h1><p>今日旅居手册${allowed?'　 ·　 未来七天有 '+next.length+' 笔入住':''}</p>
      <div>${create(today)}${allowed?button('入住日历','data-go="calendar"'):''}${report}</div></div>
      ${ai?`<div class="j-brief"><i>✧</i><div><strong>奢隐助手　·　今日简报</strong><p>${allowed?brief:'查看经营数据，或继续上次对话。'}</p></div>
      ${button('问助手　→','data-ask="brief"')}${button('酒店比价','data-ask="hotel"')}</div>`:''}
      <div class="j-metrics">
      ${metric('订单销售额',compactCurrency(sales),snapshot.orders.length+' 笔 · 全部')}
      ${metric('订单利润',compactCurrency(snapshot.orderProfit),'全部订单')}
      ${metric('客户待收',compactCurrency(snapshot.receivable),snapshot.receivableOrders.length+' 笔',allowed?'data-receivable':'data-report')}
      ${allowed?metric('今日入住',now.length+' 笔','明日 '+next.filter(o=>o.serviceDate===shift(today,1)).length+' 笔','data-day="'+today+'"'):''}</div>
      ${allowed?`<div class="j-columns"><div>
      ${group(now.length?'今日抵达':next.length?'未来七天入住':'下一笔预订',main,main.length>0&&main.length<=4)}
      ${now.length&&next.length?group('接下来入住',next.slice(0,4),false):''}</div>
      <div><div class="j-head"><h2>优先跟进</h2>${tasks.length>4?button(expanded?'收起 ↑':'查看全部 '+tasks.length+' 笔 ↓','data-tasks'):''}</div>
      <div class="j-list">${tasks.slice(0,expanded?tasks.length:4).map(o=>button(`<span>${safe(o.customer||'未填客户')} · ${pending(o)?statusText(o):'跟进尾款'}<small>${safe(o.supplier)}</small></span><b>${customerReceivable(o)?compactCurrency(o.gmv-o.received):safe(o.serviceDate)} ›</b>`,`class="j-task" data-detail="${safe(o.id)}"`)).join('')||'<p class="j-empty">暂无待跟进事项</p>'}</div>
      <div class="j-head"><h2>未来七天</h2></div>${week(shift(today,1),all)}</div></div>`:''}`;
    hotels.ensureCovers([...main,...(now.length&&next.length?next.slice(0,4):[])]);
  }
  function prompts(view) {
    const ideas = {
      home:['今日跟进','请梳理今天需要跟进的预订和收款，按优先级列出。'],
      calendar:['入住安排','请按入住日期整理从 '+(selected||chinaToday())+' 起一周的酒店预订。'],
      orders:['订单核对','帮我检查待确认和待收款的订单。'],
      ledger:['资金核对','帮我汇总本月客户收款和供应商付款。'],
      dashboard:['分析报表','请分析'+(dashboardPeriodWindow()?.month||'全部月份')+'的订单销售额和利润变化。'],
      otherIncome:['登记收入','我想登记一笔其它收入，日期和金额是'],
      quality:['排查缺漏','如何核对订单中缺少的成本和收款信息？'],
    };
    const choices=[ideas[view]||ideas.home,['预订草稿','新增订单。请先为我整理一份酒店预订草稿，信息如下']];
    el('journalPrompts').innerHTML=choices.map(([label,text])=>button(label,'data-prompt="'+safe(text)+'"')).join('');
  }
  function ask(kind) {
    if (!canFeature('ai.use')) return;
    prompts(activeView);
    el('aiView').classList.add('journal-docked');
    const input=el('aiAccountingText');
    if(!input.value.trim()) input.value=kind==='hotel'?'帮我比较酒店，目的地、日期和人数是':
      kind==='brief'?'请梳理今天需要跟进的预订和收款，按优先级列出。':'';
    input.focus();
  }
  function detailActions(order) {
    const dialog=el('detailDialog');
    dialog.scrollTop=0;
    // The visible page already has the active date sort, filters and page boundaries.
    const list=activeView==='orders' ? Array.from(document.querySelectorAll('#orderTable tr[data-detail],#mobileOrderList article[data-detail],#orderBoard [data-detail]'),node=>node.dataset.detail) : [];
    const index=list.indexOf(String(order.id));
    const bar=document.createElement('div');
    bar.className='j-detail-tools';
    for (const [label,target] of [['‹ 上一笔',list[index-1]],['下一笔 ›',list[index+1]]]){
      if(index<0 || !target) continue;
      const item=document.createElement('button');
      item.textContent=label;
      item.onclick=()=>{if(canFeature('orders.view')) openDetails(target);};
      bar.append(item);
    }
    if(canFeature('ai.use') && canFeature('orders.view')){
      const ai=document.createElement('button');
      ai.textContent='✧ 询问这笔订单';
      ai.onclick=()=>{
        dialog.close();
        if(activeView!=='ai') ask();
        const input=el('aiAccountingText');
        const text='请核对订单 '+orderCode(order)+' 的确认和收付款状态。';
        input.setRangeText((input.value?'\n':'')+text,input.value.length,input.value.length,'end');
        input.focus();
      };
      bar.append(ai);
    }
    if(bar.childElementCount) el('detailContent').prepend(bar);
  }
  document.addEventListener('click',event=>{
    const b=event.target.closest('button');
    if (!event.target.closest('.journal-bar')) menu(false);
    if(!b || !b.closest('#appShell')) return;
    const d=b.dataset;
    if(['journalToggle','journalAccount'].includes(b.id)) menu(el('journalMenu').hidden);
    if(b.id==='closeJournalChat') el('aiView').classList.remove('journal-docked');
    if(d.ask==='hotel'){showView('rates');return;}
    if(b.id==='askJournal'||d.ask) ask(d.ask);
    if(d.prompt && canFeature('ai.use')){
      const input=el('aiAccountingText');
      input.setRangeText(d.prompt,input.value.length,input.value.length,'end');
      input.focus();
    }
    if('reload' in d) location.reload();
    if('tasks' in d){expanded=!expanded;renderHome();}
    if(d.reserve && canFeature('orders.edit')){
      el('openOrderDialog').click();
      el('serviceDate').value=d.reserve;
      el('serviceDate').dispatchEvent(new Event('change',{bubbles:true}));
    }
    if((d.day || d.week) && canFeature('orders.view')){
      if(d.week) {first=shift(first,Number(d.week));selected=shift(selected,Number(d.week));}
      else {selected=d.day;if(activeView!=='calendar'||selected<first||selected>shift(first,6)) first=selected;}
      if(activeView==='calendar') renderCalendar();
      else {showView('calendar'); if(el('calendarView').dataset.selected!==selected) renderCalendar();}
    }
    if(('report' in d || 'receivable' in d) && canFeature('dashboard.view')){
      el('periodSelect').value='all';
      syncDashboardMonthPicker();
      viewRender.invalidate();
      if('receivable' in d && canFeature('orders.view')) openDashboardDrill('receivable');
      else showView('dashboard');
    }
  });
  document.addEventListener('keydown',event=>{
    if(event.key==='Escape' && !document.querySelector('dialog[open]')){
      menu(false);
      el('aiView').classList.remove('journal-docked');
    }
  });
  return {renderHome,renderCalendar,navigate,reset,permissions,detailActions};
})();
