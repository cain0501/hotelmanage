const operations=(()=>{
  const el=id=>document.getElementById(id);
  const esc=value=>escapeHtml(String(value??''));
  let boardMode=false;
  function reset(){
    boardMode=false;
    el('journalLayout').textContent='切换看板';
    el('journalLayout').setAttribute('aria-pressed','false');
    el('journalSort').selectedIndex=0;
    el('cashFilter').reset();
    el('orderBoard').replaceChildren();
    el('cashFeedback').textContent='';
  }
  function sorted(list){
    const field=el('journalSort').value;
    if(field==='profit')return list.sort((a,b)=>profit(b)-profit(a));
    if(field==='gmv')return list.sort((a,b)=>b.gmv-a.gmv);
    if(field==='arrival')return list.sort((a,b)=>(a.serviceDate||'9999').localeCompare(b.serviceDate||'9999'));
    const date=o=>o[dateField]||o.orderDate||o.serviceDate||'';
    return list.sort((a,b)=>date(b).localeCompare(date(a)));
  }
  function board(page){
    const host=el('orderBoard');
    host.hidden=!boardMode;
    el('ordersView').classList.toggle('board-mode',boardMode);
    if(!boardMode){if(host.childElementCount)host.replaceChildren();return false;}
    const lanes=['待确认','待收付','已确认','取消或退票'].map(label=>({label,items:[]}));
    for(const o of page){
      const index=isFailedOrder(o)?3:['booked','confirming','pending'].includes(o.status)?0:paymentIssue(o)?1:2;
      lanes[index].items.push(o);
    }
    host.innerHTML=lanes.map(({label,items})=>`<section><h3>${label} · ${items.length}</h3>${items.map(o=>`
      <button data-detail="${esc(o.id)}"><small>${esc(o.serviceDate)}　·　${esc(o.customer)}</small>
      <strong>${esc(o.supplier)}</strong><small>${esc(o.product)}　${esc(statusText(o))}</small>
      <b>${compactCurrency(o.gmv)}</b></button>`).join('')||'<small>本页暂无</small>'}</section>`).join('');
    return true;
  }
  function cash(rows){
    const fields=el('cashFilter').elements;
    const kind=fields.kind.value,link=fields.link.value,q=fields.keyword.value.trim().toLowerCase();
    const start=fields.start.value,end=fields.end.value;
    const kinds=new Set(rows.map(r=>r.kind));
    if(kind)kinds.add(kind);
    fields.kind.replaceChildren(new Option('全部类型',''),...Array.from(kinds,k=>new Option(k,k)));
    fields.kind.value=kind;
    const filtered=rows.filter(r=>(!kind||r.kind===kind)&&(!link||(r.linkType||'order')===link)
      &&(!start||r.date>=start)&&(!end||r.date<=end)
      &&(!q||[r.order.id,r.order.customer,r.order.supplier,r.order.orderCode,r.party,r.note].join(' ').toLowerCase().includes(q)));
    el('cashFeedback').textContent=start&&end&&start>end?'结束日期不能早于开始日期':
      `共 ${filtered.length} 笔 · 现金流按筛选条件统计，待付按报表期间、退款按全部订单统计`;
    return filtered;
  }
  function ledgerRows(rows){
    const ids=new Set(orders.map(o=>o.id));
    el('ledgerTable').innerHTML=rows.map(r=>{
      const id=r.order.id,link=!r.linkType&&ids.has(id)&&canFeature('orders.view');
      return `<tr><td>${esc(r.date)}</td><td><span class="status ${r.amount>=0?'paid':'unpaid'}">${esc(r.kind)}</span></td>
        <td>${link?`<button class="text-button" data-detail="${esc(id)}">${esc(orderCode(r.order)||id)}</button>`:esc(id)}</td>
        <td>${esc(r.party)}</td><td>${esc(r.note)}</td><td class="money amount ${r.amount>=0?'income':'expense'}">${r.amount>=0?'+':'−'}${compactCurrency(Math.abs(r.amount))}</td></tr>`;
    }).join('')||'<tr><td colspan="6"><div class="empty-state">暂无资金流水</div></td></tr>';
  }
  function bind(){
    el('journalLayout').onclick=e=>{
      boardMode=!boardMode;
      e.currentTarget.textContent=boardMode?'切换列表':'切换看板';
      e.currentTarget.setAttribute('aria-pressed',String(boardMode));
      renderOrders();
    };
    el('journalSort').onchange=()=>{orderPage=1;renderOrders();};
    const form=el('cashFilter');
    form.onsubmit=e=>e.preventDefault();
    form.oninput=()=>renderLedger();
    form.onreset=()=>queueMicrotask(()=>{if(activeView==='ledger'&&canFeature('ledger.view'))renderLedger();});
  }
  return {reset,bind,sorted,board,cash,ledgerRows};
})();
