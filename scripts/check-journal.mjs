import assert from 'node:assert/strict';

// Use the round-two mock account. Restore its orders before the original suite starts.
export async function checkJournal(page) {
  assert.equal(await page.evaluate(()=>activeView),'home');
  assert.equal(await page.locator('script[data-vendor="echarts"]').count(),0);
  await checkRateLayout(page);
  await page.click('[data-view="home"]');
  const original=await page.evaluate(()=>orders);
  const seed=async(count,offset=0)=>page.evaluate(({sample,count,offset})=>{
    const serviceDate=new Date(Date.parse(chinaToday())+offset*86400000).toISOString().slice(0,10);
    orders=Array.from({length:count},(_,i)=>({...sample,id:'journal-'+i,type:'hotel',status:'confirmed',
      supplier:'测试酒店 '+i,product:'景观客房',serviceDate}));
    if(count) orders.push({...orders[0],id:'cancelled',status:'cancelled'});
    renderAll();
  },{sample:original[0],count,offset});
  for(const count of [0,1,2,4,5]){
    await seed(count);
    assert.equal(await page.locator('#homeView .j-booking').count(),count);
    assert.equal(await page.locator('#homeView .j-card').count(),count<=4?count:0);
    if(!count) assert.match(await page.innerText('#homeView'),/新增首笔预订/);
  }
  await seed(2,8);
  assert.equal(await page.locator('#homeView .j-booking').count(),1);
  await seed(2,1);
  assert.equal(await page.locator('#homeView .j-booking').count(),2);
  await page.click('[data-view="orders"]');
  const visible=await page.locator('#orderTable tr[data-detail]').evaluateAll(rows=>rows.map(row=>row.dataset.detail));
  await page.locator('#orderTable tr[data-detail]').first().click();
  await page.locator('.j-detail-tools button').filter({hasText:'下一笔'}).click();
  assert.equal(await page.evaluate(()=>selectedOrderId),visible[1]);
  await page.keyboard.press('Escape');
  await page.click('[data-view="home"]');
  await seed(1);
  assert.match(await page.innerText('.j-booking strong'),/测试酒店 0/);
  await page.click('.j-booking');
  assert.ok(await page.isVisible('#detailDialog'));
  await page.keyboard.press('Escape');
  for(const width of [390,820,1366]){
    await page.setViewportSize({width,height:850});
    await page.click('[data-view="home"]');
    await page.click('.j-week [data-day]');
    assert.equal(await page.evaluate(()=>activeView),'calendar');
    const day=await page.getAttribute('#calendarView [data-reserve]','data-reserve');
    await page.click('#calendarView [data-reserve]');
    assert.equal(await page.inputValue('#serviceDate'),day);
    await page.keyboard.press('Escape');
    await page.click('#askJournal');
    await page.fill('#aiAccountingText','保留草稿');
    await page.click('#journalChatBar [data-go="ai"]');
    assert.equal(await page.inputValue('#aiAccountingText'),'保留草稿');
    assert.ok(await page.evaluate(()=>{
      const rect=byId('aiParseButton').getBoundingClientRect();
      return rect.height>0 && rect.bottom<=innerHeight && document.documentElement.scrollWidth<=innerWidth;
    }), 'AI input must fit at width '+width);
    await page.fill('#aiAccountingText','');
  }
  await page.setViewportSize({width:1366,height:900});
  await page.click('[data-view="orders"]');
  await page.click('#journalLayout');
  assert.ok(await page.isVisible('#orderBoard button'));
  await page.click('#journalLayout');
  await page.click('[data-view="ledger"]');
  await page.fill('#cashFilter [name=keyword]','nonexistent-0917');
  assert.match(await page.innerText('#ledgerTable'),/暂无资金流水/);
  await page.click('#cashFilter [type=reset]');
  const result=await page.evaluate(async()=>{
    const base={...orders[0],location:'上海',supplier:'测试旅馆',type:'hotel'};
    const other={...base,location:'杭州'};
    orders=[base,{...base,id:'second'},other];
    const calls=[];
    const orig=supabaseClient;
    const stub={functions:{invoke:async(_,options)=>{
      calls.push(options.body);
      return {data:{hotels:[{hotel_name:'测试旅馆',city:'上海',provider_id:'10',address:'上海甲路 1 号',cover:'https://image-cdn.rollinggo.cn/test.jpg'}]}};
    }},from:()=>({upsert:async row=>{window.savedHotel=row;return {error:null};}})};
    const descriptor=Object.getOwnPropertyDescriptor(supabaseClient,'from');
    const origFrom=orig.from;
    const fn=Object.getOwnPropertyDescriptor(supabaseClient,'functions');
    try{
      await hotels.load();
      Object.defineProperty(orig,'functions',{value:stub.functions,configurable:true});
      orig.from=stub.from;
      hotels.enqueue([base,base]);
      await new Promise(r=>setTimeout(r,80));
      viewRender.invalidate();showView('hotels');
      const b=[...document.querySelectorAll('.hotel-tile')].find(b=>b.innerText.includes('上海'));
      b.click();await new Promise(r=>setTimeout(r,20));
      byId('hotelCandidates').querySelector('button').click();
      byId('hotelForm').requestSubmit();
      await new Promise(r=>setTimeout(r,30));
      hotels.enqueue([base]);await new Promise(r=>setTimeout(r,30));
      return [calls.length,hotels.cover(base).includes('test.jpg'),hotels.cover(other).includes('test.jpg'),
        Boolean(window.savedHotel),Boolean(window.savedHotel?.cover),Object.keys(calls[0]).sort()];
    }finally{
      if(fn)Object.defineProperty(orig,'functions',fn);else delete orig.functions;
      if(descriptor) Object.defineProperty(orig,'from',descriptor);else delete orig.from;
      hotels.reset();delete window.savedHotel;
    }
  });
  assert.deepEqual(result,[1,true,false,true,false,['city','id','name']]);
  console.log('Hotel lookup deduplication, confirmation, no cross-city cover, transient supplier URL, cash filter and board passed');
  await page.evaluate(rows=>{orders=rows;renderAll();showView('home');},original);
  console.log('Journal: arrival layouts, cancelled exclusion, details, calendar, reservation dates and shared AI draft passed');
}

async function checkRateLayout(page){
  const origin='https://image-cdn.rollinggo.cn';
  await page.route(origin+'/**',route=>route.request().url().endsWith('broken.jpg')?route.abort():
    route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="2400"><rect width="100%" height="100%" fill="#46645a"/><text x="800" y="1300" text-anchor="middle" fill="white" font-size="300">TEST</text></svg>'}));
  await page.click('[data-view="ai"]');
  for(const width of [1366,390,820]){
    await page.setViewportSize({width,height:850});
    await page.evaluate(origin=>{
      const rates=['room.jpg','room.jpg','','broken.jpg'].map((src,i)=>({
        room_name:'特级别墅，2 间卧室 (Double, Pool)',meal_plan:i===0?'含双早':'不含早餐',
        average_price:[6243,6190,6100,null][i],currency:'CNY',cancel_policy:'不可免费取消',bed_type:'2 双人床',
        room_info:src?{imageUrl:origin+'/'+src}:{}
      }));
      const thread=byId('assistantConversation');
      thread.innerHTML='<div class="assistant-thread-inner"><article class="assistant-message assistant assistant-has-travel">'+renderAssistantTravelResults([{kind:'hotel_rate_plans',hotel_name:'测试酒店',check_in:'2027-01-27',check_out:'2027-01-30',booking_disabled:true,live:true,rates}])+'</article></div>';
      bindAssistantTravelImages(thread);
      thread.querySelectorAll('img').forEach(img=>img.loading='eager');
      thread.scrollTop=0;
    },origin);
    await page.waitForFunction(()=>document.querySelectorAll('.travel-rate-media').length===2&&
      [...document.querySelectorAll('.travel-rate-media img')].every(img=>img.naturalHeight===2400),null,{timeout:4000});
    const board=page.locator('.travel-board-rates');
    const sizes=await board.evaluate(b=>Array.from(b.querySelectorAll('.travel-rate-card'),row=>[row.offsetHeight,row.scrollWidth-row.clientWidth,row.querySelector('img')?.height||0]));
    assert.equal(sizes.length,4);
    assert.ok(sizes.every(([h,overflow,image])=>h<225&&overflow<=1&&image<=78),JSON.stringify(sizes));
    assert.doesNotMatch(await board.innerText(),/¥0\b/);
    console.log(width,sizes);
    if(process.env.RATE_PREVIEW){
      await page.setViewportSize({width,height:1480});
      await board.screenshot({path:'output/offer-'+width+'.png'});
    }
  }
  await page.unroute(origin+'/**');
  await page.evaluate(()=>renderAssistantConversation());
  await page.setViewportSize({width:1366,height:900});
}
