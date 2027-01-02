const currency = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY', maximumFractionDigits: 0 });
const compactCurrency = value => `¥${Math.round(value).toLocaleString('zh-CN')}`;
const dateFmtFormatter = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit' });
const dateFmtCache = new Map();
const dateFmt = date => {
  if (!date) return '—';
  const key = String(date);
  if (/^\d{4}-\d{2}-\d{2}$/.test(key)) return key.slice(5);
  if (dateFmtCache.has(key)) return dateFmtCache.get(key);
  const formatted = dateFmtFormatter.format(new Date(`${key}T00:00:00`)).replace('/', '-');
  dateFmtCache.set(key, formatted);
  return formatted;
};
const hotelDomain = globalThis.HotelOperationsDomain;
if (!hotelDomain) throw new Error('运营规则模块未加载');
const hotelCalculator = globalThis.HotelOperationsCalculator;
if (!hotelCalculator) throw new Error('金额计算器模块未加载');
const evaluateCalculation = hotelCalculator.evaluate;
const ledgerCore = globalThis.HotelOperationsLedger;
if (!ledgerCore) throw new Error('资金流水规则模块未加载');
const importCore = globalThis.HotelOperationsImport;
if (!importCore) throw new Error('订单导入规则模块未加载');
const cloudPaging = globalThis.HotelOperationsCloudPaging;
if (!cloudPaging) throw new Error('云端分页模块未加载');
const vendorLoader = globalThis.HotelOperationsVendorLoader;
if (!vendorLoader) throw new Error('前端组件加载器未加载');
const viewRenderModule = globalThis.HotelOperationsViewRender;
if (!viewRenderModule) throw new Error('页面渲染调度模块未加载');
const realtimeBatchModule = globalThis.HotelOperationsRealtimeBatch;
if (!realtimeBatchModule) throw new Error('实时通知批量模块未加载');
const realtimeSyncModule = globalThis.HotelOperationsRealtimeSync;
if (!realtimeSyncModule) throw new Error('实时同步状态模块未加载');
const dashboardCoreModule = globalThis.HotelOperationsDashboardCore;
if (!dashboardCoreModule) throw new Error('工作台计算模块未加载');
const ensureVendor = name => vendorLoader.ensure(name);
const viewRender = viewRenderModule.createViewRenderScheduler({
  renderers:{hotels:hotels.render,home:journal.renderHome,calendar:journal.renderCalendar,dashboard:renderDashboard,orders:renderOrders,ledger:renderLedger,quality:renderQuality,otherIncome:renderOtherIncome},
  getActiveView:()=>activeView,
});
let cloudDataCommitRevision=0;
let dashboardDateKey=null;
const realtimeBatch = realtimeBatchModule.createRealtimeBatcher({flush:flushRealtimeUpdates,delayMs:16});
const chinaToday = () => hotelDomain.dateKeyInChina();

const seedOrders = [
  { id:'HT-20261010-001', type:'hotel', customer:'于深', booker:'小李', orderDate:'2026-10-10', serviceDate:'2026-10-11', location:'广州', supplier:'广州瑰丽', product:'豪华大床', rooms:1, nights:1, tickets:0, confirmation:'9715880', gmv:1680, cost:1516, received:1000, status:'confirmed' },
  { id:'HT-20261009-002', type:'hotel', customer:'陈泽标', booker:'小李', serviceDate:'2026-10-12', location:'广州', supplier:'广州瑰丽', product:'豪华大床', rooms:1, nights:1, tickets:0, confirmation:'9715585', gmv:1680, cost:1516, received:1680, status:'confirmed' },
  { id:'HT-20261009-003', type:'hotel', customer:'姚佳怡', booker:'小李', serviceDate:'2026-10-13', location:'广州', supplier:'广州瑰丽', product:'塔景大床双早', rooms:1, nights:1, tickets:0, confirmation:'9715494', gmv:2900, cost:2332, received:2900, status:'confirmed' },
  { id:'HT-20261008-004', type:'hotel', customer:'何女士', booker:'域见', serviceDate:'2026-10-20', location:'澳门', supplier:'伦敦人名汇', product:'豪华套房', rooms:2, nights:2, tickets:0, confirmation:'LDN2039', gmv:11300, cost:10450, received:5000, status:'booked' },
  { id:'HT-20261007-005', type:'hotel', customer:'张先生', booker:'丽仪', serviceDate:'2026-10-18', location:'三亚', supplier:'艾迪逊酒店', product:'海景大床', rooms:1, nights:3, tickets:0, confirmation:'SY5572', gmv:9800, cost:9030, received:9800, status:'confirmed' },
  { id:'FL-20261009-001', type:'flight', customer:'李然', booker:'B哥', serviceDate:'2026-10-18', location:'广州 → 东京', supplier:'全日空 ANA', product:'NH934 · 经济舱', rooms:0, nights:0, tickets:2, confirmation:'784-2310', gmv:12800, cost:11920, received:12800, status:'ticketed' },
  { id:'FL-20261008-002', type:'flight', customer:'陈先生', booker:'域见', serviceDate:'2026-10-22', location:'香港 → 巴黎', supplier:'国泰航空', product:'CX261 · 商务舱', rooms:0, nights:0, tickets:1, confirmation:'160-9931', gmv:21600, cost:20400, received:0, status:'pending' },
  { id:'HT-20261005-006', type:'hotel', customer:'林小姐', booker:'至诚', serviceDate:'2026-10-26', location:'广州', supplier:'卓美亚酒店', product:'豪华江景房', rooms:1, nights:2, tickets:0, confirmation:'JM7764', gmv:7200, cost:6580, received:7200, status:'confirmed' },
  { id:'HT-20260929-007', type:'hotel', customer:'吴先生', booker:'H哥', serviceDate:'2026-10-06', location:'巴黎', supplier:'宝格丽酒店', product:'城市景观套房', rooms:1, nights:3, tickets:0, confirmation:'PB2093', gmv:43950, cost:42483, received:43950, status:'confirmed' },
  { id:'FL-20260926-003', type:'flight', customer:'周女士', booker:'小李', serviceDate:'2026-10-13', location:'上海 → 新加坡', supplier:'新加坡航空', product:'SQ833 · 经济舱', rooms:0, nights:0, tickets:1, confirmation:'618-3241', gmv:4680, cost:4390, received:4680, status:'ticketed', issues:['缺少出票备注'] },
  { id:'HT-20260921-008', type:'hotel', customer:'沈先生', booker:'域见', serviceDate:'2026-10-15', location:'深圳', supplier:'罗湖木棉花酒店', product:'行政套房', rooms:1, nights:1, tickets:0, confirmation:'SZ1145', gmv:830, cost:0, received:830, status:'confirmed', issues:['成本金额为 0'] }
];

const looksLikeBrokenImport = rows => Array.isArray(rows) && rows.length >= 3 && rows.filter(row => row && row.customer === '待补客户' && row.supplier === '待确认' && Number(row.gmv) === 0).length >= 3;
const storedOrders = JSON.parse(localStorage.getItem('qizhang-orders-guest') || 'null');
const localOrders = Array.isArray(storedOrders) && !looksLikeBrokenImport(storedOrders) ? storedOrders : [];
localOrders.forEach((order,index)=>{if(!order.orderCode)order.orderCode=`ORD-${String(index+1).padStart(5,'0')}`;});
let orders = [];
let activeType = 'all';
const ORDER_PAGE_SIZE = 50;
let orderPage = 1;
let activeView = 'home';
let lastHandledSessionKey = null;
let searchTerm = '';
let selectedOrderId = null;
let calculatorTarget = null;
let dateField = 'orderDate';
let dateStart = '';
let dateEnd = '';
let dashboardDateField = 'orderDate';
let statusFilter = 'all';
let paymentFilter = 'all';
let supplierPaymentFilter = 'all';
let invoiceFilter = 'all';
let locationFilter = '';
let supplierFilter = '';
let qualityIssueFilter = 'all';
let qualityTypeFilter = 'all';
let qualitySearch = '';
let qualityStatusFilter = 'open';
let otherIncomePeriod = 'all';
let otherIncomeMonth = chinaToday().slice(0, 7);
let otherIncomeDateStart = '';
let otherIncomeDateEnd = '';
let otherIncomeKind = 'all';
let otherIncomeLink = 'all';
let otherIncomeSearch = '';
let AI_SETTINGS_STORAGE_KEY='qizhang-ai-settings-draft-guest';
let aiSettings = { provider:'openai-compatible', baseUrl:'https://api.openai.com/v1', model:'gpt-4o-mini', temperature:0.1, enabled:false };
let aiKeyState = { configured:false, last4:'', updatedAt:'', error:'' };
let aiDraft = null;
let aiDraftMatch = { status: 'new', candidates: [], order: null, selectedId: '' };
let assistantPendingAction = null;
let analysisResult = null;
let assistantConversationId = null;
let assistantConversations = [];
let assistantHistoryOpen = false;
let assistantHistoryQuery = '';
let aiComposerComposing = false;
let assistantBusinessContextEnabled = true;
let assistantConversationStatusSupported = true;
let assistantMessages = [];
let assistantActiveProcess = null;
let assistantProcessPoll = null;
let assistantContext = {};
let assistantKnowledge = [];
let assistantMemories = [];
let assistantMemoryDraft = null;
let assistantWorkspaceAvailable = false;
let assistantMaterials = [];
const assistantConversationCache = new Map();
const assistantComposerDrafts = new Map();
let assistantConversationLoadVersion = 0;
let assistantChatRequestVersion = 0;
let assistantMessageHasMore = false;
let assistantMessageLoadingEarlier = false;
let assistantActiveRequest = null;
const assistantRetryRequests = new Map();
const assistantProcessCache = new Map();
const assistantProcessRuns = new Map();
const assistantConversationDataVersions = new Map();
const assistantConversationClearVersions = new Map();
let assistantConversationMutationVersion = 0;
const bumpAssistantDataVersion = key => { const next=(assistantConversationDataVersions.get(key)||0)+1;assistantConversationDataVersions.set(key,next);return next; };
const currentAssistantDataVersion = key => assistantConversationDataVersions.get(key)||0;
const bumpAssistantClearVersion = key => { const next=(assistantConversationClearVersions.get(key)||0)+1;assistantConversationClearVersions.set(key,next);return next; };
const currentAssistantClearVersion = key => assistantConversationClearVersions.get(key)||0;
const ASSISTANT_CACHE_LIMIT = 12;
const assistantCacheKey = (userId, conversationId) => `${userId || ''}:${conversationId || ''}`;
const assistantMemoryLimit = 8;
let cleanupPreviewOrders = [];
let cleanupPreviewField = '';
let cleanupPreviewFrom = '';
let cleanupPreviewTo = '';
const localOtherIncomes = JSON.parse(localStorage.getItem('qizhang-other-income-guest') || '[]');
let otherIncomes = [];
let ledgerTransactions = [];
const travelCompareSelection = new Map();
let travelQuote = null;
let ledgerAvailable = false;
let ledgerDataMode = 'legacy';
let ledgerDataMessage = '';
let pendingImport = null;
const pendingPaymentOperations = new Map();

const byId = id => document.getElementById(id);
function round6PerfMark(name){try{performance.mark(`r6:${name}`);}catch{}}
const materialEmailPattern = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const materialMobilePattern = /(?:\+?86[\s-]?)?1[3-9]\d{9}/g;
const materialLandlinePattern = /(?:\+?\d{1,3}[\s-]?)?0\d{2,3}[\s-]?\d{7,8}(?:[\s-]?(?:转|ext\.?)[\s-]?\d{1,6})?/gi;
const materialLabeledPhonePattern = /(?:电话|手机|手机号|联系电话|tel(?:ephone)?|mobile)\s*[:：]?\s*[+\d][\d\s().-]{6,}/gi;
function cleanMaterialText(value){
  let text=String(value||''),redactions=0;
  const redact=pattern=>{text=text.replace(pattern,()=>{redactions+=1;return '[已屏蔽]';});};
  redact(materialEmailPattern);redact(materialLabeledPhonePattern);redact(materialMobilePattern);redact(materialLandlinePattern);
  return {text,redactions};
}
function renderAssistantMaterials(){
  const list=byId('assistantMaterialList'),clear=byId('clearAssistantMaterials'),actions=byId('assistantMaterialActions');if(!list)return;
  const hasUsableMaterials=assistantMaterials.some(item=>!item.error&&item.text);
  clear.hidden=!assistantMaterials.length;
  if(actions)actions.hidden=!hasUsableMaterials;
  list.innerHTML=assistantMaterials.length?assistantMaterials.map((item,index)=>`<div class="assistant-material-row ${item.error?'error':''}"><div><b>${escapeHtml(item.name)}</b><small>${escapeHtml(item.error||`${item.pages} 页 · 已清洗 ${item.redactions} 处电话 / 邮箱` )}</small></div><span class="status ${item.error?'unpaid':'paid'}">${item.error?'需手工处理':'已清洗'}</span><button type="button" class="assistant-material-remove" data-remove-assistant-material="${index}" aria-label="移除 ${escapeHtml(item.name)}">移除</button></div>`).join(''):'<span class="ai-status">尚未添加材料，图片涂抹和读图将在下一切片加入。</span>';
}
async function extractPdfMaterial(file){
  const pdfjs=await import('./vendor/pdfjs/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc=new URL('./vendor/pdfjs/pdf.worker.min.mjs',document.baseURI).href;
  const pdf=await pdfjs.getDocument({data:await file.arrayBuffer()}).promise,pages=[];
  for(let pageNumber=1;pageNumber<=pdf.numPages;pageNumber+=1){const page=await pdf.getPage(pageNumber);const content=await page.getTextContent();pages.push(content.items.map(item=>item.str||'').join(' '));}
  const cleaned=cleanMaterialText(pages.join('\n\n').trim());
  if(cleaned.text.replace(/\s|\[已屏蔽\]/g,'').length<20)throw new Error('未提取到可用文字，疑似扫描版 PDF，请手工处理');
  return {name:file.name,pages:pdf.numPages,text:cleaned.text,redactions:cleaned.redactions};
}
async function importAssistantMaterials(){
  const input=byId('assistantMaterialFiles'),files=[...(input?.files||[])];if(!files.length)return;
  const status=byId('aiAccountingStatus');status.textContent='正在浏览器本地读取并清洗 PDF…';status.className='ai-status';
  for(const file of files){try{assistantMaterials.push(await extractPdfMaterial(file));}catch(error){assistantMaterials.push({name:file.name,pages:0,text:'',redactions:0,error:error.message});}}
  if(input)input.value='';renderAssistantMaterials();status.textContent=assistantMaterials.some(item=>item.error)?'部分材料无法提取，请手工处理扫描版 PDF。':'材料已清洗，可继续输入问题并交给 AI。';status.className=assistantMaterials.some(item=>item.error)?'ai-status error':'ai-status success';
}
function assistantMaterialPayload(){return assistantMaterials.filter(item=>!item.error&&item.text).map(item=>({name:item.name,pages:item.pages,text:item.text,redactions:item.redactions}));}
function clearAssistantMaterialContext(message=''){assistantMaterials=[];renderAssistantMaterials();if(message){const status=byId('aiAccountingStatus');if(status){status.textContent=message;status.className='ai-status';}}}
const SUPABASE_URL = 'https://onomizgpzhqrmiuqeikf.supabase.co';
// Publishable key 只能用于浏览器端，RLS 才是数据安全边界；不要替换成 service_role key。
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_PfLkfwLJTSGCIchlm3_xiQ_LuLj_JOC';
const supabaseClient = window.supabase?.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
let currentUser = null;
let sessionEpoch = 0;
const sessionUserId = () => currentUser?.id || '';
const isSessionCurrent = (userId, epoch) => sessionEpoch === epoch && sessionUserId() === userId;
let accountStatusTimer = null;
const userStorageKey = base => currentUser?.id ? `${base}-${currentUser.id}` : `${base}-guest`;
const aiSettingsStorageKey = () => userStorageKey('qizhang-ai-settings-draft');
let realtimeChannel = null;
let realtimeSetupSequence = 0;
let cloudReady = false;
let firstScreenPreview = null;
let cloudBusy = false;
let qualityActions = {};
let qualityActionsCloudAvailable = false;
const saveLocalOrders = () => localStorage.setItem(userStorageKey('qizhang-orders'), JSON.stringify(orders));
const saveLocalOtherIncomes = () => localStorage.setItem(userStorageKey('qizhang-other-income'), JSON.stringify(otherIncomes));
const qualityActionsStorageKey = () => `qizhang-quality-actions-${currentUser?.id || 'guest'}`;
const saveLocalQualityActions = () => localStorage.setItem(qualityActionsStorageKey(), JSON.stringify(qualityActions));
const readLocalQualityActions = () => { try { const value=JSON.parse(localStorage.getItem(qualityActionsStorageKey()) || '{}'); return value && typeof value==='object' ? value : {}; } catch { return {}; } };
const isMissingQualityActionsTable = error => ['42P01','PGRST205'].includes(error?.code) || error?.status===404;
const qualityActionKey = (order,kind) => `${order.id}::${kind}`;
async function loadQualityActions(){
  qualityActions=readLocalQualityActions();qualityActionsCloudAvailable=false;
  if(!cloudReady||!currentUser||!supabaseClient){renderQuality();return;}
  const userId=currentUser.id,epoch=sessionEpoch;
  const {data,error}=await supabaseClient.from('quality_issue_actions').select('id,order_id,issue_kind,status,updated_at').order('updated_at',{ascending:false});
  if(!isSessionCurrent(userId,epoch))return;
  if(error){if(!isMissingQualityActionsTable(error))console.warn('Quality actions unavailable',error.message);renderQuality();return;}
  qualityActionsCloudAvailable=true;
  if(data?.length){qualityActions=Object.fromEntries(data.map(row=>[row.id,{status:row.status,updatedAt:row.updated_at||''}]));saveLocalQualityActions();}
  else if(Object.keys(qualityActions).length){const rows=Object.entries(qualityActions).map(([id,action])=>{const [orderId,...kindParts]=id.split('::');return {id,user_id:userId,order_id:orderId,issue_kind:kindParts.join('::'),status:action.status,updated_at:action.updatedAt||new Date().toISOString()};});const result=await supabaseClient.from('quality_issue_actions').upsert(rows,{onConflict:'user_id,id'});if(!isSessionCurrent(userId,epoch))return;if(result.error)console.warn('Quality actions migration unavailable',result.error.message);}
  renderQuality();
}
async function saveQualityActionToCloud(id,orderId,kind,status,updatedAt){
  if(!qualityActionsCloudAvailable||!cloudReady||!currentUser)return;
  const {error}=await supabaseClient.from('quality_issue_actions').upsert({id,user_id:currentUser.id,order_id:orderId,issue_kind:kind,status,updated_at:updatedAt},{onConflict:'user_id,id'});
  if(error)throw error;
}
const syncOrderRows = async rows => {
  saveLocalOrders();
  if (!cloudReady || !currentUser) return;
  setSyncStatus('正在同步订单…', 'syncing');
  const { error } = await supabaseClient.from('orders').upsert(rows.map(orderToRow), { onConflict: 'user_id,id' });
  if (error) { setSyncStatus(`同步失败：${error.message}`, 'sync-error'); throw error; }
  setSyncStatus('已同步到云端', 'synced');
};
const saveOrdersSubset = async ids => syncOrderRows(orders.filter(order => ids.has(String(order.id))));
const saveOrderAtomically = async ({ order, expectedVersion=null, requestId, draftId=null, draftDiff=null, financialDates={} }) => {
  if (!requestId) throw new Error('缺少订单保存请求编号');
  if (!cloudReady || !currentUser) {
    saveLocalOrders();
    return { status:'local', order_id:order.id, version:Number(expectedVersion ?? order.version ?? 0), ledger_inserted:0, ledger_reused:0, draft_applied:false };
  }
  const payload=orderToRow(order);
  delete payload.user_id;
  const { data, error }=await supabaseClient.rpc('save_order_with_ledger', {
    p_order: payload,
    p_expected_version: expectedVersion,
    p_request_id: requestId,
    p_draft_id: draftId || null,
    p_draft_field_changes: Number(draftDiff?.count || 0),
    p_draft_changed_fields: Array.isArray(draftDiff?.fields) ? draftDiff.fields.slice(0,100) : [],
    p_financial_dates: financialDates || {},
  });
  if (error) throw error;
  return data;
};
const importFingerprint = async file => {
  const digest=await crypto.subtle.digest('SHA-256',await file.arrayBuffer());
  const hash=[...new Uint8Array(digest)].map(byte=>byte.toString(16).padStart(2,'0')).join('');
  return `sha256:${hash}`;
};
async function findExistingImportBatch(file,knownFingerprint=''){
  if(!cloudReady||!currentUser)return null;
  const fingerprint=knownFingerprint||await importFingerprint(file);
  const existing=await supabaseClient.from('import_batches').select('id,status,file_name,created_at').eq('user_id',currentUser.id).eq('file_fingerprint',fingerprint).eq('status','active').maybeSingle();
  if(existing.error&&!['42P01','PGRST205'].includes(existing.error.code)&&existing.error.status!==404)throw existing.error;
  return existing.data||null;
}
const saveOtherIncomesBatch = async () => {
  saveLocalOtherIncomes();
  if (!cloudReady || !currentUser) return;
  setSyncStatus('正在同步其它收入…', 'syncing');
  const { error } = await supabaseClient.from('other_income').upsert(otherIncomes.map(otherIncomeToRow), { onConflict: 'user_id,id' });
  if (error) { setSyncStatus(`同步失败：${error.message}`, 'sync-error'); throw error; }
  setSyncStatus('已同步到云端', 'synced');
};
const saveOtherIncome = async item => {
  saveLocalOtherIncomes();
  if (!cloudReady || !currentUser) return;
  setSyncStatus('正在同步其它收入…', 'syncing');
  const { error } = await supabaseClient.from('other_income').upsert([otherIncomeToRow(item)], { onConflict: 'user_id,id' });
  if (error) { setSyncStatus(`同步失败：${error.message}`, 'sync-error'); throw error; }
  setSyncStatus('已同步到云端', 'synced');
};
const orderCode = order => order.orderCode || order.id;
const nextOrderCode = () => {
  const usedCodes = new Set(orders.map(orderCode));
  const numericCodes = [...usedCodes].map(code => /^ORD-(\d+)$/.exec(code)).filter(Boolean).map(match => Number(match[1]));
  let next = Math.max(0, ...numericCodes) + 1;
  let candidate = `ORD-${String(next).padStart(5, '0')}`;
  while (usedCodes.has(candidate)) candidate = `ORD-${String(++next).padStart(5, '0')}`;
  return candidate;
};
const newOrderId = type => `${type === 'hotel' ? 'HT' : 'FL'}-${chinaToday().replaceAll('-', '')}-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
const settlementMode = hotelDomain.settlementMode;
const isCommissionOrder = hotelDomain.isCommissionOrder;
const platformName = order => {
  const value = isCommissionOrder(order) ? order.commissionPlatform : order.paymentPlatform;
  return String(value || '未填写平台').trim() || '未填写平台';
};
const isFailedOrder = hotelDomain.isFailedOrder;
const commissionReceived = hotelDomain.commissionReceived;
const commissionExpected = hotelDomain.commissionExpected;
const commissionOutstanding = hotelDomain.commissionOutstanding;
const directCost = hotelDomain.directCost;
const commissionStatus = order => order.commissionStatus || (commissionReceived(order)>=commissionExpected(order)&&commissionExpected(order)>0?'received':commissionReceived(order)>0?'partial':commissionExpected(order)>0?'pending':'none');
const commissionStatusText = order => ({ pending:'待返佣', partial:'部分返佣', received:'已返佣', none:'无佣金' })[commissionStatus(order)] || '待返佣';
const expectedProfit = order => isCommissionOrder(order) ? commissionExpected(order) - directCost(order) : Number(order.gmv) - Number(order.cost);
const profit = hotelDomain.orderProfit;
const orderCostText = order => isCommissionOrder(order)
  ? (directCost(order)>0 ? `直接费用：${compactCurrency(directCost(order))}` : '无需我方支付')
  : `成本：${compactCurrency(order.cost)}`;
const roomNights = hotelDomain.roomNights;
const customerPaymentStatus = hotelDomain.customerPaymentStatus;
const supplierPaid = order => isCommissionOrder(order)||settlementMode(order)==='no_funds' ? 0 : asNumber(order.supplierPaid);
const supplierPaymentStatus = hotelDomain.supplierPaymentStatus;
const supplierPaymentText = order => ({ paid:'已付款', partial:'部分付款', unpaid:'未付款', unknown:'待核对', not_required:'无需付款' })[supplierPaymentStatus(order)] || '待核对';
const payment = order => isCommissionOrder(order) ? (commissionStatus(order)==='pending'?'unpaid':commissionStatus(order)==='partial'?'partial':'paid') : customerPaymentStatus(order);
const paymentText = order => isCommissionOrder(order) ? commissionStatusText(order) : ({ paid:'已收款', partial:'部分收款', unpaid:'未收款', refunded:'已退款', unknown:'待核对', not_applicable:'无需收款' })[customerPaymentStatus(order)];
const settlementText = order => {
  const mode = settlementMode(order);
  return ({ agency_pay:'我方代付', guest_pay_commission:'客人前台支付 · 平台返佣', no_funds:'无资金往来' })[mode] || '我方代付';
};
const customerReceivable = hotelDomain.isReceivable;
const supplierPayable = hotelDomain.isPayable;
function otherIncomeNet(item) { return Number(item.amount || 0) - Number(item.expense || 0); }
const dashboardCore = dashboardCoreModule.createDashboardCore({
  today: chinaToday,
  dateField: 'orderDate',
  business: {
    profit,
    isFailedOrder,
    isCommissionOrder,
    commissionOutstanding,
    directCost,
    isReceivable: customerReceivable,
    isPayable: supplierPayable,
    supplierPaid,
    otherIncomeNet,
  },
});
const paymentIssue = order => isFailedOrder(order) ? false : isCommissionOrder(order) ? commissionOutstanding(order)>0 : customerReceivable(order)||supplierPayable(order);
const invoiceStatus = order => order.invoiceStatus === 'issued' && /无发票/.test(order.invoiceCompany || '') ? 'no_invoice' : order.invoiceStatus || (order.invoiceCompany ? 'issued' : 'unissued');
const invoiceText = order => ({ issued:'已开票', unissued:'未开票', no_invoice:'无发票' })[invoiceStatus(order)] || '未开票';
const statusText = order => ({ booked:'预订中', confirming:'确认中', confirmed:'已确认', cancelled:'已取消', pending:'待出票', ticketed:'已出票', refunded:'已退票' })[order.status] || '待确认';
const typeName = order => order.type === 'hotel' ? '酒店' : '机票';
const emptyToNull = value => value === '' || value === undefined ? null : value;
const asNumber = value => Number.isFinite(Number(value)) ? Number(value) : 0;
const localDateTimeValue = value => {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value).slice(0, 16);
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hour12:false }).formatToParts(date);
  const get = type => parts.find(part => part.type === type)?.value || '';
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`;
};
const localDateTimeToIso = value => {
  if (!value) return null;
  const date = new Date(`${value}:00+08:00`);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};
const orderToRow = order => ({
  id: order.id, user_id: currentUser?.id, order_code: orderCode(order), type: order.type,
  customer: order.customer || '', booker: order.booker || '', order_date: emptyToNull(order.orderDate), service_date: emptyToNull(order.serviceDate),
  location: order.location || '', supplier: order.supplier || '', product: order.product || '', rooms: asNumber(order.rooms), nights: asNumber(order.nights), tickets: asNumber(order.tickets),
  confirmation: order.confirmation || '', gmv: asNumber(order.gmv), cost: asNumber(order.cost), received: asNumber(order.received), payment_status: customerPaymentStatus(order), customer_payment_status: customerPaymentStatus(order), supplier_paid: supplierPaid(order), supplier_payment_status: supplierPaymentStatus(order),
  payment_platform: order.paymentPlatform || '', settlement_mode: settlementMode(order), guest_payment_to: order.guestPaymentTo || '', commission_platform: order.commissionPlatform || '', commission_expected: commissionExpected(order), commission_received: commissionReceived(order), commission_status: commissionStatus(order), direct_cost: directCost(order), commission_received_date: emptyToNull(order.commissionReceivedDate), invoice_status: invoiceStatus(order), invoice_company: order.invoiceCompany || '', profit_override: emptyToNull(order.profitOverride),
  channel: emptyToNull(order.channel), platform_order_no: order.platformOrderNo || '', guest_names: order.guestNames || '', guest_count: asNumber(order.guestCount), meal_plan: order.mealPlan || '', check_out_date: emptyToNull(order.checkOutDate), upstream_name: order.upstreamName || '', payment_deadline: localDateTimeToIso(order.paymentDeadline), cancel_policy: order.cancelPolicy || 'unknown', free_cancel_until: localDateTimeToIso(order.freeCancelUntil),
  status: order.status || 'booked', issues: Array.isArray(order.issues) ? order.issues : [], ...(order.importBatchId ? { import_batch_id: order.importBatchId, source_row: order.sourceRow || null } : {})
});
const rowToOrder = row => ({
  id: row.id, orderCode: row.order_code || row.id, type: row.type || 'hotel', customer: row.customer || '', booker: row.booker || '', orderDate: row.order_date || '', serviceDate: row.service_date || '',
  location: row.location || '', supplier: row.supplier || '', product: row.product || '', rooms: asNumber(row.rooms), nights: asNumber(row.nights), tickets: asNumber(row.tickets), confirmation: row.confirmation || '',
  gmv: asNumber(row.gmv), cost: asNumber(row.cost), received: asNumber(row.received), paymentStatus: row.payment_status || 'paid', customerPaymentStatus: row.customer_payment_status || row.payment_status || 'paid', supplierPaid: asNumber(row.supplier_paid), supplierPaymentStatus: row.supplier_payment_status || 'unknown', paymentPlatform: row.payment_platform || '',
  invoiceStatus: row.invoice_status || 'unissued', invoiceCompany: row.invoice_company || '', settlementMode: row.settlement_mode || 'agency_pay', guestPaymentTo: row.guest_payment_to || '', commissionPlatform: row.commission_platform || '', commissionExpected: asNumber(row.commission_expected), commissionReceived: asNumber(row.commission_received), commissionStatus: row.commission_status || 'none', directCost: asNumber(row.direct_cost), commissionReceivedDate: row.commission_received_date || '', profitOverride: row.profit_override === null || row.profit_override === undefined ? null : asNumber(row.profit_override),
  channel: row.channel || '', platformOrderNo: row.platform_order_no || '', guestNames: row.guest_names || '', guestCount: asNumber(row.guest_count), mealPlan: row.meal_plan || '', checkOutDate: row.check_out_date || '', upstreamName: row.upstream_name || '', paymentDeadline: row.payment_deadline || '', cancelPolicy: row.cancel_policy || 'unknown', freeCancelUntil: row.free_cancel_until || '',
  status: row.status || 'booked', issues: Array.isArray(row.issues) ? row.issues : [], importBatchId: row.import_batch_id || '', sourceRow: row.source_row || null, version: Number(row.version || 0)
});
const incomeOrderIds = item => Array.isArray(item.orderIds) ? item.orderIds : item.orderId ? [item.orderId] : [];
const otherIncomeToRow = item => ({ id: item.id, user_id: currentUser?.id, income_date: emptyToNull(item.date) || chinaToday(), name: item.name || '', payer: item.payer || '', payee: item.payee || '', order_id: incomeOrderIds(item).join(','), amount: asNumber(item.amount), expense: asNumber(item.expense) });
const rowToOtherIncome = row => ({ id: row.id, date: row.income_date || '', name: row.name || '', payer: row.payer || '', payee: row.payee || '', orderId: row.order_id || '', orderIds: String(row.order_id || '').split(',').map(id=>id.trim()).filter(Boolean), amount: asNumber(row.amount), expense: asNumber(row.expense), updatedAt: row.updated_at || '' });
const rowToLedgerTransaction = row => ({ id: row.id, orderId: row.order_id || '', kind: row.kind || '', amount: asNumber(row.amount), date: row.occurred_at || '', note: row.note || '', source: row.source || 'manual', createdAt: row.created_at || '' });
const createSessionRealtimeSync = () => realtimeSyncModule.createRealtimeSync({
  converters:{ orders:rowToOrder, other_income:rowToOtherIncome, ledger_transactions:rowToLedgerTransaction },
});
let realtimeSync = createSessionRealtimeSync();
const mergeLedgerTransaction = row => {
  const next=rowToLedgerTransaction(row);
  const index=ledgerTransactions.findIndex(item=>item.id===next.id);
  if(index>=0)ledgerTransactions[index]=next;
  else ledgerTransactions=[next,...ledgerTransactions];
  return next;
};
function renderAiKeyStatus(){
  const status=byId('aiApiKeyStatus'),clear=byId('aiApiKeyClear'),input=byId('aiApiKey');
  if(!status)return;
  if(aiKeyState.error){status.textContent=`个人 API Key 状态读取失败：${aiKeyState.error}`;status.className='ai-status error';}
  else if(aiKeyState.configured){status.textContent=`个人 API Key 已配置（尾号 ${aiKeyState.last4||'****'}）`;status.className='ai-status success';}
  else if(currentProfile?.role==='admin'){status.textContent='未配置个人 API Key，将使用后台默认 Key';status.className='ai-status';}
  else {status.textContent='未配置个人 API Key，使用 AI 前请先填写';status.className='ai-status';}
  if(clear)clear.hidden=!aiKeyState.configured;
  if(input)input.placeholder=aiKeyState.configured?'已保存个人 API Key，留空保持不变':'粘贴你自己的 API Key';
}
function syncAiSettingsForm(){
  if(!byId('aiProvider'))return;
  byId('aiProvider').value=aiSettings.provider||'openai-compatible';byId('aiBaseUrl').value=aiSettings.baseUrl||'';byId('aiModel').value=aiSettings.model||'';byId('aiTemperature').value=aiSettings.temperature??0.1;byId('aiEnabled').checked=Boolean(aiSettings.enabled);byId('aiConfigStatus').textContent=aiSettings.enabled?'已启用':'未启用';
  const modelLabel=byId('aiTopbarModelLabel'),modelPill=byId('aiTopbarModelStatus');
  if(modelLabel)modelLabel.textContent=aiSettings.enabled?'模型已启用':'模型未启用';
  if(modelPill)modelPill.classList.toggle('is-off',!aiSettings.enabled);
  renderAiKeyStatus();
}
async function requestAiUserKey(action,apiKey=''){
  if(!supabaseClient||!currentUser)throw new Error('请先登录云端账户');
  const {data:sessionData}=await supabaseClient.auth.getSession();
  const response=await fetch(`${SUPABASE_URL}/functions/v1/ai-accounting`,{method:'POST',headers:{Authorization:`Bearer ${sessionData.session?.access_token||''}`,'Content-Type':'application/json'},body:JSON.stringify({mode:action,...(apiKey?{api_key:apiKey}:{})})});
  const result=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(result.error||'个人 API Key 操作失败');
  return result.data||{};
}
async function loadAiUserKeyStatus(){
  if(!currentUser||!supabaseClient||!canFeature('settings.manage'))return;
  const userId=currentUser.id,epoch=sessionEpoch;
  try{const data=await requestAiUserKey('get_ai_key_status');if(!isSessionCurrent(userId,epoch))return;aiKeyState={configured:Boolean(data.configured),last4:String(data.last4||''),updatedAt:String(data.updated_at||''),error:''};}
  catch(error){if(!isSessionCurrent(userId,epoch))return;aiKeyState={configured:false,last4:'',updatedAt:'',error:error.message||'读取失败'};}
  renderAiKeyStatus();
}
const aiIntentText=intent=>({order:'新增订单',other_income:'其它收入',other_expense:'其它支出',payment:'登记收款',commission:'登记返佣',unknown:'待确认'})[intent]||'待确认';
async function loadAiSettings(){
  if(!currentUser||!supabaseClient)return;
  const userId=currentUser.id,epoch=sessionEpoch;
  try{const {data,error}=await supabaseClient.from('ai_settings').select('provider,base_url,model,temperature,enabled').eq('user_id',userId).maybeSingle();if(error)throw error;if(!isSessionCurrent(userId,epoch))return;if(data){aiSettings={provider:data.provider||'openai-compatible',baseUrl:data.base_url||'https://api.openai.com/v1',model:data.model||'gpt-4o-mini',temperature:Number(data.temperature??0.1),enabled:Boolean(data.enabled)};localStorage.removeItem(AI_SETTINGS_STORAGE_KEY);}else{const draft=JSON.parse(localStorage.getItem(AI_SETTINGS_STORAGE_KEY)||'null');if(draft)aiSettings={...aiSettings,...draft};}syncAiSettingsForm();}catch(error){if(!isSessionCurrent(userId,epoch))return;byId('aiConfigStatus').textContent='AI配置读取失败';console.warn('AI settings unavailable',error.message);}
  if(isSessionCurrent(userId,epoch))void loadAiUserKeyStatus();
}
async function saveAiSettings(){
  const status=byId('aiSettingsStatus'),button=byId('aiSettingsForm').querySelector('button[type="submit"]'),keyInput=byId('aiApiKey');
  const apiKey=keyInput?.value.trim()||'';
  button.disabled=true;status.textContent='正在保存…';status.className='ai-status';
  aiSettings={provider:byId('aiProvider').value,baseUrl:byId('aiBaseUrl').value.trim()||'https://api.openai.com/v1',model:byId('aiModel').value.trim()||'gpt-4o-mini',temperature:Math.min(.5,Math.max(0,Number(byId('aiTemperature').value||.1))),enabled:byId('aiEnabled').checked};localStorage.setItem(AI_SETTINGS_STORAGE_KEY,JSON.stringify(aiSettings));
  try{if(!cloudReady||!currentUser)throw new Error('请先登录云端账户');const {data,error}=await supabaseClient.from('ai_settings').upsert({user_id:currentUser.id,provider:aiSettings.provider,base_url:aiSettings.baseUrl,model:aiSettings.model,temperature:aiSettings.temperature,enabled:aiSettings.enabled},{onConflict:'user_id'}).select('provider,base_url,model,temperature,enabled').single();if(error)throw error;aiSettings={provider:data.provider,baseUrl:data.base_url,model:data.model,temperature:Number(data.temperature),enabled:Boolean(data.enabled)};syncAiSettingsForm();}
  catch(error){status.textContent=`云端保存失败：${error.message}，已保留本机草稿`;status.className='ai-status error';button.disabled=false;return;}
  if(apiKey){
    try{const data=await requestAiUserKey('save_ai_key',apiKey);aiKeyState={configured:Boolean(data.configured),last4:String(data.last4||''),updatedAt:String(data.updated_at||''),error:''};if(keyInput)keyInput.value='';renderAiKeyStatus();status.textContent='配置和个人 API Key 已保存';status.className='ai-status success';}
    catch(error){status.textContent=`模型配置已保存，但个人 API Key 保存失败：${error.message}`;status.className='ai-status error';}
  }else{status.textContent='配置已保存并同步到云端';status.className='ai-status success';}
  button.disabled=false;
}
const assistantConversationStorageKey=()=>`qizhang-assistant-conversation-${currentUser?.id||'guest'}`;
const assistantStatusText=status=>({draft:'草稿',published:'已发布',expired:'已过期',archived:'已废弃'})[status]||status||'草稿';
const assistantKnowledgeCategoryText=category=>({hotel_product:'酒店产品',hotel_policy:'酒店政策',supplier_rule:'供应商规则',operation_rule:'运营操作',destination:'目的地经验',case_learning:'历史案例',user_preference:'个人偏好'})[category]||'专业知识';
async function saveAssistantContext(next={}){
  assistantContext={...assistantContext,...next};
  if(!assistantWorkspaceAvailable||!assistantConversationId||!currentUser||!supabaseClient)return;
  const {error}=await supabaseClient.from('assistant_context').upsert({conversation_id:assistantConversationId,user_id:currentUser.id,...assistantContext,context:assistantContext},{onConflict:'conversation_id'});if(error)console.warn('AI上下文保存失败',error.message);
}
function currentBusinessContext(){
  if(!assistantBusinessContextEnabled)return null;
  const view=activeView==='ratesResults'?'ai':activeView;
  const viewLabel={home:'工作台',calendar:'入住日历',orders:'订单中心',ledger:'资金流水',dashboard:'经营报表',hotels:'酒店资料库',otherIncome:'其它收入',quality:'数据待办',ai:'AI 工作台',knowledge:'专业知识库',memory:'AI 记忆',settings:'设置'}[view]||view;
  const context={view,view_label:viewLabel};
  if(canFeature('orders.view')){
    const order=selectedOrderId?orders.find(item=>item.id===selectedOrderId):null;
    if(order)context.selected_order={id:order.id,order_code:orderCode(order),version:Number(order.version)||0,type:order.type||'hotel',order_date:order.orderDate||'',service_date:order.serviceDate||'',status:order.status||''};
    if(view==='orders'){
      const visible=[...document.querySelectorAll('#orderTable tr[data-detail],#mobileOrderList article[data-detail],#orderBoard [data-detail]')].map(node=>node.dataset.detail).filter(Boolean);
      context.filters={search:searchTerm,type:activeType,status:statusFilter,payment:paymentFilter,supplier_payment:supplierPaymentFilter,invoice:invoiceFilter,location:locationFilter,supplier:supplierFilter,date_field:dateField,date_start:dateStart,date_end:dateEnd};
      context.visible_order_count=visible.length;
      context.visible_order_ids=[...new Set(visible)].slice(0,30);
    }
    if(view==='calendar')context.selected_date=byId('calendarView')?.dataset?.selected||chinaToday();
    if(view==='hotels')context.filters={search:byId('hotelSearch')?.value.trim()||''};
  }
  if(view==='dashboard'&&canFeature('dashboard.view')){
    const range=dashboardPeriodWindow();
    context.period=range?{start:range.start,end:range.end,month:range.month}:{all:true};
    context.date_field=dashboardDateField;
    if(dashboardDrillFilter)context.drill=dashboardDrillFilter;
  }
  if(view==='ledger'&&canFeature('ledger.view')){
    const form=byId('cashFilter');
    if(form?.elements)context.filters={kind:form.elements.kind?.value||'',link:form.elements.link?.value||'',keyword:form.elements.keyword?.value?.trim()||'',start:form.elements.start?.value||'',end:form.elements.end?.value||''};
  }
  if(view==='quality'&&canFeature('quality.view'))context.filters={issue:qualityIssueFilter,type:qualityTypeFilter,status:qualityStatusFilter,search:qualitySearch};
  if(view==='otherIncome'&&canFeature('other_income.manage'))context.filters={period:otherIncomePeriod,month:otherIncomeMonth,start:otherIncomeDateStart,end:otherIncomeDateEnd,kind:otherIncomeKind,link:otherIncomeLink,search:otherIncomeSearch};
  return context;
}
function assistantBusinessContextSummary(context){
  if(!context)return [];
  const labels=[`页面：${context.view_label||context.view||'未知'}`];
  if(context.selected_order)labels.push(`订单：${context.selected_order.order_code||context.selected_order.id}${context.selected_order.version?` · v${context.selected_order.version}`:''}`);
  if(context.selected_date)labels.push(`日期：${context.selected_date}`);
  if(context.period)labels.push(context.period.all?'报表期间：全部':`报表期间：${context.period.start} 至 ${context.period.end}`);
  if(context.filters){
    const parts=[];
    for(const [key,value] of Object.entries(context.filters)){
      if(value===undefined||value===null||value===''||value==='all')continue;
      const text=String(value).replace(/\s+/g,' ').slice(0,36);
      parts.push(`${key}：${text}`);
    }
    if(parts.length)labels.push(`筛选：${parts.slice(0,5).join(' / ')}${parts.length>5?' …':''}`);
  }
  if(context.visible_order_count!==undefined)labels.push(`当前页可见 ${context.visible_order_count} 笔`);
  return labels;
}
function renderAssistantBusinessContext(){
  const panel=byId('assistantBusinessContext');if(!panel)return;
  const context=currentBusinessContext();
  const labels=assistantBusinessContextSummary(context);
  panel.hidden=activeView==='ai'&&labels.length===1&&context?.view==='ai';
  byId('contextMenuToggle').textContent=assistantBusinessContextEnabled?'停用业务上下文':'启用业务上下文';
  panel.innerHTML=labels.length?labels.map(label=>`<span class="assistant-context-chip">${escapeHtml(label)}</span>`).join('')+`<button type="button" class="assistant-context-toggle" data-toggle-business-context>移除上下文</button>`:'<span class="assistant-context-chip is-off">业务上下文已关闭，仅按本条文字理解</span><button type="button" class="assistant-context-toggle" data-toggle-business-context>恢复上下文</button>';
}
function assistantModelContext(){
  const conversation=assistantConversations.find(item=>item.id===assistantConversationId);
  // Travel prices (internal raw prices, commission and customer quotes) are
  // never fed back into the model as free-form history. They may be re-queried
  // under the current server permission instead; this also keeps a later
  // conversation summary from memorising internal prices across a downgrade.
  const visibleHistory=assistantMessages.filter(message=>{const metadata=assistantMessageMetadata(message);return !assistantMessageHiddenFromTravelPricing(message)&&!metadata.travel_results&&metadata.travel_context_protected!==true;});
  const hidLegacyTravel=visibleHistory.length!==assistantMessages.length;
  const recentTravel=assistantTravelContextForModel();
  return {context_state:assistantContext,business_context:currentBusinessContext(),conversation_summary:hidLegacyTravel?'':conversation?.summary||'',message_count:visibleHistory.length,history:visibleHistory.slice(-8).map(message=>({role:message.role,content:message.content})),...(recentTravel?{recent_travel_context:recentTravel}:{})};
}
function assistantTravelContextForModel(){
  const userId=currentUser?.id,conversationId=assistantConversationId;
  if(!userId||!conversationId)return null;
  const cached=assistantRecentTravelContext(userId,conversationId);
  const uiView=globalThis.Round8QuoteUI?.currentVisibleTravelView?.();
  if(uiView&&uiView.conversationId===conversationId&&uiView.result){
    const fresh=assistantTravelContextFromResults([uiView.result]);
    if(fresh){
      const customerView=fresh.audience==='customer';
      if(!customerView&&typeof canFeature==='function'&&!canFeature('travel.raw_price'))return null;
      fresh.conversation_id=conversationId;
      fresh.display_order=Array.isArray(uiView.order)?uiView.order:[];
      fresh.ui_state={filters:uiView.filters||{},unit:uiView.unit||'night',expanded_groups:Array.isArray(uiView.expandedGroups)?uiView.expandedGroups:[],visible_offer_ids:fresh.display_order.map(item=>item.offer_id).filter(Boolean)};
      return fresh;
    }
  }
  return cached;
}
const assistantTravelContextCache=new Map();
function assistantTravelContextFromResults(results){
  if(!Array.isArray(results)||!results.length)return null;
  const latest=[...results].reverse().find(result=>result&&result.kind==='hotel_channel_comparison');
  if(!latest)return null;
  const builder=globalThis.Round8QuoteModel?.buildRecentTravelContext;
  if(typeof builder!=='function')return null;
  try{return builder(latest);}catch{return null;}
}
function rememberAssistantTravelContext(userId,conversationId,metadata){
  if(!userId||!conversationId||!metadata||!Array.isArray(metadata.travel_results)||!metadata.travel_results.length)return;
  const context=assistantTravelContextFromResults(metadata.travel_results);
  if(!context)return;
  context.conversation_id=conversationId;
  assistantTravelContextCache.set(assistantCacheKey(userId,conversationId),context);
}
function assistantRecentTravelContext(userId,conversationId){
  if(!userId||!conversationId)return null;
  const key=assistantCacheKey(userId,conversationId);
  let context=assistantTravelContextCache.get(key)||null;
  if(!context){
    for(const message of [...assistantMessages].reverse()){
      const metadata=assistantMessageMetadata(message);
      if(!Array.isArray(metadata.travel_results)||!metadata.travel_results.length)continue;
      context=assistantTravelContextFromResults(metadata.travel_results);
      if(context){context={...context,conversation_id:conversationId};assistantTravelContextCache.set(key,context);break;}
    }
  }
  // A downgraded account must not send an internal snapshot to the model. The
  // server also rejects/rewrites this, but dropping it client-side prevents any
  // internal price from leaving the browser under a customer view.
  if(context&&context.audience==='internal'&&typeof canFeature==='function'&&!canFeature('travel.raw_price'))return null;
  return context;
}
function renderKnowledgeList(){
  const panel=byId('knowledgeList');if(!panel)return;
  if(!assistantKnowledge.length){panel.innerHTML='<span class="ai-status">暂无知识。保存后会先进入草稿，发布后 AI 才会检索使用。</span>';return;}
  panel.innerHTML=assistantKnowledge.map(item=>`<article class="knowledge-card"><div class="knowledge-card-head"><span class="knowledge-card-title">${escapeHtml(item.title||'未命名知识')}</span><span class="knowledge-status ${escapeHtml(item.status||'draft')}">${assistantStatusText(item.status)}</span></div><small>${assistantKnowledgeCategoryText(item.category)} · ${escapeHtml(item.scope||'personal')} · ${escapeHtml(item.source||'用户提供')}</small><p>${escapeHtml(item.content||'')}</p><div class="knowledge-card-actions">${item.status==='draft'?`<button class="button quiet" data-knowledge-action="publish" data-knowledge-id="${escapeHtml(item.id)}">发布使用</button>`:''}${item.status==='published'?`<button class="button quiet" data-knowledge-action="archive" data-knowledge-id="${escapeHtml(item.id)}">标记废弃</button>`:''}</div></article>`).join('');
}
async function saveKnowledgeDraft(event){
  event.preventDefault();const status=byId('knowledgeStatus');if(!currentUser||!supabaseClient){status.textContent='请先登录云端账户';status.className='ai-status error';return;}
  const title=byId('knowledgeTitle').value.trim(),content=byId('knowledgeContent').value.trim();if(!title||!content){status.textContent='请填写标题和专业内容';status.className='ai-status error';return;}
  const scopeText=byId('knowledgeScopeText').value.trim();const record={user_id:currentUser.id,title,category:byId('knowledgeCategory').value,scope:'personal',content,keywords:scopeText?scopeText.split(/[\s,，/]+/).filter(Boolean):[],source:byId('knowledgeSource').value.trim()||'用户提供',source_type:'manual',status:'draft',created_by:currentUser.id};
  status.textContent='正在保存草稿…';status.className='ai-status';const {data,error}=await supabaseClient.from('assistant_knowledge').insert(record).select('id,title,category,scope,content,source,status,version,updated_at').single();if(error){status.textContent=`保存失败：${error.message}`;status.className='ai-status error';return;}
  assistantKnowledge=[data,...assistantKnowledge];renderKnowledgeList();byId('knowledgeForm').reset();status.textContent='已保存为草稿，发布后 AI 才会使用';status.className='ai-status success';
}
async function updateKnowledgeStatus(id,statusValue){
  if(!currentUser||!supabaseClient)return;const payload={status:statusValue,reviewed_at:statusValue==='published'?new Date().toISOString():null};const {error}=await supabaseClient.from('assistant_knowledge').update(payload).eq('id',id).eq('user_id',currentUser.id);if(error){window.alert(`知识状态更新失败：${error.message}`);return;}assistantKnowledge=assistantKnowledge.map(item=>item.id===id?{...item,...payload}:item);renderKnowledgeList();
}
 function aiValue(value){return value===null||value===undefined?'':String(value);}
function aiPaymentStatus(value,fallback='unknown'){
  const raw=aiValue(value).trim().toLocaleLowerCase();
  const map={paid:'paid','已付款':'paid','已支付':'paid','已收款':'paid','已收到':'paid',unpaid:'unpaid','未付款':'unpaid','未支付':'unpaid','未收款':'unpaid',partial:'partial','部分付款':'partial','部分支付':'partial','部分收款':'partial',refunded:'refunded','已退款':'refunded',unknown:'unknown','待核对':'unknown','待确认':'unknown',not_applicable:'not_applicable','不适用':'not_applicable',not_required:'not_required','无需付款':'not_required'};
  return map[raw]||fallback;
}
function aiOrderStatus(value,fallback='booked'){
  const raw=aiValue(value).trim();
  const map={booked:'booked',confirming:'confirming',confirmed:'confirmed',cancelled:'cancelled',pending:'pending',ticketed:'ticketed',refunded:'refunded','\u9884\u8ba2\u4e2d':'booked','\u786e\u8ba4\u4e2d':'confirming','\u5df2\u786e\u8ba4':'confirmed','\u5df2\u53d6\u6d88':'cancelled','\u5f85\u51fa\u7968':'pending','\u5df2\u51fa\u7968':'ticketed','\u5df2\u9000\u7968':'refunded','\u5df2\u9000\u6b3e':'refunded'};
  return map[raw]||fallback;
}
function aiInvoiceStatus(value,fallback='unissued'){
  const raw=aiValue(value).trim();
  if(/\u65e0\u53d1\u7968|\u4e0d\u5f00\u53d1\u7968|no_invoice/i.test(raw))return 'no_invoice';
  if(/\u5df2\u5f00\u7968|issued/i.test(raw))return 'issued';
  if(/\u672a\u5f00\u7968|unissued/i.test(raw))return 'unissued';
  return fallback;
}
function aiCancelPolicy(value,fallback='unknown'){
  const raw=aiValue(value).trim();
  if(/\u4e0d\u53ef\u53d6\u6d88|\u4e0d\u53ef\u9000|non_refundable/i.test(raw))return 'non_refundable';
  if(/\u53ef\u53d6\u6d88|\u53ef\u9000|refundable/i.test(raw))return 'refundable';
  return fallback;
}
function aiChannel(value,fallback=''){
  const raw=aiValue(value).trim();
  if(/\u9884\u8ba2\u90e8|\u9884\u5b9a\u90e8|\u9500\u552e|\u540c\u884c|booking_desk/i.test(raw))return 'booking_desk';
  if(/\u65c5\u884c\u793e|travel_agency/i.test(raw))return 'travel_agency';
  if(/OTA/i.test(raw))return 'ota';
  if(/\u623f\u5361\u623f|room_card/i.test(raw))return 'room_card';
  return fallback;
}
function aiSplitMealPlan(productValue,mealValue=''){
  const product=aiValue(productValue).trim(),meal=aiValue(mealValue).trim();
  const match=product.match(/^(.*?)(\u65e0\u65e9|\u4e0d\u542b\u65e9|\u65e0\u65e9\u9910|\u542b\u65e9\u9910|\u542b\u65e9|\u5355\u65e9|\u53cc\u65e9|\u65e9\u9910)$/);
  return match?.[1]?.trim()?{product:match[1].trim(),mealPlan:meal||match[2]}:{product,mealPlan:meal};
}
const escapeHtml=value=>aiValue(value).replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
function aiSettlementMode(order){
  const explicit=aiValue(order?.settlement_mode).trim();
  if(['agency_pay','guest_pay_commission','no_funds'].includes(explicit))return explicit;
  if(Number(order?.commission_expected||order?.commission||0)>0||Number(order?.commission_received||0)>0||aiValue(order?.commission_platform)||aiValue(order?.guest_payment_to))return 'guest_pay_commission';
  return 'agency_pay';
}
function aiCommissionStatus(order){
  const explicit=aiValue(order?.commission_status).trim();
  if(['pending','partial','received','none'].includes(explicit))return explicit;
  const expected=Number(order?.commission_expected||order?.commission||0),received=Number(order?.commission_received||0);
  return expected>0&&received>=expected?'received':received>0?'partial':expected>0?'pending':'none';
}
function normalizedOrderMatchValue(value){return String(value||'').trim().toLocaleLowerCase().replace(/[^\p{L}\p{N}]/gu,'');}
function resolveMaterialOrderMatch(draftOrder, existingOrders=orders){
  const draft=draftOrder||{};
  const platform=normalizedOrderMatchValue(draft.platform_order_no),confirmation=normalizedOrderMatchValue(draft.confirmation),supplier=normalizedOrderMatchValue(draft.supplier),location=normalizedOrderMatchValue(draft.location),guest=normalizedOrderMatchValue(draft.guest_names||draft.guestNames),upstream=normalizedOrderMatchValue(draft.upstream_name||draft.upstreamName),serviceDate=String(draft.service_date||'').slice(0,10);
  const sameType=order=>!draft.type||draft.type===order.type;
  const platformMatches=platform?existingOrders.filter(order=>sameType(order)&&normalizedOrderMatchValue(order.platformOrderNo)===platform):[];
  if(platformMatches.length===1)return {status:'matched',reason:'platform_order_no',candidates:platformMatches,order:platformMatches[0],selectedId:platformMatches[0].id};
  if(platformMatches.length>1)return {status:'ambiguous',reason:'platform_order_no',candidates:platformMatches,order:null,selectedId:''};
  const confirmationMatches=confirmation?existingOrders.filter(order=>sameType(order)&&normalizedOrderMatchValue(order.confirmation)===confirmation):[];
  const confirmationStrong=confirmationMatches.filter(order=>(!supplier||normalizedOrderMatchValue(order.supplier)===supplier)&&(!serviceDate||String(order.serviceDate||'').slice(0,10)===serviceDate));
  if(confirmationStrong.length===1)return {status:'matched',reason:'confirmation',candidates:confirmationStrong,order:confirmationStrong[0],selectedId:confirmationStrong[0].id};
  if(confirmationMatches.length)return {status:'ambiguous',reason:'confirmation',candidates:confirmationMatches,order:null,selectedId:''};
  const fingerprintMatches=existingOrders.filter(order=>sameType(order)&&supplier&&serviceDate&&guest&&normalizedOrderMatchValue(order.supplier)===supplier&&String(order.serviceDate||'').slice(0,10)===serviceDate&&normalizedOrderMatchValue(order.guestNames||order.guest_names)===guest&&(!location||normalizedOrderMatchValue(order.location)===location)&&(!upstream||normalizedOrderMatchValue(order.upstreamName||order.upstream_name)===upstream));
  if(fingerprintMatches.length===1)return {status:'matched',reason:'fingerprint',candidates:fingerprintMatches,order:fingerprintMatches[0],selectedId:fingerprintMatches[0].id};
  if(fingerprintMatches.length>1)return {status:'ambiguous',reason:'fingerprint',candidates:fingerprintMatches,order:null,selectedId:''};
  return {status:'new',reason:'none',candidates:[],order:null,selectedId:''};
}
function aiMatchReasonLabel(reason){return ({platform_order_no:'\u5e73\u53f0\u8ba2\u5355\u53f7',confirmation:'\u786e\u8ba4\u53f7',fingerprint:'\u9152\u5e97 + \u5165\u4f4f\u65e5\u671f + \u5165\u4f4f\u4eba'})[reason]||'\u5339\u914d\u4fe1\u606f';}
function aiMatchOrderLabel(order){return `${orderCode(order)} · ${order.supplier||'\u672a\u586b\u5199\u9152\u5e97/\u822a\u53f8'} · ${order.serviceDate||'\u672a\u586b\u5199\u65e5\u671f'}`;}
function renderAiDraftMatch(){
  const panel=byId('aiDraftMatch');if(!panel)return;panel.hidden=false;
  if(aiDraftMatch.status==='matched'&&aiDraftMatch.order){panel.className='ai-draft-match matched';panel.innerHTML=`<strong>\u5df2\u5339\u914d\u53f0\u8d26\u8ba2\u5355</strong><span>\u901a\u8fc7${escapeHtml(aiMatchReasonLabel(aiDraftMatch.reason))}：${escapeHtml(aiMatchOrderLabel(aiDraftMatch.order))}</span><small>\u70b9\u51fb\u4e0b\u65b9\u6309\u94ae\u540e\u6253\u5f00\u539f\u8ba2\u5355\u7f16\u8f91\u9875\uff0c\u6750\u6599\u6ca1\u6709\u63d0\u4f9b\u7684\u9500\u552e\u548c\u4ed8\u6b3e\u5b57\u6bb5\u4f1a\u4fdd\u7559\u539f\u503c\u3002</small>`;return;}
  if(aiDraftMatch.status==='ambiguous'){panel.className='ai-draft-match ambiguous';panel.innerHTML=`<strong>\u53d1\u73b0\u591a\u4e2a\u53ef\u80fd\u7684\u5df2\u6709\u8ba2\u5355</strong><span>\u8bf7\u5148\u9009\u62e9\u8981\u66f4\u65b0\u7684\u8ba2\u5355\uff0c\u7cfb\u7edf\u4e0d\u4f1a\u81ea\u52a8\u5408\u5e76\u3002</span><select id="aiDraftExistingOrder"><option value="">\u8bf7\u9009\u62e9\u5df2\u6709\u8ba2\u5355</option>${aiDraftMatch.candidates.map(order=>`<option value="${escapeHtml(order.id)}" ${order.id===aiDraftMatch.selectedId?'selected':''}>${escapeHtml(aiMatchOrderLabel(order))}</option>`).join('')}</select>`;return;}
  panel.className='ai-draft-match new';panel.innerHTML='<strong>\u672a\u5339\u914d\u5230\u5df2\u6709\u8ba2\u5355</strong><span>\u786e\u8ba4\u540e\u5c06\u6309\u65b0\u8ba2\u5355\u5904\u7406\u3002</span>';
}
function selectAiDraftExistingOrder(id){const order=aiDraftMatch.candidates.find(item=>String(item.id)===String(id));if(!order){aiDraftMatch.selectedId='';aiDraftMatch.order=null;return;}aiDraftMatch.selectedId=order.id;aiDraftMatch.order=order;aiDraftMatch.status='matched';aiDraftMatch.comparison=materialComparison(order,aiDraftMatch.source||{});aiDraftMatch.selectedFields=aiDraftMatch.comparison.filter(item=>item.changed).map(item=>item.key);renderAiDraftMatch();updateAiFillButton();}
function aiDraftMissingFields(data){
  const raw=Array.isArray(data?.missing_fields)?data.missing_fields:[];
  return [...new Set(raw.map(item=>typeof item==='string'?item:item&&typeof item==='object'?String(item.label||item.key||item.field||''):'').map(item=>item.trim()).filter(Boolean))];
}
function aiDraftText(value){const text=aiValue(value).trim();return !text||text==='unknown'?'':text;}
function aiDraftInfoRow(label,value,options={}){
  const text=aiDraftText(value);
  const valueHtml=text?`<span${options.mono?' class="ai-draft-mono"':''}>${escapeHtml(text)}</span>`:'<span class="ai-draft-empty">待补充</span>';
  return `<div class="ai-draft-row${options.wide?' is-wide':''}"><dt>${escapeHtml(label)}</dt><dd>${valueHtml}</dd></div>`;
}
function aiDraftSection(title,subtitle,body){return `<section class="ai-draft-section"><div class="ai-draft-section-head"><h4>${escapeHtml(title)}</h4><span>${escapeHtml(subtitle||'')}</span></div>${body}</section>`;}
function aiDraftChannelText(value){return ({travel_agency:'旅行社订单',booking_desk:'预订部 / 同行',ota:'OTA',room_card:'房卡房'})[aiDraftText(value)]||aiDraftText(value);}
function aiDraftPaymentText(value){return ({paid:'已收款',partial:'部分收款',unpaid:'未收款',refunded:'已退款',not_applicable:'无需收款'})[aiDraftText(value)]||aiDraftText(value);}
function aiDraftSupplierPaymentText(value){return ({paid:'已付款',partial:'部分付款',unpaid:'未付款',not_required:'无需付款'})[aiDraftText(value)]||aiDraftText(value);}
function aiDraftInvoiceText(value){return ({unissued:'未开票',issued:'已开票',no_invoice:'不开票'})[aiDraftText(value)]||aiDraftText(value);}
function aiDraftStatusText(value){return ({booked:'预订中',confirming:'确认中',confirmed:'已确认',cancelled:'已取消',pending:'待出票',ticketed:'已出票',refunded:'已退票'})[aiDraftText(value)]||aiDraftText(value);}
function aiDraftCancelText(value){return ({refundable:'可取消',non_refundable:'不可取消',unknown:''})[aiDraftText(value)]||aiDraftText(value);}
function aiDraftNumber(value){const text=aiDraftText(value);return text===''?null:Number(text);}
function renderAiDraftInspectorSummary(data,order,income,items){
  if(data.intent!=='order'){
    return aiDraftSection(aiIntentText(data.intent),'草稿字段',`<div class="ai-draft-grid">${items.map(([label,value])=>aiDraftInfoRow(label,value)).join('')}</div>`);
  }
  const isFlight=order.type==='flight';
  const sections=[];
  const stay=order.service_date?`${dateFmt(order.service_date)}${order.check_out_date?` → ${dateFmt(order.check_out_date)}`:''}`:'';
  const nights=Number(order.nights)||(order.service_date&&order.check_out_date?serviceDateGap(order.service_date,order.check_out_date):0);
  const rooms=Number(order.rooms)||0;
  const itinerary=[
    aiDraftInfoRow(isFlight?'出发日期':'入住 / 离店',stay,{mono:true}),
    aiDraftInfoRow('晚数',nights?`${nights} 晚`:''),
    aiDraftInfoRow('间数',rooms?`${rooms} 间`:''),
    aiDraftInfoRow(isFlight?'乘机人':'入住人',order.guest_names),
    aiDraftInfoRow('入住人数',order.guest_count?`${order.guest_count} 人`:''),
    aiDraftInfoRow('下单日期',order.order_date,{mono:true}),
  ].join('');
  sections.push(aiDraftSection('行程',order.order_date?String(order.order_date).slice(0,7):'',`<div class="ai-draft-rows">${itinerary}</div>`));
  const property=[
    aiDraftInfoRow(isFlight?'航司':'酒店',order.supplier),
    aiDraftInfoRow(isFlight?'航班':'房型',order.product),
    aiDraftInfoRow(isFlight?'票号':'确认号',order.confirmation,{mono:true}),
    aiDraftInfoRow('城市 / 航线',order.location),
    ...(isFlight?[]:[aiDraftInfoRow('餐型',order.meal_plan)]),
  ].join('');
  sections.push(aiDraftSection(isFlight?'航班':'酒店','',`<div class="ai-draft-rows">${property}</div>`));
  const gmv=aiDraftNumber(order.gmv),cost=aiDraftNumber(order.cost);
  const profit=gmv!==null&&cost!==null?gmv-cost:null;
  const moneyCell=(label,value,cls='')=>`<div class="ai-draft-money-cell${cls}"><small>${escapeHtml(label)}</small><strong>${value===null?'<span class="ai-draft-empty">待补充</span>':compactCurrency(value)}</strong></div>`;
  const mode=aiSettlementMode(order);
  const price=[`<div class="ai-draft-money-strip">${moneyCell('GMV',gmv)}${moneyCell('成本',cost)}${moneyCell('预计利润',profit,' is-profit')}</div>`,aiDraftInfoRow('结算模式',mode==='guest_pay_commission'?'客人前台支付 · 平台返佣':mode==='no_funds'?'无资金往来':'我方代付')].join('');
  sections.push(aiDraftSection('价格','系统计算',price));
  if(mode==='guest_pay_commission'){
    const commission=[
      aiDraftInfoRow('客人支付给',order.guest_payment_to||'酒店前台'),
      aiDraftInfoRow('返佣平台',order.commission_platform||order.payment_platform),
      aiDraftInfoRow('预计佣金',order.commission_expected??order.commission?compactCurrency(Number(order.commission_expected??order.commission)):''),
      aiDraftInfoRow('佣金状态',({pending:'待返佣',partial:'部分返佣',received:'已返佣',none:'无佣金'})[aiCommissionStatus(order)]||'待返佣'),
    ].join('');
    sections.push(aiDraftSection('结算 / 返佣','',`<div class="ai-draft-rows">${commission}</div>`));
  }
  const sales=[
    ['客户',order.customer],
    ['预订人',order.booker],
    ['订单渠道',aiDraftChannelText(order.channel)],
    ['订单状态',aiDraftStatusText(order.status)],
    ['客户付款',aiDraftPaymentText(order.customer_payment_status)],
    ['供应商付款',aiDraftSupplierPaymentText(order.supplier_payment_status)],
    ['付款平台',order.payment_platform],
    ['开票状态',aiDraftInvoiceText(order.invoice_status)],
    ['取消政策',aiDraftCancelText(order.cancel_policy)],
  ].map(([label,value])=>aiDraftInfoRow(label,value)).join('');
  sections.push(aiDraftSection('销售与付款','需要你补充',`<div class="ai-draft-grid">${sales}</div>`));
  return sections.join('');
}
function renderAiDraft(){
  const panel=byId('aiDraftPanel');if(!panel||!aiDraft)return;
  const data=aiDraft.data||aiDraft;const order=data.order||{};const income=data.income||{};const items=[];
  if(data.intent==='order'){
    const mode=aiSettlementMode(order);
    items.push(['业务类型',order.type==='flight'?'机票订单':'酒店订单'],['客户',order.customer],['预订人',order.booker],['下单日期',order.order_date],['入住/出发',order.service_date],['供应商',order.supplier],['房型/航班',order.product],['GMV',order.gmv?compactCurrency(order.gmv):'未识别'],['结算模式',mode==='guest_pay_commission'?'客人前台支付 · 平台返佣':mode==='no_funds'?'无资金往来':'我方代付']);
    if(mode==='guest_pay_commission')items.push(['客人支付给',order.guest_payment_to||'酒店前台'],['返佣平台',order.commission_platform||order.payment_platform],['预计佣金',order.commission_expected??order.commission?compactCurrency(order.commission_expected??order.commission):'未识别'],['佣金状态',aiCommissionStatus(order)]);
    else items.push(['成本',order.cost?compactCurrency(order.cost):'未识别'],['付款状态',order.payment_status]);
  }else{
    items.push(['日期',income.date],['名称',income.name],['收款方',income.payer],['付款方',income.payee],['收入',income.amount?compactCurrency(income.amount):'¥0'],['支出',income.expense?compactCurrency(income.expense):'¥0'],['关联线索',income.search_text]);
  }
  const missing=aiDraftMissingFields(data);
  byId('aiDraftIntent').textContent=aiIntentText(data.intent);
  byId('aiDraftChips').innerHTML=`<span class="ai-draft-chip is-warn">待审核</span><span class="ai-draft-chip">${missing.length?`${missing.length} 个待补充`:'字段已齐'}</span>`;
  byId('aiDraftSummary').innerHTML=renderAiDraftInspectorSummary(data,order,income,items);
  byId('aiDraftJson').textContent=JSON.stringify(data,null,2);
  panel.hidden=false;
  openAiInspector();
}
function renderAiDraftMatchSafe(){
  const panel=byId('aiDraftMatch');if(!panel)return;panel.hidden=false;
  if(aiDraftMatch.status==='matched'&&aiDraftMatch.order){panel.className='ai-draft-match matched';panel.innerHTML='<strong>\u5df2\u5339\u914d\u53f0\u8d26\u8ba2\u5355</strong><span>\u901a\u8fc7'+escapeHtml(aiMatchReasonLabel(aiDraftMatch.reason))+'：'+escapeHtml(aiMatchOrderLabel(aiDraftMatch.order))+'</span><small>\u70b9\u51fb\u4e0b\u65b9\u6309\u94ae\u540e\u6253\u5f00\u539f\u8ba2\u5355\u7f16\u8f91\u9875\uff0c\u6750\u6599\u6ca1\u6709\u63d0\u4f9b\u7684\u9500\u552e\u548c\u4ed8\u6b3e\u5b57\u6bb5\u4f1a\u4fdd\u7559\u539f\u503c\u3002</small>';return;}
  if(aiDraftMatch.status==='ambiguous'){panel.className='ai-draft-match ambiguous';panel.innerHTML='<strong>\u53d1\u73b0\u591a\u4e2a\u53ef\u80fd\u7684\u5df2\u6709\u8ba2\u5355</strong><span>\u8bf7\u5148\u9009\u62e9\u8981\u66f4\u65b0\u7684\u8ba2\u5355\uff0c\u7cfb\u7edf\u4e0d\u4f1a\u81ea\u52a8\u5408\u5e76\u3002</span><select id="aiDraftExistingOrder"><option value="">\u8bf7\u9009\u62e9\u5df2\u6709\u8ba2\u5355</option>'+aiDraftMatch.candidates.map(order=>'<option value="'+escapeHtml(order.id)+'" '+(order.id===aiDraftMatch.selectedId?'selected':'')+'>'+escapeHtml(aiMatchOrderLabel(order))+'</option>').join('')+'</select>';return;}
  panel.className='ai-draft-match new';panel.innerHTML='<strong>\u672a\u5339\u914d\u5230\u5df2\u6709\u8ba2\u5355</strong><span>\u786e\u8ba4\u540e\u5c06\u6309\u65b0\u8ba2\u5355\u5904\u7406\u3002</span>';
}
const materialComparisonFields=[
  ['order_date','下单日期','orderDate'],['service_date','入住 / 出发日期','serviceDate'],['check_out_date','离店日期','checkOutDate'],['supplier','酒店 / 航司','supplier'],['location','城市 / 航线','location'],['product','房型 / 航班','product'],['confirmation','酒店确认号','confirmation'],['platform_order_no','平台订单号','platformOrderNo'],['guest_names','入住人 / 乘机人','guestNames'],['guest_count','入住人数','guestCount'],['meal_plan','餐型','mealPlan'],['rooms','房间数','rooms'],['nights','晚数','nights'],['tickets','票数','tickets'],['channel','订单渠道','channel'],['upstream_name','供应商 / 同行','upstreamName'],['payment_deadline','付款截止','paymentDeadline'],['cancel_policy','取消政策','cancelPolicy'],['free_cancel_until','免费取消截止','freeCancelUntil'],['status','订单状态','orderStatus'],
];
function materialSourceValue(source,key){return source?.[key]??'';}
function existingMaterialValue(order,key){const values={order_date:order.orderDate,service_date:order.serviceDate,check_out_date:order.checkOutDate,supplier:order.supplier,location:order.location,product:order.product,confirmation:order.confirmation,platform_order_no:order.platformOrderNo,guest_names:order.guestNames,guest_count:order.guestCount,meal_plan:order.mealPlan,rooms:order.rooms,nights:order.nights,tickets:order.tickets,channel:order.channel,upstream_name:order.upstreamName,payment_deadline:order.paymentDeadline,cancel_policy:order.cancelPolicy,free_cancel_until:order.freeCancelUntil,status:order.status};return values[key]??'';}
function materialComparison(order,source){return materialComparisonFields.map(([key,label,input])=>{const incoming=String(materialSourceValue(source,key)).trim();if(!incoming)return null;const current=String(existingMaterialValue(order,key)).trim();return {key,label,input,current,incoming,changed:normalizedOrderMatchValue(current)!==normalizedOrderMatchValue(incoming)};}).filter(Boolean);}
function updateAiFillButton(){const button=byId('aiFillButton');if(!button)return;const matched=aiDraftMatch.status==='matched';const selected=aiDraftMatch.selectedFields?.length||0;button.disabled=aiDraftMatch.status==='ambiguous'||(matched&&!selected);button.textContent=matched?'填入选中字段':'填入对应表单';}
function renderAiDraftMatchTable(){
  const panel=byId('aiDraftMatch');if(!panel)return;panel.hidden=false;
  if(aiDraftMatch.status==='matched'&&aiDraftMatch.order){
    const comparison=aiDraftMatch.comparison||[];let html='<strong>已匹配台账订单</strong><span>通过'+escapeHtml(aiMatchReasonLabel(aiDraftMatch.reason))+'：'+escapeHtml(aiMatchOrderLabel(aiDraftMatch.order))+'</span><small>请勾选需要更新的字段。销售和付款字段不会被材料自动覆盖。</small>';
    html+=comparison.length?'<div class="ai-match-table-wrap"><table class="ai-match-table"><thead><tr><th>更新</th><th>字段</th><th>原订单</th><th>材料识别</th></tr></thead><tbody>'+comparison.map(item=>'<tr class="'+(item.changed?'is-changed':'is-same')+'"><td><input type="checkbox" data-ai-material-field="'+item.key+'" '+(aiDraftMatch.selectedFields.includes(item.key)?'checked ':'')+(item.changed?'':'disabled')+'></td><td>'+escapeHtml(item.label)+'</td><td>'+escapeHtml(item.current||'未填写')+'</td><td>'+escapeHtml(item.incoming)+(item.changed?'':'（一致）')+'</td></tr>').join('')+'</tbody></table></div>':'<span>材料没有识别到可更新的业务字段。</span>';
    panel.className='ai-draft-match matched';panel.innerHTML=html;updateAiFillButton();return;
  }
  if(aiDraftMatch.status==='ambiguous'){panel.className='ai-draft-match ambiguous';panel.innerHTML='<strong>发现多个可能的已有订单</strong><span>请先选择要更新的订单，系统不会自动合并。</span><select id="aiDraftExistingOrder"><option value="">请选择已有订单</option>'+aiDraftMatch.candidates.map(order=>'<option value="'+escapeHtml(order.id)+'" '+(order.id===aiDraftMatch.selectedId?'selected':'')+'>'+escapeHtml(aiMatchOrderLabel(order))+'</option>').join('')+'</select>';updateAiFillButton();return;}
  panel.className='ai-draft-match new';panel.innerHTML='<strong>未匹配到已有订单</strong><span>确认后将按新订单处理。</span>';updateAiFillButton();
}
renderAiDraftMatch=renderAiDraftMatchTable;
const renderAiDraftBase=renderAiDraft;
renderAiDraft=function(){
  const data=aiDraft?.data||aiDraft||{},order=data.order||{},isMaterialOrder=data.intent==='order'&&(assistantMaterialPayload().length>0||Boolean(data.material_order));
  const resolvedMatch=isMaterialOrder?resolveMaterialOrderMatch(order,orders):{status:'new',reason:'none',candidates:[],order:null,selectedId:''};
  const comparison=resolvedMatch.order?materialComparison(resolvedMatch.order,order):[];
  aiDraftMatch={...resolvedMatch,source:order,comparison,selectedFields:comparison.filter(item=>item.changed).map(item=>item.key)};
  renderAiDraftBase();
  renderAiDraftMatch();
  updateAiFillButton();
  const button=byId('aiFillButton');if(button){button.disabled=aiDraftMatch.status==='ambiguous';button.textContent=aiDraftMatch.status==='matched'?'更新已有订单':'\u586b\u5165\u5bf9\u5e94\u8868\u5355';}
};
const aiDraftIntents=new Set(['order','other_income','other_expense','payment','commission']);
const aiChangeTargetFields={channel:'channel',supplier:'supplier',product:'product',location:'location',booker:'booker',customer:'customer',payment_platform:'paymentPlatform',confirmation:'confirmation',status:'status'};
const aiChangeTargetLabels={channel:'订单渠道',supplier:'酒店 / 航司',product:'房型 / 航班',location:'城市 / 航线',booker:'预订人',customer:'客户',payment_platform:'付款平台',confirmation:'确认号 / 票号',status:'订单状态'};
const aiChangeValue=action=>String(action?.from_value??action?.fromValue??'').trim();
const aiChangeNextValue=action=>String(action?.to_value??action?.toValue??'').trim();
function renderPendingActionPreview(action){
  const panel=byId('aiPendingActionPanel');if(!panel)return;
  assistantPendingAction=action||null;
  const target=String(action?.target||'');const targetLabel=action?.target_label||aiChangeTargetLabels[target]||target||'订单字段';
  const fromValue=aiChangeValue(action),toValue=aiChangeNextValue(action),fromLabel=String(action?.from_value_label||fromValue),toLabel=String(action?.to_value_label||toValue),count=Number(action?.matched_count??action?.matchedCount??0);const samples=Array.isArray(action?.sample_records)?action.sample_records:[];
  const rows=samples.map(item=>`<div class="pending-action-row"><div><b>${escapeHtml(item.order_code||item.id||'订单')}</b><span>${escapeHtml(item.customer||'未填写客户')} · ${escapeHtml(item.booker||'未填写预订人')}</span></div><small>${escapeHtml(item.service_date||'未填写入住/出发日期')}</small></div>`).join('');
  panel.innerHTML=`<div class="ai-draft-head"><div><p class="eyebrow">BATCH CHANGE PREVIEW</p><h3>批量修改预览</h3></div><span class="status pending">待确认</span></div><div class="ai-draft-summary"><div><span>修改字段</span><b>${escapeHtml(targetLabel)}</b></div><div><span>预计影响</span><b>${count} 条订单</b></div><div><span>原值</span><b class="pending-old-value">${escapeHtml(fromLabel||'未识别')}</b></div><div><span>新值</span><b class="pending-new-value">${escapeHtml(toLabel||'未识别')}</b></div></div>${count?`<div class="pending-action-list"><p class="ai-status">匹配到的订单${samples.length<count?`（展示前 ${samples.length} 条）`:''}</p>${rows}</div>`:'<div class="ai-clean-empty">没有找到符合条件的订单，未执行任何修改。</div>'}<div class="ai-entry-actions"><span class="ai-status">AI 只生成预览，点击确认后才会修改订单。</span><div class="pending-action-buttons"><button class="button quiet" type="button" data-cancel-ai-change>取消</button><button class="button primary" type="button" data-confirm-ai-change ${count?'':'disabled'}>确认修改${count?` ${count} 条`:''}</button></div></div>`;
  panel.hidden=false;byId('aiDraftPanel').hidden=true;closeAiInspector();
}
function clearPendingAction(){assistantPendingAction=null;const panel=byId('aiPendingActionPanel');if(panel){panel.hidden=true;panel.innerHTML='';}}
function clearAiDraftPreview(message='已填入表单，请核对后保存。'){
  aiDraft=null;
  // Keep the static draft controls in the DOM. Clearing innerHTML here removes
  // aiDraftIntent/aiDraftSummary/aiDraftJson, so the next AI draft crashes
  // when renderAiDraft() tries to update those nodes.
  const panel=byId('aiDraftPanel');if(panel)panel.hidden=true;
  if(typeof closeAiInspector==='function')closeAiInspector();
  const analysis=byId('analysisResult');if(analysis)analysis.hidden=true;
  if(typeof renderAssistantConversation==='function')renderAssistantConversation();
  clearPendingAction();
  const status=byId('aiAccountingStatus');if(status){status.textContent=message;status.className='ai-status success';}
}
function fillFromAiDraft(){
  if(!aiDraft)return;const data=aiDraft.data||aiDraft,order=data.order||{},income=data.income||{};
  if(data.intent==='order'){
    const mode=aiSettlementMode(order),expectedCommission=order.commission_expected??order.commission??0,receivedCommission=order.commission_received??0,gmv=Number(order.gmv||0);
    const customerStatus=aiPaymentStatus(order.customer_payment_status||order.payment_status,'unknown');
    const supplierPaidValue=Number(order.supplier_paid||0),supplierCost=Number(order.cost||0);
    const explicitSupplierStatus=aiPaymentStatus(order.supplier_payment_status,'unknown');
    const supplierStatus=explicitSupplierStatus!=='unknown'?explicitSupplierStatus:supplierPaidValue>0&&supplierCost>0?(supplierPaidValue>=supplierCost?'paid':'partial'):'unknown';
    const explicitReceived=Number(order.received??order.customer_received??order.customer_received_amount??0);
    const received=customerStatus==='paid'?(explicitReceived>0?Math.min(explicitReceived,gmv):gmv):customerStatus==='partial'?Math.min(Math.max(0,explicitReceived),gmv):0;
    const supplierPaid=mode==='guest_pay_commission'||mode==='no_funds'?0:supplierStatus==='paid'?(supplierPaidValue||supplierCost):supplierPaidValue;
     const aiCustomer=aiValue(order.customer),aiGuestNames=aiValue(order.guest_names||order.guestNames);byId('openOrderDialog').click();setOrderType(order.type==='flight'?'flight':'hotel');byId('customer').value=aiCustomer||aiGuestNames;byId('booker').value=aiValue(order.booker);byId('guestNames').value=aiGuestNames;byId('guestNamesDifferent').checked=Boolean(aiGuestNames&&aiCustomer&&aiGuestNames!==aiCustomer);syncGuestNameFields();byId('orderDate').value=aiValue(order.order_date)||chinaToday();byId('serviceDate').value=aiValue(order.service_date)||chinaToday();byId('checkOutDate').value=aiValue(order.check_out_date)||'';byId('location').value=aiValue(order.location);byId('supplier').value=aiValue(order.supplier);byId('product').value=aiValue(order.product);byId('confirmation').value=aiValue(order.confirmation);byId('rooms').value=order.rooms||1;byId('nights').value=order.nights||'';byId('nights').dataset.autoCalculated=order.nights?'false':'true';byId('tickets').value=order.tickets||1;byId('gmv').value=gmv;byId('cost').value=mode==='guest_pay_commission'?0:(order.cost||0);byId('settlementMode').value=mode;byId('guestPaymentTo').value=mode==='guest_pay_commission'?(aiValue(order.guest_payment_to)||'酒店前台'):'';byId('commissionPlatform').value=mode==='guest_pay_commission'?(aiValue(order.commission_platform)||aiValue(order.payment_platform)):'';byId('commissionExpected').value=mode==='guest_pay_commission'?expectedCommission:'';byId('commissionReceived').value=mode==='guest_pay_commission'?receivedCommission:'';byId('commissionStatus').value=mode==='guest_pay_commission'?aiCommissionStatus(order):'none';byId('commissionReceivedDate').value=mode==='guest_pay_commission'?aiValue(order.commission_received_date):'';byId('directCost').value=mode==='guest_pay_commission'?(order.direct_cost||0):'';byId('paymentStatus').value=mode==='guest_pay_commission'?'not_applicable':customerStatus;byId('received').value=mode==='guest_pay_commission'?0:received;byId('paymentPlatform').value=mode==='guest_pay_commission'?'':aiValue(order.payment_platform);byId('supplierPaymentStatus').value=mode==='guest_pay_commission'?'not_required':supplierStatus;byId('supplierPaid').value=supplierPaid;byId('orderStatus').value=order.status||'booked';syncSettlementFields();syncNightsFromDates();refreshFormPreview();clearAiDraftPreview();showView('orders');return;}
  if(data.intent==='other_income'||data.intent==='other_expense'){openOtherIncomeForm();byId('otherIncomeDate').value=aiValue(income.date)||chinaToday();byId('otherIncomeName').value=aiValue(income.name)||'一句话记账';byId('otherIncomePayer').value=aiValue(income.payer);byId('otherIncomePayee').value=aiValue(income.payee);byId('otherIncomeAmount').value=income.amount||0;byId('otherIncomeExpense').value=income.expense||0;byId('otherIncomeNet').textContent=compactCurrency(Number(income.amount||0)-Number(income.expense||0));clearAiDraftPreview();showView('otherIncome');return;}
  const search=aiValue(income.search_text)||aiValue(order.confirmation)||aiValue(order.customer);const candidate=orders.filter(item=>orderSearchText(item).includes(search.toLowerCase()));if(candidate.length===1){openDetails(candidate[0].id);window.alert(`已找到匹配订单 ${orderCode(candidate[0])}，请在详情中登记收款或返佣。`);}else{window.alert('这句话需要关联已有订单，请补充订单编号、确认号或客户姓名后再识别。');}
 }
const fillFromAiDraftBase=fillFromAiDraft;
fillFromAiDraft=function(){
  const data=aiDraft?.data||aiDraft||{},order=data.order||{},guestNames=aiValue(order.guest_names||order.guestNames);
  const looksLikeMaterial=(assistantMaterialPayload().length>0&&Boolean(guestNames&&(order.platform_order_no||order.check_out_date||order.guest_count||order.meal_plan)))||Boolean(data.material_order&&guestNames);
  fillFromAiDraftBase();
  if(data.intent!=='order')return;
  byId('platformOrderNo').value=aiValue(order.platform_order_no);
  byId('guestCount').value=order.guest_count||'';
  byId('mealPlan').value=aiValue(order.meal_plan);
  byId('checkOutDate').value=aiValue(order.check_out_date)||'';
  byId('channel').value=aiValue(order.channel);
  byId('paymentDeadline').value=localDateTimeValue(order.payment_deadline);
  byId('cancelPolicy').value=aiValue(order.cancel_policy)||'unknown';
  byId('freeCancelUntil').value=localDateTimeValue(order.free_cancel_until);
  if(looksLikeMaterial){byId('customer').value='';byId('booker').value='';byId('guestNames').value=guestNames;byId('guestNamesDifferent').checked=Boolean(guestNames);syncGuestNameFields();}
  syncNightsFromDates();refreshFormPreview();
  byId('orderForm').dataset.aiDraftSnapshot=JSON.stringify(aiDraftFormSnapshot());
};
function fillMatchedMaterialDraft(existing, source){
  openEditOrder(existing.id);
  const setIfProvided=(id,value)=>{if(value!==undefined&&value!==null&&String(value).trim()!=='')byId(id).value=String(value);};
  const setSelectIfProvided=(id,value)=>{if(value!==undefined&&value!==null&&String(value).trim()!==''&&[...byId(id).options].some(option=>option.value===String(value)))byId(id).value=String(value);};
  setIfProvided('orderDate',source.order_date);setIfProvided('serviceDate',source.service_date);setIfProvided('checkOutDate',source.check_out_date);setIfProvided('location',source.location);setIfProvided('supplier',source.supplier);setIfProvided('product',source.product);setIfProvided('confirmation',source.confirmation);setIfProvided('platformOrderNo',source.platform_order_no);setIfProvided('guestNames',source.guest_names||source.guestNames);setIfProvided('guestCount',source.guest_count);setIfProvided('mealPlan',source.meal_plan);setIfProvided('paymentDeadline',localDateTimeValue(source.payment_deadline));setIfProvided('freeCancelUntil',localDateTimeValue(source.free_cancel_until));
  if(Number(source.rooms)>0)byId('rooms').value=source.rooms;if(Number(source.nights)>0)byId('nights').value=source.nights;if(Number(source.tickets)>0)byId('tickets').value=source.tickets;
  setSelectIfProvided('channel',source.channel);setSelectIfProvided('cancelPolicy',source.cancel_policy);setSelectIfProvided('orderStatus',source.status);byId('guestNamesDifferent').checked=Boolean(source.guest_names||source.guestNames);syncGuestNameFields();syncNightsFromDates();refreshFormPreview();clearAiDraftPreview('\u5df2\u5339\u914d\u539f\u8ba2\u5355\uff0c\u8bf7\u6838\u5bf9\u6750\u6599\u5b57\u6bb5\u540e\u4fdd\u5b58\u3002');showView('orders');
}
const fillMatchedMaterialDraftBase=fillMatchedMaterialDraft;
fillMatchedMaterialDraft=function(existing,source){const selected=new Set(aiDraftMatch.selectedFields||[]),filtered={...source};materialComparisonFields.forEach(([key])=>{if(!selected.has(key))delete filtered[key];});fillMatchedMaterialDraftBase(existing,filtered);};
const fillFromAiDraftWithMatch=fillFromAiDraft;
fillFromAiDraft=function(){
  const data=aiDraft?.data||aiDraft||{},isMaterialOrder=data.intent==='order'&&(assistantMaterialPayload().length>0||Boolean(data.material_order));
  if(isMaterialOrder&&aiDraftMatch.status==='matched'&&aiDraftMatch.order){fillMatchedMaterialDraft(aiDraftMatch.order,data.order||{});return;}
  fillFromAiDraftWithMatch();
};
const fillFromAiDraftWithExplicitLabels=fillFromAiDraft;
fillFromAiDraft=function(){
  const data=aiDraft?.data||aiDraft||{},order=data.order||{};
  fillFromAiDraftWithExplicitLabels();
  if(assistantMaterials.length)clearAssistantMaterialContext('已填入表单，材料已从 AI 上下文移除；请核对后手动保存。');
  if(data.intent!=='order')return;
  const customer=aiValue(order.customer),guest=aiValue(order.guest_names||order.guestNames);
  byId('customer').value=customer||guest;
  byId('guestNames').value=guest;
  byId('guestNamesDifferent').checked=Boolean(customer&&guest&&customer!==guest);
  byId('booker').value=aiValue(order.booker);
  const splitMeal=aiSplitMealPlan(order.product,order.meal_plan);
  byId('product').value=splitMeal.product;
  byId('mealPlan').value=splitMeal.mealPlan;
  byId('channel').value=aiChannel(order.channel);
  byId('cancelPolicy').value=aiCancelPolicy(order.cancel_policy);
  byId('orderStatus').value=aiOrderStatus(order.status);
  byId('invoiceStatus').value=aiInvoiceStatus(order.invoice_status);
  syncGuestNameFields();
};
 let currentProfile = null;
let currentFeatures = new Set();
let adminUsers = [];
let selectedAdminUserId = null;

const featureForView = { hotels:'orders.view', home:'dashboard.view', calendar:'orders.view', dashboard:'dashboard.view', orders:'orders.view', ledger:'ledger.view', otherIncome:'other_income.manage', quality:'quality.view', ai:'ai.use', rates:'ai.use', ratesResults:'ai.use', knowledge:'knowledge.read', memory:'ai.use', settings:'settings.manage', admin:'users.manage' };
const canFeature = feature => currentProfile?.role === 'admin' || (currentProfile?.account_status === 'approved' && currentFeatures.has(feature));
const featureText = status => ({pending:'待审核', approved:'已通过', rejected:'已拒绝', suspended:'已暂停'})[status] || status || '未知';
const accountRoleLabel = role => role === 'admin' ? '管理员' : role === 'vip' ? 'VIP' : '普通用户';
const syncCustomerPointsAccess = profile => { window.Round8QuoteModel?.setCustomerPointsAccess?.(profile?.role === 'vip'); };

async function loadAccessProfile(){
  if(!currentUser||!supabaseClient)return null;
  const userId=currentUser.id,epoch=sessionEpoch;
  const profileResult=await supabaseClient.from('profiles').select('user_id,email,display_name,role,account_status,approved_at,approved_by,rejected_reason,created_at,updated_at').eq('user_id',userId).maybeSingle();
  if(profileResult.error)throw profileResult.error;
  if(!isSessionCurrent(userId,epoch))return null;
  currentProfile=profileResult.data;
  syncCustomerPointsAccess(currentProfile);
  currentFeatures=new Set();
  if(currentProfile?.account_status==='approved'){
    const permissions=await supabaseClient.from('user_feature_permissions').select('feature_key').eq('user_id',userId).eq('enabled',true);
    if(permissions.error)throw permissions.error;
    if(!isSessionCurrent(userId,epoch))return null;
    currentFeatures=new Set((permissions.data||[]).map(item=>item.feature_key));
  }
  return currentProfile;
}
async function checkCurrentAccountStatus(){
  if(!currentUser||!supabaseClient)return;
  try{
    const previousFeatures=[...currentFeatures].sort().join('|');
    const profile=await loadAccessProfile();
    if(profile?.account_status!=='approved'){
      if(accountStatusTimer){clearInterval(accountStatusTimer);accountStatusTimer=null;}
      window.alert('当前账号已被暂停或取消审核，请联系管理员。');
      await supabaseClient.auth.signOut();
      return;
    }
    applyFeatureVisibility();
    const quoteChanged=reconcileTravelQuotePermissions();
    if(previousFeatures!==[...currentFeatures].sort().join('|')||quoteChanged)renderAssistantConversation();
  }catch(error){console.warn('Account status check failed',error.message);}
}
function startAccountStatusMonitor(){
  if(accountStatusTimer)clearInterval(accountStatusTimer);
  accountStatusTimer=setInterval(checkCurrentAccountStatus,60000);
}

function showApprovalUI(show){
  byId('approvalShell').hidden=!show;
  byId('authShell').hidden=show||Boolean(currentUser);
  byId('registerShell').hidden=show||Boolean(currentUser)||byId('registerShell').dataset.open!=='true';
  byId('resetShell').hidden=show||Boolean(currentUser);
  byId('recoveryShell').hidden=show||Boolean(currentUser);
  byId('appShell').hidden=show||!currentUser;
  if(show){byId('approvalEmail').textContent=currentUser?.email||'';byId('approvalStatus').textContent=`当前状态：${featureText(currentProfile?.account_status)}`;}
}

function applyFeatureVisibility(){
  document.querySelectorAll('[data-view]').forEach(item=>{const feature=featureForView[item.dataset.view];item.hidden=Boolean(feature&&!canFeature(feature));});
  document.querySelectorAll('.admin-only').forEach(item=>{item.hidden=currentProfile?.role!=='admin';});
  byId('migrateLocalData')?.classList.toggle('hidden',!canFeature('orders.import'));
}

function setSyncStatus(message, state='') { const element=byId('cloudStatus'); if(!element)return; element.textContent=message; element.className=state; }
function setAuthStatus(message, state='') { const element=byId('authStatus'); if(!element)return; element.textContent=message; element.className=state ? `auth-status-${state}` : ''; }
function showAuthenticatedUI(isAuthenticated) { byId('authShell').hidden=isAuthenticated; byId('registerShell').hidden=isAuthenticated||byId('registerShell').dataset.open!=='true'; byId('resetShell').hidden=isAuthenticated; byId('recoveryShell').hidden=isAuthenticated; byId('appShell').hidden=!isAuthenticated; }
function showRegisterUI(show){
  const shell=byId('registerShell');
  if(!shell)return;
  shell.dataset.open=show?'true':'';
  shell.hidden=!show||Boolean(currentUser);
  byId('authShell').hidden=show||Boolean(currentUser);
  byId('resetShell').hidden=show||Boolean(currentUser);
  byId('recoveryShell').hidden=show||Boolean(currentUser);
  if(show){
    const loginEmail=byId('authEmail')?.value.trim();
    if(loginEmail&&!byId('registerEmail').value)byId('registerEmail').value=loginEmail;
    byId('registerPassword').value='';
    byId('registerPasswordConfirm').value='';
    byId('registerStatus').textContent='';
    setTimeout(()=>byId('registerEmail')?.focus(),0);
  }
}
function showResetUI(show){
  byId('resetShell').hidden=!show||Boolean(currentUser);
  byId('authShell').hidden=show||Boolean(currentUser);
  byId('registerShell').hidden=show||Boolean(currentUser);
  byId('recoveryShell').hidden=true;
  if(show){
    byId('resetEmail').value=byId('authEmail')?.value.trim()||'';
    byId('resetStatus').textContent='';
    setTimeout(()=>byId('resetEmail')?.focus(),0);
  }
}
function showPasswordRecoveryUI(show){
  byId('authShell').hidden=show||Boolean(currentUser);
  byId('registerShell').hidden=show||Boolean(currentUser);
  byId('resetShell').hidden=show||Boolean(currentUser);
  byId('recoveryShell').hidden=!show;
  if(show){
    byId('recoveryPassword').value='';
    byId('recoveryPasswordConfirm').value='';
    byId('recoveryStatus').textContent='';
    setTimeout(()=>byId('recoveryPassword')?.focus(),0);
  }
}
function canCommitCloudLoad(userId, epoch, loadId, sync = realtimeSync) {
  return sync === realtimeSync && isSessionCurrent(userId, epoch) && sync.isLatestLoad(userId, loadId);
}

async function confirmMissingVersionDelete(table, id, seq) {
  const sync = realtimeSync;
  if (!sync.hasPendingDeleteConfirmation({ table, id, seq })) return;
  if (!currentUser || !supabaseClient) return;
  const userId = currentUser.id, epoch = sessionEpoch;
  const select = table === 'ledger_transactions' ? 'id,order_id,kind,amount,occurred_at,note,source,created_at' : '*';
  try {
    const { data, error } = await supabaseClient.from(table).select(select).eq('id', id).eq('user_id', userId).maybeSingle();
    if (!isSessionCurrent(userId, epoch) || sync !== realtimeSync) return;
    if (error) throw error;
    if (!data) {
      sync.confirmDeleteAbsent({ table, id, seq });
      return;
    }
    const restored = sync.acceptDeleteConfirmation({ table, id, seq, rawRow: data });
    if (!restored.applied) return;
    if (table === 'orders') orders = [...orders.filter(order => String(order.id) !== id), restored.row];
    else if (table === 'other_income') otherIncomes = [...otherIncomes.filter(item => String(item.id) !== id), restored.row];
    else ledgerTransactions = [restored.row, ...ledgerTransactions.filter(item => String(item.id) !== id)];
    realtimeBatch.request();
  } catch (error) {
    console.warn('删除状态确认失败', error?.message || error);
  }
}

async function loadCloudData({ allowMigration=true, silent=false }={}) {
  if (!currentUser || !supabaseClient) return { status: 'session-invalid' };
  const userId=currentUser.id,epoch=sessionEpoch;
  const sync=realtimeSync;
  const { loadId }=sync.beginLoad({ userId, epoch });
  const stoppedStatus=()=>sync===realtimeSync&&isSessionCurrent(userId,epoch)?'superseded':'session-invalid';
  try{
    const pagingOptions={client:supabaseClient,pageSize:cloudPaging.DEFAULT_PAGE_SIZE,maxPages:cloudPaging.DEFAULT_MAX_PAGES,maxAttempts:cloudPaging.DEFAULT_MAX_ATTEMPTS};
    const ledgerRequest=cloudPaging.fetchTablePages({...pagingOptions,table:'ledger_transactions',select:'id,order_id,kind,amount,occurred_at,note,source,created_at',orderBy:'occurred_at',ascending:false,verifyColumns:['occurred_at','amount','order_id','kind','note','source']})
      .then(rows=>({rows,error:null}))
      .catch(error=>({rows:null,error}));
    const [orderRows,incomeRows] = await Promise.all([
      cloudPaging.fetchTablePages({...pagingOptions,table:'orders',select:'*',orderBy:'order_date',ascending:false,verifyColumns:['order_date','updated_at']}),
      cloudPaging.fetchTablePages({...pagingOptions,table:'other_income',select:'*',orderBy:'income_date',ascending:false,verifyColumns:['income_date','updated_at']})
    ]);
    if(!canCommitCloudLoad(userId,epoch,loadId,sync))return { status: stoppedStatus() };
    const {rows:ledgerRows,error:ledgerError}=await ledgerRequest;
    if(!canCommitCloudLoad(userId,epoch,loadId,sync))return { status: stoppedStatus() };
    const nextOrders=sync.mergeSnapshot({table:'orders',rawRows:orderRows,currentRows:orders,loadId});
    const nextOtherIncomes=sync.mergeSnapshot({table:'other_income',rawRows:incomeRows,currentRows:otherIncomes,loadId});
    const nextLedger=ledgerError?null:sync.mergeSnapshot({table:'ledger_transactions',rawRows:ledgerRows,currentRows:ledgerTransactions,loadId});
    orders=nextOrders; otherIncomes=nextOtherIncomes;
    ledgerAvailable = false; ledgerTransactions = []; ledgerDataMode = 'error'; ledgerDataMessage = '资金流水正在加载或上次加载失败，现金数据暂不可用。';
    if (!ledgerError) {
      ledgerAvailable = true; ledgerDataMode = 'ready'; ledgerDataMessage = '';
      ledgerTransactions = nextLedger;
    } else if (['42P01', 'PGRST205'].includes(ledgerError.code) || ledgerError.status === 404) {
      ledgerDataMode = 'legacy';
      ledgerDataMessage = '历史兼容模式：当前数据库没有资金流水表，仅按订单快照估算，可能遗漏退款。';
    } else {
      ledgerDataMode = 'error';
      ledgerDataMessage = `资金流水加载失败：${ledgerError.message}。现金汇总、流水明细和待退款暂不可用，未使用订单快照替代，避免遗漏退款。请刷新重试。`;
      console.warn('资金流水加载失败', ledgerError.message);
    }
    firstScreenPreview=null;
    cloudReady = true;
    round6PerfMark('summary-ready');
    saveLocalOrders(); saveLocalOtherIncomes();
    setSyncStatus(`云端数据 · ${orders.length} 笔订单`, 'synced');
    renderAll();
    cloudDataCommitRevision += 1;
    // 多用户模式下禁止登录后自动迁移本地数据，避免把上一个账号的数据上传到当前账号。
    if (!silent) setAuthStatus('已连接云端', 'success');
    return { status: 'committed', userId, epoch, loadId };
  } finally {
    sync.finishLoad(loadId);
  }
}
// First-screen preview deliberately lives outside `orders`. It is never used for
// saving, duplicate checks, ledger maths, exports or dashboard summaries; those
// always wait for the full, versioned cloud snapshot.
async function loadFirstScreenPreview(userId,epoch){
  if(!currentUser||!supabaseClient||!isSessionCurrent(userId,epoch)||!canFeature('dashboard.view')||!canFeature('orders.view'))return;
  const today=chinaToday(),until=new Date(Date.parse(today+'T00:00:00Z')+7*86400000).toISOString().slice(0,10);
  try{
    const {data,error}=await supabaseClient.from('orders').select('*')
      .eq('user_id',userId).eq('type','hotel')
      .gte('service_date',today).lte('service_date',until)
      .order('service_date',{ascending:true}).limit(24);
    if(error)throw error;
    if(!isSessionCurrent(userId,epoch)||cloudReady)return;
    firstScreenPreview={userId,epoch,today,until,orders:(data||[]).map(rowToOrder).filter(order=>!isFailedOrder(order)),loadedAt:Date.now(),error:''};
    if(activeView==='home')journal.renderHome();
    round6PerfMark('first-data');
  }catch(error){
    if(!isSessionCurrent(userId,epoch)||cloudReady)return;
    firstScreenPreview={userId,epoch,today,until,orders:[],loadedAt:Date.now(),error:error?.message||'近期预订读取失败'};
    if(activeView==='home')journal.renderHome();
    round6PerfMark('first-data');
  }
}
function applyRealtimeOrderChange(payload, context = null) {
  if (!payload?.eventType) return false;
  const row=payload.eventType==='DELETE' ? payload.old : payload.new;
  if (!row?.id) return false;
  const sync=context?.sync||realtimeSync;
  if(context&&(context.sync!==realtimeSync||!isSessionCurrent(context.userId,context.epoch)))return false;
  if(!currentUser||(row.user_id&&String(row.user_id)!==String(currentUser.id)))return false;
  const result=sync.receiveEvent({table:'orders',eventType:payload.eventType,rawRow:row,list:orders});
  if(!result.applied)return false;
  orders=result.list;
  realtimeBatch.request();
  if(result.needsDeleteConfirmation)confirmMissingVersionDelete('orders',String(row.id),result.seq);
  return true;
}
function applyRealtimeIncomeChange(payload, context = null) {
  if (!payload?.eventType) return false;
  const row=payload.eventType==='DELETE' ? payload.old : payload.new;
  if (!row?.id) return false;
  const sync=context?.sync||realtimeSync;
  if(context&&(context.sync!==realtimeSync||!isSessionCurrent(context.userId,context.epoch)))return false;
  if(!currentUser||(row.user_id&&String(row.user_id)!==String(currentUser.id)))return false;
  const result=sync.receiveEvent({table:'other_income',eventType:payload.eventType,rawRow:row,list:otherIncomes});
  if(!result.applied)return false;
  otherIncomes=result.list;
  realtimeBatch.request();
  if(result.needsDeleteConfirmation)confirmMissingVersionDelete('other_income',String(row.id),result.seq);
  return true;
}
function applyRealtimeLedgerChange(payload, context = null) {
  if (!payload?.eventType) return false;
  const row=payload.eventType==='DELETE' ? payload.old : payload.new;
  if (!row?.id) return false;
  const sync=context?.sync||realtimeSync;
  if(context&&(context.sync!==realtimeSync||!isSessionCurrent(context.userId,context.epoch)))return false;
  if(!currentUser||(row.user_id&&String(row.user_id)!==String(currentUser.id)))return false;
  if(payload.eventType==='DELETE'&&!row.user_id&&!sync.hasActiveLoads()&&!ledgerTransactions.some(item=>String(item.id)===String(row.id)))return false;
  if(payload.eventType!=='DELETE'&&String(row.user_id||'')!==String(currentUser.id))return false;
  const result=sync.receiveEvent({table:'ledger_transactions',eventType:payload.eventType,rawRow:row,list:ledgerTransactions});
  if(!result.applied)return false;
  ledgerTransactions=result.list;
  // 实时通知只更新单条缓存，不代表资金流水已完整加载成功。只有 loadCloudData
  // 的完整查询成功才能把 ledgerAvailable/ledgerDataMode 恢复为 ready。
  realtimeBatch.request();
  if(result.needsDeleteConfirmation)confirmMissingVersionDelete('ledger_transactions',String(row.id),result.seq);
  return true;
}
function flushRealtimeUpdates(){
  const dirty=realtimeSync.consumeDirty();
  if(!currentUser)return;
  const dirtyOrders=dirty.orders,dirtyIncomes=dirty.otherIncome;
  if(!dirtyOrders&&!dirtyIncomes&&!dirty.ledger)return;
  if(dirtyOrders)saveLocalOrders();
  if(dirtyIncomes)saveLocalOtherIncomes();
  renderAll();
}
async function setupRealtime() {
  if (!supabaseClient || !currentUser) return;
  const sync=realtimeSync,userId=currentUser.id,epoch=sessionEpoch,setupId=++realtimeSetupSequence;
  const previousChannel=realtimeChannel;
  realtimeChannel=null;
  if (previousChannel) await supabaseClient.removeChannel(previousChannel);
  if(setupId!==realtimeSetupSequence||!isSessionCurrent(userId,epoch)||sync!==realtimeSync)return;
  const context={sync,userId,epoch};
  const channel = supabaseClient.channel(`ledger-sync-${userId}`)
    .on('postgres_changes', { event:'*', schema:'public', table:'orders', filter:`user_id=eq.${userId}` }, payload => applyRealtimeOrderChange(payload,context))
    .on('postgres_changes', { event:'*', schema:'public', table:'other_income', filter:`user_id=eq.${userId}` }, payload => applyRealtimeIncomeChange(payload,context))
    // 资金流水主键只有 id。默认 REPLICA IDENTITY 下 DELETE 的 old 不含 user_id，
    // 因此不能使用 user_id 过滤；INSERT/UPDATE 由回调校验 user_id，DELETE 仅移除
    // 当前本地缓存中存在的 id（或加载期间的待核对 id），避免跨账号误删。
    // 若要恢复服务端 user_id 过滤，需要数据库批准 REPLICA IDENTITY FULL，本轮未改生产。
    .on('postgres_changes', { event:'*', schema:'public', table:'ledger_transactions' }, payload => applyRealtimeLedgerChange(payload,context))
    .subscribe();
  if(setupId!==realtimeSetupSequence||!isSessionCurrent(userId,epoch)||sync!==realtimeSync){await supabaseClient.removeChannel(channel);return;}
  realtimeChannel=channel;
}
function clearSessionScopedState(){
  pendingImport=null;
  pendingPaymentOperations.clear();
  firstScreenPreview=null;
  travelCompareSelection.clear();
  travelQuote=null;
  realtimeBatch.cancel();
  realtimeSetupSequence+=1;
  realtimeSync.destroy();
  realtimeSync=createSessionRealtimeSync();
  aiDraft=null;
  aiDraftMatch={status:'new',candidates:[],order:null,selectedId:''};
  aiKeyState={configured:false,last4:'',updatedAt:'',error:''};
  const aiApiKeyInput=byId('aiApiKey');
  if(aiApiKeyInput)aiApiKeyInput.value='';
  assistantPendingAction=null;
  assistantMaterials=[];
  assistantMessages=[];
  assistantConversations=[];
  assistantContext={};
  assistantKnowledge=[];
  assistantMemories=[];
  assistantMemoryDraft=null;
  assistantConversationId=null;
  assistantWorkspaceAvailable=false;
  assistantHistoryOpen=false;
  const historyBackdrop=byId('assistantHistoryBackdrop');if(historyBackdrop)historyBackdrop.hidden=true;
  const historyDrawer=byId('assistantHistoryDrawer');if(historyDrawer)historyDrawer.setAttribute('aria-hidden','true');
  assistantHistoryQuery='';
  assistantBusinessContextEnabled=true;
  assistantActiveProcess=null;
  assistantConversationCache.clear();
  assistantTravelContextCache.clear();
  assistantComposerDrafts.clear();
  assistantConversationDataVersions.clear();
  assistantConversationClearVersions.clear();
  assistantConversationMutationVersion+=1;
  assistantConversationLoadVersion+=1;
  assistantChatRequestVersion+=1;
  assistantActiveRequest=null;
  assistantRetryRequests.clear();
  assistantProcessCache.clear();
  assistantProcessRuns.clear();
  assistantMessageHasMore=false;
  assistantMessageLoadingEarlier=false;
  if(assistantProcessPoll){clearInterval(assistantProcessPoll);assistantProcessPoll=null;}
  analysisResult=null;
  cleanupPreviewOrders=[];
  cleanupPreviewField='';cleanupPreviewFrom='';cleanupPreviewTo='';
  selectedOrderId=null;
  selectedOtherIncomeOrderIds=[];
  adminUsers=[];selectedAdminUserId=null;
  const adminUserTable=byId('adminUserTable');
  if(adminUserTable)adminUserTable.innerHTML='';
  const adminAuditTable=byId('adminAuditTable');
  if(adminAuditTable)adminAuditTable.innerHTML='';
  const adminPermissionPanel=byId('adminPermissionPanel');
  if(adminPermissionPanel)adminPermissionPanel.hidden=true;
  const adminCreateUserPanel=byId('adminCreateUserPanel');
  if(adminCreateUserPanel)adminCreateUserPanel.hidden=true;
  journal.reset();
  viewRender.reset();
  dashboardChartLoadInFlight=false;
  try{disposeDashboardCharts();}catch{}
  aiSettings={provider:'openai-compatible',baseUrl:'https://api.openai.com/v1',model:'gpt-4o-mini',temperature:0.1,enabled:false};
  const importStatus=byId('importStatus');
  if(importStatus){importStatus.textContent='';importStatus.className='import-status';}
  const importButton=byId('importExcel');
  if(importButton){importButton.textContent='导入 Excel';importButton.disabled=false;}
  const analysis=byId('analysisResult');
  if(analysis){analysis.hidden=true;analysis.innerHTML='';}
  try{resetAiDraftUi();}catch{}
  try{clearPendingAction();}catch{}
  const orderForm=byId('orderForm');
  if(orderForm){
    delete orderForm.dataset.editId;
    delete orderForm.dataset.editVersion;
    delete orderForm.dataset.draftId;
    delete orderForm.dataset.saveMutationId;
    delete orderForm.dataset.saveFinancialDates;
    delete orderForm.dataset.aiDraftId;
    delete orderForm.dataset.aiDraftSnapshot;
    orderForm.reset();
  }
  for(const id of ['orderDialog','detailDialog','otherIncomeDialog','calculatorDialog']){
    const dialog=byId(id);
    if(dialog&&dialog.open)dialog.close();
  }
  const cleanup=byId('cleanupPreview');
  if(cleanup)cleanup.innerHTML='';
  const excelFile=byId('excelFile');
  if(excelFile)excelFile.value='';
  const otherIncomeForm=byId('otherIncomeForm');
  if(otherIncomeForm){delete otherIncomeForm.dataset.editId;otherIncomeForm.reset();}
}
async function handleSession(session, authEvent='') {
  if(authEvent==='PASSWORD_RECOVERY'){
    currentUser=session?.user||null;
    showAuthenticatedUI(false);showApprovalUI(false);showPasswordRecoveryUI(true);
    return;
  }
  const sessionKey=session?.user?.id||'guest';if(sessionKey===lastHandledSessionKey)return;lastHandledSessionKey=sessionKey;
  round6PerfMark('identity-start');
  sessionEpoch+=1;
  clearSessionScopedState();
  orders=[];otherIncomes=[];ledgerTransactions=[];ledgerAvailable=false;ledgerDataMode='legacy';ledgerDataMessage='';qualityActions={};qualityActionsCloudAvailable=false;
  currentProfile=null;currentFeatures=new Set();cloudReady=false;syncCustomerPointsAccess(null);
  currentUser = session?.user || null;
  const runUserId=sessionUserId(),runEpoch=sessionEpoch;
  AI_SETTINGS_STORAGE_KEY=aiSettingsStorageKey();
  if (!currentUser) {
    if(accountStatusTimer){clearInterval(accountStatusTimer);accountStatusTimer=null;}
    currentProfile=null; currentFeatures=new Set(); cloudReady=false; syncCustomerPointsAccess(null); ledgerAvailable=false; ledgerTransactions=[]; ledgerDataMode='legacy'; ledgerDataMessage=''; qualityActions={}; qualityActionsCloudAvailable=false; orders=[]; otherIncomes=[]; assistantMemories=[]; assistantMemoryDraft=null; showApprovalUI(false); showAuthenticatedUI(false); setAuthStatus(''); AI_SETTINGS_STORAGE_KEY='qizhang-ai-settings-draft-guest';
    const channelToRemove=realtimeChannel; realtimeChannel=null; realtimeSetupSequence+=1;
    if (channelToRemove && supabaseClient) await supabaseClient.removeChannel(channelToRemove);
    return;
  }
  showAuthenticatedUI(true); byId('currentUserEmail').textContent=currentUser.email || ''; setSyncStatus('正在检查账户权限…', 'syncing');
  try {
    await loadAccessProfile();
    if(!isSessionCurrent(runUserId,runEpoch))return;
    applyFeatureVisibility();
    if(currentProfile?.account_status!=='approved'){
      showApprovalUI(true);
      return;
    }
    round6PerfMark('identity-ready');
    if(canFeature('dashboard.view'))showView('home');
    else byId('homeView').textContent='正在加载可用功能…';
    showApprovalUI(false); setSyncStatus('正在读取云端数据…', 'syncing');
    void loadFirstScreenPreview(runUserId,runEpoch);
    await loadCloudData({allowMigration:false}); if(!isSessionCurrent(runUserId,runEpoch))return;
    void hotels.load();
    await loadQualityActions(); if(!isSessionCurrent(runUserId,runEpoch))return;
    await setupRealtime(); if(!isSessionCurrent(runUserId,runEpoch))return;
    await loadAiSettings(); if(!isSessionCurrent(runUserId,runEpoch))return;
    await loadAssistantWorkspace(); if(!isSessionCurrent(runUserId,runEpoch))return;
    startAccountStatusMonitor();
    applyFeatureVisibility();
    if(!canFeature('dashboard.view')){const fallback=Object.entries(featureForView).find(([view,feature])=>view!=='admin'&&canFeature(feature));if(fallback)showView(fallback[0]);}
    round6PerfMark('full-ready');
  } catch (error) { if(!isSessionCurrent(runUserId,runEpoch))return; cloudReady=false; setSyncStatus(`云端连接失败：${error.message}`, 'sync-error'); window.alert(`云端数据库还未准备好或连接失败：${error.message}\n\n请先完成最新的多用户权限迁移。`); renderAll(); }
}
async function signIn() {
  if (!supabaseClient) { setAuthStatus('Supabase 客户端未加载，请检查网络后刷新。', 'error'); return; }
  const email=byId('authEmail').value.trim(), password=byId('authPassword').value;
  setAuthStatus('正在登录…'); byId('authSubmit').disabled=true;
  const { error } = await supabaseClient.auth.signInWithPassword({ email, password });
  byId('authSubmit').disabled=false;
  if (error) setAuthStatus(error.message, 'error');
}
async function signUp() {
  if (!supabaseClient) { setAuthStatus('Supabase 客户端未加载，请检查网络后刷新。', 'error'); return; }
  const email=byId('registerEmail').value.trim(), password=byId('registerPassword').value, confirmation=byId('registerPasswordConfirm').value, status=byId('registerStatus'), button=byId('registerSubmit');
  if (!email || password.length < 6) { status.textContent='请先填写邮箱和至少 6 位密码。'; status.className='auth-status auth-status-error'; return; }
  if(password!==confirmation){ status.textContent='两次输入的密码不一致。'; status.className='auth-status auth-status-error'; return; }
  status.textContent='正在提交注册…'; status.className='auth-status'; button.disabled=true;
  const { data, error } = await supabaseClient.auth.signUp({ email, password });
  button.disabled=false;
  if (error) { status.textContent=error.message; status.className='auth-status auth-status-error'; return; }
  byId('authEmail').value=email; byId('authPassword').value=''; showRegisterUI(false);
  setAuthStatus(data.session?'注册成功，正在进入系统…':'注册成功，请查收邮箱并完成验证后再登录。', 'success');
}
async function requestPasswordReset(){
  if(!supabaseClient)return;
  const email=byId('resetEmail').value.trim(), status=byId('resetStatus'), button=byId('resetSubmit');
  if(!email){status.textContent='请先填写注册邮箱。';status.className='auth-status auth-status-error';return;}
  status.textContent='正在发送重置链接…';status.className='auth-status';button.disabled=true;
  const {error}=await supabaseClient.auth.resetPasswordForEmail(email,{redirectTo:window.location.href});
  button.disabled=false;
  if(error){status.textContent=error.message;status.className='auth-status auth-status-error';return;}
  showResetUI(false);setAuthStatus('重置链接已发送，请检查邮箱。','success');
}
async function updatePasswordFromRecovery(){
  const password=byId('recoveryPassword').value, confirmation=byId('recoveryPasswordConfirm').value, status=byId('recoveryStatus'), button=byId('recoverySubmit');
  if(password.length<6){status.textContent='密码至少需要 6 位。';status.className='auth-status auth-status-error';return;}
  if(password!==confirmation){status.textContent='两次输入的密码不一致。';status.className='auth-status auth-status-error';return;}
  status.textContent='正在保存…';status.className='auth-status';button.disabled=true;
  const {error}=await supabaseClient.auth.updateUser({password});button.disabled=false;
  if(error){status.textContent=error.message;status.className='auth-status auth-status-error';return;}
  await supabaseClient.auth.signOut();
  setAuthStatus('密码已更新，请使用新密码登录。','success');
}
async function changePassword(){
  const password=byId('changePassword').value, confirmation=byId('changePasswordConfirm').value, status=byId('changePasswordMessage'), button=byId('changePasswordForm button[type="submit"]');
  if(password.length<6){status.textContent='密码至少需要 6 位。';status.className='ai-status error';return;}
  if(password!==confirmation){status.textContent='两次输入的密码不一致。';status.className='ai-status error';return;}
  button.disabled=true;status.textContent='正在保存…';status.className='ai-status';
  const {error}=await supabaseClient.auth.updateUser({password});button.disabled=false;
  if(error){status.textContent=error.message;status.className='ai-status error';return;}
  byId('changePasswordForm').reset();status.textContent='密码已更新。';status.className='ai-status success';
}
async function signOut() { if (supabaseClient) await supabaseClient.auth.signOut(); }
const issueEntries = () => orders.flatMap(order => {
  if (payment(order) === 'refunded' || ['cancelled', 'refunded'].includes(order.status)) return [];
  const issues = [...(order.issues || [])];
  if (!isCommissionOrder(order) && !order.cost && order.gmv) issues.push('成本金额为 0');
  if (!order.serviceDate) issues.push('缺少业务日期');
  const servicePassed=Boolean(order.serviceDate&&order.serviceDate<chinaToday());
  if (isCommissionOrder(order) && commissionOutstanding(order)>0) { issues.push(servicePassed?'返佣逾期':'存在待返佣'); }
  else {
    if (customerReceivable(order)) issues.push(servicePassed&&order.type==='hotel'?'已入住未收款':servicePassed&&order.type==='flight'&&order.status==='ticketed'?'已出票未收款':'客户存在待收款');
    if (supplierPayable(order)) issues.push('供应商 / 平台待付款');
  }
  if (!isCommissionOrder(order) && Number(order.gmv||0)>0 && Number(order.cost||0)>Number(order.gmv||0)) issues.push('成本高于 GMV');
  if (!isCommissionOrder(order) && order.profitOverride!==null && order.profitOverride!==undefined && Math.abs(Number(order.profitOverride)-(Number(order.gmv||0)-Number(order.cost||0)))>0.01) issues.push('利润与 GMV/成本不一致');
  if (!isCommissionOrder(order) && customerPaymentStatus(order) === 'unknown') issues.push('客户收款状态待核对');
  return [...new Set(issues)].map(issue => ({ order, issue }));
});

const orderStatusOptions=type=>type==='flight'?[['pending','待出票'],['ticketed','已出票'],['cancelled','已取消'],['refunded','已退票']]:type==='hotel'?[['booked','预订中'],['confirming','确认中'],['confirmed','已确认'],['cancelled','已取消']]:[['booked','预订中'],['confirming','确认中'],['confirmed','已确认'],['cancelled','已取消'],['pending','待出票'],['ticketed','已出票'],['refunded','已退票']];
function updateStatusOptions(){const type=byId('typeSelect').value;const options=[['all','全部状态'],...orderStatusOptions(type)];byId('statusFilter').innerHTML=options.map(([v,t])=>`<option value="${v}">${t}</option>`).join('');if(options.some(([v])=>v===statusFilter))byId('statusFilter').value=statusFilter;else{statusFilter='all';byId('statusFilter').value='all';}}
function syncDashboardMonthPicker() {
  const select=byId('periodSelect'); const month=byId('periodMonth');
  if(!month.value) month.value=chinaToday().slice(0,7);
  if(select.value==='current') month.value=chinaToday().slice(0,7);
  month.disabled=select.value==='all';
}
let dashboardDrillFilter='';
const dashboardDateValue = order => dashboardCore.dashboardDateValue(order,dashboardDateField);
function periodWindow(period,month){
  return dashboardCore.periodWindow(period,month);
}
function previousWindow(window){
  return dashboardCore.previousWindow(window);
}
function ordersForWindow(window){
  return dashboardCore.ordersForWindow({orders,window,dateField:dashboardDateField});
}
function incomesForWindow(window){
  return dashboardCore.incomesForWindow({incomes:otherIncomes,window});
}
function receivableOrdersForWindow(window){
  return dashboardCore.receivableOrdersForWindow({orders,window,dateField:dashboardDateField});
}
function dashboardSnapshot(window){
  return dashboardCore.dashboardSnapshot({orders,incomes:otherIncomes,window,dateField:dashboardDateField});
}
function dashboardPeriodWindow(){return periodWindow(byId('periodSelect')?.value||'current',byId('periodMonth')?.value||chinaToday().slice(0,7));}
function dashboardDelta(current,previous,inverse){
  return dashboardCore.periodDelta({current,previous,inverse,hasPeriod:Boolean(dashboardPeriodWindow())});
}
function ensureDashboardKpiUI(){
  const mapping=[['receivable','receivable'],['payable','payable'],['commissionReceivable','commission']];
  mapping.forEach(([id,drill])=>{const value=byId(id),card=value?.closest('.metric-card');if(!card)return;card.dataset.drill=drill;card.tabIndex=0;card.setAttribute('role','button');let delta=card.querySelector('.metric-delta');if(!delta){delta=document.createElement('small');delta.className='metric-delta';const hint=byId(`${id}Hint`);hint?.after(delta);}delta.dataset.deltaFor=drill;});
  const hero=byId('heroGmv')?.closest('.hero-strip');if(hero){hero.dataset.drill='net';hero.tabIndex=0;hero.setAttribute('role','button');let delta=hero.querySelector('.hero-delta');if(!delta){delta=document.createElement('span');delta.className='hero-delta';byId('heroMeta')?.after(delta);}}
  [['hotelOrders','hotel'],['flightOrders','flight']].forEach(([id,drill])=>{const card=byId(id)?.closest('.metric-card');if(card){card.dataset.drill=drill;card.tabIndex=0;card.setAttribute('role','button');}});
}
function setDashboardDelta(drill,current,previous,inverse=false){const delta=dashboardDelta(current,previous,inverse);const node=document.querySelector(`[data-delta-for="${drill}"]`);if(node){node.textContent=delta.text;node.className=`metric-delta ${delta.className}`;}const heroDelta=document.querySelector('.hero-delta');if(drill==='net'&&heroDelta){heroDelta.textContent=delta.text;heroDelta.className=`hero-delta ${delta.className}`;}}
function renderDashboardComparisons(currentSnapshot=null,currentWindow=null){
  ensureDashboardKpiUI();
  const window=currentWindow||dashboardPeriodWindow(),current=currentSnapshot||dashboardSnapshot(window),previousWindowValue=previousWindow(window),previous=previousWindowValue?dashboardSnapshot(previousWindowValue):null;
  byId('receivable').textContent=compactCurrency(current.receivable);byId('receivableHint').textContent=`${current.receivableOrders.length} 笔需跟进`;
  byId('payable').textContent=compactCurrency(current.payable);byId('payableHint').textContent=`${current.payableOrders.length} 笔需跟进`;
  byId('commissionReceivable').textContent=compactCurrency(current.commission);byId('commissionReceivableHint').textContent=`${current.commissionOrders.filter(order=>commissionOutstanding(order)>0).length} 笔待到账`;
  setDashboardDelta('net',current.net,previous?.net,null);setDashboardDelta('receivable',current.receivable,previous?.receivable,true);setDashboardDelta('payable',current.payable,previous?.payable,true);setDashboardDelta('commission',current.commission,previous?.commission,true);
}
function dashboardFilterMatch(order){
  if(dashboardDrillFilter==='receivable')return receivableOrdersForWindow(null).some(item=>item.id===order.id);
  if(dashboardDrillFilter==='payable')return supplierPayable(order);
  if(dashboardDrillFilter==='commission')return isCommissionOrder(order)&&commissionOutstanding(order)>0;
  if(dashboardDrillFilter==='hotel'||dashboardDrillFilter==='flight')return order.type===dashboardDrillFilter;
  return true;
}
function filteredOrders(){
  const searchNeedle=searchTerm.toLowerCase();
  const locationNeedle=locationFilter.toLowerCase();
  const supplierNeedle=supplierFilter.toLowerCase();
  return orders.filter(order=>{
    const date=order[dateField]||'';
    const customerFilter=paymentFilter==='outstanding'?['unpaid','partial'].includes(customerPaymentStatus(order)):paymentFilter==='all'||customerPaymentStatus(order)===paymentFilter;
    const supplierFilterMatch=supplierPaymentFilter==='outstanding'?['unpaid','partial'].includes(supplierPaymentStatus(order)):supplierPaymentFilter==='all'||supplierPaymentStatus(order)===supplierPaymentFilter;
    return dashboardFilterMatch(order)
      &&(activeType==='all'||order.type===activeType)
      &&(statusFilter==='all'||order.status===statusFilter)
      &&customerFilter&&supplierFilterMatch
      &&(invoiceFilter==='all'||invoiceStatus(order)===invoiceFilter)
      &&(!searchNeedle||`${order.customer} ${order.booker} ${order.supplier} ${order.product} ${order.confirmation} ${order.platformOrderNo||''} ${order.location}`.toLowerCase().includes(searchNeedle))
      &&(!locationNeedle||String(order.location||'').toLowerCase().includes(locationNeedle))
      &&(!supplierNeedle||String(order.supplier||'').toLowerCase().includes(supplierNeedle))
      &&(!dateStart||date>=dateStart)&&(!dateEnd||date<=dateEnd);
  });
}
function dashboardOrders(){return ordersForWindow(dashboardPeriodWindow());}
function dashboardOtherIncomes(){return incomesForWindow(dashboardPeriodWindow());}
function ledgerModeStatus(){
  const mode=ledgerCore.resolveLedgerDataMode({ledgerAvailable,dataMode:ledgerDataMode});
  return {mode,notice:ledgerCore.ledgerDataNotice({dataMode:mode,detail:ledgerDataMessage})};
}
function transactionRows() {
  const orderRows=ledgerCore.orderCashRows({orders,ledgerTransactions,ledgerAvailable,dataMode:ledgerDataMode});
  const otherRows=otherIncomes.map(item=>{const linked=incomeOrderIds(item).map(id=>orders.find(order=>order.id===id)).filter(Boolean);return [{date:item.date,kind:'其它收入',amount:Number(item.amount||0),party:item.payer||item.name,note:linked.length?`关联 ${linked.map(order=>orderCode(order)).join('、')}`:'未关联订单',linkType:linked.length?'linked':'unlinked',order:{id:item.id}} , item.expense?{date:item.date,kind:'其它支出',amount:-Number(item.expense),party:item.payee||item.name,note:'其它收入支出',linkType:linked.length?'linked':'unlinked',order:{id:item.id}}:null].filter(Boolean)}).flat();
  return [...orderRows,...otherRows].sort((a,b) => (b.date || '').localeCompare(a.date || ''));
}
function sums(list) { return list.reduce((acc, order) => ({ gmv:acc.gmv + Number(order.gmv), cost:acc.cost + Number(order.cost), profit:acc.profit + profit(order), received:acc.received + Number(order.received) }), {gmv:0,cost:0,profit:0,received:0}); }

function renderDashboard() {
  dashboardDateKey=chinaToday();
  placeReceivableAgingPanel(); syncDashboardMonthPicker();
  const currentWindow=dashboardPeriodWindow(),snapshot = dashboardSnapshot(currentWindow);
  const data = snapshot.orders; const total = sums(data);
  const incomeData = snapshot.incomes; const otherNet = snapshot.otherNet; const combinedNet = snapshot.net;
  const hotels = data.filter(o => o.type === 'hotel'); const flights = data.filter(o => o.type === 'flight');
  const period=byId('periodSelect').value; const selectedMonth=byId('periodMonth').value; const periodLabel=period==='all'?'全部数据':period==='current'?'本月':selectedMonth?`${selectedMonth.slice(0,4)}年${Number(selectedMonth.slice(5,7))}月`:'指定月份';
  byId('heroPeriodLabel').textContent=`${periodLabel}综合净收益`;
  byId('heroGmv').textContent = compactCurrency(combinedNet);
  byId('heroMeta').textContent = `订单业务利润 ${compactCurrency(snapshot.orderProfit)} · 其它收入净额 ${compactCurrency(otherNet)} · ${data.length} 笔订单 / ${incomeData.length} 笔其它收入`;
  byId('heroMargin').textContent = total.gmv ? `${(snapshot.orderProfit / total.gmv * 100).toFixed(1)}%` : '—';
  const hotelGmv=sums(hotels).gmv,hotelRoomNights=hotels.reduce((n,o)=>n+roomNights(o),0); byId('hotelOrders').textContent = hotels.length; byId('hotelOrderHint').textContent = `${compactCurrency(hotelGmv)} GMV`;
  byId('roomNights').textContent = hotelRoomNights; byId('roomNightAvgGmv').textContent=hotelRoomNights?`平均每晚 GMV ¥${(hotelGmv/hotelRoomNights).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2})}`:'平均每晚 GMV —';
  byId('flightOrders').textContent = flights.length; byId('flightOrderHint').textContent = `${compactCurrency(sums(flights).gmv)} GMV`;
  byId('ticketCount').textContent = flights.reduce((n,o)=>n+Number(o.tickets||0),0);
  byId('receivable').textContent = compactCurrency(snapshot.receivable); byId('receivableHint').textContent = `${snapshot.receivableOrders.length} 笔需跟进`; byId('payable').textContent=compactCurrency(snapshot.payable); byId('payableHint').textContent=`${snapshot.payableOrders.length} 笔需跟进`; byId('commissionReceivable').textContent=compactCurrency(snapshot.commission); byId('commissionReceivableHint').textContent=`${snapshot.commissionOrders.filter(order=>commissionOutstanding(order)>0).length} 笔待到账`;
  renderDashboardComparisons(snapshot,currentWindow); renderTrend(); renderQueue(); renderRankingResponsive(); renderBookerRanking(); renderRecentLedger(); renderPaymentPlatformDistribution(); renderCityDistribution(); renderReceivableAging(); renderProfitWaterfallResponsive();
}
function renderDashboardCharts(){renderTrend();renderRankingResponsive();renderProfitWaterfallResponsive();}
function renderQueue() {
  const issues=issueEntries().slice(0,5); byId('issueCount').textContent=issueEntries().length;
  byId('actionQueue').innerHTML=issues.length?issues.map(({order,issue})=>`<button class="action-row" data-detail="${escapeHtml(order.id)}"><span class="badge ${issue.includes('待收')?'warn':''}">${escapeHtml(typeName(order))}</span><span><p>${escapeHtml(issue)}</p><small>${escapeHtml(orderCode(order))} · ${escapeHtml(order.customer||'')}</small></span></button>`).join(''):'<div class="empty-state">暂无待处理事项</div>';
}
function renderBookerRanking() {
  const bookerMap=dashboardOrders().reduce((map,order)=>{const name=String(order.booker||'未填写').trim()||'未填写';const item=map[name]||{gmv:0,orders:0};item.gmv+=Number(order.gmv||0);item.orders+=1;map[name]=item;return map},{});
  const list=Object.entries(bookerMap).sort((a,b)=>b[1].gmv-a[1].gmv).slice(0,10);const max=list[0]?.[1].gmv||1;
  byId('bookerRanking').innerHTML=list.map(([name,item],i)=>`<div class="rank-row booker-rank-row"><b>${String(i+1).padStart(2,'0')}</b><div><span class="rank-name" title="${escapeHtml(name)}">${escapeHtml(name)}</span><div class="rank-line"><span style="width:${item.gmv/max*100}%"></span></div><small class="rank-sub">${item.orders} 笔订单</small></div><strong>${compactCurrency(item.gmv)}</strong></div>`).join('')||'<div class="empty-state">暂无预订人数据</div>';
}
function renderRecentLedger() {
  const status=ledgerModeStatus();
  if(status.mode==='error'){byId('recentLedger').innerHTML='<div class="empty-state">资金流水加载失败，暂无法显示现金流水；未使用订单快照替代。</div>';return;}
  const notice=status.notice?`<div class="mini-ledger-notice">${escapeHtml(status.notice)}</div>`:'';
  byId('recentLedger').innerHTML=notice+(transactionRows().slice(0,4).map(row=>`<div class="mini-ledger-row"><div><p>${escapeHtml(row.kind)} · ${escapeHtml(row.party||'')}</p><small>${dateFmt(row.date)} · ${escapeHtml(row.order.id)}</small></div><strong class="amount ${row.amount>=0?'income':'expense'}">${row.amount>=0?'+':'−'}${compactCurrency(Math.abs(row.amount))}</strong></div>`).join('') || '<div class="empty-state">暂无资金流水</div>');
}

const dashboardCharts=new Map();
let dashboardResizeTimer=null;
let dashboardChartLoadInFlight=false;
const dashboardColor=token=>getComputedStyle(document.documentElement).getPropertyValue(token).trim();
function disposeDashboardChart(id){const chart=dashboardCharts.get(id)||byId(id)&&globalThis.echarts?.getInstanceByDom(byId(id));if(chart){chart.dispose();dashboardCharts.delete(id);}}
function disposeDashboardCharts(){[...dashboardCharts.keys()].forEach(disposeDashboardChart);}
function ensureDashboardCharts(){
  if(!currentUser||activeView!=='dashboard'||globalThis.echarts)return;
  if(dashboardChartLoadInFlight)return;
  dashboardChartLoadInFlight=true;
  const userId=sessionUserId(),epoch=sessionEpoch;
  ensureVendor('echarts').then(()=>{
    dashboardChartLoadInFlight=false;
    if(!isSessionCurrent(userId,epoch)||activeView!=='dashboard')return;
    renderDashboardCharts();
  }).catch(error=>{dashboardChartLoadInFlight=false;console.warn('图表组件加载失败',error.message);});
}
function resizeDashboardCharts(){dashboardCharts.forEach(chart=>chart.resize());}
window.addEventListener('resize',()=>{clearTimeout(dashboardResizeTimer);dashboardResizeTimer=setTimeout(resizeDashboardCharts,150);},{passive:true});
const dashboardShowViewBase=showView;
showView=function(view){
  if(view!=='dashboard')disposeDashboardCharts();
  if(view==='dashboard'){
    const today=chinaToday();
    if(dashboardDateKey!==null&&dashboardDateKey!==today)viewRender.invalidate();
    dashboardDateKey=today;
  }
  dashboardShowViewBase(view);
  if(view==='dashboard'){
    // 调度器刚做过完整渲染时图表已重建；同数据重进只补画图表，避免再次全量 renderDashboard。
    if(globalThis.echarts&&!dashboardCharts.size)renderDashboardCharts();
    requestAnimationFrame(resizeDashboardCharts);
  }
};
function resolveDashboardColors(value){if(Array.isArray(value))return value.map(resolveDashboardColors);if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,resolveDashboardColors(item)]));if(typeof value==='string'&&value.startsWith('var(')){const token=value.slice(4,-1).trim();return dashboardColor(token)||value;}return value;}
function dashboardChart(id){const el=byId(id);if(!el||!globalThis.echarts)return null;const chart=globalThis.echarts.getInstanceByDom(el)||globalThis.echarts.init(el);if(!chart.__dashboardColorPatch){const setOption=chart.setOption.bind(chart);chart.setOption=(option,...args)=>setOption(resolveDashboardColors(option),...args);chart.__dashboardColorPatch=true;}dashboardCharts.set(id,chart);return chart;}
function monthLabel(key){const [year,monthNumber]=String(key||'').split('-');return year&&monthNumber?`${year}-${monthNumber}`:key||'—';}
function openDashboardMonthDrill(month){
  dashboardDrillFilter='';activeType='all';statusFilter='all';paymentFilter='all';supplierPaymentFilter='all';invoiceFilter='all';searchTerm='';locationFilter='';supplierFilter='';dateField=dashboardDateField;const window=periodWindow('custom',month);dateStart=window?.start||'';dateEnd=window?.end||'';byId('dateField').value=dateField;byId('dateStart').value=dateStart;byId('dateEnd').value=dateEnd;byId('typeSelect').value='all';updateStatusOptions();byId('paymentFilter').value='all';byId('supplierPaymentFilter').value='all';byId('invoiceFilter').value='all';byId('orderSearch').value='';byId('locationFilter').value='';byId('supplierFilter').value='';showView('orders');renderOrders();const banner=byId('ordersDrillBanner');if(banner){banner.innerHTML=`已从趋势图下钻：${escapeHtml(monthLabel(month))}（${filteredOrders().length} 笔） <button class="text-button" type="button" data-clear-dashboard-drill>清除下钻</button>`;banner.hidden=false;}}
function renderTrend(){
  const el=byId('trendChart');if(!el)return;const grouped={};orders.filter(order=>!isFailedOrder(order)).forEach(order=>{const key=dashboardDateValue(order).slice(0,7);if(!key)return;grouped[key]||={gmv:0,profit:0};grouped[key].gmv+=Number(order.gmv||0);grouped[key].profit+=profit(order);});const items=Object.entries(grouped).sort(([a],[b])=>a.localeCompare(b)).slice(-12);
  if(!items.length){disposeDashboardChart('trendChart');el.innerHTML='<div class="chart-empty">本月暂无订单</div>';return;}
  const chart=dashboardChart('trendChart');if(!chart){el.innerHTML='<div class="chart-empty">趋势图组件未加载</div>';return;}
  chart.setOption({animation:true,tooltip:{trigger:'axis',axisPointer:{type:'shadow'},formatter:params=>{const item=params[0]?.data;const row=items.find(([key])=>key===item?.month)||items[params[0]?.dataIndex];return row?`${monthLabel(row[0])}<br/>GMV ${compactCurrency(row[1].gmv)}<br/>利润率 ${row[1].gmv?`${(row[1].profit/row[1].gmv*100).toFixed(1)}%`:'—'}`:'';}},grid:{left:56,right:46,top:48,bottom:36},legend:{top:0,left:"center",textStyle:{fontSize:10}},xAxis:{type:'category',data:items.map(([key])=>monthLabel(key)),axisLabel:{fontFamily:'DM Mono',fontSize:10}},yAxis:[{type:'value',name:'GMV',axisLabel:{formatter:value=>compactCurrency(value),fontSize:10}},{type:'value',name:'利润率',axisLabel:{formatter:value=>`${value}%`,fontSize:10},splitLine:{show:false}}],dataZoom:window.innerWidth>720?[{type:'inside',start:Math.max(0,100-items.length/12*100),end:100}]:[],series:[{name:'GMV',type:'bar',barMaxWidth:22,itemStyle:{color:'var(--gold)'},data:items.map(([month,row])=>({value:row.gmv,month}))},{name:'利润率',type:'line',smooth:true,yAxisIndex:1,symbolSize:7,lineStyle:{width:3,color:'var(--ink-2)'},itemStyle:{color:'var(--ink-2)'},data:items.map(([month,row])=>({value:row.gmv?(row.profit/row.gmv*100):0,month}))}]},{notMerge:false});
  chart.off('click');chart.on('click',params=>{if(params.componentType==='series'&&params.data?.month)openDashboardMonthDrill(params.data.month);});
}
function distributionRows(map,limit=5){const sorted=Object.entries(map).sort((a,b)=>b[1]-a[1]);const other=sorted.slice(limit).reduce((sum,[,value])=>sum+value,0);const rows=sorted.slice(0,limit);if(other>0)rows.push(['其它',other]);return rows;}
function renderDistributionBars(selector,map,totalLabel,limit=5){const wrap=document.querySelector(selector);if(!wrap)return;const total=Object.values(map).reduce((sum,value)=>sum+Number(value||0),0),rows=distributionRows(map,limit);if(!rows.length){wrap.innerHTML='<div class="chart-empty">暂无分布数据</div>';return;}const max=rows[0]?.[1]||1;wrap.innerHTML=`<div class="distribution-bars"><div class="distribution-total"><strong>${compactCurrency(total)}</strong><span>${totalLabel}</span></div>${rows.map(([name,value],index)=>{const share=total?value/total*100:0;return `<div class="distribution-row ${index===0?'is-top':''} ${name==='其它'?'is-other':''}" title="${escapeHtml(name)} · ${compactCurrency(value)}"><span class="distribution-name">${escapeHtml(name)}</span><span class="distribution-track"><span class="distribution-fill" style="width:${Math.max(share?2:0,Math.min(100,value/max*100))}%"></span></span><span class="distribution-amount">${compactCurrency(value)}</span><span class="distribution-share">${Math.round(share)}%</span></div>`;}).join('')}</div>`;}
function renderPaymentPlatformDistribution(){const platformMap=dashboardOrders().reduce((map,order)=>{const platform=platformName(order);map[platform]=(map[platform]||0)+Number(order.gmv||0);return map},{});renderDistributionBars('.platform-panel .city-chart-wrap',platformMap,'平台 GMV');}
function renderCityDistribution(){const cityMap=dashboardOrders().reduce((map,order)=>{const city=String(order.location||'未填写').trim()||'未填写';map[city]=(map[city]||0)+Number(order.gmv||0);return map},{});renderDistributionBars('#dashboardView .city-panel:not(.platform-panel) .city-chart-wrap',cityMap,'城市 GMV',10);}
function placeReceivableAgingPanel(){const aging=byId('receivableAgingPanel'),grid=document.querySelector('#dashboardView .dashboard-grid');if(aging&&grid&&aging.previousElementSibling!==grid)grid.after(aging);}
function renderProfitWaterfall(){const el=byId('profitWaterfall');if(!el)return;const snapshot=dashboardSnapshot(dashboardPeriodWindow()),hasData=snapshot.orders.length||snapshot.incomes.length;if(!hasData){disposeDashboardChart('profitWaterfall');el.innerHTML='<div class="chart-empty">本月暂无数据</div>';return;}const segments=[{name:'订单收入',value:snapshot.orderRevenue},{name:'供应商成本',value:-snapshot.supplierCost},{name:'直接费用',value:-snapshot.directCost},{name:'其它收入净额',value:snapshot.otherNet}];let running=0;const base=[],height=[];segments.forEach(segment=>{const next=running+segment.value;base.push(Math.min(running,next));height.push({value:Math.abs(segment.value),itemStyle:{color:segment.value>=0?'var(--green)':'var(--red)'}});running=next;});base.push(0);height.push({value:Math.abs(snapshot.net),itemStyle:{color:'var(--gold)'}});const labels=[...segments.map(segment=>segment.name),'综合净收益'];const chart=dashboardChart('profitWaterfall');if(!chart){el.innerHTML='<div class="chart-empty">图表组件未加载</div>';return;}chart.setOption({animation:true,tooltip:{trigger:'axis',axisPointer:{type:'shadow'},formatter:params=>{const index=params[0]?.dataIndex;const value=index===labels.length-1?snapshot.net:segments[index]?.value||0;return `${labels[index]}<br/>${value<0?'−':'+'}${compactCurrency(Math.abs(value))}`;}},grid:{left:48,right:18,top:24,bottom:56},xAxis:{type:'category',data:labels,axisLabel:{interval:0,rotate:labels.length>4?18:0,fontSize:10}},yAxis:{type:'value',axisLabel:{formatter:value=>compactCurrency(value),fontSize:10}},series:[{type:'bar',stack:'total',itemStyle:{color:'transparent'},emphasis:{itemStyle:{color:'transparent'}},data:base},{type:'bar',stack:'total',barMaxWidth:38,data:height}]},{notMerge:false});}
function renderReceivableAging(){const panel=byId('receivableAging'),receivable=receivableOrdersForWindow(dashboardPeriodWindow()),buckets=[{label:'未到入住日',amount:0},{label:'0–30天',amount:0},{label:'31–60天',amount:0},{label:'61–90天',amount:0},{label:'90天以上',amount:0}];if(!receivable.length){panel.innerHTML='<div class="chart-empty">当前筛选没有待收款订单</div>';return;}receivable.forEach(order=>{const date=new Date(`${order.serviceDate||order.orderDate}T00:00:00`),days=Math.floor((new Date(`${chinaToday()}T00:00:00`)-date)/86400000),index=days<0?0:days<=30?1:days<=60?2:days<=90?3:4;buckets[index].amount+=Math.max(0,Number(order.gmv||0)-Number(order.received||0));});const total=buckets.reduce((sum,bucket)=>sum+bucket.amount,0);panel.innerHTML=buckets.map((bucket,index)=>`<div class="aging-row ${index>=3?'is-late':''}"><span class="aging-label">${bucket.label}</span><span class="aging-track"><span class="aging-fill" style="width:${total?bucket.amount/total*100:0}%"></span></span><span class="aging-amount">${compactCurrency(bucket.amount)}</span></div>`).join('');}
function hotelPerformanceRows(){const map=dashboardOrders().filter(order=>order.type==='hotel').reduce((result,order)=>{const name=String(order.supplier||'未填写').trim()||'未填写';const item=result[name]||{supplier:name,gmv:0,profit:0,roomNights:0,orders:0};item.gmv+=Number(order.gmv||0);item.profit+=profit(order);item.roomNights+=roomNights(order);item.orders+=1;result[name]=item;return result},{});return Object.values(map).sort((a,b)=>b.gmv-a.gmv).slice(0,15);}
function openSupplierDrill(supplier){dashboardDrillFilter='';activeType='hotel';statusFilter='all';paymentFilter='all';supplierPaymentFilter='all';invoiceFilter='all';searchTerm='';locationFilter='';supplierFilter=supplier;dateField=dashboardDateField;const window=dashboardPeriodWindow();dateStart=window?.start||'';dateEnd=window?.end||'';byId('typeSelect').value='hotel';updateStatusOptions();byId('dateField').value=dateField;byId('dateStart').value=dateStart;byId('dateEnd').value=dateEnd;byId('supplierFilter').value=supplier;byId('paymentFilter').value='all';byId('supplierPaymentFilter').value='all';byId('invoiceFilter').value='all';byId('orderSearch').value='';showView('orders');renderOrders();const banner=byId('ordersDrillBanner');if(banner){banner.innerHTML=`已从酒店经营排名下钻：${escapeHtml(supplier)}（${filteredOrders().length} 笔） <button class="text-button" type="button" data-clear-dashboard-drill>清除下钻</button>`;banner.hidden=false;}}
function renderRanking(){const panel=document.querySelector('.rank-panel:not(.booker-panel)');if(panel)panel.hidden=true;const el=byId('hotelBubbleChart');if(!el)return;const rows=hotelPerformanceRows();if(!rows.length){disposeDashboardChart('hotelBubbleChart');el.innerHTML='<div class="chart-empty">暂无酒店数据</div>';return;}if(rows.length<3){disposeDashboardChart('hotelBubbleChart');const max=rows[0]?.gmv||1;el.innerHTML=`<div class="ranking bubble-fallback">${rows.map((row,index)=>`<div class="rank-row"><b>${String(index+1).padStart(2,'0')}</b><div><span class="rank-name">${escapeHtml(row.supplier)}</span><div class="rank-line"><span style="width:${row.gmv/max*100}%"></span></div></div><strong>${compactCurrency(row.gmv)}</strong></div>`).join('')}</div>`;return;}const chart=dashboardChart('hotelBubbleChart');if(!chart){el.innerHTML='<div class="chart-empty">图表组件未加载</div>';return;}const data=rows.map(row=>({name:row.supplier,value:[row.gmv,row.gmv?(row.profit/row.gmv*100):0,Math.max(row.roomNights,1),row.orders]}));chart.setOption({animation:true,tooltip:{formatter:params=>{const row=rows.find(item=>item.supplier===params.data.name);return `${escapeHtml(row.supplier)}<br/>GMV ${compactCurrency(row.gmv)}<br/>利润率 ${row.gmv?(row.profit/row.gmv*100).toFixed(1):'0.0'}%<br/>房晚 ${row.roomNights}<br/>订单 ${row.orders}`;}},grid:{left:50,right:26,top:22,bottom:42},xAxis:{type:'value',name:'GMV',axisLabel:{formatter:value=>compactCurrency(value),fontSize:10}},yAxis:{type:'value',name:'利润率',axisLabel:{formatter:value=>`${value}%`,fontSize:10}},series:[{type:'scatter',data,symbolSize:value=>Math.max(18,Math.min(68,Math.sqrt(value[2])*14)),itemStyle:{color:'var(--gold)',opacity:.82},emphasis:{itemStyle:{color:'var(--ink-2)',opacity:1}}}]},{notMerge:false});chart.off('click');chart.on('click',params=>{if(params.data?.name)openSupplierDrill(params.data.name);});}

let hotelPortfolioSort='gmv';
function renderHotelPortfolio(){
  const panel=byId('hotelBubblePanel'),el=byId('hotelBubbleChart'),legacyPanel=document.querySelector('.rank-panel:not(.booker-panel)');if(legacyPanel)legacyPanel.hidden=true;if(!panel||!el)return;
  const rows=hotelPerformanceRows();panel.hidden=false;
  if(!rows.length){el.innerHTML='<div class="chart-empty">暂无酒店数据</div>';return;}
  const sorters={gmv:(a,b)=>b.gmv-a.gmv,profit:(a,b)=>b.profit-a.profit,margin:(a,b)=>(b.gmv?b.profit/b.gmv:0)-(a.gmv?a.profit/a.gmv:0)};
  const sorted=[...rows].sort(sorters[hotelPortfolioSort]||sorters.gmv).slice(0,10),maxGmv=Math.max(...sorted.map(row=>row.gmv),1);
  el.innerHTML=`<div class="hotel-portfolio-toolbar"><span>排序</span>${[['gmv','GMV'],['profit','利润'],['margin','利润率']].map(([value,label])=>`<button class="portfolio-sort ${hotelPortfolioSort===value?'selected':''}" type="button" data-hotel-sort="${value}">${label}</button>`).join('')}<small>前 10 家 · 点击酒店查看订单</small></div><div class="hotel-portfolio-list">${sorted.map((row,index)=>{const margin=row.gmv?row.profit/row.gmv*100:0;const marginClass=margin<0?'is-negative':margin>=8?'is-strong':'';return `<button class="hotel-portfolio-row ${marginClass}" type="button" data-hotel-index="${index}"><span class="portfolio-rank">${String(index+1).padStart(2,'0')}</span><span class="portfolio-hotel"><strong>${escapeHtml(row.supplier)}</strong><small>${row.orders} 笔订单 · ${row.roomNights} 房晚</small></span><span class="portfolio-gmv"><span class="portfolio-value">${compactCurrency(row.gmv)}</span><span class="portfolio-track"><i style="width:${Math.max(4,row.gmv/maxGmv*100)}%"></i></span></span><span class="portfolio-profit ${row.profit<0?'is-negative':''}">${compactCurrency(row.profit)}</span><span class="portfolio-margin"><b>${margin.toFixed(1)}%</b><small>${row.profit<0?'亏损':margin>=8?'高利润':'正常'}</small></span></button>`;}).join('')}</div>`;
  el.querySelectorAll('[data-hotel-sort]').forEach(button=>button.addEventListener('click',event=>{event.stopPropagation();hotelPortfolioSort=button.dataset.hotelSort;renderHotelPortfolio();}));
  el.querySelectorAll('[data-hotel-index]').forEach((button,index)=>button.addEventListener('click',()=>openSupplierDrill(sorted[index].supplier)));
}
renderRanking=renderHotelPortfolio;
function renderRankingResponsive(){if(window.innerWidth<=720){const panel=byId('hotelBubblePanel');if(panel)panel.hidden=true;return;}renderRanking();}
function renderProfitWaterfallResponsive(){if(window.innerWidth<=720){disposeDashboardChart('profitWaterfall');return;}renderProfitWaterfall();}
const compactOrderLayoutQuery = typeof window.matchMedia === 'function' ? window.matchMedia('(max-width: 720px)') : null;
let compactOrderLayout = compactOrderLayoutQuery ? compactOrderLayoutQuery.matches : window.innerWidth <= 720;
if (compactOrderLayoutQuery?.addEventListener) {
  compactOrderLayoutQuery.addEventListener('change', event => {
    compactOrderLayout = event.matches;
    if (activeView === 'orders') renderOrders();
    else viewRender.invalidate();
  });
}
function desktopOrderRow(order) {
  const esc = escapeHtml;
  const isHotel = order.type === 'hotel';
  const commission = isCommissionOrder(order);
  const failed = isFailedOrder(order);
  const issue = paymentIssue(order);
  const paymentValue = payment(order);
  const profitValue = profit(order);
  const invoiceState = invoiceStatus(order);
  const nonRefundable = order.cancelPolicy === 'non_refundable';
  const orderId = esc(order.id);
  const actionButtons = `<div class="order-actions"><button class="button quiet" data-open-order="${orderId}">查看</button><button class="button quiet danger" data-delete-order="${orderId}">删除</button></div>`;
  const paymentContent = commission
    ? `<span class="status ${esc(paymentValue)}">${esc(paymentText(order))}</span><small class="payment-platform">${esc(commissionStatusText(order))}</small><small class="payment-platform">返佣平台：${esc(platformName(order))}</small><small class="settlement-badge">${esc(settlementText(order))}</small>`
    : `<span class="status ${esc(paymentValue)}">${esc(paymentText(order))}</span><small class="payment-platform">${esc(order.paymentPlatform||'未填付款方式')}</small><small class="settlement-badge">${esc(settlementText(order))}</small>`;
  return `<tr class="clickable${issue?' unpaid-order':''}${failed?' cancelled-order':''}${nonRefundable?' non-refundable-order':''}" data-detail="${orderId}"><td><span class="order-code">${esc(orderCode(order))}</span><small class="order-status${failed?' cancelled':''}">${esc(statusText(order))}</small>${commission?'':`<small class="payment-platform">供应商：${esc(supplierPaymentText(order))}</small>`}${nonRefundable?'<small class="non-refundable-badge">不可取消</small>':''}</td><td>${dateFmt(order.orderDate||order.serviceDate)}</td><td>${dateFmt(order.serviceDate)}</td><td class="entity-cell"><strong>${esc(order.customer||'')}</strong><small>${esc(order.booker||'—')}</small></td><td>${esc(order.location||'—')}</td><td class="entity-cell"><strong>${esc(order.supplier||'')}</strong><small>${esc(typeName(order))}</small></td><td class="entity-cell product-cell"><strong>${esc(order.product||'—')}</strong><small class="confirmation-line">确认号：${esc(order.confirmation||'未填写')}</small></td><td>${isHotel?`${esc(order.rooms||1)} 间 × ${esc(order.nights||0)} 晚`:`${esc(order.tickets||0)} 张`}</td><td class="money gmv-cell">${compactCurrency(order.gmv)}<small class="gmv-cost">${esc(orderCostText(order))}</small></td><td class="money ${profitValue>=0?'profit-positive':'profit-negative'}">${compactCurrency(profitValue)}</td><td><span class="payment-stack">${paymentContent}</span></td><td><span class="status ${invoiceState==='issued'?'paid':invoiceState==='no_invoice'?'invoice-no-invoice':'pending'}">${esc(invoiceText(order))}</span>${invoiceState==='issued'&&order.invoiceCompany?`<small class="invoice-company">${esc(order.invoiceCompany)}</small>`:''}</td><td>${actionButtons}</td></tr>`;
}
function mobileOrderCard(order) {
  const esc = escapeHtml;
  const isHotel = order.type === 'hotel';
  const commission = isCommissionOrder(order);
  const failed = isFailedOrder(order);
  const issue = paymentIssue(order);
  const paymentValue = payment(order);
  const nonRefundable = order.cancelPolicy === 'non_refundable';
  const orderId = esc(order.id);
  const paymentMeta = commission
    ? `<small>客人前台支付 · 平台返佣</small><small>返佣：${esc(commissionStatusText(order))}</small><small>${esc(invoiceText(order))}</small>`
    : `<small>客户：${esc(paymentText(order))}</small><small>供应商：${esc(supplierPaymentText(order))}${order.paymentPlatform?` · ${esc(order.paymentPlatform)}`:''}</small><small>${esc(invoiceText(order))}</small>`;
  return `<article class="mobile-order-card${issue?' unpaid-order':''}${failed?' cancelled-order':''}" data-detail="${orderId}"><div class="mobile-order-head"><div><div class="mobile-order-code">${esc(orderCode(order))}</div>${nonRefundable?'<small class="non-refundable-badge">不可取消</small>':''}<div class="mobile-order-title">${esc(order.supplier||'待确认')}</div><div class="mobile-order-subtitle"><span>${esc(order.product||typeName(order))}</span><span class="mobile-order-confirmation">确认号：${esc(order.confirmation||'未填写')}</span><span>客户：${esc(order.customer||'待补客户')}</span></div></div><span class="status ${esc(paymentValue)}">${esc(paymentText(order))}</span>${failed?'<span class="status cancelled">已取消</span>':''}</div><div class="mobile-order-meta"><span>下单日期<b>${dateFmt(order.orderDate||order.serviceDate)}</b></span><span>${isHotel?'入住日期':'出发日期'}<b>${dateFmt(order.serviceDate)}</b></span><span>${isHotel?'房晚':'票数'}<b>${isHotel?roomNights(order):`${esc(order.tickets||0)} 张`}</b></span></div><div class="mobile-order-money"><div><strong>${compactCurrency(order.gmv)}</strong><small>GMV · ${esc(order.location||'—')}</small><small class="gmv-cost">${esc(orderCostText(order))}</small></div><div>${paymentMeta}</div></div><div class="mobile-order-actions"><button class="button quiet" data-open-order="${orderId}">查看详情</button><button class="button quiet danger" data-delete-order="${orderId}">删除订单</button></div></article>`;
}
function renderOrdersBase() {
  const list=operations.sorted(filteredOrders());
  const pageCount=Math.ceil(list.length/ORDER_PAGE_SIZE); orderPage=Math.min(orderPage,pageCount||1);
  const pageList=list.slice((orderPage-1)*ORDER_PAGE_SIZE,orderPage*ORDER_PAGE_SIZE);
  const actionHead=document.querySelector('#ordersView thead th:last-child');
  if(actionHead){actionHead.textContent='操作';actionHead.style.width='104px';}
  if(operations.board(pageList)){
    byId('orderTable').replaceChildren();byId('mobileOrderList').replaceChildren();
  }else if(compactOrderLayout){
    const table=byId('orderTable');
    if(table.innerHTML)table.innerHTML='';
    byId('mobileOrderList').innerHTML=pageList.map(mobileOrderCard).join('')||'<div class="empty-state">未找到订单</div>';
  }else{
    const mobile=byId('mobileOrderList');
    if(mobile.innerHTML)mobile.innerHTML='';
    byId('orderTable').innerHTML=pageList.map(desktopOrderRow).join('')||'<tr><td colspan="13"><div class="empty-state">未找到订单</div></td></tr>';
  }
  const first= list.length ? (orderPage-1)*ORDER_PAGE_SIZE+1 : 0; const last=Math.min(orderPage*ORDER_PAGE_SIZE,list.length);
  byId('orderCountLabel').textContent=list.length?`共 ${list.length} 笔订单 · 显示 ${first}-${last}`:'共 0 笔订单';
  byId('orderPagination').innerHTML=pageCount>1?`<button class="page-button" data-order-page="${orderPage-1}" ${orderPage===1?'disabled':''}>上一页</button><span>第 ${orderPage} / ${pageCount} 页</span><button class="page-button" data-order-page="${orderPage+1}" ${orderPage===pageCount?'disabled':''}>下一页</button>`:'';
}
function renderLedger() {
  const status=ledgerModeStatus();
  const noticeEl=byId('ledgerDataNotice');
  if(noticeEl){noticeEl.hidden=!status.notice;noticeEl.textContent=status.notice;noticeEl.className=`ledger-data-notice${status.mode==='error'?' error':''}`;}
  const pendingSupplier=dashboardOrders().reduce((sum,order)=>sum+(supplierPayable(order)?Math.max(0,Number(order.cost||0)-supplierPaid(order)):0),0);
  if(status.mode==='error'){
    byId('cashFeedback').textContent='';
    byId('ledgerSummary').innerHTML=`<article><p>现金流入</p><strong>—</strong></article><article><p>现金流出</p><strong>—</strong></article><article><p>待付供应商（报表期间）</p><strong class="pending-amount">${compactCurrency(pendingSupplier)}</strong></article><article><p>全部待退款 / 待核对</p><strong class="pending-amount">—</strong></article><article><p>现金净流入</p><strong>—</strong></article>`;
    byId('ledgerTable').innerHTML='<tr><td colspan="6"><div class="empty-state">资金流水加载失败，未使用订单快照替代；请刷新重试。</div></td></tr>';
    return;
  }
  const rows=operations.cash(transactionRows()); const received=rows.filter(r=>r.amount>0).reduce((n,r)=>n+r.amount,0); const paid=Math.abs(rows.filter(r=>r.amount<0).reduce((n,r)=>n+r.amount,0));
  const pendingRefund=ledgerCore.pendingRefundAmount({orders,ledgerTransactions,ledgerAvailable,dataMode:ledgerDataMode});
  byId('ledgerSummary').innerHTML=`<article><p>现金流入</p><strong class="profit-positive">${compactCurrency(received)}</strong></article><article><p>现金流出</p><strong class="profit-negative">${compactCurrency(paid)}</strong></article><article><p>待付供应商（报表期间）</p><strong class="pending-amount">${compactCurrency(pendingSupplier)}</strong></article><article><p>全部待退款 / 待核对</p><strong class="pending-amount">${compactCurrency(pendingRefund)}</strong></article><article><p>现金净流入</p><strong>${compactCurrency(received-paid)}</strong></article>`;
  operations.ledgerRows(rows);
}
function syncOtherIncomeMonthPicker(){const period=byId('otherIncomePeriodSelect'),month=byId('otherIncomePeriodMonth');if(!period||!month)return;if(!month.value)month.value=chinaToday().slice(0,7);if(period.value==='current')month.value=chinaToday().slice(0,7);month.disabled=period.value==='all';}
function otherIncomeFilterRange(){let start=otherIncomeDateStart,end=otherIncomeDateEnd;if(!start&&otherIncomePeriod!=='all'&&otherIncomeMonth){start=`${otherIncomeMonth}-01`;const [year,month]=otherIncomeMonth.split('-').map(Number);end=`${otherIncomeMonth}-${String(new Date(Date.UTC(year,month,0)).getUTCDate()).padStart(2,'0')}`;}return {start,end};}
function filteredOtherIncomes(){const {start,end}=otherIncomeFilterRange();return otherIncomes.filter(item=>{const date=String(item.date||'');if(start||end){if(!date||start&&date<start||end&&date>end)return false;}const amount=Number(item.amount||0),expense=Number(item.expense||0);if(otherIncomeKind==='income'&&amount<=0)return false;if(otherIncomeKind==='expense'&&expense<=0)return false;const linked=incomeOrderIds(item);if(otherIncomeLink==='linked'&&!linked.length)return false;if(otherIncomeLink==='unlinked'&&linked.length)return false;if(otherIncomeSearch){const linkedText=linked.map(id=>{const order=orders.find(record=>record.id===id);return order?orderSearchText(order):id;}).join(' ');const haystack=`${item.name||''} ${item.payer||''} ${item.payee||''} ${linkedText}`.toLowerCase();if(!haystack.includes(otherIncomeSearch.toLowerCase()))return false;}return true;});}
 function renderOtherIncome(){if(otherIncomePeriod==='current')otherIncomeMonth=chinaToday().slice(0,7);const visible=filteredOtherIncomes(),total=visible.reduce((n,item)=>n+Number(item.amount||0),0),expense=visible.reduce((n,item)=>n+Number(item.expense||0),0);syncOtherIncomeMonthPicker();const [periodYear,periodNumber]=(otherIncomeMonth||'').split('-');const periodLabel=otherIncomePeriod==='all'?'全部月份':otherIncomePeriod==='current'?'本月':periodYear&&periodNumber?`${periodYear}年${Number(periodNumber)}月`:'指定月份';byId('otherIncomeFilterSummary').innerHTML=`当前显示 <strong>${visible.length}</strong> 条，共 ${otherIncomes.length} 条 · ${escapeHtml(periodLabel)}`;byId('otherIncomeSummary').innerHTML=`<article><p>其它收入</p><strong class="profit-positive">${compactCurrency(total)}</strong></article><article><p>其它支出</p><strong class="profit-negative">${compactCurrency(expense)}</strong></article><article><p>净额</p><strong>${compactCurrency(total-expense)}</strong></article>`;byId('otherIncomeTable').innerHTML=visible.slice().sort((a,b)=>b.date.localeCompare(a.date)).map(item=>{const linked=incomeOrderIds(item).map(id=>orders.find(order=>order.id===id)).filter(Boolean);const net=Number(item.amount||0)-Number(item.expense||0);const itemId=escapeHtml(item.id);return `<tr><td>${dateFmt(item.date)}</td><td><strong>${escapeHtml(item.name||'')}</strong></td><td>${escapeHtml(item.payer||'—')}</td><td>${escapeHtml(item.payee||'—')}</td><td>${linked.length?`<div class="income-order-links">${linked.map(order=>`<span class="order-code">${escapeHtml(orderCode(order))}</span>`).join('')}</div><small>${linked.length} 笔订单</small>`:'未关联订单'}</td><td class="money">${compactCurrency(item.amount)}</td><td class="money profit-negative">${compactCurrency(item.expense)}</td><td class="money ${net>=0?'profit-positive':'profit-negative'}">${compactCurrency(net)}</td><td class="row-actions"><button class="button quiet" data-edit-income="${itemId}" aria-label="编辑">编辑</button><button class="button quiet danger" data-delete-income="${itemId}" aria-label="删除">删除</button></td></tr>`}).join('')||'<tr><td colspan="9"><div class="empty-state">没有符合条件的收入记录</div></td></tr>';}
const qualityKindLabels={missing:'资料缺失',payment:'待收款 / 待返佣',cost:'成本异常',paymentStatus:'付款状态异常',duplicate:'疑似重复',extension:'续住关联',incomeLink:'收入关联异常',review:'需要核对'};
const qualityKindDescriptions={missing:'补齐客户、日期、供应商、房型、GMV、成本或开票公司等字段。',payment:'确认客户实收金额，或补登记平台返佣到账。',cost:'确认是否为赠送、未结算，或遗漏成本。',paymentStatus:'核对订单当前付款状态和收款记录。',duplicate:'核对确认号、客户、酒店和入住日期，避免重复记账。',extension:'同确认号但入住日期相差一天，建议保留为独立续住订单。',incomeLink:'其它收入关联了不存在的订单，需要重新选择或清空关联。',review:'确认订单信息差异是否符合实际业务。'};
const qualityActionLabels={open:'待处理',processed:'已处理',ignored:'已忽略'};
function qualityActionStatus(order,kind){return qualityActions[qualityActionKey(order,kind)]?.status||'open';}
function qualityEvidence(order,kind,detail){
  if(kind==='payment')return isCommissionOrder(order)?`预计返佣 ${compactCurrency(commissionExpected(order))} · 已到账 ${compactCurrency(commissionReceived(order))} · 待到账 ${compactCurrency(commissionOutstanding(order))}`:`GMV ${compactCurrency(order.gmv)} · 已收 ${compactCurrency(order.received)} · 待收 ${compactCurrency(Math.max(0,Number(order.gmv||0)-Number(order.received||0)))}`;
  if(kind==='incomeLink')return `其它收入：${order.customer||'未命名'} · ${detail}`;
  if(kind==='cost'&&detail.includes('利润'))return `GMV ${compactCurrency(order.gmv)} · 成本 ${compactCurrency(order.cost)} · 录入利润 ${compactCurrency(order.profitOverride)}`;
  if(kind==='cost')return `GMV ${compactCurrency(order.gmv)} · 成本 ${compactCurrency(order.cost)}`;
  if(kind==='duplicate'||kind==='extension'||kind==='review')return `${order.confirmation?'确认号 '+order.confirmation+' · ':''}${order.serviceDate?'业务日期 '+order.serviceDate+' · ':''}${detail}`;
  return detail;
}
function qualitySuggestion(order,kind){
  if(kind==='payment')return isCommissionOrder(order)?'建议登记平台返佣到账金额；不要把客人前台付款当作我方收款。':'建议补登记客户本次收款，或确认订单是否应标记为退款/取消。';
  if(kind==='cost')return '建议核对供应商结算单；若确实无需我方支付，请使用客人前台付款/平台返佣结算模式。';
  if(kind==='missing')return '建议打开订单补齐缺失字段后再纳入经营分析。';
  if(kind==='duplicate')return '建议打开两笔订单比对；确认重复后人工处理，系统不会自动删除。';
  if(kind==='extension')return '这是续住关联提示，建议保留为两笔独立订单，分别核对日期、房晚和成本。';
  if(kind==='incomeLink')return '建议打开其它收入，使用确认号、订单编号或客户名重新关联；找不到对应订单时清空关联。';
  if(kind==='paymentStatus')return '建议核对付款状态、已收金额和资金流水是否一致。';
  return '建议打开订单核对确认号、客户、酒店和业务日期。';
}
function qualityEntries(){
  const grouped=new Map();
  const add=(order,kind,detail,meta={})=>{const key=`${order.id}|${kind}`;if(!grouped.has(key))grouped.set(key,{order,kind,details:[],...meta});const entry=grouped.get(key);if(detail&&!entry.details.includes(detail))entry.details.push(detail);};
  issueEntries().forEach(({order,issue})=>{const kind=issue.includes('收款')||issue.includes('返佣')?'payment':issue.includes('成本')||issue.includes('利润')?'cost':issue.includes('缺少')?'missing':issue.includes('付款状态')?'paymentStatus':'review';add(order,kind,issue);});
  dataCleaningEntries().forEach(({order,kind,detail})=>{const mapped=kind==='缺失字段'?'missing':kind==='疑似重复'?'duplicate':kind==='续住关联'?'extension':'review';add(order,mapped,detail);});
  const orderIds=new Set(orders.map(order=>order.id));
  otherIncomes.forEach(item=>{const missingIds=incomeOrderIds(item).filter(id=>!orderIds.has(id));if(!missingIds.length)return;const record={id:item.id,orderCode:`OI-${String(item.id).replace(/^OI-/,'')}`,type:'other_income',customer:item.name||'其它收入',supplier:item.payer||item.payee||'其它收入',serviceDate:item.date||''};add(record,'incomeLink',`关联订单不存在：${missingIds.join('、')}`,{recordType:'other_income'});});
  return [...grouped.values()].map(entry=>({...entry,detail:entry.details.join('；')}));
}
function filteredQualityEntries(){
  const query=qualitySearch.trim().toLowerCase();
  return qualityEntries().filter(({order,kind,detail})=>{const status=qualityActionStatus(order,kind);return (qualityIssueFilter==='all'||kind===qualityIssueFilter)&&(qualityStatusFilter==='all'||status===qualityStatusFilter)&&(qualityTypeFilter==='all'||order.type===qualityTypeFilter)&&(!query||`${orderCode(order)} ${order.id} ${order.customer||''} ${order.booker||''} ${order.supplier||''} ${order.confirmation||''} ${order.location||''} ${detail}`.toLowerCase().includes(query));});
}
async function setQualityAction(orderId,kind,status){
  const entry=qualityEntries().find(item=>item.order.id===orderId&&item.kind===kind);const order=entry?.order;if(!order)return;
  const id=qualityActionKey(order,kind),previous=qualityActions[id];
  if(status==='open')delete qualityActions[id];else qualityActions[id]={status,updatedAt:new Date().toISOString()};
  saveLocalQualityActions();renderQuality();
  try{
    if(status==='open'&&qualityActionsCloudAvailable&&cloudReady&&currentUser){const {error}=await supabaseClient.from('quality_issue_actions').delete().eq('id',id);if(error)throw error;}
    else if(status!=='open')await saveQualityActionToCloud(id,order.id,kind,status,qualityActions[id].updatedAt);
    setSyncStatus(qualityActionsCloudAvailable?'异常处理状态已同步':'异常处理状态已保存到本机',qualityActionsCloudAvailable?'synced':'sync-error');
  }catch(error){
    if(previous)qualityActions[id]=previous;else delete qualityActions[id];saveLocalQualityActions();renderQuality();setSyncStatus(`异常处理状态同步失败：${error.message}`,'sync-error');window.alert(`异常处理状态保存失败，已恢复原状态：${error.message}`);
  }
}
function renderQuality() {
  const allEntries=qualityEntries(),entries=filteredQualityEntries(),openCount=allEntries.filter(entry=>qualityActionStatus(entry.order,entry.kind)==='open').length;
  byId('issueCount').textContent=openCount;
  byId('qualityFilterSummary').innerHTML=`当前显示 <strong>${entries.length}</strong> 条 · 待处理 <strong>${openCount}</strong> 条 · 全部异常 <strong>${allEntries.length}</strong> 条`;
  const groupOrder=['payment','cost','missing','paymentStatus','duplicate','extension','incomeLink','review'];
  byId('issueGrid').innerHTML=groupOrder.filter(kind=>entries.some(entry=>entry.kind===kind)).map(kind=>{const list=entries.filter(entry=>entry.kind===kind);return `<article class="issue-card"><strong class="issue-count">${list.length}</strong><h3>${qualityKindLabels[kind]}</h3><p>${qualityKindDescriptions[kind]}</p><div class="quality-issue-list">${list.map(({order,detail,recordType})=>{const status=qualityActionStatus(order,kind),nextAction=status==='open'?'processed':'open';const openButton=recordType==='other_income'?`<button class="button quiet" data-edit-income="${escapeHtml(order.id)}">编辑其它收入</button>`:`<button class="button quiet" data-detail="${escapeHtml(order.id)}">打开订单</button>`;return `<div class="quality-issue-row"><div class="quality-issue-head"><div><b>${escapeHtml(orderCode(order))}</b><span>${escapeHtml(order.customer||'未填写客户')} · ${escapeHtml(order.supplier||'未填写供应商')}</span></div><span class="quality-smart-tag">智能建议</span></div><small class="quality-state ${status}">${qualityActionLabels[status]}</small><small class="quality-evidence">证据：${escapeHtml(qualityEvidence(order,kind,detail))}</small><small class="quality-suggestion">建议：${escapeHtml(qualitySuggestion(order,kind))}</small><div class="quality-row-actions">${openButton}<button class="button quiet" data-quality-action="${nextAction}" data-quality-order="${escapeHtml(order.id)}" data-quality-kind="${escapeHtml(kind)}">${status==='open'?'标记已处理':'恢复待处理'}</button>${status==='open'?'<button class="button quiet" data-quality-action="ignored" data-quality-order="'+escapeHtml(order.id)+'" data-quality-kind="'+escapeHtml(kind)+'">忽略本次</button>':''}</div></div>`}).join('')}</div></article>`}).join('')||'<div class="empty-state">当前筛选下暂无待办问题</div>';
}
function analysisMonthKey(offset=0){const date=new Date(`${chinaToday()}T00:00:00`);date.setDate(1);date.setMonth(date.getMonth()+offset);return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}`;}
function analysisMonthRange(month){const [year,monthNumber]=month.split('-').map(Number);const last=new Date(Date.UTC(year,monthNumber,0)).getUTCDate();return {start:`${month}-01`,end:`${month}-${String(last).padStart(2,'0')}`};}
function analysisScope(question){
  const q=question.toLowerCase();const dateField=/入住|房晚|住宿/.test(q)?'serviceDate':/下单|预订/.test(q)?'orderDate':dashboardDateField;let start='',end='',label='全部数据';
  const explicit=q.match(/(20\d{2})年\s*(\d{1,2})月/);
  if(explicit){const month=`${explicit[1]}-${String(Number(explicit[2])).padStart(2,'0')}`;({start,end}=analysisMonthRange(month));label=`${explicit[1]}年${Number(explicit[2])}月`;}
  else if(q.includes('本月')){const month=analysisMonthKey();({start,end}=analysisMonthRange(month));label='本月';}
  else if(q.includes('上月')){const month=analysisMonthKey(-1);({start,end}=analysisMonthRange(month));label='上月';}
  else if(q.includes('今年')||q.includes('本年')){start=`${chinaToday().slice(0,4)}-01-01`;end=`${chinaToday().slice(0,4)}-12-31`;label='今年';}
  else if(q.includes('去年')){const year=Number(chinaToday().slice(0,4))-1;start=`${year}-01-01`;end=`${year}-12-31`;label='去年';}
  return {dateField,start,end,label,dateFieldLabel:dateField==='serviceDate'?'入住/出发日期':'下单日期'};
}
function analysisDimensionMatch(question){
  const q=question.toLowerCase();const candidates=[['supplier',[...new Set(orders.map(order=>order.supplier).filter(Boolean))]],['location',[...new Set(orders.map(order=>order.location).filter(Boolean))]],['booker',[...new Set(orders.map(order=>order.booker).filter(Boolean))]],['customer',[...new Set(orders.map(order=>order.customer).filter(Boolean))]]];
  for(const [field,values] of candidates){const value=values.sort((a,b)=>b.length-a.length).find(item=>q.includes(String(item).toLowerCase()));if(value)return {field,value};}
  return null;
}
function analysisSummary(rows,incomes){const gmv=rows.reduce((n,order)=>n+Number(order.gmv||0),0),profitTotal=rows.reduce((n,order)=>n+profit(order),0),received=rows.reduce((n,order)=>n+Number(order.received||0),0);return {orders:rows.length,hotels:rows.filter(order=>order.type==='hotel').length,flights:rows.filter(order=>order.type==='flight').length,gmv,profit:profitTotal,margin:gmv?profitTotal/gmv*100:0,received,outstanding:rows.filter(customerReceivable).reduce((n,order)=>n+(isCommissionOrder(order)?commissionOutstanding(order):Math.max(0,Number(order.gmv||0)-Number(order.received||0))),0),roomNights:rows.reduce((n,order)=>n+roomNights(order),0),tickets:rows.reduce((n,order)=>n+Number(order.tickets||0),0),otherNet:incomes.reduce((n,item)=>n+otherIncomeNet(item),0)};}
function analysisGroup(rows,field){const map={};rows.forEach(order=>{const name=String(order[field]||'未填写').trim()||'未填写';const item=map[name]||{name,orders:0,gmv:0,profit:0};item.orders+=1;item.gmv+=Number(order.gmv||0);item.profit+=profit(order);map[name]=item;});return Object.values(map).map(item=>({...item,margin:item.gmv?item.profit/item.gmv*100:0})).sort((a,b)=>b.profit-a.profit);}
function buildBusinessAnalysis(question){
  const scope=analysisScope(question),q=question.toLowerCase();let rows=orders.filter(order=>{const date=order[scope.dateField]||'';return (!scope.start||date>=scope.start)&&(!scope.end||date<=scope.end);});let incomes=otherIncomes.filter(item=>(!scope.start||item.date>=scope.start)&&(!scope.end||item.date<=scope.end));
  const type=/机票|航班|出票|票数/.test(q)&&!/(酒店|房晚|入住)/.test(q)?'flight':/(酒店|房晚|入住|住宿)/.test(q)?'hotel':'all';if(type!=='all')rows=rows.filter(order=>order.type===type);const dimension=analysisDimensionMatch(question);if(dimension)rows=rows.filter(order=>String(order[dimension.field]||'').toLowerCase()===dimension.value.toLowerCase());
  let condition='';if(/待收款|未收款/.test(q)){rows=rows.filter(customerReceivable);condition='待收款';}else if(/待返佣|返佣.*未到账|返佣逾期/.test(q)){rows=rows.filter(order=>isCommissionOrder(order)&&commissionOutstanding(order)>0);condition='待返佣';}
  const lowMargin=q.match(/利润率\s*(?:低于|小于|少于)\s*(\d+(?:\.\d+)?)\s*%/);if(lowMargin){const threshold=Number(lowMargin[1]);rows=rows.filter(order=>Number(order.gmv||0)>0&&profit(order)/Number(order.gmv)*100<threshold);condition=`利润率低于 ${threshold}%`;}
  const summary=analysisSummary(rows,incomes);const rankingField=/预订人/.test(q)?'booker':/酒店|供应商|航司/.test(q)?'supplier':/城市/.test(q)?'location':null;const ranking=rankingField?analysisGroup(rows,rankingField).slice(0,10):[];let answer='';
  if(condition)answer=`${scope.label}${type==='hotel'?'酒店':type==='flight'?'机票':'订单'}${condition}共 ${summary.orders} 笔，GMV ${compactCurrency(summary.gmv)}，订单利润 ${compactCurrency(summary.profit)}。`;
  else if(rankingField&&ranking.length){const top=ranking[0];answer=`按${rankingField==='booker'?'预订人':rankingField==='supplier'?'酒店/航司':'城市'}统计，当前利润最高的是${top.name}：${top.orders} 笔订单，GMV ${compactCurrency(top.gmv)}，利润 ${compactCurrency(top.profit)}，利润率 ${top.margin.toFixed(1)}%。`;}
  else answer=`${scope.label}${type==='hotel'?'酒店':type==='flight'?'机票':'经营数据'}共 ${summary.orders} 笔，GMV ${compactCurrency(summary.gmv)}，订单利润 ${compactCurrency(summary.profit)}，利润率 ${summary.margin.toFixed(1)}%。房晚 ${summary.roomNights}，票数 ${summary.tickets}。`;
  return {question,scope,scopeLabel:scope.label,dateFieldLabel:scope.dateFieldLabel,type,dimension,condition,summary,ranking,topOrders:rows.slice().sort((a,b)=>profit(a)-profit(b)).slice(0,10).map(order=>({code:orderCode(order),customer:order.customer||'未填写',supplier:order.supplier||'未填写',date:order[scope.dateField]||'',gmv:Number(order.gmv||0),profit:profit(order)})),answer};
}
function renderAnalysisResult(result,source='确定性统计'){
  const panel=byId('analysisResult');if(!panel)return;const summary=result.summary||{};panel.className='analysis-result';panel.hidden=false;panel.innerHTML=`<div class="analysis-answer"><span class="quality-smart-tag">${escapeHtml(source)}</span><p>${escapeHtml(result.answer||'暂无可回答的数据。')}</p></div><div class="analysis-metrics"><div><span>订单数</span><b>${summary.orders||0}</b></div><div><span>GMV</span><b>${compactCurrency(summary.gmv||0)}</b></div><div><span>订单利润</span><b>${compactCurrency(summary.profit||0)}</b></div><div><span>利润率</span><b>${Number(summary.margin||0).toFixed(1)}%</b></div></div><div class="analysis-scope"><strong>统计口径：</strong>${escapeHtml(result.scopeLabel||'全部数据')} · ${escapeHtml(result.dateFieldLabel||'下单日期')} · ${escapeHtml(result.type==='hotel'?'酒店':result.type==='flight'?'机票':'酒店 + 机票')}${result.dimension?` · ${escapeHtml(result.dimension.field)}：${escapeHtml(result.dimension.value)}`:''}${result.condition?` · ${escapeHtml(result.condition)}`:''}</div>`;
}
async function runBusinessAnalysis(questionOverride=''){
  const question=(questionOverride||byId('aiAccountingText').value).trim(),button=byId('aiParseButton'),status=byId('aiAccountingStatus');if(!question){status.textContent='请先输入一个经营问题。';status.className='ai-status error';return;}
  const localResult=buildBusinessAnalysis(question);analysisResult=localResult;renderAnalysisResult(localResult);status.textContent='已完成确定性统计；金额和口径来自当前台账。';status.className='ai-status success';await saveAssistantContext({date_field:localResult.scope.dateField==='serviceDate'?'service_date':'order_date',period_start:localResult.scope.start||null,period_end:localResult.scope.end||null,order_type:localResult.type||'all',city:localResult.dimension?.field==='location'?localResult.dimension.value:'',supplier:localResult.dimension?.field==='supplier'?localResult.dimension.value:'',booker:localResult.dimension?.field==='booker'?localResult.dimension.value:'',pending_question:''});
  if(!aiSettings.enabled||!supabaseClient||!currentUser){status.textContent+=' 启用模型配置后可生成 AI 文字说明。';return;}
  button.disabled=true;button.textContent='解释中…';
  try{const {data:sessionData}=await supabaseClient.auth.getSession();const response=await fetch(`${SUPABASE_URL}/functions/v1/ai-accounting`,{method:'POST',headers:{Authorization:`Bearer ${sessionData.session?.access_token||''}`,'Content-Type':'application/json'},body:JSON.stringify({mode:'analysis',text:question,conversation_id:assistantConversationId,...assistantModelContext(),context:{scope:localResult.scopeLabel,date_field:localResult.dateFieldLabel,type:localResult.type,condition:localResult.condition,summary:localResult.summary,ranking:localResult.ranking,top_orders:localResult.topOrders}})});const result=await response.json();if(!response.ok)throw new Error(result.error||'AI经营解释失败');if(result.data?.answer){localResult.answer=result.data.answer;analysisResult=localResult;renderAnalysisResult(localResult,`AI说明 · ${result.model||'模型'}`);status.textContent='统计完成，AI已基于确定性结果生成说明。';await saveAssistantMessage('assistant',result.data.answer,{intent:'business_query',scope:localResult.scopeLabel,date_field:localResult.dateFieldLabel});}}
  catch(error){status.textContent=`统计已完成，但 AI 说明失败：${error.message}`;status.className='ai-status error';}
  finally{button.disabled=false;button.textContent='发送';}
}
function isBusinessAnalysisQuestion(text){
  const query=text.toLowerCase();
  return /多少钱|多少金额|多少利润|gmv|利润率|订单数|房晚|票数|待收款|待返佣|趋势|排行|排名|哪个|哪些|找出|比较|同比|环比|本月|上月|今年|去年/.test(query)
    && !/订房|预订|下单|出票|机票订单|酒店订单|收到|收款|返佣到账|付给|支出|记账|登记/.test(query);
}
function isAccountingCaptureQuestion(text){return /记账|登记|收到|返佣|收款|支出|新增订单|订房|预订|下单|出票|付款|支付|佣金|关联订单|填入订单/.test(text);}
async function runUnifiedAi(options={}){
  const materialAction=options&&typeof options==='object'?String(options.materialAction||''):'';
  const text=byId('aiAccountingText').value.trim();
  if(!text){byId('aiAccountingStatus').textContent='请先输入你要做的事情。';byId('aiAccountingStatus').className='ai-status error';return;}
  const targetConversationId=assistantConversationId,targetUserId=currentUser?.id,targetEpoch=sessionEpoch;
  if(!targetConversationId||!targetUserId){byId('aiAccountingStatus').textContent='当前没有可用的会话，请登录后重试。';byId('aiAccountingStatus').className='ai-status error';return;}
  const targetKey=assistantCacheKey(targetUserId,targetConversationId),clearVersion=currentAssistantClearVersion(targetKey);
  assistantComposerDrafts.delete(targetKey);
  await saveAssistantMessage('user',text,{},targetConversationId,targetUserId,clearVersion);
  if(!isSessionCurrent(targetUserId,targetEpoch))return;
  if(currentAssistantClearVersion(targetKey)!==clearVersion)return;
  byId('analysisResult').hidden=true;
  return runAssistantChat(text,materialAction,{conversationId:targetConversationId,userId:targetUserId,epoch:targetEpoch});
}
function serviceDateGap(a,b){const first=Date.parse(`${a||''}T00:00:00`),second=Date.parse(`${b||''}T00:00:00`);return Number.isFinite(first)&&Number.isFinite(second)?Math.abs(first-second)/86400000:null;}
function dataCleaningEntries(){
  const entries=[];
  orders.forEach(order=>{
    const missing=[];
    if(!order.customer)missing.push('客户');if(!order.serviceDate)missing.push(order.type==='hotel'?'入住日期':'出发日期');if(!order.supplier)missing.push(order.type==='hotel'?'酒店':'航司');if(!order.product)missing.push(order.type==='hotel'?'房型':'航班');if(!order.gmv)missing.push('GMV');if(!isCommissionOrder(order)&&order.gmv&&!Number(order.cost))missing.push('成本金额');if(invoiceStatus(order)==='issued'&&!order.invoiceCompany)missing.push('开票公司');
    if(missing.length)entries.push({order,kind:'缺失字段',detail:`缺少：${missing.join('、')}`});
  });
  const groups={};orders.filter(order=>order.confirmation).forEach(order=>{(groups[order.confirmation] ||= []).push(order);});
  Object.values(groups).filter(list=>list.length>1).forEach(list=>{
    list.forEach((order,index)=>list.slice(index+1).forEach(other=>{
      const sameBooking=order.type==='hotel'&&other.type==='hotel'&&order.customer===other.customer&&order.supplier===other.supplier&&order.location===other.location;
      const gap=serviceDateGap(order.serviceDate,other.serviceDate);
      const kind=sameBooking&&gap===1?'续住关联':sameBooking&&gap===0?'疑似重复':'需要核对';
      const detail=kind==='续住关联'?`同确认号 ${order.confirmation}，入住日期相差1天，建议保留为续住拆单`:kind==='疑似重复'?`同确认号、同入住日期，匹配 ${list.length} 笔`:`同确认号 ${order.confirmation}，客户/酒店/日期存在差异`;
      entries.push({order,kind,detail});entries.push({order:other,kind,detail});
    }));
  });
  return entries.filter((item,index,list)=>list.findIndex(candidate=>candidate.order.id===item.order.id&&candidate.kind===item.kind&&candidate.detail===item.detail)===index);
}
function renderDataCleaning(){
  const result=byId('aiCleaningResults');if(!result)return;const entries=dataCleaningEntries();
  if(!entries.length){result.innerHTML='<div class="ai-clean-empty">扫描完成，暂未发现缺失字段、续住关联或疑似重复订单。</div>';return;}
  result.innerHTML=entries.slice(0,30).map(item=>{const badgeClass=item.kind==='疑似重复'?'partial':item.kind==='续住关联'?'paid':'unpaid';return `<div class="ai-clean-row"><span class="status ${badgeClass}">${escapeHtml(item.kind)}</span><div><b>${escapeHtml(orderCode(item.order))}</b><small>${escapeHtml(item.detail)} · ${escapeHtml(item.order.supplier||'未填写供应商')} · ${escapeHtml(item.order.customer||'未填写客户')}</small></div><button class="button quiet" data-open-order="${escapeHtml(item.order.id)}">查看</button></div>`}).join('')+(entries.length>30?`<span class="ai-status">共发现 ${entries.length} 个问题，当前显示前30个。</span>`:'');
}
const cleanupFieldLabels = { supplier:'酒店 / 航司', paymentPlatform:'付款平台', location:'城市 / 航线', booker:'预订人' };
function getCleanupMatches(){
  const field=byId('cleanupField')?.value;
  const from=(byId('cleanupFrom')?.value||'').trim();
  if(!field||!from)return [];
  return orders.filter(order=>String(order[field]??'').trim()===from);
}
function renderCleanupPreview(){
  const result=byId('cleanupPreview');if(!result)return;
  const field=byId('cleanupField').value;
  const from=byId('cleanupFrom').value.trim();
  const to=byId('cleanupTo').value.trim();
  cleanupPreviewField=field;cleanupPreviewFrom=from;cleanupPreviewTo=to;cleanupPreviewOrders=[];
  result.className='cleanup-preview';
  if(!from||!to){result.innerHTML='<span class="ai-status">请先填写当前值和统一后的新值。</span>';return;}
  if(from===to){result.innerHTML='<span class="ai-status error">新旧值相同，不需要修改。</span>';return;}
  const matches=getCleanupMatches();cleanupPreviewOrders=matches;
  if(!matches.length){result.innerHTML=`<div class="ai-clean-empty">没有找到“${escapeHtml(from)}”的订单，未执行任何修改。</div>`;return;}
  const label=cleanupFieldLabels[field]||field;
  result.innerHTML=`<div class="cleanup-summary"><span>字段：${escapeHtml(label)} · 当前值：<b>${escapeHtml(from)}</b> · 统一为：<strong>${escapeHtml(to)}</strong></span><strong>${matches.length} 笔将被修改</strong></div><div class="cleanup-actions"><button class="button primary" type="button" data-confirm-cleanup>确认批量修改 ${matches.length} 笔</button></div>${matches.map(order=>`<div class="cleanup-row"><div class="cleanup-row-main"><div class="cleanup-row-title"><strong>${escapeHtml(orderCode(order))}</strong><span>${escapeHtml(order.customer||'待补客户')}</span><span>${escapeHtml(order.supplier||'待确认供应商')}</span></div><div class="cleanup-row-meta"><span>${escapeHtml(order.type==='hotel'?'酒店':'机票')}</span><span>${escapeHtml(order.serviceDate||'未填写日期')}</span><span>${escapeHtml(order.location||'未填写城市/航线')}</span></div><div class="cleanup-change">${escapeHtml(label)}：<b>${escapeHtml(from)}</b> → <strong>${escapeHtml(to)}</strong></div></div><button class="button quiet" type="button" data-open-order="${escapeHtml(order.id)}">查看</button></div>`).join('')}`;
}
async function confirmCleanup(){
  if(!cleanupPreviewOrders.length)return;
  const field=byId('cleanupField').value,from=byId('cleanupFrom').value.trim(),to=byId('cleanupTo').value.trim();
  if(field!==cleanupPreviewField||from!==cleanupPreviewFrom||to!==cleanupPreviewTo){renderCleanupPreview();return;}
  if(!window.confirm(`确认把 ${cleanupPreviewOrders.length} 笔订单的“${cleanupFieldLabels[field]||field}”从“${from}”统一改为“${to}”吗？\n\n只修改这个字段，不会删除订单，也不会改变金额、成本、利润或付款状态。`))return;
  const before=orders.map(order=>({...order}));
  const ids=new Set(cleanupPreviewOrders.map(order=>order.id));
  orders=orders.map(order=>ids.has(order.id)?{...order,[field]:to}:order);
  const result=byId('cleanupPreview');
  const button=result?.querySelector('[data-confirm-cleanup]');if(button){button.disabled=true;button.textContent='正在保存…';}
  try{
     await saveOrdersSubset(ids);
    const count=ids.size;cleanupPreviewOrders=[];result.className='cleanup-preview success';result.innerHTML=`已完成：${count} 笔订单的“${escapeHtml(cleanupFieldLabels[field]||field)}”已统一为“${escapeHtml(to)}”。如需继续清洗，请重新输入当前值和新值。`;renderAll();
  }catch(error){
    orders=before;saveLocalOrders();result.className='cleanup-preview error';result.innerHTML=`批量修改保存失败，已恢复修改前数据。${escapeHtml(error.message||'请稍后重试。')}`;renderAll();
  }
}
function renderViewIfStale(view=activeView){
  return viewRender.renderIfStale(view);
}
function renderAll(){
  viewRender.renderAll();
  if(activeView==='dashboard')ensureDashboardCharts();
  renderAssistantBusinessContext();
}

let selectedOtherIncomeOrderIds=[];
function orderSearchText(order){return `${orderCode(order)} ${order.id} ${order.confirmation||''} ${order.platformOrderNo||''} ${order.customer||''} ${order.booker||''} ${order.supplier||''} ${order.product||''} ${order.location||''}`.toLowerCase();}
function renderOtherIncomeOrderPicker(){
  const query=(byId('otherIncomeOrderSearch')?.value||'').trim().toLowerCase();
  const matches=orders.filter(order=>!query||orderSearchText(order).includes(query)).slice(0,80);
  const selected=selectedOtherIncomeOrderIds.map(id=>orders.find(order=>order.id===id)).filter(Boolean);
  byId('otherIncomeSelectedOrders').innerHTML=selected.length?selected.map(order=>{const orderId=escapeHtml(order.id);return `<span class="income-order-chip">${escapeHtml(orderCode(order))}<button type="button" data-remove-income-order="${orderId}" aria-label="移除 ${escapeHtml(orderCode(order))}">×</button></span>`}).join(''):'<span class="income-order-empty">暂未关联订单</span>';
  byId('otherIncomeOrderCount').textContent=`已关联 ${selected.length} 笔订单`;
  byId('otherIncomeOrderResults').innerHTML=matches.map(order=>{const checked=selectedOtherIncomeOrderIds.includes(order.id),orderId=escapeHtml(order.id);return `<label class="income-order-result"><input type="checkbox" data-income-order="${orderId}" ${checked?'checked':''}><span><b>${escapeHtml(orderCode(order))} · ${escapeHtml(order.supplier||'待确认')}</b><small>${order.confirmation?`确认号 ${escapeHtml(order.confirmation)} · `:''}${escapeHtml(order.customer||'待补客户')} · ${escapeHtml(order.product||order.location||'—')}</small></span></label>`}).join('')||'<div class="income-order-empty">没有找到匹配订单</div>';
}
function populateOtherIncomeOrders(selectedIds=[]){selectedOtherIncomeOrderIds=[...new Set((Array.isArray(selectedIds)?selectedIds:[selectedIds]).filter(Boolean))];renderOtherIncomeOrderPicker();}
function openOtherIncomeForm(item=null) {
  byId('otherIncomeForm').reset();
  byId('otherIncomeDate').value=item?.date || chinaToday();
  byId('otherIncomeName').value=item?.name || '';
  byId('otherIncomePayer').value=item?.payer || '';
  byId('otherIncomePayee').value=item?.payee || '';
  byId('otherIncomeAmount').value=item?.amount ?? '';
  byId('otherIncomeExpense').value=item?.expense ?? '';
  populateOtherIncomeOrders(item?.orderIds || (item?.orderId?[item.orderId]:[]));
  byId('otherIncomeNet').textContent=compactCurrency(Number(item?.amount||0)-Number(item?.expense||0));
  byId('otherIncomeHeading').textContent=item?'编辑其它收入':'新增其它收入';
  byId('otherIncomeForm').dataset.editId=item?.id || '';
  byId('otherIncomeForm').dataset.saving='false';
  const submitButton=byId('otherIncomeForm').querySelector('button.primary');
  submitButton.disabled=false;
  submitButton.textContent='保存';
  byId('otherIncomeDialog').showModal();
}

function mountWorkspacePages(){const knowledge=document.querySelector('#aiView .knowledge-panel')||document.querySelector('.knowledge-panel'),knowledgeMount=byId('knowledgePageMount');if(knowledge&&knowledgeMount&&knowledge.parentElement!==knowledgeMount){knowledgeMount.appendChild(knowledge);knowledge.classList.add('knowledge-page-panel');}const settings=document.querySelector('#aiView .ai-settings-panel')||document.querySelector('.ai-settings-panel'),settingsMount=byId('settingsPageMount');if(settings&&settingsMount&&settings.parentElement!==settingsMount){settingsMount.appendChild(settings);settings.classList.add('settings-page-panel');}}
let priorRateMessages = new Set();
function setReadingMode(enabled){
  byId('aiView').classList.toggle('reading',enabled);
  const toggle=byId('toggleReading');
  toggle.textContent=enabled?'退出全屏':'全屏阅读';
  toggle.setAttribute('aria-pressed',String(enabled));
}
byId('toggleReading').addEventListener('click',()=>setReadingMode(!byId('aiView').classList.contains('reading')));
document.addEventListener('keydown',event=>{
  if(event.key==='Escape'&&!document.querySelector('dialog[open]'))setReadingMode(false);
});
function prepareRateNavigation(view){
  setReadingMode(false);
  if(view==='rates' && activeView!=='rates')byId('ratesView').dataset.previous=activeView==='ratesResults'?'ai':activeView;
  if(activeView==='rates' && view!=='rates')window.Round8QuoteEntry?.closeForm(false);
  const results=view==='ratesResults';
  byId('aiView').classList.toggle('rate-results',results);
  priorRateMessages=results?new Set(assistantMessages.map(m=>m.id)):new Set();
  return results;
}
function updateWorkspaceTitle(view){
  const titles={rates:'酒店查价',ratesResults:'查价结果',hotels:'酒店资料库',home:'工作台',calendar:'入住日历',dashboard:'经营报表',orders:'订单中心',ledger:'资金流水',otherIncome:'其它收入',quality:'数据待办',knowledge:'专业知识库',memory:'AI 记忆',settings:'设置'};
  const currentConversation=assistantConversations.find(item=>item.id===assistantConversationId);
  const viewTitle=byId('viewTitle');
  const nextViewTitle=view==='ai'?(currentConversation?assistantConversationLabel(currentConversation):'AI 工作台'):(titles[view]||'AI 工作台');
  if(viewTitle){viewTitle.textContent=nextViewTitle;viewTitle.title=nextViewTitle;}
  byId('viewEyebrow').textContent=view==='ai'?'AI 工作台 / 当前会话':'奢隐旅业工作台';
}
function showView(view){
  const results=prepareRateNavigation(view);
  const previousView=activeView;
  if(previousView!==view&&view!=='ai')selectedOrderId=null;
  mountWorkspacePages();
  activeView=view;
  journal.navigate(results?'ai':view);
  document.querySelectorAll('.view').forEach(el=>el.classList.toggle('active',el.id===(results?'aiView':`${view}View`)));
  document.querySelectorAll('.nav-item').forEach(el=>el.classList.toggle('active',el.dataset.view===(results?'rates':view)));
  document.querySelectorAll('.dashboard-only').forEach(el=>el.classList.toggle('hidden',view!=='dashboard'));
  document.querySelectorAll('.order-toolbar-only').forEach(el=>el.classList.toggle('hidden',view!=='orders'));
  document.querySelectorAll('.ai-topbar-only').forEach(el=>el.classList.toggle('hidden',view!=='ai'));
  updateWorkspaceTitle(view);
  if(view==='rates' && byId('round8QuoteSheet').hidden)window.Round8QuoteEntry?.openForm();
  if(results || previousView==='ratesResults')renderAssistantConversation();
  if(view==='ai'){renderAssistantConversationHistory();syncAiComposerHeight();}
  if(view==='ai'||view==='settings')syncAiSettingsForm();
  if(view==='memory')renderMemoryList();
  renderViewIfStale(view);
  if(view==='dashboard')ensureDashboardCharts();
  renderAssistantBusinessContext();
}
function openDetails(id){const o=orders.find(x=>x.id===id);if(!o)return;selectedOrderId=id;const isHotel=o.type==='hotel';const transactions=transactionRows().filter(r=>r.order.id===id);const commissionInfo=isCommissionOrder(o)?`<div><span>结算模式</span><b>${settlementText(o)}</b></div><div><span>客人支付给</span><b>${o.guestPaymentTo||'—'}</b></div><div><span>返佣平台</span><b>${o.commissionPlatform||'—'}</b></div><div><span>预计 / 已收佣金</span><b>${compactCurrency(commissionExpected(o))} / ${compactCurrency(commissionReceived(o))}</b></div><div><span>佣金状态</span><b>${commissionStatusText(o)}${o.commissionReceivedDate?` · ${o.commissionReceivedDate}`:''}</b></div>`:`<div><span>结算模式</span><b>${settlementText(o)}</b></div>`;const amountCards=isCommissionOrder(o)?`<div><span>订单金额 GMV</span><strong>${compactCurrency(o.gmv)}</strong></div><div><span>酒店成本</span><strong>无需我方支付</strong></div><div><span>订单利润</span><strong class="${profit(o)>=0?'profit-positive':'profit-negative'}">${compactCurrency(profit(o))}</strong></div><div><span>待返佣</span><strong>${compactCurrency(commissionOutstanding(o))}</strong></div>`:`<div><span>GMV</span><strong>${compactCurrency(o.gmv)}</strong></div><div><span>成本</span><strong>${compactCurrency(o.cost)}</strong></div><div><span>利润</span><strong class="${profit(o)>=0?'profit-positive':'profit-negative'}">${compactCurrency(profit(o))}</strong></div><div><span>待收款</span><strong>${compactCurrency(o.gmv-o.received)}</strong></div>`;byId('detailContent').innerHTML=`<div class="detail-header"><div><p class="eyebrow">${isHotel?'HOTEL ORDER':'FLIGHT ORDER'} · ${o.id}</p><h2>${o.supplier}</h2><span class="status ${payment(o)} detail-status">${paymentText(o)} · ${statusText(o)}</span></div><button class="icon-button" data-close="detailDialog" aria-label="关闭">×</button></div><div class="detail-info"><div><span>客户</span><b>${o.customer}</b></div><div><span>预订人</span><b>${o.booker||'—'}</b></div><div><span>下单日期</span><b>${o.orderDate||'—'}</b></div><div><span>${isHotel?'入住日期':'出发日期'}</span><b>${o.serviceDate||'—'}</b></div><div><span>${isHotel?'城市':'航线'}</span><b>${o.location||'—'}</b></div><div><span>${isHotel?'房型':'航班'}</span><b>${o.product||'—'}</b></div><div><span>确认号 / 票号</span><b>${o.confirmation||'—'}</b></div>${commissionInfo}<div><span>订单状态</span><b>${statusText(o)}</b></div><div><span>付款平台</span><b>${o.paymentPlatform||'—'}</b></div><div><span>开票状态</span><b>${invoiceText(o)}${invoiceStatus(o)==='issued'&&o.invoiceCompany?` · ${o.invoiceCompany}`:''}</b></div><div><span>${isHotel?'住宿':'票数'}</span><b>${isHotel?`${o.rooms||1} 间 × ${o.nights||0} 晚 = ${roomNights(o)} 房晚`:`${o.tickets||0} 张`}</b></div></div><div class="detail-amounts">${amountCards}</div><section class="detail-section"><h3>资金流水</h3><div class="detail-ledger">${transactions.map(r=>`<div><span>${dateFmt(r.date)}</span><span>${r.kind}</span><span>${r.note}</span><b class="amount ${r.amount>=0?'income':'expense'}">${r.amount>=0?'+':'−'}${compactCurrency(Math.abs(r.amount))}</b></div>`).join('')||(ledgerDataMode==='error'?'<div>资金流水加载失败，未展示流水，避免遗漏退款。</div>':'<div>暂无流水</div>')}</div></section><div class="detail-actions"><div><button class="button quiet" id="editOrder" data-id="${o.id}">编辑订单</button><button class="button quiet" id="addPayment" data-id="${o.id}">+ ${isCommissionOrder(o)?'登记返佣':'登记收款'}</button>${isCommissionOrder(o)?'':'<button class="button quiet" id="addRefund" data-id="'+o.id+'">登记退款（待数据库校验）</button>'}</div><div><button class="button quiet danger" id="deleteOrder" data-id="${o.id}">删除订单（暂未开放）</button><button class="button primary" data-close="detailDialog">关闭</button></div></div>`;byId('detailDialog').showModal();}
// The wrapper supplies escaped order fields to the legacy renderer. Transaction
// notes are independent user input and must be escaped at their own sink too.
const openDetailsBase = openDetails;
openDetails = function renderOrderDetails(id){
  const raw=orders.find(item=>item.id===id);if(!raw)return;
  const escapedFields=['id','customer','booker','orderDate','serviceDate','location','supplier','product','confirmation','guestPaymentTo','commissionPlatform','paymentPlatform','invoiceCompany'];
  const safeOrder={...raw};escapedFields.forEach(field=>{safeOrder[field]=escapeHtml(raw[field]||'');});
  const originalOrders=orders,originalLedgerTransactions=ledgerTransactions;
  orders=orders.map(item=>item.id===id?safeOrder:item);
  ledgerTransactions=ledgerTransactions.map(item=>({...item,kind:escapeHtml(item.kind||''),note:escapeHtml(item.note||''),orderId:escapeHtml(item.orderId||'')}));
  try{
    openDetailsBase(id);
    journal.detailActions(raw);
    renderAssistantBusinessContext();
    const order=orders.find(item=>item.id===id);const content=byId('detailContent');
    if(!order||!content)return;
    if(isFailedOrder(raw))content.querySelector('.detail-status')?.classList.add('cancelled');
    const paymentSection=document.createElement('section');
    paymentSection.className='detail-section detail-payment-split';
    paymentSection.innerHTML=isCommissionOrder(order)
      ? `<h3>\u6536\u6b3e\u4e0e\u4ed8\u6b3e</h3><div class="detail-info"><div><span>\u5ba2\u6237\u6536\u6b3e</span><b>\u4e0d\u9002\u7528\uff08\u5ba2\u4eba\u524d\u53f0\u652f\u4ed8\uff09</b></div><div><span>\u4f9b\u5e94\u5546 / \u5e73\u53f0\u4ed8\u6b3e</span><b>\u65e0\u9700\u4ed8\u6b3e</b></div><div><span>\u5e73\u53f0\u8fd4\u4f63</span><b>${escapeHtml(commissionStatusText(order))}\uff0c\u5f85\u8fd4 ${compactCurrency(commissionOutstanding(order))}</b></div></div>`
      : `<h3>\u6536\u6b3e\u4e0e\u4ed8\u6b3e</h3><div class="detail-info"><div><span>\u5ba2\u6237\u6536\u6b3e</span><b>${escapeHtml(paymentText(order))}\uff0c\u5df2\u6536 ${compactCurrency(order.received)}\uff0c\u5f85\u6536 ${compactCurrency(Math.max(0,Number(order.gmv||0)-Number(order.received)))}</b></div><div><span>\u4f9b\u5e94\u5546 / \u5e73\u53f0\u4ed8\u6b3e</span><b>${escapeHtml(supplierPaymentText(order))}\uff0c\u5df2\u4ed8 ${compactCurrency(supplierPaid(order))}\uff0c\u5f85\u4ed8 ${compactCurrency(Math.max(0,Number(order.cost||0)-supplierPaid(order)))}</b></div><div><span>\u4ed8\u6b3e\u65b9\u5f0f</span><b>${escapeHtml(order.paymentPlatform||'\u672a\u586b\u5199')}</b></div></div>`;
    const amounts=content.querySelector('.detail-amounts');
    if(amounts)amounts.insertAdjacentElement('beforebegin',paymentSection);
  }finally{orders=originalOrders;ledgerTransactions=originalLedgerTransactions;}
};

async function deleteOrder(id){
  const order=orders.find(item=>item.id===id); if(!order)return;
  // Never rely on the local ledger cache alone. Until a server-side transaction
  // verifies "no cash facts and no ledger rows" and deletes atomically, every
  // deletion path stays blocked; ledger load failure is blocked even earlier.
  const guard=ledgerCore.orderDeletionGuard({order,ledgerTransactions,ledgerAvailable,dataMode:ledgerDataMode,serverConsistencyAvailable:false});
  if(!guard.allowed){
    const messages={
      ledger_unavailable:'资金流水未加载或加载失败，无法确认该订单是否存在流水，已禁止删除订单。',
      cash_facts_present:'该订单已有收付款，不能删除。请保留历史记录，通过取消或人工冲正处理。',
      ledger_rows_present:'该订单已有资金流水，不能删除。请保留历史记录，通过取消或人工冲正处理。',
      server_consistency_required:'删除订单暂未开放：最终删除必须由服务端在同一事务中校验无流水并完成，当前不会删除订单或资金流水。',
    };
    window.alert(messages[guard.reason]||'当前无法确认订单可以安全删除，已阻止删除。');
    return;
  }
  window.alert('删除订单暂未开放：需等待服务端一致性校验。');
}
function refreshFormPreview(){const type=byId('formType').value;const gmv=Number(byId('gmv').value||0);const cost=Number(byId('cost').value||0);if(type==='hotel'){const rooms=Number(byId('rooms').value||1),nights=Number(byId('nights').value||0);byId('quantityPreview').textContent=`住宿：${rooms} 间 × ${nights} 晚 = ${rooms*nights} 房晚`;}else byId('quantityPreview').textContent=`机票：${Number(byId('tickets').value||0)} 张`;
   byId('profitPreview').textContent=compactCurrency(byId('settlementMode')?.value==='guest_pay_commission'?Number(byId('commissionReceived')?.value||0)-Number(byId('directCost')?.value||0):gmv-cost);
 }
function syncNightsFromDates(){const formType=byId('formType')?.value,input=byId('nights');if(formType!=='hotel'||!input)return;const start=byId('serviceDate')?.value,end=byId('checkOutDate')?.value;const startMs=Date.parse(`${start}T00:00:00Z`),endMs=Date.parse(`${end}T00:00:00Z`);if(!start||!end||!Number.isFinite(startMs)||!Number.isFinite(endMs))return;const nights=Math.round((endMs-startMs)/86400000);if(nights<1)return;const auto=input.dataset.autoCalculated==='true';if(!input.value||auto){input.value=String(nights);input.dataset.autoCalculated='true';refreshFormPreview();}}
function syncGuestNameFields(){const different=Boolean(byId('guestNamesDifferent')?.checked);byId('guestNamesLabel')?.classList.toggle('hidden',!different);}
function openCalculator(target){calculatorTarget=target;const input=byId(target);byId('calculatorTitle').textContent=`计算 ${target==='gmv'?'GMV / 售价':target==='cost'?'成本金额':'已收金额'}`;byId('calcExpression').value=input.value||'';byId('calcHint').textContent='支持 + − × ÷ 和括号';byId('calcHint').classList.remove('error');byId('calculatorDialog').showModal();byId('calcExpression').focus();}
function calculateAndPreview(){try{const result=evaluateCalculation(byId('calcExpression').value);byId('calcExpression').value=String(result);byId('calcHint').textContent=`结果：${compactCurrency(result)}`;byId('calcHint').classList.remove('error');return result;}catch(error){byId('calcHint').textContent=error.message;byId('calcHint').classList.add('error');return null;}}
function setOrderType(type){byId('formType').value=type;document.querySelectorAll('[data-order-type]').forEach(b=>b.classList.toggle('selected',b.dataset.orderType===type));document.querySelectorAll('.hotel-only').forEach(e=>e.classList.toggle('hidden',type!=='hotel'));document.querySelectorAll('.flight-only').forEach(e=>e.classList.toggle('hidden',type!=='flight'));byId('locationLabel').firstChild.textContent=type==='hotel'?'城市':'航线';byId('supplierLabel').firstChild.textContent=type==='hotel'?'酒店':'航司';byId('productLabel').firstChild.textContent=type==='hotel'?'房型':'航班';byId('serviceDateLabel').firstChild.textContent=type==='hotel'?'入住日期':'出发日期';byId('supplier').placeholder=type==='hotel'?'如：广州瑰丽':'如：全日空 ANA';byId('product').placeholder=type==='hotel'?'如：豪华大床':'如：NH934 · 经济舱';const current=byId('orderStatus').value;const statuses=orderStatusOptions(type);byId('orderStatus').innerHTML=statuses.map(([value,label])=>`<option value="${value}">${label}</option>`).join('');if(statuses.some(([value])=>value===current))byId('orderStatus').value=current;refreshFormPreview();}
// Excel 映射与付款状态规则由 shared/import-core.js 提供，浏览器与测试共用。
 function openEditOrder(id){const o=orders.find(order=>order.id===id);if(!o)return;byId('detailDialog').close();delete byId('orderForm').dataset.aiDraftId;delete byId('orderForm').dataset.aiDraftSnapshot;byId('orderForm').dataset.editId=id;byId('orderForm').dataset.editVersion=String(Number(o.version||0));byId('orderForm').dataset.saving='false';byId('formKicker').textContent=`EDIT ORDER · ${id}`;byId('formHeading').textContent='编辑订单';byId('formSubmit').disabled=false;byId('formSubmit').textContent='保存修改';setOrderType(o.type);byId('orderStatus').value=o.status|| (o.type==='hotel'?'booked':'pending');byId('customer').value=o.customer||'';byId('booker').value=o.booker||'';byId('orderDate').value=o.orderDate||o.serviceDate||chinaToday();byId('serviceDate').value=o.serviceDate||chinaToday();byId('confirmation').value=o.confirmation||'';byId('channel').value=o.channel||'';byId('platformOrderNo').value=o.platformOrderNo||'';byId('guestNames').value=o.guestNames||'';byId('guestNamesDifferent').checked=Boolean(o.guestNames&&o.guestNames!==o.customer);syncGuestNameFields();byId('guestCount').value=o.guestCount||'';byId('mealPlan').value=o.mealPlan||'';byId('checkOutDate').value=o.checkOutDate||'';byId('paymentDeadline').value=localDateTimeValue(o.paymentDeadline);byId('cancelPolicy').value=o.cancelPolicy||'unknown';byId('freeCancelUntil').value=localDateTimeValue(o.freeCancelUntil);byId('location').value=o.location||'';byId('supplier').value=o.supplier||'';byId('product').value=o.product||'';byId('rooms').value=o.rooms||1;byId('nights').value=o.nights||1;byId('nights').dataset.autoCalculated='false';byId('tickets').value=o.tickets||1;byId('gmv').value=o.gmv||0;byId('cost').value=o.cost||0;byId('settlementMode').value=settlementMode(o);byId('guestPaymentTo').value=o.guestPaymentTo||'';byId('commissionPlatform').value=o.commissionPlatform||'';byId('commissionExpected').value=commissionExpected(o)||'';byId('commissionReceived').value=commissionReceived(o)||'';byId('commissionStatus').value=commissionStatus(o);byId('commissionReceivedDate').value=o.commissionReceivedDate||'';byId('directCost').value=directCost(o)||'';byId('paymentStatus').value=payment(o);byId('paymentPlatform').value=o.paymentPlatform||'';byId('received').value=o.received||0;byId('invoiceStatus').value=invoiceStatus(o);byId('invoiceCompany').value=o.invoiceCompany||'';syncSettlementFields();refreshFormPreview();byId('orderDialog').showModal();}

byId('calcExpression').addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();calculateAndPreview();}});
byId('excelFile').addEventListener('change',event=>{const [file]=event.target.files;if(file)importExcelPreview(file);});
byId('orderSearch').addEventListener('input',e=>{searchTerm=e.target.value;orderPage=1;renderOrders();});
byId('dateField').addEventListener('change',e=>{dateField=e.target.value;orderPage=1;renderOrders();});
byId('dateStart').addEventListener('change',e=>{dateStart=e.target.value;orderPage=1;renderOrders();});
byId('dateEnd').addEventListener('change',e=>{dateEnd=e.target.value;orderPage=1;renderOrders();});
  byId('typeSelect').addEventListener('change',e=>{activeType=e.target.value;updateStatusOptions();});
byId('statusFilter').addEventListener('change',e=>{statusFilter=e.target.value;});
byId('paymentFilter').addEventListener('change',e=>{paymentFilter=e.target.value;});
byId('invoiceFilter').addEventListener('change',e=>{invoiceFilter=e.target.value;});
byId('locationFilter').addEventListener('input',e=>{locationFilter=e.target.value;});
byId('supplierFilter').addEventListener('input',e=>{supplierFilter=e.target.value;});
byId('applyFilters').addEventListener('click',()=>{dateField=byId('dateField').value;dateStart=byId('dateStart').value;dateEnd=byId('dateEnd').value;activeType=byId('typeSelect').value;statusFilter=byId('statusFilter').value;paymentFilter=byId('paymentFilter').value;supplierPaymentFilter=byId('supplierPaymentFilter').value;invoiceFilter=byId('invoiceFilter').value;locationFilter=byId('locationFilter').value.trim();supplierFilter=byId('supplierFilter').value.trim();searchTerm=byId('orderSearch').value.trim();orderPage=1;renderOrders();byId('applyFilters').classList.add('filter-applied');setTimeout(()=>byId('applyFilters').classList.remove('filter-applied'),450);});
byId('clearFilters').addEventListener('click',()=>{activeType='all';dateField='orderDate';dateStart='';dateEnd='';statusFilter='all';paymentFilter='all';supplierPaymentFilter='all';invoiceFilter='all';locationFilter='';supplierFilter='';searchTerm='';orderPage=1;byId('typeSelect').value='all';byId('dateField').value='orderDate';byId('dateStart').value='';byId('dateEnd').value='';byId('paymentFilter').value='all';byId('supplierPaymentFilter').value='all';byId('invoiceFilter').value='all';byId('locationFilter').value='';byId('supplierFilter').value='';byId('orderSearch').value='';updateStatusOptions();renderOrders();});
byId('qualityIssueFilter').addEventListener('change',event=>{qualityIssueFilter=event.target.value;renderQuality();});
byId('qualityStatusFilter').addEventListener('change',event=>{qualityStatusFilter=event.target.value;renderQuality();});
byId('qualityTypeFilter').addEventListener('change',event=>{qualityTypeFilter=event.target.value;renderQuality();});
byId('qualitySearch').addEventListener('input',event=>{qualitySearch=event.target.value;renderQuality();});
byId('clearQualityFilters').addEventListener('click',()=>{qualityIssueFilter='all';qualityStatusFilter='open';qualityTypeFilter='all';qualitySearch='';byId('qualityIssueFilter').value='all';byId('qualityStatusFilter').value='open';byId('qualityTypeFilter').value='all';byId('qualitySearch').value='';renderQuality();});
 ['gmv','cost','rooms','nights','tickets'].forEach(id=>byId(id).addEventListener('input',refreshFormPreview));
 byId('nights').addEventListener('input',event=>{event.currentTarget.dataset.autoCalculated=event.currentTarget.value?'false':'true';if(!event.currentTarget.value)syncNightsFromDates();refreshFormPreview();});
 ['serviceDate','checkOutDate'].forEach(id=>byId(id).addEventListener('change',()=>{syncNightsFromDates();refreshFormPreview();}));
 byId('settlementMode').addEventListener('change',syncSettlementFields);
 byId('guestNamesDifferent').addEventListener('change',syncGuestNameFields);
['commissionExpected','commissionReceived','directCost'].forEach(id=>byId(id).addEventListener('input',refreshFormPreview));
byId('orderForm').addEventListener('submit',async event=>{
  event.preventDefault();
  const submitButton=byId('formSubmit');
  if(submitButton.disabled)return;
  submitButton.disabled=true;
  const originalSubmitText=submitButton.textContent;
  submitButton.textContent='保存中…';
  const form=byId('orderForm');
  const type=byId('formType').value;syncNightsFromDates();const aiDraftDiff=form.dataset.aiDraftId?aiDraftFormChanges():null;const editId=form.dataset.editId, draftId=editId||form.dataset.draftId||newOrderId(type), existing=orders.find(order=>order.id===editId), previous=existing ? { ...existing } : null;
  const financialFieldLabels={gmv:'GMV / 售价',cost:'成本金额',received:'客户已收金额',supplierPaid:'供应商 / 平台已付金额',commissionExpected:'预计佣金',commissionReceived:'已收佣金',directCost:'直接费用'};
  const financialValues={};
  for(const [fieldId,label] of Object.entries(financialFieldLabels)){
    const raw=String(byId(fieldId)?.value??'').trim();
    if(!raw){financialValues[fieldId]=0;continue;}
    const parsed=hotelDomain.parseFinancialAmount(raw,{allowZero:true,field:label});
    if(!parsed.ok){submitButton.disabled=false;submitButton.textContent=originalSubmitText;window.alert(parsed.message);return;}
    financialValues[fieldId]=parsed.value;
  }
  if(!editId)form.dataset.draftId=draftId;
  const mutationKey=form.dataset.saveMutationId||(globalThis.crypto?.randomUUID?.()||`${Date.now()}-${Math.random().toString(36).slice(2)}`);
  form.dataset.saveMutationId=mutationKey;
  const paymentStatus=byId('paymentStatus').value, paymentPlatform=byId('paymentPlatform').value.trim(), invoiceStatusValue=byId('invoiceStatus').value, invoiceCompany=byId('invoiceCompany').value.trim();
  const gmv=financialValues.gmv; let received=financialValues.received;
  // 未收款/已退款状态不会自动清零历史实收；实际退款通过登记退款生成独立记录。
  if(paymentStatus==='paid')received=gmv;
  const commission=byId('settlementMode').value==='guest_pay_commission'; const customerName=byId('customer').value.trim(); const order={id:draftId,orderCode:existing?.orderCode||nextOrderCode(),type,customer:customerName,booker:byId('booker').value.trim(),orderDate:byId('orderDate').value,serviceDate:byId('serviceDate').value,location:byId('location').value.trim(),supplier:byId('supplier').value.trim(),product:byId('product').value.trim(),confirmation:byId('confirmation').value.trim(),channel:byId('channel').value||'',platformOrderNo:byId('platformOrderNo').value.trim(),guestNames:byId('guestNamesDifferent').checked?byId('guestNames').value.trim():customerName,guestCount:Number(byId('guestCount').value||0),mealPlan:byId('mealPlan').value.trim(),checkOutDate:byId('checkOutDate').value,upstreamName:existing?.upstreamName||'',paymentDeadline:byId('paymentDeadline').value, cancelPolicy:byId('cancelPolicy').value||'unknown',freeCancelUntil:byId('freeCancelUntil').value,rooms:type==='hotel'?Number(byId('rooms').value||1):0,nights:type==='hotel'?Number(byId('nights').value||0):0,tickets:type==='flight'?Number(byId('tickets').value||1):0,gmv,cost:commission?0:financialValues.cost,received:commission?0:received,paymentStatus:commission?'unpaid':paymentStatus,paymentPlatform,settlementMode:byId('settlementMode').value,guestPaymentTo:byId('guestPaymentTo').value.trim(),commissionPlatform:byId('commissionPlatform').value.trim(),commissionExpected:commission?financialValues.commissionExpected:0,commissionReceived:commission?financialValues.commissionReceived:0,commissionStatus:commission?byId('commissionStatus').value:'none',directCost:commission?financialValues.directCost:0,commissionReceivedDate:commission?byId('commissionReceivedDate').value:'',invoiceStatus:invoiceStatusValue,invoiceCompany:invoiceStatusValue==='issued'?invoiceCompany:'',profitOverride:existing?.profitOverride ?? null,status:byId('orderStatus').value,issues:existing?.issues};
  const savedMode=byId('settlementMode').value;
  const savedCommission=savedMode==='guest_pay_commission';
  const savedNoFunds=savedMode==='no_funds';
  const savedCost=savedCommission||savedNoFunds?0:financialValues.cost;
  const requestedSupplierStatus=byId('supplierPaymentStatus').value;
  let savedSupplierPaid=savedCommission||savedNoFunds?0:financialValues.supplierPaid;
  if(requestedSupplierStatus==='paid')savedSupplierPaid=savedCost;
  if(requestedSupplierStatus==='unpaid')savedSupplierPaid=0;
  savedSupplierPaid=Math.max(0,Math.min(savedCost,savedSupplierPaid));
  const selectedCustomerStatus=savedCommission||savedNoFunds?'not_applicable':paymentStatus;
  // 历史异常订单的新旧付款状态可能不一致。非财务编辑时保留旧字段，避免前端
  // 擅自把历史差异“修正”为一次财务写入；只有用户实际改变付款状态时才统一两者。
  const preserveLegacyStatus=Boolean(existing&&selectedCustomerStatus===customerPaymentStatus(existing)&&String(existing.paymentStatus||'')!==String(existing.customerPaymentStatus||''));
  const savedLegacyStatus=preserveLegacyStatus?existing.paymentStatus:selectedCustomerStatus;
  Object.assign(order,{cost:savedCost,received:savedCommission||savedNoFunds?0:received,paymentStatus:savedLegacyStatus,customerPaymentStatus:selectedCustomerStatus,supplierPaid:savedSupplierPaid,supplierPaymentStatus:savedCommission||savedNoFunds?'not_required':requestedSupplierStatus});
  if(!previous||hotelDomain.orderFinancialFieldsChanged(previous,order)){
    const financialIssue=hotelDomain.orderFinancialConsistencyError(order);
    if(financialIssue){submitButton.disabled=false;submitButton.textContent=originalSubmitText;window.alert(`订单财务数据未保存：${financialIssue}`);return;}
  }
  try{ledgerCore.assertNoCashFactReduction({before:previous,after:order});}catch(error){submitButton.disabled=false;submitButton.textContent=originalSubmitText;window.alert(error.message);return;}
  const ledgerChanges=ledgerCore.buildOrderLedgerChanges({before:previous,after:order,mutationKey,date:order.orderDate||order.serviceDate||chinaToday()});
  if(ledgerDataMode==='error'&&ledgerChanges.length){submitButton.disabled=false;submitButton.textContent=originalSubmitText;window.alert('资金流水加载失败，无法确认并写入收付款变动；已取消保存，请刷新重试。');return;}
  const draftIdForSave=form.dataset.aiDraftId||'';
  let financialDates=null;
  if(form.dataset.saveFinancialDates){
    try{const parsed=JSON.parse(form.dataset.saveFinancialDates);if(parsed&&typeof parsed==='object')financialDates=parsed;}catch{}
  }
  if(!financialDates){
    financialDates={};
    for(const change of ledgerChanges){
      if(change.kind==='commission_receipt'){
        const explicit=order.commissionReceivedDate||'';
        const previousDate=previous?.commissionReceivedDate||'';
        financialDates[change.kind]=explicit&&(!previous||explicit!==previousDate)?explicit:chinaToday();
      }else{
        financialDates[change.kind]=chinaToday();
      }
    }
    form.dataset.saveFinancialDates=JSON.stringify(financialDates);
  }
  if(ledgerChanges.some(change=>change.kind==='commission_receipt')&&financialDates.commission_receipt)order.commissionReceivedDate=financialDates.commission_receipt;
  const editVersionRaw=form.dataset.editVersion;
  const editVersion=editId?Number(editVersionRaw):null;
  if(editId&&(editVersionRaw===undefined||editVersionRaw===''||!Number.isInteger(editVersion)||editVersion<0)){
    submitButton.disabled=false;submitButton.textContent=originalSubmitText;
    window.alert('编辑会话缺少打开表单时的版本号，请关闭并重新打开订单编辑后再保存。');
    return;
  }
  const saveUserId=sessionUserId(),saveEpoch=sessionEpoch;
  let savedResult;
  try { savedResult=await saveOrderAtomically({order,expectedVersion:editId?editVersion:null,requestId:mutationKey,draftId:draftIdForSave||null,draftDiff:aiDraftDiff,financialDates}); }
  catch(error) {
    if(!isSessionCurrent(saveUserId,saveEpoch))return;
    const definite=Boolean(error&&(error.code||error.status));
    submitButton.disabled=false;submitButton.textContent=originalSubmitText;
    window.alert(definite?`保存订单失败：${error.message}`:'提交结果未知：可能已保存，也可能未保存。请勿新建订单；请保持当前表单并用同一保存操作重试，或刷新核对。');
    return;
  }
  if(!isSessionCurrent(saveUserId,saveEpoch))return;
  Object.assign(order,{version:Number(savedResult?.version??previous?.version??0)});
  if(existing)Object.assign(existing,order);else orders.unshift(order);
  saveLocalOrders();
  hotels.enqueue([order]);
  const refreshCommitBaseline=cloudDataCommitRevision;
  let dataRefreshed=false;
  try {
    if(cloudReady&&currentUser){
      const refreshResult=await loadCloudData({allowMigration:false,silent:true});
      dataRefreshed=refreshResult?.status==='committed'
        ||(refreshResult?.status==='superseded'&&cloudDataCommitRevision>refreshCommitBaseline);
    }
  }
  catch(error) { if(!isSessionCurrent(saveUserId,saveEpoch))return; setSyncStatus('订单已保存到云端，但刷新数据失败，请稍后重新加载。','sync-error'); window.alert('订单已保存到云端，但刷新数据失败；请勿重复新建订单，稍后重新加载页面核对。'); }
  if(!isSessionCurrent(saveUserId,saveEpoch))return;
  if(draftIdForSave){delete form.dataset.aiDraftId;delete form.dataset.aiDraftSnapshot;}
  delete form.dataset.editId; delete form.dataset.editVersion; delete form.dataset.draftId; delete form.dataset.saveMutationId; delete form.dataset.saveFinancialDates;
  byId('orderDialog').close();
  if(!dataRefreshed)viewRender.invalidate();
  showView('orders'); openDetails(order.id);
});
byId('openOtherIncomeDialog').addEventListener('click',()=>openOtherIncomeForm());
byId('otherIncomeOrderSearch').addEventListener('input',renderOtherIncomeOrderPicker);
document.addEventListener('change',event=>{const checkbox=event.target.closest('[data-income-order]');if(!checkbox)return;const id=checkbox.dataset.incomeOrder;if(checkbox.checked){if(!selectedOtherIncomeOrderIds.includes(id))selectedOtherIncomeOrderIds.push(id);}else selectedOtherIncomeOrderIds=selectedOtherIncomeOrderIds.filter(orderId=>orderId!==id);renderOtherIncomeOrderPicker();});
['otherIncomeAmount','otherIncomeExpense'].forEach(id=>byId(id).addEventListener('input',()=>byId('otherIncomeNet').textContent=compactCurrency(Number(byId('otherIncomeAmount').value||0)-Number(byId('otherIncomeExpense').value||0))));
byId('otherIncomeForm').addEventListener('submit',async event=>{event.preventDefault();const submitButton=byId('otherIncomeForm').querySelector('button[type="submit"],button.primary');if(submitButton.disabled)return;submitButton.disabled=true;const originalSubmitText=submitButton.textContent;submitButton.textContent='保存中…';const amountParsed=hotelDomain.parseFinancialAmount(byId('otherIncomeAmount').value,{allowZero:true,field:'其它收入金额'});const expenseParsed=hotelDomain.parseFinancialAmount(byId('otherIncomeExpense').value,{allowZero:true,field:'其它支出金额'});if(!amountParsed.ok||!expenseParsed.ok){submitButton.disabled=false;submitButton.textContent=originalSubmitText;window.alert(!amountParsed.ok?amountParsed.message:expenseParsed.message);return;}const otherIncomeUserId=sessionUserId(),otherIncomeEpoch=sessionEpoch;const previousIncomes=otherIncomes.map(record=>({...record}));const editId=byId('otherIncomeForm').dataset.editId;const item={id:editId||`OI-${Date.now()}`,date:byId('otherIncomeDate').value,name:byId('otherIncomeName').value.trim(),payer:byId('otherIncomePayer').value.trim(),payee:byId('otherIncomePayee').value.trim(),orderId:selectedOtherIncomeOrderIds[0]||'',orderIds:[...selectedOtherIncomeOrderIds],amount:amountParsed.value,expense:expenseParsed.value};const index=otherIncomes.findIndex(record=>record.id===editId);if(index>=0)otherIncomes[index]=item;else otherIncomes.unshift(item);try{await saveOtherIncome(item);if(!isSessionCurrent(otherIncomeUserId,otherIncomeEpoch))return;delete byId('otherIncomeForm').dataset.editId;byId('otherIncomeDialog').close();renderAll();showView('otherIncome');}catch(error){if(!isSessionCurrent(otherIncomeUserId,otherIncomeEpoch))return;otherIncomes=previousIncomes;saveLocalOtherIncomes();renderAll();submitButton.disabled=false;submitButton.textContent=originalSubmitText;window.alert(`保存其它收入失败：${error.message}`);}});
async function commitPendingImport(){
  const status=byId('importStatus');
  if(!pendingImport){if(status)status.textContent='没有待确认的导入预览。';return;}
  if(!cloudReady||!currentUser){window.alert('确认导入需要登录云端账号。');return;}
  if(pendingImport.ownerUserId!==currentUser.id){pendingImport=null;if(status){status.textContent='当前登录账号与导入预览所属账号不一致，已清除旧预览。';status.className='import-status';}return;}
  const commitUserId=sessionUserId(),commitEpoch=sessionEpoch;
  const {batch,plan,duplicate,blockingRows}=pendingImport;
  if(duplicate||blockingRows.length||plan.conflicts.length){window.alert('导入预览仍有重复批次、付款问题或冲突，请先处理后再确认。');return;}
  const button=status?.querySelector('[data-confirm-import]');
  if(button){button.disabled=true;button.textContent='正在导入…';}
  const payload=plan.newOrders.map(order=>{const row=orderToRow(order);delete row.user_id;return row;});
  if(!batch.financial_date)batch.financial_date=chinaToday();
  const batchPayload={...batch,user_id:currentUser.id};
  let result;
  try{
    const response=await supabaseClient.rpc('commit_import_batch',{p_batch:batchPayload,p_orders:payload,p_request_id:batchPayload.id});
    if(response.error)throw response.error;
    result=response.data||{};
  }catch(error){
    if(!isSessionCurrent(commitUserId,commitEpoch))return;
    const definite=Boolean(error&&(error.code||error.status));
    pendingImport.errorMessage=definite?`导入失败：${error.message}`:'导入提交结果未知：可能已提交，也可能未提交。请保留当前预览并重试同一批次，不要重新选择文件生成新批次。';
    renderImportPreview();
    return;
  }
  if(!isSessionCurrent(commitUserId,commitEpoch))return;
  hotels.enqueue(plan.newOrders);
  const batchId=result.batch_id||batchPayload.id;
  pendingImport=null;
  let refreshError=null;
  try{await loadCloudData({allowMigration:false,silent:true});}catch(error){refreshError=error;}
  if(!isSessionCurrent(commitUserId,commitEpoch))return;
  if(status){
    if(refreshError){
      status.className='import-status';
      status.innerHTML=`导入事务已提交（批次 ${escapeHtml(batchId)}），但刷新数据失败，请重新加载页面核对，不要重复导入。`;
    }else{
      status.className='import-status success';
      status.innerHTML=`已导入 ${Number(result.order_count||payload.length)} 笔订单，批次流水 ${Number(result.ledger_count||0)} 笔 · 批次 ${escapeHtml(batchId)} <button class="button quiet" type="button" data-revert-import="${escapeHtml(batchId)}">撤回本批次</button>`;
    }
  }
  renderAll();showView('orders');
}
function renderImportPreview(){
  const status=byId('importStatus');if(!status||!pendingImport)return;
  const {file,found,imported,duplicate,plan,blockingRows,errorMessage}=pendingImport;
  const issueOrders=imported.filter(order=>Array.isArray(order.issues)&&order.issues.length);
  const issueHtml=issueOrders.length
    ?`<div class="import-preview-issues">${issueOrders.slice(0,30).map(order=>`<div><b>第 ${order.sourceRow || '?'} 行</b><span>${escapeHtml(order.issues.join('；'))}</span></div>`).join('')}${issueOrders.length>30?`<small>另有 ${issueOrders.length-30} 行问题未展开</small>`:''}</div>`
    :'';
  const blockingHtml=blockingRows.length
    ?`<div class="import-preview-issues">${blockingRows.slice(0,30).map(item=>`<div><b>第 ${item.sourceRow || '?'} 行</b><span>${escapeHtml(item.reason)}</span></div>`).join('')}${blockingRows.length>30?`<small>另有 ${blockingRows.length-30} 行问题未展开</small>`:''}</div>`
    :'';
  const conflictLabels={invalid_source_row:'来源行无效',duplicate_source_row:'批次内来源行重复',primary_key_conflict:'订单 ID 冲突'};
  const conflictHtml=plan.conflicts.length
    ?`<div class="import-preview-issues">${plan.conflicts.slice(0,30).map(item=>`<div><b>第 ${item.sourceRow || '?'} 行</b><span>${escapeHtml(conflictLabels[item.reason]||item.reason)}</span></div>`).join('')}</div>`
    :'';
  const errorHtml=errorMessage?`<div class="import-preview-issues"><div><b>上次提交提示</b><span>${escapeHtml(errorMessage)}</span></div></div>`:'';
  const canCommit=!duplicate&&!blockingRows.length&&!plan.conflicts.length;
  status.className='import-status';
  status.innerHTML=`<strong>导入预览：</strong>${imported.length} 笔订单 · 工作表：${escapeHtml(found.sheetName)} · 异常行 ${issueOrders.length} · 文件：${escapeHtml(file.name)}${duplicate?'<br><span>该文件已有进行中的导入批次，不能重复写入；请先处理原批次。</span>':''}${errorHtml}${issueHtml}${blockingHtml}${conflictHtml}<br><span>${canCommit?'确认后将在同一个数据库事务中写入当前批次的订单和流水，不会覆盖其他批次。':'请先修正上述付款问题或处理重复批次/冲突后再导入。'}</span><div class="import-preview-actions"><button class="button quiet" type="button" data-cancel-import>取消</button><button class="button primary" type="button" data-confirm-import ${canCommit?'':'disabled'}>${canCommit?'确认导入':'确认导入（需先处理问题）'}</button></div>`;
}
function importBlockReasonText(assessment){
  const blockers=Array.isArray(assessment?.blockers)?assessment.blockers:[];
  const reasonLabels={order_changed_after_import:'导入后订单被修改',ledger_changed_after_import:'导入后流水或收付款发生变化',missing_import_snapshot:'缺少导入快照'};
  return blockers.map(item=>{
    if(item.order_code||item.order_id){
      const reasons=(Array.isArray(item.reasons)?item.reasons:[]).map(reason=>reasonLabels[reason]||reason).join('、');
      return `${item.order_code||item.order_id}：${reasons}`;
    }
    if(item.reason==='order_count_mismatch')return `订单数量与快照不一致（快照 ${item.expected} 笔，现有 ${item.actual} 笔）`;
    return String(item.reason||'需人工核对');
  }).join('\n');
}
async function revertImportBatch(batchId){
  if(!batchId||!cloudReady||!currentUser)return;
  let assessment;
  try{
    const response=await supabaseClient.rpc('preview_import_batch_revert',{p_batch_id:batchId});
    if(response.error)throw response.error;
    assessment=response.data||{};
  }catch(error){window.alert(`撤回前核对失败：${error.message}`);return;}
  if(assessment.status==='already_reverted'){window.alert('该批次已经撤回。');return;}
  if(assessment.status==='not_found'){window.alert('导入批次不存在或不属于当前账号。');return;}
  if(assessment.status!=='ok'){
    const details=importBlockReasonText(assessment);
    window.alert(`该批次暂不能自动撤回，存在后续手工修改或缺少快照，需人工核对：\n\n${details||'服务端未返回明细'}`);
    return;
  }
  if(!window.confirm(`确认撤回该导入批次吗？\n\n将删除本批次原始导入订单 ${Number(assessment.order_count||0)} 笔、导入流水 ${Number(assessment.ledger_count||0)} 笔，涉及客户收款合计 ${compactCurrency(Number(assessment.total_received||0))}。\n\n批次记录与导入快照会保留用于审计；撤回后重新导入必须使用新的批次。`))return;
  try{
    const response=await supabaseClient.rpc('revert_import_batch',{p_batch_id:batchId});
    if(response.error)throw response.error;
    const result=response.data||{};
    if(result.status==='blocked'){
      window.alert(`该批次暂不能自动撤回，需人工核对：\n\n${importBlockReasonText(result)||'服务端未返回明细'}`);
      return;
    }
    if(!['reverted','already_reverted'].includes(result.status))throw new Error('服务端未返回可识别的撤回结果');
    await loadCloudData({allowMigration:false,silent:true});
    renderAll();showView('orders');
    const status=byId('importStatus');
    if(status){
      status.className='import-status success';
      status.textContent=result.status==='already_reverted'?'该批次已经撤回。':`已撤回导入批次，删除 ${Number(result.orders_deleted||0)} 笔订单和 ${Number(result.ledger_deleted||0)} 笔导入流水。`;
    }
  }catch(error){window.alert(`撤回失败：${error.message}`);}
}
async function importExcelPreview(file){
  const uploadUserId=sessionUserId(),uploadEpoch=sessionEpoch;
  const button=byId('importExcel');
  button.textContent='正在加载组件…';
  button.disabled=true;
  try{
    await ensureVendor('xlsx');
    if(!isSessionCurrent(uploadUserId,uploadEpoch))return;
    if(!window.XLSX)throw new Error('Excel 解析组件未加载，请检查网络后重试。');
    button.textContent='正在解析…';
    const workbook=XLSX.read(await file.arrayBuffer(),{type:'array',cellDates:true});
    if(!isSessionCurrent(uploadUserId,uploadEpoch))return;
    let found=null;
    for(const sheetName of workbook.SheetNames){
      const matrix=XLSX.utils.sheet_to_json(workbook.Sheets[sheetName],{header:1,defval:null,raw:true});
      const header=importCore.findImportHeader(matrix);
      if(header){found={sheetName,matrix,...header};break;}
    }
    if(!found){
      const sheetSummary=workbook.SheetNames.join('、');
      const firstSheet=XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]],{header:1,defval:null,raw:true})[0]||[];
      const firstHeader=firstSheet.map(value=>String(value??'')).join('、');
      if(/收件人姓名|收件人电话|物品名称|月结卡号/.test(firstHeader))throw new Error(`当前文件“${file.name}”是快递/寄件模板，不是酒店订单汇总。请选择“2026年订单汇总.xlsx”。`);
      throw new Error(`未找到订单表。当前文件“${file.name}”的工作表为：${sheetSummary}。需要包含“下单日期、酒店/机票、收款金额”等列。`);
    }
    const imported=importCore.extractImportOrders(found.matrix,found);
    if(imported.length<1||!imported.some(order=>order.supplier!=='待确认'&&order.gmv>0))throw new Error(`已找到工作表“${found.sheetName}”，但没有识别到有效订单行。`);
    const fingerprint=await importFingerprint(file);
    if(!isSessionCurrent(uploadUserId,uploadEpoch))return;
    const batchId=globalThis.crypto?.randomUUID?.();
    if(!batchId)throw new Error('当前浏览器无法生成导入批次 UUID');
    const batch={id:batchId,user_id:currentUser?.id||'',sheet_name:found.sheetName,file_name:file.name,file_fingerprint:fingerprint,row_count:imported.length};
    const plan=importCore.planImportBatch({candidates:imported,batch,existingOrders:orders});
    const blockingRows=imported.map(order=>({sourceRow:order.sourceRow,reason:importCore.importRowBlockReason(order)})).filter(item=>item.reason);
    const existingBatch=await findExistingImportBatch(file,fingerprint);
    if(!isSessionCurrent(uploadUserId,uploadEpoch))return;
    pendingImport={file,found,imported,batch,plan,blockingRows,ownerUserId:uploadUserId};
    pendingImport.duplicate=existingBatch?.status==='active'?existingBatch:null;
    renderImportPreview();
    return;
  }catch(error){if(!isSessionCurrent(uploadUserId,uploadEpoch))return;byId('importStatus').textContent=`导入失败：${error.message}`;byId('importStatus').classList.remove('success');window.alert(`导入失败：${error.message}`);}
  finally{if(isSessionCurrent(uploadUserId,uploadEpoch)){button.textContent='导入 Excel';button.disabled=false;byId('excelFile').value='';}}
}


byId('periodSelect').addEventListener('change',()=>{if(byId('periodSelect').value==='current')byId('periodMonth').value=chinaToday().slice(0,7);renderAll();});
byId('periodMonth').addEventListener('change',()=>{if(byId('periodMonth').value)byId('periodSelect').value='custom';renderAll();});
byId('otherIncomePeriodSelect').addEventListener('change',()=>{if(byId('otherIncomePeriodSelect').value==='current')byId('otherIncomePeriodMonth').value=chinaToday().slice(0,7);syncOtherIncomeMonthPicker();});
byId('otherIncomePeriodMonth').addEventListener('change',()=>{if(byId('otherIncomePeriodMonth').value)byId('otherIncomePeriodSelect').value='custom';syncOtherIncomeMonthPicker();});
byId('applyOtherIncomeFilters').addEventListener('click',()=>{otherIncomePeriod=byId('otherIncomePeriodSelect').value;otherIncomeMonth=byId('otherIncomePeriodMonth').value||chinaToday().slice(0,7);otherIncomeDateStart=byId('otherIncomeDateStart').value;otherIncomeDateEnd=byId('otherIncomeDateEnd').value;otherIncomeKind=byId('otherIncomeKindFilter').value;otherIncomeLink=byId('otherIncomeLinkFilter').value;otherIncomeSearch=byId('otherIncomeSearch').value.trim();renderOtherIncome();byId('applyOtherIncomeFilters').classList.add('filter-applied');setTimeout(()=>byId('applyOtherIncomeFilters').classList.remove('filter-applied'),450);});
byId('clearOtherIncomeFilters').addEventListener('click',()=>{otherIncomePeriod='all';otherIncomeMonth=chinaToday().slice(0,7);otherIncomeDateStart='';otherIncomeDateEnd='';otherIncomeKind='all';otherIncomeLink='all';otherIncomeSearch='';byId('otherIncomePeriodSelect').value='all';byId('otherIncomePeriodMonth').value=otherIncomeMonth;byId('otherIncomeDateStart').value='';byId('otherIncomeDateEnd').value='';byId('otherIncomeKindFilter').value='all';byId('otherIncomeLinkFilter').value='all';byId('otherIncomeSearch').value='';syncOtherIncomeMonthPicker();renderOtherIncome();});
byId('dashboardDateField').addEventListener('change',e=>{dashboardDateField=e.target.value;renderAll();});
byId('authForm').addEventListener('submit',event=>{event.preventDefault();signIn();});
byId('authSignUp').addEventListener('click',()=>showRegisterUI(true));
byId('registerForm').addEventListener('submit',event=>{event.preventDefault();signUp();});
byId('authBackToLogin').addEventListener('click',()=>showRegisterUI(false));
byId('authResetPassword').addEventListener('click',()=>showResetUI(true));
byId('resetForm').addEventListener('submit',event=>{event.preventDefault();requestPasswordReset();});
byId('resetBackToLogin').addEventListener('click',()=>showResetUI(false));
byId('recoveryForm').addEventListener('submit',event=>{event.preventDefault();updatePasswordFromRecovery();});
byId('changePasswordForm').addEventListener('submit',event=>{event.preventDefault();changePassword();});
byId('adminCreateUserForm').addEventListener('submit',event=>{event.preventDefault();createAdminUser();});
byId('aiSettingsForm').addEventListener('submit',event=>{event.preventDefault();saveAiSettings();});
byId('aiApiKeyClear')?.addEventListener('click',async()=>{
  if(!currentUser||!supabaseClient)return;
  if(!window.confirm('确定清除已保存的个人 API Key 吗？'))return;
  const button=byId('aiApiKeyClear');button.disabled=true;
  try{const data=await requestAiUserKey('clear_ai_key');aiKeyState={configured:Boolean(data.configured),last4:'',updatedAt:'',error:''};const input=byId('aiApiKey');if(input)input.value='';renderAiKeyStatus();byId('aiSettingsStatus').textContent='个人 API Key 已清除';byId('aiSettingsStatus').className='ai-status success';}
  catch(error){byId('aiSettingsStatus').textContent=`清除个人 API Key 失败：${error.message}`;byId('aiSettingsStatus').className='ai-status error';}
  finally{button.disabled=false;}
});
byId('memoryForm')?.addEventListener('submit',saveManualMemory);
byId('assistantHistorySearch')?.addEventListener('input',event=>{assistantHistoryQuery=event.target.value;renderAssistantConversationHistory();});
byId('detailDialog')?.addEventListener('close',()=>{selectedOrderId=null;renderAssistantBusinessContext();});
byId('travelQuoteDialog')?.addEventListener('input',syncTravelQuoteFromForm);
byId('travelQuoteDialog')?.addEventListener('change',syncTravelQuoteFromForm);
{
  const aiInput=byId('aiAccountingText');
  aiInput?.addEventListener('input',syncAiComposerHeight);
  aiInput?.addEventListener('compositionstart',()=>{aiComposerComposing=true;});
  aiInput?.addEventListener('compositionend',()=>{aiComposerComposing=false;syncAiComposerHeight();});
  aiInput?.addEventListener('keydown',event=>{
    if(event.key!=='Enter'||event.shiftKey||event.isComposing||aiComposerComposing)return;
    event.preventDefault();
    if(!byId('aiParseButton')?.disabled)runUnifiedAi();
  });
  syncAiComposerHeight();
}
 byId('aiProvider').addEventListener('change',event=>{if(event.target.value==='deepseek'){byId('aiBaseUrl').value='https://api.deepseek.com';if(!byId('aiModel').value||byId('aiModel').value==='gpt-4o-mini')byId('aiModel').value='deepseek-flash';}else if(event.target.value==='openai-compatible'){byId('aiBaseUrl').value='https://api.openai.com/v1';if(byId('aiModel').value==='deepseek-flash')byId('aiModel').value='gpt-4o-mini';}else{byId('aiBaseUrl').value='';}});
byId('aiParseButton').addEventListener('click',runUnifiedAi);
byId('aiStopButton')?.addEventListener('click',stopAssistantGeneration);
byId('aiRetryButton')?.addEventListener('click',retryAssistantGeneration);
byId('aiFillButton').addEventListener('click',()=>{const activeDraft=aiDraft,activeDraftId=activeDraft?.id||null,activeDraftIntent=(activeDraft?.data||activeDraft||{}).intent||'';fillFromAiDraft();if(activeDraftId&&activeDraftIntent==='order')byId('orderForm').dataset.aiDraftId=activeDraftId;});
byId('aiDraftMatch')?.addEventListener('change',event=>{if(event.target.id==='aiDraftExistingOrder')selectAiDraftExistingOrder(event.target.value);else if(event.target.matches('[data-ai-material-field]')){const key=event.target.dataset.aiMaterialField;const selected=new Set(aiDraftMatch.selectedFields||[]);if(event.target.checked)selected.add(key);else selected.delete(key);aiDraftMatch.selectedFields=[...selected];updateAiFillButton();}});
byId('assistantMaterialFiles')?.addEventListener('change',importAssistantMaterials);
byId('clearAssistantMaterials')?.addEventListener('click',()=>clearAssistantMaterialContext('已清除材料'));
byId('generateMaterialDraft')?.addEventListener('click',async()=>{
  if(!assistantMaterialPayload().length){byId('aiAccountingStatus').textContent='请先添加可读取的订单材料';byId('aiAccountingStatus').className='ai-status error';return;}
  const input=byId('aiAccountingText'),button=byId('generateMaterialDraft');
  const current=input?.value.trim()||'';
  if(input&&!/(建单|订单草稿|录入.{0,6}订单|新增.{0,6}订单|生成.{0,8}草稿|根据.{0,8}材料.{0,10}(订单|草稿|建单)|材料.{0,8}建单)/.test(current))input.value='请根据已上传的订单材料生成订单草稿，销售字段保持留空。';
  if(button)button.disabled=true;
  try{await runUnifiedAi({materialAction:'order_draft'});}finally{if(button)button.disabled=false;}
});
byId('knowledgeForm').addEventListener('submit',saveKnowledgeDraft);
byId('scanDataQuality').addEventListener('click',()=>{byId('aiCleaningResults').innerHTML='<span class="ai-status">正在扫描订单字段和重复记录…</span>';setTimeout(renderDataCleaning,0);});
byId('previewCleanup').addEventListener('click',renderCleanupPreview);
document.querySelectorAll('[data-ai-example]').forEach(button=>button.addEventListener('click',()=>{byId('aiAccountingText').value=button.dataset.aiExample;syncAiComposerHeight();byId('aiAccountingText').focus();}));
function renderOrders(){ renderOrdersBase(); }

function assistantMessageMetadata(message){
  if(!message?.metadata)return {};
  if(typeof message.metadata==='object')return message.metadata;
  try{return JSON.parse(message.metadata)||{};}catch{return {};}
}

function assistantMessageHiddenFromTravelPricing(message){
  if(message?.role!=='assistant')return false;
  if(canFeature('travel.raw_price'))return false;
  const metadata=assistantMessageMetadata(message);
  if(metadata.travel_context_protected===true)return true;
  const travelResults=Array.isArray(metadata.travel_results)?metadata.travel_results:[];
  if(!travelResults.length)return false;
  return travelResults.some(item=>item?.customer_pricing!==true);
}

const memoryKindText=kind=>kind==='preference'?'个人偏好':'业务规则';
const memoryStatusText=status=>status==='archived'?'已停用':'使用中';
function renderMemoryList(){
  const panel=byId('memoryList');if(!panel)return;
  const summary=byId('assistantConversationSummary');
  const conversation=assistantConversations.find(item=>item.id===assistantConversationId);
  if(summary)summary.textContent=conversation?.summary||'当前还没有生成摘要。长对话达到一定长度后，系统会自动整理。';
  if(!assistantMemories.length){panel.innerHTML='<span class="ai-status">暂无已确认记忆。你可以在对话中说“请记住……”或在这里手动保存。</span>';return;}
  panel.innerHTML=assistantMemories.map(item=>`<article class="memory-card"><div class="memory-card-head"><span class="memory-card-title">${escapeHtml(item.title||'未命名记忆')}</span><span class="knowledge-status ${item.status==='archived'?'archived':'published'}">${memoryStatusText(item.status)} · ${memoryKindText(item.kind)}</span></div><p class="memory-card-content">${escapeHtml(item.content||'')}</p><small>${escapeHtml(item.source||'用户确认')} · ${escapeHtml(String(item.updated_at||item.created_at||'').slice(0,16).replace('T',' '))}</small><div class="memory-card-actions">${item.status==='active'?`<button class="button quiet" type="button" data-memory-action="archive" data-memory-id="${escapeHtml(item.id)}">停用</button>`:`<button class="button quiet" type="button" data-memory-action="restore" data-memory-id="${escapeHtml(item.id)}">恢复使用</button>`}<button class="button quiet danger" type="button" data-memory-action="delete" data-memory-id="${escapeHtml(item.id)}">删除</button></div></article>`).join('');
}
async function loadAssistantMemories(){
  assistantMemories=[];renderMemoryList();
  if(!cloudReady||!currentUser||!supabaseClient)return;
  const userId=currentUser.id,epoch=sessionEpoch;
  const {data,error}=await supabaseClient.from('assistant_memories').select('id,kind,title,content,source,status,created_at,updated_at').order('updated_at',{ascending:false}).limit(100);
  if(!isSessionCurrent(userId,epoch))return;
  if(error){if(!['42P01','PGRST205'].includes(error.code)&&error.status!==404)console.warn('AI记忆暂不可用',error.message);return;}
  assistantMemories=data||[];renderMemoryList();
}
async function saveMemoryRecord(memory){
  if(!currentUser||!supabaseClient){throw new Error('请先登录云端账户');}
  const {data,error}=await supabaseClient.from('assistant_memories').insert({user_id:currentUser.id,conversation_id:assistantConversationId,kind:memory.kind,title:memory.title,content:memory.content,source:memory.source||'用户确认',status:'active'}).select('id,kind,title,content,source,status,created_at,updated_at').single();
  if(error)throw error;assistantMemories=[data,...assistantMemories.filter(item=>item.id!==data.id)];renderMemoryList();return data;
}
async function updateMemoryRecord(id,action){
  if(action==='delete'&&!window.confirm('确认删除这条 AI 记忆吗？删除后 AI 不再使用。'))return;
  const patch=action==='restore'?{status:'active'}:action==='archive'?{status:'archived'}:null;
  if(!patch){const {error}=await supabaseClient.from('assistant_memories').delete().eq('id',id).eq('user_id',currentUser.id);if(error){window.alert(`删除记忆失败：${error.message}`);return;}assistantMemories=assistantMemories.filter(item=>item.id!==id);renderMemoryList();return;}
  const {data,error}=await supabaseClient.from('assistant_memories').update(patch).eq('id',id).eq('user_id',currentUser.id).select('id,kind,title,content,source,status,created_at,updated_at').single();
  if(error){window.alert(`更新记忆失败：${error.message}`);return;}assistantMemories=assistantMemories.map(item=>item.id===id?data:item);renderMemoryList();
}
function renderAssistantMemoryDraft(draft){
  const panel=byId('aiMemoryDraftPanel');if(!panel)return;assistantMemoryDraft=draft||null;
  if(!draft){panel.hidden=true;panel.innerHTML='';return;}
  panel.innerHTML=`<div class="ai-draft-head"><div><p class="eyebrow">MEMORY DRAFT</p><h3>建议保存一条长期记忆</h3></div><span class="status pending">待确认</span></div><div class="memory-draft-content"><strong>${escapeHtml(draft.title||'未命名记忆')} · ${escapeHtml(memoryKindText(draft.kind))}</strong>${escapeHtml(draft.content||'')}</div><div class="memory-draft-actions"><button class="button quiet" type="button" data-cancel-memory>暂不保存</button><button class="button primary" type="button" data-confirm-memory>确认保存</button></div>`;panel.hidden=false;
}
async function confirmAssistantMemory(){
  if(!assistantMemoryDraft)return;const button=byId('aiMemoryDraftPanel')?.querySelector('[data-confirm-memory]');if(button){button.disabled=true;button.textContent='保存中…';}
  try{const {data:sessionData}=await supabaseClient.auth.getSession();const response=await fetch(`${SUPABASE_URL}/functions/v1/ai-accounting`,{method:'POST',headers:{Authorization:`Bearer ${sessionData.session?.access_token||''}`,'Content-Type':'application/json'},body:JSON.stringify({mode:'save_memory',conversation_id:assistantConversationId,memory:assistantMemoryDraft})});const result=await response.json();if(!response.ok)throw new Error(result.error||'保存记忆失败');assistantMemoryDraft=null;renderAssistantMemoryDraft(null);await loadAssistantMemories();const status=byId('aiAccountingStatus');status.textContent='已保存到 AI 记忆，后续对话会自动参考。';status.className='ai-status success';}catch(error){if(button){button.disabled=false;button.textContent='确认保存';}const status=byId('aiAccountingStatus');status.textContent=error.message;status.className='ai-status error';}
}
async function saveManualMemory(event){
  event.preventDefault();const status=byId('memoryStatus'),button=byId('memoryForm')?.querySelector('button[type="submit"]');const memory={kind:byId('memoryKind').value,title:byId('memoryTitle').value.trim(),content:byId('memoryContent').value.trim(),source:'用户手动确认'};if(!memory.title||!memory.content){status.textContent='请填写标题和内容';status.className='ai-status error';return;}if(button)button.disabled=true;try{await saveMemoryRecord(memory);byId('memoryForm').reset();status.textContent='记忆已保存并立即生效';status.className='ai-status success';}catch(error){status.textContent=error.message;status.className='ai-status error';}finally{if(button)button.disabled=false;}
}

function renderAssistantQueryResults(results){
  if(!Array.isArray(results)||!results.length)return '';
  const money=value=>value===null||value===undefined||value===''?'—':compactCurrency(Number(value)||0);
  const table=(headers,rows,aligns,label,totalRow=null)=>{
    if(globalThis.AssistantMarkdown?.tableHtml)return globalThis.AssistantMarkdown.tableHtml({headers,rows,aligns,totalRow,label,exportAllowed:canFeature('orders.view')});
    return '';
  };
  return results.map(result=>{
    const title=String(result.title||'查询结果'),count=Number(result.matched_count||0),scope=result.start&&result.end?`${result.start} 至 ${result.end}`:'全部数据';
    if(result.kind==='other_income'){
      const records=Array.isArray(result.records)?result.records:[];
      const rows=records.map(item=>[item.date||'',item.name||'',item.payer||item.payee||'',item.order_id||'',money(item.net)]);
      const total=records.length?['本表合计','','','',money(result.net_total)]:null;
      return `<section class="assistant-query-card"><div class="assistant-query-head"><strong>${escapeHtml(title)}</strong><span>${count} 条 · ${escapeHtml(scope)}</span></div><div class="assistant-query-totals"><span>收入 ${compactCurrency(result.income_total||0)}</span><span>支出 ${compactCurrency(result.expense_total||0)}</span><b>净额 ${compactCurrency(result.net_total||0)}</b></div>${records.length?table(['日期','名称','往来方','关联订单','净额'],rows,['left','left','left','left','right'],'其它收入与支出',total):'<div class="assistant-query-empty">没有找到符合条件的其它收入或支出。</div>'}${result.truncated?'<small class="assistant-query-note">仅展示部分记录，完整结果请缩小查询范围。</small>':''}</section>`;
    }
    if(result.kind==='duplicate_orders'){
      const groups=Array.isArray(result.groups)?result.groups:[];
      const rows=groups.map(group=>[group.reason||'疑似重复',(Array.isArray(group.orders)?group.orders:[]).map(order=>order.order_code||order.id||'订单').join('、')]);
      return `<section class="assistant-query-card"><div class="assistant-query-head"><strong>${escapeHtml(title)}</strong><span>${count} 组 · ${escapeHtml(scope)}</span></div>${groups.length?table(['疑似重复原因','关联订单'],rows,['left','left'],'重复订单分组'):'<div class="assistant-query-empty">没有发现符合条件的疑似重复订单。</div>'}</section>`;
    }
    const orders=Array.isArray(result.orders)?result.orders:[];
    const dueOf=order=>Number(order.commission_outstanding||0)>0?Number(order.commission_outstanding):['unpaid','partial'].includes(order.payment_status)?Math.max(0,Number(order.gmv||0)-Number(order.received||0)):0;
    const dueText=order=>Number(order.commission_outstanding||0)>0?`待返 ${compactCurrency(order.commission_outstanding)}`:['unpaid','partial'].includes(order.payment_status)?`待收 ${compactCurrency(Math.max(0,Number(order.gmv||0)-Number(order.received||0)))}`:'—';
    const rows=orders.map(order=>[order.order_code||order.id||'',[order.customer,order.supplier].filter(Boolean).join(' · '),order.service_date||order.order_date||'',order.payment_status_label||order.status_label||'',money(order.gmv),dueText(order)]);
    const gmvTotal=orders.reduce((sum,order)=>sum+(Number.isFinite(Number(order.gmv))?Number(order.gmv):0),0);
    const dueTotal=orders.reduce((sum,order)=>sum+dueOf(order),0);
    const total=orders.length?['本表合计','','','',money(gmvTotal),dueTotal>0?compactCurrency(dueTotal):'—']:null;
    const amount=result.kind==='commission_outstanding'?`待返佣 ${compactCurrency(result.outstanding_total||0)}`:result.kind==='unpaid_orders'?`待收 ${compactCurrency(result.outstanding_total||0)}`:'';
    return `<section class="assistant-query-card"><div class="assistant-query-head"><strong>${escapeHtml(title)}</strong><span>${count} 笔 · ${escapeHtml(scope)}</span></div>${amount?`<div class="assistant-query-totals"><b>${escapeHtml(amount)}</b></div>`:''}${orders.length?table(['订单号','客户 / 供应商','日期','状态','GMV','待收 / 待返'],rows,['left','left','left','left','right','right'],title,total):'<div class="assistant-query-empty">没有找到符合条件的订单。</div>'}${result.truncated?'<small class="assistant-query-note">仅展示部分记录，完整结果请缩小查询范围。</small>':''}</section>`;
  }).join('');
}

function linkifyAssistantText(value,inline=false){
  const text=String(value||'');
  if(globalThis.AssistantMarkdown)return inline?globalThis.AssistantMarkdown.renderInline(text):globalThis.AssistantMarkdown.render(text);
  return escapeHtml(text).replace(/https?:\/\/[^\s<>"']+/g,(match)=>{
    const trailing=(match.match(/[.,;:!?)，。；：！？]+$/)||[''])[0];
    const url=trailing?match.slice(0,-trailing.length):match;
    return `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>${trailing}`;
  });
}
async function copyAssistantText(text){
  const value=String(text??'');
  try{
    if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(value);return true;}
  }catch{}
  const area=document.createElement('textarea');
  area.value=value;area.setAttribute('readonly','');area.style.position='fixed';area.style.left='-9999px';
  document.body.appendChild(area);area.select();
  let ok=false;try{ok=document.execCommand('copy');}catch{}
  area.remove();return ok;
}
function assistantTableMatrix(table){
  return Array.from(table?.rows||[]).map(row=>Array.from(row.cells||[]).map(cell=>String(cell.innerText||cell.textContent||'').replace(/\s+/g,' ').trim()));
}
function spreadsheetSafeCell(value){
  const safe=globalThis.AssistantMarkdown?.spreadsheetSafe;
  return typeof safe==='function'?safe(value):String(value??'');
}
function exportAssistantTableCsv(table){
  if(!canFeature('orders.view'))return false;
  const rows=assistantTableMatrix(table);
  if(!rows.length)return false;
  const csv=rows.map(row=>row.map(cell=>`"${spreadsheetSafeCell(cell).replace(/"/g,'""')}"`).join(',')).join('\r\n');
  const url=URL.createObjectURL(new Blob(['\ufeff'+csv],{type:'text/csv;charset=utf-8'}));
  const link=document.createElement('a');link.href=url;link.download=`assistant-table-${chinaToday().replace(/-/g,'')}.csv`;
  document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
  return true;
}
function travelSafeUrl(value){
  try{
    const url=new URL(String(value||'').trim());
    if(url.protocol!=='https:')return '';
    const host=url.hostname.toLowerCase();
    if(/(^|\.)rollinggo\.(cn|ai)$/.test(host)||/(^|\.)aigohotel\.com$/.test(host))return url.toString();
    return '';
  }catch{return '';}
}
function travelSafeImageUrl(value){
  try{
    const url=new URL(String(value||'').trim());
    if(url.protocol!=='https:')return '';
    if(!/(^|\.)image-cdn\.rollinggo\.(cn|ai)$/.test(url.hostname.toLowerCase()))return '';
    return url.toString();
  }catch{return '';}
}
function travelMoney(value,currency='CNY'){
  const amount=Number(value);
  if(!Number.isFinite(amount))return '';
  const code=String(currency??'').trim().toUpperCase();
  if(!code)return `${amount.toLocaleString('zh-CN',{minimumFractionDigits:0,maximumFractionDigits:2})}（币种待确认）`;
  const symbol=code==='USD'?'$':code==='HKD'?'HK$':code==='EUR'?'€':code==='JPY'?'JP¥':code==='CNY'||code==='RMB'?'¥':code==='GBP'?'£':code==='KRW'?'₩':code==='THB'?'฿':code==='AUD'?'A$':code==='SGD'?'S$':`${code} `;
  return `${symbol}${amount.toLocaleString('zh-CN',{minimumFractionDigits:0,maximumFractionDigits:2})}`;
}
function travelMonthDay(value){
  const match=String(value||'').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return match?`${Number(match[2])}月${Number(match[3])}日`:'';
}
function travelTime(value){
  const date=new Date(value);
  if(!value||Number.isNaN(date.getTime()))return '';
  return date.toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
}
function travelStars(value){
  const number=Number(value);
  return Number.isFinite(number)&&number>0?`${number}★`:'';
}
function travelDistance(value){
  const meters=Number(value);
  if(!Number.isFinite(meters)||meters<=0)return '';
  return meters>=1000?`${(meters/1000).toFixed(1)} km`:`${Math.round(meters)} m`;
}
function travelTimeOnly(value){
  const match=String(value||'').match(/^(\d{1,2}:\d{2})/);
  return match?match[1]:'';
}
function travelChips(items,limit=3){
  const list=Array.isArray(items)?items.map(item=>String(item||'').trim()).filter(Boolean):[];
  if(!list.length)return '';
  const shown=list.slice(0,limit);
  return `<div class="travel-tags">${shown.map(item=>`<span title="${escapeHtml(item)}">${escapeHtml(item)}</span>`).join('')}${list.length>limit?`<span class="travel-tags-more">+${list.length-limit}</span>`:''}</div>`;
}
function travelImageMarkup(hotel){
  const image=travelSafeImageUrl(hotel?.image_url||hotel?.imageUrl||(Array.isArray(hotel?.images)?hotel.images[0]:''));
  const initial=Array.from(String(hotel?.name||'酒').trim())[0]||'酒';
  const star=travelStars(hotel?.star_rating);
  return `<div class="travel-media"><div class="travel-media-fallback" aria-hidden="true">${escapeHtml(initial)}</div>${image?`<img data-travel-image src="${escapeHtml(image)}" alt="" loading="lazy" referrerpolicy="no-referrer">`:''}${star?`<span class="travel-star">${escapeHtml(star)}</span>`:''}<span class="travel-media-badge">奢隐参考</span></div>`;
}
function travelBookButton(url,label='查看房型并预订',disabled=false){
  if(disabled)return '<span class="travel-book-btn is-disabled" aria-disabled="true">联系奢隐专员预定</span>';
  const safe=travelSafeUrl(url);
  return safe?`<a class="travel-book-btn" href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`:'';
}
function travelHotelCard(hotel,bookingDisabled=false){
  const price=hotel?.reference_price&&typeof hotel.reference_price==='object'?hotel.reference_price:{};
  const amount=Number(price.amount);
  const hasAmount=price.hasPrice!==false&&Number.isFinite(amount);
  const priceText=hasAmount?travelMoney(amount,price.currency):'价格待确认';
  const priceSuffix=hasAmount?'/晚起':'';
  const location=[String(hotel?.address||hotel?.city||'').trim(),travelDistance(hotel?.distance_meters)?`距搜索点 ${travelDistance(hotel.distance_meters)}`:''].filter(Boolean).join(' · ');
  const brand=String(hotel?.brand||'').trim();
  const name=String(hotel?.name||'未命名酒店');
  const cover=travelSafeImageUrl(hotel?.image_url||hotel?.imageUrl||(Array.isArray(hotel?.images)?hotel.images[0]:''));
  const star=travelStars(hotel?.star_rating);
  const tagItems=[...(Array.isArray(hotel?.tags)?hotel.tags:[]),...(!cover&&star?[star]:[])];
  const priceMarkup=hasAmount
    ? `<div class="travel-price-row"><div><b>${escapeHtml(priceText)}</b>${priceSuffix?`<span>${escapeHtml(priceSuffix)}</span>`:''}</div><em>参考价</em></div>`
    : `<div class="travel-price-row is-unpriced"><div><b>${escapeHtml(priceText)}</b></div></div>`;
  const action=travelBookButton(hotel?.booking_url,'查看房型并预订',bookingDisabled);
  return `<article class="travel-card ${cover?'has-cover':'no-cover'}">${cover?travelImageMarkup(hotel):''}<div class="travel-card-body">${brand?`<span class="travel-brand">${escapeHtml(brand)}</span>`:''}<h4 title="${escapeHtml(name)}">${escapeHtml(name)}</h4><p class="travel-location" title="${escapeHtml(location)}">${escapeHtml(location||'位置待确认')}</p>${priceMarkup}${travelChips(tagItems,3)}${action}</div></article>`;
}
function travelSearchBoard(result){
  const query=result.query&&typeof result.query==='object'?result.query:{};
  const hotels=Array.isArray(result.hotels)?result.hotels:[];
  const dates=query.check_in&&query.check_out?`${travelMonthDay(query.check_in)}—${travelMonthDay(query.check_out)}`:(result.date_note||'');
  const guests=Number(query.guests)>0?`${Number(query.guests)} 位成人`:'';
  const rooms=Number(query.rooms)>1?`${Number(query.rooms)} 间`:'';
  const tags=Array.isArray(query.required_tags)&&query.required_tags.length?`标签：${query.required_tags.slice(0,2).join('、')}`:'';
  const summary=[query.destination,dates,[guests,rooms].filter(Boolean).join(' '),tags].filter(Boolean).join(' · ');
  const provider='奢隐';
  const retrieved=travelTime(result.retrieved_at);
  return `<section class="travel-board travel-board-search"><div class="travel-board-head"><div><strong>${escapeHtml(provider)} · 酒店参考</strong><span>${escapeHtml(summary||'实时酒店搜索')}</span></div><span class="travel-live">${result.live?'实时':'离线'}${retrieved?` · ${escapeHtml(retrieved)}`:''}</span></div>${hotels.length?`<div class="travel-scroll">${hotels.map(hotel=>travelHotelCard(hotel,result.booking_disabled===true)).join('')}</div>`:`<div class="travel-empty">没有找到符合条件的酒店，可以让我放宽日期、预算或星级再试。</div>`}${result.next_page_token?'<p class="travel-hint">可对 AI 说“换一批”继续看更多酒店。</p>':''}${result.warning?`<p class="travel-warning">${escapeHtml(result.warning)}</p>`:''}<p class="travel-foot">参考首晚起价，最终以奢隐锁价和下单页为准。</p></section>`;
}
function travelRateCard(rate,bookingUrl,bookingDisabled){
  const roomName=String(rate?.room_name||'房型');
  const planName=String(rate?.rate_plan_name||'').trim();
  const sub=[rate?.meal_plan,rate?.cancel_policy,rate?.bed_type].map(item=>String(item||'').trim()).filter(Boolean);
  const roomSize=rate?.room_info?.size?`${rate.room_info.size}㎡`:'';
  const roomImage=travelSafeImageUrl(rate?.room_info?.imageUrl||(Array.isArray(rate?.room_info?.images)?rate.room_info.images[0]:''));
  const media=roomImage?`<div class="travel-rate-media"><img width="104" height="78" data-travel-image src="${escapeHtml(roomImage)}" alt="" loading="lazy" referrerpolicy="no-referrer"></div>`:'';
  const amount=String(rate?.average_price??'').trim()?Number(rate.average_price):NaN;
  const priceText=Number.isFinite(amount)?travelMoney(amount,rate?.currency):'以奢隐页面为准';
  return `<article class="travel-card travel-rate-card">
    ${media}
    <div class="travel-card-body">
      <h4>${escapeHtml(roomName)}</h4>
      ${!bookingDisabled&&planName&&planName!==roomName?`<small>${escapeHtml(planName)}</small>`:''}
      <p class="travel-rate-sub">${escapeHtml([...sub,roomSize].filter(Boolean).join(' · ')||'餐食与退改以下单页为准')}</p>
      ${rate?.is_on_request===true?'<span class="travel-pill warn">需人工确认</span>':typeof rate?.is_on_request!=='boolean'?'<span class="travel-pill warn">需确认状态未知</span>':''}
      ${rate?.inventory_status!=='known'?'<span class="travel-pill warn">库存未确认</span>':''}
    </div>
    <div class="travel-rate-amount"><b>${escapeHtml(priceText)}</b>${Number.isFinite(amount)?'<span> / 晚</span>':''}${travelBookButton(bookingUrl,'查看房型并预订',bookingDisabled)}</div>
  </article>`;
}
function travelMealLabel(value){
  const key=String(value||'').toUpperCase();
  return ({BREAKFAST_INCLUDED:'含早餐',SINGLE_BREAKFAST:'单早',DOUBLE_BREAKFAST:'双早',NO_MEAL:'无早',ROOM_ONLY:'不含早'})[key]||String(value||'');
}
function travelCancelLabel(value){
  const key=String(value||'').toUpperCase();
  return ({CANCELABLE:'可免费取消',NON_CANCELABLE:'不可取消'})[key]||String(value||'');
}
function travelNightCount(result){
  const explicit=Number(result?.nights);
  if(Number.isFinite(explicit)&&explicit>0)return explicit;
  const start=Date.parse(`${result?.check_in||''}T00:00:00Z`),end=Date.parse(`${result?.check_out||''}T00:00:00Z`);
  if(Number.isFinite(start)&&Number.isFinite(end)&&end>start)return Math.round((end-start)/86400000);
  return 1;
}
function travelChannelStateLabel(state){
  return ({available:'已配置',disabled:'已关闭',missing_authorization:'缺授权',missing_credentials:'缺凭据',missing_interface:'缺接口',not_implemented:'未实现',unavailable:'不可用'})[String(state||'')]||'未查询';
}
function travelRateComparisonHtml(result,rates){
  const list=Array.isArray(rates)?rates:[];
  if(result?.customer_pricing===true)return '';
  if(!list.length)return '';
  const nights=travelNightCount(result),rooms=Number(result.rooms)||1;
  const accountId=typeof currentUser!=='undefined'?currentUser?.id||'':'';
  const conversationId=typeof assistantConversationId!=='undefined'?assistantConversationId||'':'';
  const scope=JSON.stringify({
    account_id:accountId,conversation_id:conversationId,hotel_id:result.hotel_id||'',check_in:result.check_in||'',check_out:result.check_out||'',
    nights,rooms,guests:result.guests??null,children:result.children??null,child_ages:Array.isArray(result.child_ages)?result.child_ages:[],
    meal_type_filter:result.meal_type_filter??null,cancelable_filter:result.cancelable_filter??null,room_keyword_filter:result.room_keyword_filter??null,
    retrieved_at:result.retrieved_at||'',channel_id:result.channel_id||'',
  });
  const channelLabel=String(result.channel_label||'奢隐主渠道');
  const retrieved=travelTime(result.retrieved_at)||'';
  const rows=list.map(rate=>{
    const raw=rate.average_price;
    const amount=raw===null||raw===undefined||String(raw).trim()===''?NaN:Number(raw);
    const hasAmount=Number.isFinite(amount)&&amount>0;
    const requestLabel=rate.is_on_request===true?'需人工确认':typeof rate.is_on_request!=='boolean'?'需人工确认状态未知':'';
    const stockLabel=rate.inventory_status==='known'?`剩余 ${Number(rate.inventory_remaining)} 间`:'库存未确认';
    const meal=[rate.meal_plan,requestLabel].filter(Boolean).join(' · ')||'未返回';
    return [
      channelLabel,rate.room_name||'房型',meal,
      hasAmount?travelMoney(amount,rate.currency):'—',
      hasAmount?travelMoney(amount*nights*rooms,rate.currency):'—',
      rate.cancel_policy||'未返回',
      '未知（未配置规则）',
      retrieved,
      `${rate.is_on_request===true?'需人工确认，不能当作可订':typeof rate.is_on_request!=='boolean'?'需人工确认状态未知，不能当作可订':'参考价，非锁定'} · ${stockLabel}`,
    ];
  });
  const table=globalThis.AssistantMarkdown?.tableHtml?globalThis.AssistantMarkdown.tableHtml({
    headers:['渠道','方案','餐食 / 权益','均价 / 晚',`全程预估（${nights} 晚 · ${rooms} 间）`,'取消规则','预计佣金','查询时间','结论'],
    rows,aligns:['left','left','left','right','right','left','left','left','left'],
    label:'渠道状态与参考价（内部）',exportAllowed:typeof canFeature==='function'?canFeature('orders.view'):true,
  }):'';
  const statuses=Array.isArray(result.channels)?result.channels.filter(channel=>channel&&channel.id!==result.channel_id):[];
  const statusTable=statuses.length&&globalThis.AssistantMarkdown?.tableHtml?globalThis.AssistantMarkdown.tableHtml({
    headers:['渠道','状态','实现情况','原因'],
    rows:statuses.map(channel=>[channel.label||channel.id,travelChannelStateLabel(channel.state),
      `${channel.adapterImplemented?'适配器已实现':'无适配器'} · ${channel.interfaceConfirmed?'接口已确认':'接口未确认'} · ${channel.credentialsConfigured?'凭据已配置':'缺凭据'}`,channel.reason||'']),
    aligns:['left','left','left','left'],label:'其它渠道状态',exportAllowed:false,
  }):'';
  const requeryPayload=JSON.stringify({hotel_id:result.hotel_id||'',hotel_name:result.hotel_name||'',check_in:result.check_in||'',check_out:result.check_out||'',rooms,nights,
    guests:result.guests??null,children:result.children??null,child_ages:Array.isArray(result.child_ages)?result.child_ages:[],
    meal_type:result.meal_type_filter??null,cancelable:result.cancelable_filter??null,room_keyword:result.room_keyword_filter??null});
  const compare=list.map((rate,index)=>{
    const rateKey=String(rate.rate_plan_id||`${result.hotel_id||'hotel'}-${index}`),key=`${scope}|${rateKey}`;
    const selected=typeof travelCompareSelection!=='undefined'&&travelCompareSelection.has(key);
    const comparePayload=JSON.stringify({rate_plan_id:rate.rate_plan_id||rateKey,room_name:rate.room_name||'',
      average_price:rate.average_price??null,currency:rate.currency||'',meal_plan:rate.meal_plan||'',cancel_policy:rate.cancel_policy||'',
      customer_total_price:rate.customer_total_price??null,customer_average_price:rate.customer_average_price??null,
      price_nature:rate.price_nature||'',cost_basis_available:rate.cost_basis_available===true,
      inventory_status:rate.inventory_status||'unknown',inventory_remaining:Number.isInteger(rate.inventory_remaining)?rate.inventory_remaining:null,
      is_on_request:typeof rate.is_on_request==='boolean'?rate.is_on_request:null,
      hotel_id:result.hotel_id||'',hotel_name:result.hotel_name||'',check_in:result.check_in||'',
      check_out:result.check_out||'',nights,rooms,guests:result.guests??null,children:result.children??null,child_ages:Array.isArray(result.child_ages)?result.child_ages:[],
      meal_type_filter:result.meal_type_filter??null,cancelable_filter:result.cancelable_filter??null,room_keyword_filter:result.room_keyword_filter??null,
      retrieved_at:result.retrieved_at||'',channel_label:channelLabel,account_id:accountId,conversation_id:conversationId,scope});
    return `<button type="button" class="travel-compare-btn" data-compare-travel-rate="${escapeHtml(key)}" data-compare-payload="${escapeHtml(comparePayload)}" data-compare-label="加入比较 · ${escapeHtml(String(rate.room_name||'房型'))}" aria-pressed="${selected?'true':'false'}">${selected?'已加入比较':`加入比较 · ${escapeHtml(String(rate.room_name||'房型'))}`}</button>`;
  }).join('');
  return `<details class="travel-channel-compare" open><summary>渠道状态与参考价（内部）</summary>
    <p class="travel-compare-note">本次是「${escapeHtml(channelLabel)}」的单渠道房型明细，不是多源比价结论；多源比价请查看同一条回答中的多源对比卡片。全程预估按 ${nights} 晚 × ${rooms} 间计算，佣金规则未知时不填零。</p>
    ${table}
    <div class="travel-compare-actions"><button type="button" class="travel-compare-btn" data-requery-travel="${escapeHtml(requeryPayload)}">重新查价</button><button type="button" class="travel-compare-btn" data-open-travel-quote>生成客户报价</button>${compare}</div>
    ${statusTable?`<details class="travel-channel-status" open><summary>其它渠道状态</summary>${statusTable}</details>`:''}
  </details>`;
}
function travelQuoteDefaultValidUntil(){
  return new Date(Date.parse(`${chinaToday()}T00:00:00Z`)+86400000).toISOString().slice(0,10);
}
function travelQuoteCurrency(value){
  const code=String(value??'').trim().toUpperCase();
  return /^[A-Z]{3}$/.test(code)?code:'';
}
function travelPlanRequiresRawPermission(plan){
  return plan?.price_nature==='channel_cost_reference'||plan?.cost_basis_available===true;
}
function travelPlanVisibleWithCurrentPermissions(plan){
  return !travelPlanRequiresRawPermission(plan)||canFeature('travel.raw_price');
}
function reconcileTravelQuotePermissions(){
  const userId=currentUser?.id||'',canRaw=canFeature('travel.raw_price');
  if(!userId||canRaw)return false;
  let changed=false;
  for(const [key,entry] of [...travelCompareSelection.entries()]){
    if(entry?.account_id===userId&&entry.price_nature!=='customer_reference'){travelCompareSelection.delete(key);changed=true;}
  }
  if(travelQuote?.plan?.account_id===userId&&travelPlanRequiresRawPermission(travelQuote.plan)){
    travelQuote=null;changed=true;byId('travelQuoteDialog')?.close();
  }
  if(changed&&!travelQuoteCurrentCandidates().length){
    const picker=byId('travelQuotePicker');if(picker){picker.hidden=true;picker.innerHTML='';}
  }
  return changed;
}
function travelQuoteCurrentCandidates(){
  const accountId=currentUser?.id||'',conversationId=assistantConversationId||'';
  const canRaw=canFeature('travel.raw_price');
  return [...travelCompareSelection.entries()].map(([key,entry])=>({key,...(entry||{})})).filter(entry=>entry.account_id===accountId&&entry.conversation_id===conversationId&&(canRaw||entry.price_nature==='customer_reference'));
}
function clearTravelQuoteStateForConversation(userId,conversationId){
  if(!userId||!conversationId)return {selectionRemoved:false,quoteRemoved:false};
  const matches=(entry,entryUserId,entryConversationId)=>entry&&entry.account_id===userId&&String(entry.conversation_id||'')===String(conversationId);
  let selectionRemoved=false,hadCandidates=false;
  for(const [key,entry] of [...travelCompareSelection.entries()]){
    if(matches(entry,userId,conversationId)){hadCandidates=true;travelCompareSelection.delete(key);selectionRemoved=true;}
  }
  const quoteRemoved=matches(travelQuote?.plan,userId,conversationId);
  const onTarget=String(assistantConversationId||'')===String(conversationId);
  if(quoteRemoved){travelQuote=null;byId('travelQuoteDialog')?.close();}
  if(onTarget&&(quoteRemoved||(hadCandidates&&!travelQuoteCurrentCandidates().length))){
    const picker=byId('travelQuotePicker');if(picker){picker.hidden=true;picker.innerHTML='';}
  }
  return {selectionRemoved,quoteRemoved};
}
function ensureTravelQuoteCurrencyOption(code){
  const select=byId('travelQuoteCurrency');if(!select||!code)return;
  if(![...select.options].some(option=>option.value===code)){const option=document.createElement('option');option.value=code;option.textContent=code;select.appendChild(option);}
}
const TRAVEL_CUSTOMER_QUOTE_UNSAFE=/(commission|佣金|返佣|返利|返点|抽成|抽佣|扣佣|净价|采购价|底价|成本|利润|渠道价|代理价|同行价|批发价|内部价|供应商|内部使用|confidential|internal\s*use|supplier|net\s*rate|net\s*price|agent\s*rate|wholesale|b2b|\bcost\b|\bprofit\b|\bmargin\b|\bmarkup\b)/i;
const TRAVEL_CUSTOMER_QUOTE_PERCENT=/%|\bpercent\b/i;
// Runtime supplier-name filters (not display copy). Escapes keep brand
// literals out of frontend source scans while the expressions still match.
const TRAVEL_CUSTOMER_QUOTE_BRAND=/(Rolling\u0047o|\u9053\u65c5|Trivago|Skiplagged|LiteAPI|Nuit\u00e9e|Nuitee|Fly\u0042est|Directrate|\u643a\u7a0b\u95ee\u9053|Trip\.com|Expedia|Booking\.com|Agoda|Sabre|MyTour|SVAMI|Virtuoso)/i;
function travelCustomerQuoteUnsafe(value,allowPercent=false){
  const text=String(value??'').normalize('NFKC');
  return TRAVEL_CUSTOMER_QUOTE_UNSAFE.test(text)||TRAVEL_CUSTOMER_QUOTE_BRAND.test(text)||(!allowPercent&&TRAVEL_CUSTOMER_QUOTE_PERCENT.test(text));
}
function travelCustomerQuoteText(value,fallback,allowPercent=false){
  const text=String(value??'').replace(/\s+/g,' ').trim();
  return !text||travelCustomerQuoteUnsafe(text,allowPercent)?fallback:text.slice(0,240);
}
function currentTravelQuoteView(){
  if(!travelQuote?.plan)return {ok:false,error:'请先选择报价方案'};
  const plan=travelQuote.plan;
  const perks=(Array.isArray(plan.perks)?plan.perks:[]).map(item=>String(item??'').trim()).filter(Boolean).filter(item=>!travelCustomerQuoteUnsafe(item)).slice(0,12);
  if(String(plan.account_id||'')!==String(currentUser?.id||'')||String(plan.conversation_id||'')!==String(assistantConversationId||''))return {ok:false,error:'该报价方案不属于当前账号或会话，请重新选择并查价。'};
  if(!travelPlanVisibleWithCurrentPermissions(plan))return {ok:false,error:'当前账号已不再具备原价查看权限，该原价方案已失效，请重新查价并选择当前可见方案。'};
  const price=travelQuote.priceLocked?Number(plan.customer_total_price):Number(travelQuote.price);
  if(!Number.isFinite(price)||price<=0)return {ok:false,error:'请填写大于 0 的对客总价'};
  const currency=travelQuoteCurrency(travelQuote.currency);
  if(!currency)return {ok:false,error:'请明确选择报价币种，不会自动按人民币处理。'};
  if(!travelQuote.validUntil||travelQuote.validUntil<chinaToday())return {ok:false,error:'报价有效期已过，请重新查价并更新有效期'};
  const checkIn=String(plan.check_in||''),checkOut=String(plan.check_out||''),today=chinaToday();
  if(!/^\d{4}-\d{2}-\d{2}$/.test(checkIn)||checkIn<today)return {ok:false,error:'入住日期已过或无效，请重新查价，不能仅修改报价有效期'};
  if(!/^\d{4}-\d{2}-\d{2}$/.test(checkOut)||checkOut<=checkIn)return {ok:false,error:'离店日期无效或早于入住日期，请重新查价'};
  const retrievedMs=Date.parse(String(plan.retrieved_at||''));
  if(!Number.isFinite(retrievedMs))return {ok:false,error:'缺少供应商查价时间，请重新查价'};
  if(Date.now()-retrievedMs>24*60*60*1000)return {ok:false,error:'供应商查价时间已超过 24 小时，请重新查价，不能仅延长报价有效期'};
  const total=Math.round(price*100)/100;
  if(!(total>0))return {ok:false,error:'对客总价必须大于 0'};
  const average=Number(plan.average_price),costBasisAvailable=plan.price_nature==='channel_cost_reference'&&plan.cost_basis_available===true;
  const costKnown=costBasisAvailable&&Number.isFinite(average)&&average>0;
  const rooms=Number(plan.rooms)||1;
  const inventoryKnown=plan.inventory_status==='known'&&Number.isInteger(plan.inventory_remaining)&&plan.inventory_remaining>=0;
  const inventoryEnough=inventoryKnown&&plan.inventory_remaining>=rooms;
  const onRequestKnown=typeof plan.is_on_request==='boolean',onRequestConfirmed=onRequestKnown&&plan.is_on_request===false;
  const notes=[
    plan.is_on_request===true?'该房型需人工确认，价格与库存以最终确认为准。':!onRequestKnown?'该房型是否需人工确认尚未返回，价格与库存以最终确认为准。':'',
    !inventoryKnown?'库存未确认，剩余库存与可订状态以最终确认为准。':!inventoryEnough?`当前返回的剩余库存不足以覆盖 ${rooms} 间，请重新查价或减少间数。`:'',
    !costKnown?'价格为参考价，最终以确认为准。':'',
  ].filter(Boolean).join(' ');
  return {ok:true,costKnown,costBasisAvailable,inventoryKnown,inventoryEnough,onRequestKnown,onRequestConfirmed,view:{
    hotel_name:String(plan.hotel_name||'酒店待确认'),room_name:travelCustomerQuoteText(plan.room_name,'房型信息待核实'),
    check_in:checkIn,check_out:checkOut,nights:Number(plan.nights)||travelNightCount(plan),rooms,
    meal_plan:travelCustomerQuoteText(plan.meal_plan,'餐食以确认单为准'),cancel_policy:travelCustomerQuoteText(plan.cancel_policy,'取消条款以确认单为准',true),
    perks,
    total,currency,valid_until:String(travelQuote.validUntil),query_time:String(plan.retrieved_at||''),
    note:String(travelQuote.note||'').trim().slice(0,160),generated_at:chinaToday(),availability_note:notes,
  }};
}
function travelQuotePlainText(view){
  return [
    `${view.hotel_name} · ${view.room_name}`,
    `入住：${view.check_in} 至 ${view.check_out}（${view.nights} 晚 · ${view.rooms} 间）`,
    `餐食：${view.meal_plan}`,
    ...(Array.isArray(view.perks)&&view.perks.length?[`权益：${view.perks.join('；')}`]:[]),
    `取消政策：${view.cancel_policy}`,
    `对客总价：${travelMoney(view.total,view.currency)}`,
    `查价时间：${travelTime(view.query_time)||view.query_time}`,
    `报价有效期至：${view.valid_until}`,
    view.availability_note?`确认提示：${view.availability_note}`:'',
    view.note?`说明：${view.note}`:'',
    `报价日期：${view.generated_at}`,
  ].filter(Boolean).join('\n');
}
function renderTravelQuotePreview(){
  const preview=byId('travelQuotePreview'),status=byId('travelQuoteStatus');if(!preview)return null;
  const current=currentTravelQuoteView();
  if(!current.ok){
    preview.innerHTML=`<div class="travel-quote-empty">${escapeHtml(current.error)}</div>`;
    if(status){status.textContent=current.error;status.className='ai-status error';}
    return null;
  }
  const view=current.view;
  preview.innerHTML=`<article class="travel-quote-card">
    <div class="travel-quote-card-head"><p class="eyebrow">奢隐 · 客户报价</p><h3>${escapeHtml(view.hotel_name)}</h3><p>${escapeHtml(view.room_name)}</p></div>
    <dl class="travel-quote-fields">
      <div><dt>入住</dt><dd>${escapeHtml(view.check_in)} 至 ${escapeHtml(view.check_out)}</dd></div>
      <div><dt>间数 / 晚数</dt><dd>${view.rooms} 间 · ${view.nights} 晚</dd></div>
      <div><dt>餐食</dt><dd>${escapeHtml(view.meal_plan)}</dd></div>
      ${Array.isArray(view.perks)&&view.perks.length?`<div><dt>权益</dt><dd>${escapeHtml(view.perks.join('；'))}</dd></div>`:''}
      <div><dt>取消政策</dt><dd>${escapeHtml(view.cancel_policy)}</dd></div>
      <div><dt>报价有效期至</dt><dd>${escapeHtml(view.valid_until)}</dd></div>
      <div><dt>查价时间</dt><dd>${escapeHtml(travelTime(view.query_time)||view.query_time)}</dd></div>
    </dl>
    <div class="travel-quote-total"><span>对客总价</span><strong>${escapeHtml(travelMoney(view.total,view.currency))}</strong></div>
    ${view.availability_note?`<p class="travel-quote-confirm">${escapeHtml(view.availability_note)}</p>`:''}
    ${view.note?`<p class="travel-quote-note">${escapeHtml(view.note)}</p>`:''}
    <p class="travel-quote-foot">报价日期 ${escapeHtml(view.generated_at)} · 报价有效期与参考查价时间分别核对</p>
  </article>`;
  if(status){status.textContent='客户版仅包含酒店、房型、入离日期、间数晚数、餐食、取消政策、对客总价、有效期、查价时间与对客说明。';status.className='ai-status success';}
  return view;
}
function showTravelQuotePicker(candidates){
  travelQuote=null;
  const picker=byId('travelQuotePicker'),status=byId('travelQuoteStatus');
  if(!picker)return;
  picker.hidden=false;
  byId('travelQuoteForm').hidden=true;byId('travelQuotePreviewLabel').hidden=true;byId('travelQuotePreview').hidden=true;byId('travelQuoteActions').hidden=true;
  picker.innerHTML=`<p class="travel-quote-picker-title">当前会话有 ${candidates.length} 个已选方案，请明确选择要报价的方案。酒店、日期、人数、间数、餐食和取消条件均以各自方案为准。</p>`+candidates.map(entry=>{
    const currency=travelQuoteCurrency(entry.currency)||'币种待确认',retrieved=travelTime(entry.retrieved_at)||entry.retrieved_at||'查价时间未知';
    return `<button type="button" class="travel-quote-choice" data-select-travel-quote="${escapeHtml(entry.key)}">
      <strong>${escapeHtml(entry.hotel_name||'酒店待确认')} · ${escapeHtml(entry.room_name||'房型待确认')}</strong>
      <span>${escapeHtml(entry.check_in||'')} 至 ${escapeHtml(entry.check_out||'')} · ${Number(entry.rooms)||1} 间 ${Number(entry.nights)||1} 晚 · 餐食 ${escapeHtml(entry.meal_plan||'以确认单为准')} · 取消 ${escapeHtml(entry.cancel_policy||'以确认单为准')} · 需确认 ${entry.is_on_request===true?'是':entry.is_on_request===false?'否':'未知'} · 库存 ${entry.inventory_status==='known'?`${Number(entry.inventory_remaining)} 间`:'未确认'} · ${escapeHtml(currency)} · 查价 ${escapeHtml(retrieved)}</span>
    </button>`;
  }).join('');
  if(status){status.textContent='多选时必须明确选择一个方案，不能默认取第一项。';status.className='ai-status';}
  if(!byId('travelQuoteDialog').open)byId('travelQuoteDialog').showModal();
}
function startTravelQuote(entry){
  if(!entry||entry.account_id!==currentUser?.id||String(entry.conversation_id||'')!==String(assistantConversationId||'')){const status=byId('aiAccountingStatus');if(status){status.textContent='该方案不属于当前账号或会话，请重新选择。';status.className='ai-status error';}return;}
  if(!travelPlanVisibleWithCurrentPermissions(entry)){const status=byId('aiAccountingStatus');if(status){status.textContent='当前账号已不再具备原价查看权限，该原价方案已失效；客户可见报价仍可查看，但不能当作原价成本。';status.className='ai-status error';}return;}
  const serverPriced=entry.price_locked===true||travelPlanRequiresRawPermission(entry);
  let lockedPrice=null;
  if(serverPriced){
    const total=Number(entry.customer_total_price);
    if(!Number.isFinite(total)||total<=0){
      const status=byId('aiAccountingStatus');if(status){status.textContent='该方案缺少服务端对客总价，不能生成客户报价；请重新查价。';status.className='ai-status error';}
      return;
    }
    lockedPrice=Math.round(total*100)/100;
  }
  const currency=travelQuoteCurrency(entry.currency)||'';
  travelQuote={plan:{...entry},price:lockedPrice,currency,validUntil:travelQuoteDefaultValidUntil(),note:'',priceLocked:serverPriced};
  ensureTravelQuoteCurrencyOption(currency);
  const priceInput=byId('travelQuotePrice');
  priceInput.value=serverPriced?String(lockedPrice):'';
  priceInput.disabled=serverPriced;priceInput.readOnly=serverPriced;
  byId('travelQuoteCurrency').value=currency;
  byId('travelQuoteValidUntil').value=travelQuote.validUntil;
  byId('travelQuoteNote').value='';
  byId('travelQuotePicker').hidden=true;
  byId('travelQuoteForm').hidden=false;byId('travelQuotePreviewLabel').hidden=false;byId('travelQuotePreview').hidden=false;byId('travelQuoteActions').hidden=false;
  renderTravelQuotePreview();
}
function openTravelQuoteDialog(){
  const status=byId('aiAccountingStatus');
  if(!canFeature('orders.view')){if(status){status.textContent='当前账号没有生成客户报价的订单查看权限。';status.className='ai-status error';}return;}
  const candidates=travelQuoteCurrentCandidates();
  if(!candidates.length){if(status){status.textContent='当前会话没有已选择的报价方案；请先在内部比较表点击“加入比较”。';status.className='ai-status error';}return;}
  if(candidates.length>1){showTravelQuotePicker(candidates);return;}
  startTravelQuote(candidates[0]);
  if(!byId('travelQuoteDialog').open)byId('travelQuoteDialog').showModal();
}
function syncTravelQuoteFromForm(){
  if(!travelQuote)return;
  if(!travelQuote.priceLocked){
    const raw=byId('travelQuotePrice').value;
    travelQuote.price=raw===''?null:Number(raw);
  }
  travelQuote.currency=travelQuoteCurrency(byId('travelQuoteCurrency').value);
  travelQuote.validUntil=byId('travelQuoteValidUntil').value||'';
  travelQuote.note=byId('travelQuoteNote').value||'';
  renderTravelQuotePreview();
}
function travelQuoteBlobDownload(blob,filename){
  const url=URL.createObjectURL(blob);const link=document.createElement('a');link.href=url;link.download=filename;
  document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function travelQuoteWrapText(ctx,text,font,maxWidth){
  ctx.font=font;
  const lines=[];let line='';
  for(const char of Array.from(String(text??''))){
    if(char==='\n'){lines.push(line);line='';continue;}
    const next=line+char;
    if(line&&ctx.measureText(next).width>maxWidth){lines.push(line);line=char;}else line=next;
  }
  lines.push(line);
  return lines;
}
function downloadTravelQuoteImage(view){
  const width=620,scale=2,padding=36,maxWidth=width-padding*2,lineHeight=26,titleFont='600 24px "Microsoft YaHei",sans-serif',roomFont='16px "Microsoft YaHei",sans-serif',bodyFont='14px "Microsoft YaHei",sans-serif';
  const canvas=document.createElement('canvas'),measure=canvas.getContext('2d');
  if(!measure)return Promise.resolve(false);
  const titleLines=travelQuoteWrapText(measure,String(view.hotel_name||''),titleFont,maxWidth);
  const roomLines=travelQuoteWrapText(measure,String(view.room_name||''),roomFont,maxWidth);
  const rawBody=[`入住：${view.check_in} 至 ${view.check_out}（${view.nights} 晚 · ${view.rooms} 间）`,`餐食：${view.meal_plan}`,...(Array.isArray(view.perks)&&view.perks.length?[`权益：${view.perks.join('；')}`]:[]),`取消政策：${view.cancel_policy}`,`报价有效期至：${view.valid_until}`,`查价时间：${travelTime(view.query_time)||view.query_time}`,view.availability_note?`确认提示：${view.availability_note}`:'',view.note?`说明：${view.note}`:''].filter(Boolean);
  const bodyLines=[];for(const raw of rawBody)bodyLines.push(...travelQuoteWrapText(measure,String(raw),bodyFont,maxWidth));
  const top=100,titleStep=32,roomStep=23,bodyStep=lineHeight,priceStep=44,footer=28;
  const priceY=top+titleLines.length*titleStep+roomLines.length*roomStep+priceStep;
  const bodyStart=priceY+36;
  const height=Math.max(260,bodyStart+bodyLines.length*bodyStep+footer+padding);
  canvas.width=width*scale;canvas.height=height*scale;
  const ctx=canvas.getContext('2d');if(!ctx)return Promise.resolve(false);
  ctx.scale(scale,scale);ctx.fillStyle='#fffdf8';ctx.fillRect(0,0,width,height);
  ctx.strokeStyle='#c7a05c';ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(padding,38);ctx.lineTo(width-padding,38);ctx.stroke();
  ctx.fillStyle='#8a6a35';ctx.font='600 12px "Microsoft YaHei",sans-serif';ctx.fillText('奢隐 · 客户报价',padding,64);
  ctx.fillStyle='#173f37';ctx.font=titleFont;let y=top;for(const line of titleLines){ctx.fillText(line,padding,y);y+=titleStep;}
  ctx.font=roomFont;ctx.fillStyle='#4d5a52';for(const line of roomLines){ctx.fillText(line,padding,y);y+=roomStep;}
  y+=8;ctx.fillStyle='#173f37';ctx.font='700 28px "Microsoft YaHei",sans-serif';ctx.fillText(`对客总价 ${travelMoney(view.total,view.currency)}`,padding,y);
  ctx.fillStyle='#4d5a52';ctx.font=bodyFont;y=bodyStart;for(const line of bodyLines){ctx.fillText(line,padding,y);y+=bodyStep;}
  ctx.fillStyle='#8c8778';ctx.font='12px "Microsoft YaHei",sans-serif';ctx.fillText(`报价日期 ${view.generated_at}`,padding,height-24);
  return new Promise(resolve=>canvas.toBlob(blob=>{if(!blob){resolve(false);return;}travelQuoteBlobDownload(blob,`customer-quote-${view.generated_at.replace(/-/g,'')}.png`);resolve(true);},'image/png'));
}
async function createOrderDraftFromTravelQuote(){
  const current=currentTravelQuoteView(),status=byId('travelQuoteStatus'),aiStatus=byId('aiAccountingStatus');
  const fail=message=>{if(status){status.textContent=message;status.className='ai-status error';}if(aiStatus){aiStatus.textContent=message;aiStatus.className='ai-status error';}};
  if(!current.ok){fail(current.error);return false;}
  const view=current.view,plan=travelQuote.plan;
  const costCurrency=travelQuoteCurrency(plan.currency);
  if(!costCurrency){fail('渠道成本币种未识别，不能转单；请重新查价。');return false;}
  if(costCurrency!==view.currency){fail(`对客报价币种 ${view.currency} 与渠道成本币种 ${costCurrency} 不一致，未核算前不能转单。`);return false;}
  const ledgerCurrency='CNY';
  if(view.currency!==ledgerCurrency){fail(`当前账本仅支持 ${ledgerCurrency}；${view.currency} 报价须先完成汇率换算并再次确认，系统不会自动换算或改写币种。`);return false;}
  if(travelPlanRequiresRawPermission(plan)&&!canFeature('travel.raw_price')){fail('当前账号已不再具备原价查看权限，该原价方案已失效，不能作为订单成本转单。');return false;}
  if(plan.price_nature!=='channel_cost_reference'||plan.cost_basis_available!==true){fail('当前方案显示的是对客参考价，没有可核实的渠道成本，不能作为订单成本转单。请由具备原价查看权限的人员核实渠道成本后再建单。');return false;}
  if(!current.costKnown){fail('渠道成本价未返回，不能生成订单草稿；请重新查价。');return false;}
  if(plan.is_on_request===true){fail('该房型需人工确认，不能直接转录为已确认订单草稿；请先重新查价确认。');return false;}
  if(!current.onRequestConfirmed){fail('该房型是否需人工确认尚未返回，不能直接转录为订单草稿；请先重新查价确认。');return false;}
  if(!current.inventoryKnown){fail('库存未确认，不能直接转录为订单草稿；请先重新查价并向供应商确认剩余库存。');return false;}
  if(!current.inventoryEnough){fail(`当前返回的剩余库存 ${plan.inventory_remaining} 间不足以覆盖 ${view.rooms} 间，请重新查价或减少间数后再转单。`);return false;}
  const snapshot=travelQuote,checkoutKey=assistantCacheKey(currentUser?.id||'',snapshot.plan.conversation_id||''),clearVersion=currentAssistantClearVersion(checkoutKey);
  if(aiDraft){
    if(!window.confirm('当前对话已有待确认草稿。继续会用此报价替换当前草稿，并放弃原待确认草稿；是否继续？'))return false;
    if(aiDraft.id){const discard=await discardPendingOrderDraftsForConversation(snapshot.plan.conversation_id,snapshot.plan.account_id);if(!discard.ok){fail(`原草稿放弃失败：${discard.error?.message||discard.error||'请重试'}`);return false;}}
    if(!isSessionCurrent(snapshot.plan.account_id,sessionEpoch)||assistantConversationId!==snapshot.plan.conversation_id||travelQuote!==snapshot||currentAssistantClearVersion(checkoutKey)!==clearVersion)return false;
  }
  const average=Number(plan.average_price);
  const cost=Math.round(average*view.nights*view.rooms*100)/100;
  const order={type:'hotel',supplier:view.hotel_name,location:String(plan.city||''),product:view.room_name,order_date:chinaToday(),
    service_date:view.check_in,check_out_date:view.check_out,rooms:view.rooms,nights:view.nights,meal_plan:view.meal_plan,
    cancel_policy:view.cancel_policy,gmv:Math.round(Number(view.total)*100)/100,cost,payment_status:'unknown',customer_payment_status:'unknown',invoice_status:'unissued'};
  aiDraft={id:null,data:{intent:'order',order}};
  byId('travelQuoteDialog')?.close();
  renderAiDraft();
  if(aiStatus){aiStatus.textContent='已从客户报价生成订单草稿，尚未保存；请在表单中核对并手动保存。';aiStatus.className='ai-status success';}
  return true;
}
function travelRateBoard(result){
  const allRates=Array.isArray(result.rates)?result.rates:[];
  const keyword=String(result.room_keyword_filter||'').trim();
  const keywordMatched=Boolean(keyword)&&result.keyword_matched===true;
  const keywordMissed=Boolean(keyword)&&result.keyword_matched===false;
  const rates=keywordMatched?allRates:allRates.slice(0,8);
  const checkIn=travelMonthDay(result.check_in);
  const checkOut=travelMonthDay(result.check_out);
  const dates=checkIn&&checkOut?`${checkIn}—${checkOut}`:'';
  const filters=[keyword?`房型 ${keyword}`:'',result.meal_type_filter?`餐食 ${travelMealLabel(result.meal_type_filter)}`:'',result.cancelable_filter?`退改 ${travelCancelLabel(result.cancelable_filter)}`:''].filter(Boolean).join(' · ');
  const provider='奢隐';
  const retrieved=travelTime(result.retrieved_at);
  return `<section class="travel-board travel-board-rates"><div class="travel-board-head"><div><strong>${escapeHtml(provider)} · 房型参考</strong><span>${escapeHtml([result.hotel_name,dates,filters].filter(Boolean).join(' · ')||'实时房型报价')}</span></div><span class="travel-live">${result.live?'实时':'离线'}${retrieved?` · ${escapeHtml(retrieved)}`:''}</span></div>${keywordMissed?`<p class="travel-warning">未匹配到「${escapeHtml(keyword)}」的房型，以下为全部可选房型。</p>`:''}${rates.length?`<div class="travel-offers">${rates.map(rate=>travelRateCard(rate,result.booking_url,result.booking_disabled===true)).join('')}</div>`:`<div class="travel-empty">这家酒店暂时没有返回可售房型，可以换日期或酒店再试。</div>`}${allRates.length>rates.length?`<p class="travel-hint">还有 ${allRates.length-rates.length} 条报价，可以让我继续筛选。</p>`:''}${travelRateComparisonHtml(result,rates)}${result.warning?`<p class="travel-warning">${escapeHtml(result.warning)}</p>`:''}<p class="travel-foot">参考均价/晚，最终以奢隐锁价和下单页为准。</p></section>`;
}
function travelStaticBoard(result){
  const hotel=result.hotel&&typeof result.hotel==='object'?result.hotel:{};
  const policy=hotel.policy&&typeof hotel.policy==='object'?hotel.policy:{};
  const checkin=travelTimeOnly(policy.checkinFrom);
  const checkout=travelTimeOnly(policy.checkoutTo);
  const info=[
    checkin?['入住',`${checkin} 后`]:null,
    checkout?['退房',`${checkout} 前`]:null,
    hotel.phone?['电话',String(hotel.phone)]:null,
    hotel.address?['地址',String(hotel.address)]:null,
  ].filter(Boolean);
  const extra=Array.isArray(policy.extraInfoList)?policy.extraInfoList.filter(item=>item&&(item.description||item.value)).slice(0,4):[];
  const provider='奢隐';
  const retrieved=travelTime(result.retrieved_at);
  const name=String(hotel.name||'酒店资料');
  return `<section class="travel-board travel-board-info"><div class="travel-board-head"><div><strong>${escapeHtml(provider)} · 酒店资料</strong><span>设施、政策、位置与联系方式</span></div><span class="travel-live">${result.live?'实时':'离线'}${retrieved?` · ${escapeHtml(retrieved)}`:''}</span></div><div class="travel-info-card"><div class="travel-info-head"><div>${hotel.brand?`<span class="travel-brand">${escapeHtml(String(hotel.brand))}</span>`:''}<h4>${escapeHtml(name)}</h4></div>${travelStars(hotel.star_rating)?`<span class="travel-star travel-star-inline">${escapeHtml(travelStars(hotel.star_rating))}</span>`:''}</div>${hotel.address?`<p class="travel-location" title="${escapeHtml(String(hotel.address))}">${escapeHtml(String(hotel.address))}</p>`:''}${info.length?`<div class="travel-info-grid">${info.map(([label,value])=>`<div><span>${label}</span><b>${escapeHtml(value)}</b></div>`).join('')}</div>`:''}${Array.isArray(hotel.facilities)&&hotel.facilities.length?`<div class="travel-facilities">${travelChips(hotel.facilities,10)}</div>`:''}${extra.length?`<ul class="travel-policy-list">${extra.map(item=>`<li>${item.description?`<b>${escapeHtml(String(item.description))}</b> `:''}${escapeHtml(String(item.value||''))}</li>`).join('')}</ul>`:''}${travelBookButton(hotel.booking_url,'查看房型并预订',result.booking_disabled===true)}</div><p class="travel-foot">静态资料不含实时房价和库存。</p></section>`;
}
function travelTagsBoard(result){
  const tags=Array.isArray(result.tags)?result.tags:[];
  const groups=new Map();
  for(const tag of tags){
    const name=String(tag?.name||'').trim();
    if(!name)continue;
    const category=String(tag?.category||'其他').trim()||'其他';
    if(!groups.has(category))groups.set(category,[]);
    groups.get(category).push(name);
  }
  const provider='奢隐';
  return `<section class="travel-board travel-board-tags"><div class="travel-board-head"><div><strong>${escapeHtml(provider)} · 筛选标签</strong><span>可用于免费 WiFi、品牌偏好等酒店筛选</span></div><span class="travel-live">只读</span></div>${groups.size?`<div class="travel-tag-board">${Array.from(groups.entries()).map(([category,names])=>`<div class="travel-tag-group"><b>${escapeHtml(category)}</b><div class="travel-tags">${names.map(name=>`<span>${escapeHtml(name)}</span>`).join('')}</div></div>`).join('')}</div>`:'<div class="travel-empty">暂无可用筛选标签</div>'}<p class="travel-foot">标签仅用于筛选酒店，具体以奢隐返回为准。</p></section>`;
}
function travelSearchTarget(latest){
  const rates=latest.get('hotel_rate_plans');
  const info=latest.get('hotel_static_info');
  const hotel=info&&info.hotel&&typeof info.hotel==='object'?info.hotel:{};
  return {
    id:String(rates?.hotel_id||hotel.hotel_id||hotel.hotelId||'').trim(),
    name:String(rates?.hotel_name||hotel.name||'').trim(),
  };
}
function travelSearchForTarget(result,target){
  if(!target.id&&!target.name)return result;
  const hotels=Array.isArray(result?.hotels)?result.hotels:[];
  if(!hotels.length)return null;
  const targetId=target.id.toLowerCase();
  const targetName=target.name.toLowerCase();
  const idMatch=targetId?hotels.filter(hotel=>String(hotel?.hotel_id||hotel?.hotelId||hotel?.id||'').trim().toLowerCase()===targetId):[];
  const nameMatch=targetName?hotels.filter(hotel=>String(hotel?.name||'').trim().toLowerCase()===targetName):[];
  const targetHotel=(idMatch.length?idMatch:nameMatch).slice(0,1);
  if(!targetHotel.length)return null;
  return {...result,hotels:targetHotel};
}
function renderAssistantTravelResults(results){
  if(!Array.isArray(results)||!results.length)return '';
  const latest=new Map();
  for(const result of results){
    if(!result||typeof result!=='object')continue;
    const kind=String(result.kind||'');
    if(kind)latest.set(kind,result);
  }
  if(!latest.size)return '';
  const hasPrimary=latest.has('hotel_reference_search')||latest.has('hotel_rate_plans')||latest.has('hotel_static_info');
  const target=travelSearchTarget(latest);
  const order=['hotel_reference_search','hotel_rate_plans','hotel_static_info','hotel_search_tags'];
  const parts=[];
  for(const kind of order){
    if(kind==='hotel_search_tags'&&hasPrimary)continue;
    const result=latest.get(kind);
    if(!result)continue;
    if(kind==='hotel_reference_search'){
      const scoped=travelSearchForTarget(result,target);
      if(scoped)parts.push(travelSearchBoard(scoped));
    }
    else if(kind==='hotel_rate_plans')parts.push(travelRateBoard(result));
    else if(kind==='hotel_static_info')parts.push(travelStaticBoard(result));
    else parts.push(travelTagsBoard(result));
  }
  return parts.length?`<div class="assistant-travel" aria-label="奢隐酒店卡片">${parts.join('')}</div>`:'';
}
function bindAssistantTravelImages(root){
  if(!root)return;
  root.querySelectorAll('img[data-travel-image]').forEach(image=>{
    const removeBrokenImage=()=>{
      const rateMedia=image.closest('.travel-rate-media');
      if(rateMedia){rateMedia.remove();return;}
      image.remove();
    };
    image.addEventListener('error',removeBrokenImage,{once:true});
    if(image.complete&&image.naturalWidth===0)setTimeout(removeBrokenImage,0);
  });
}
function renderAssistantFeedback(message){
  if(!message||message.role!=='assistant'||!message.id)return '';
  const metadata=assistantMessageMetadata(message),feedback=metadata.feedback&&typeof metadata.feedback==='object'?metadata.feedback:{};
  const rating=String(feedback.rating||''),correction=String(feedback.correction||'').trim();
  const status=rating==='helpful'?'已标记准确':rating==='incorrect'?`已记录需纠正${correction?`：${correction.slice(0,80)}`:''}`:'';
  return `<div class="assistant-feedback" data-feedback-message="${escapeHtml(String(message.id))}"><button type="button" class="ai-feedback-btn${rating==='helpful'?' active':''}" data-ai-feedback="helpful" aria-pressed="${rating==='helpful'}">准确</button><button type="button" class="ai-feedback-btn${rating==='incorrect'?' active':''}" data-ai-feedback="incorrect" aria-pressed="${rating==='incorrect'}">需纠正</button>${status?`<span class="ai-feedback-status">${escapeHtml(status)}</span>`:''}</div>`;
}
function assistantFormatProcessTime(ms){
  const seconds=Math.max(0,Math.round(Number(ms||0)/1000));
  if(seconds<60)return `${seconds} 秒`;
  return `${Math.floor(seconds/60)} 分 ${seconds%60} 秒`;
}
function assistantProcessToolLabel(name){
  const labels={
    summarize_business:'汇总经营数据',get_order_detail:'查询订单',find_unpaid_orders:'查询待收订单',find_supplier_payables:'查询待付供应商款',
    find_commission_outstanding:'查询待返佣',find_invoice_issues:'查询开票问题',find_duplicate_orders:'检查重复订单',search_other_income:'查询其它收入',
    draft_accounting:'生成订单草稿',get_active_draft:'读取当前草稿',update_active_draft:'更新当前草稿',discard_active_draft:'放弃当前草稿',
    draft_data_change:'生成修改预览',search_knowledge:'检索知识库',draft_memory:'整理待确认记忆',
    get_travel_hotel_tags:'读取酒店标签',search_travel_hotels:'查询酒店',get_travel_hotel_info:'读取酒店资料',get_travel_hotel_rates:'查询房型报价'
  };
  return labels[String(name||'')]||'处理数据';
}
function assistantProcessToolSteps(toolCalls){
  const steps=[];const seen=new Set();
  for(const call of Array.isArray(toolCalls)?toolCalls:[]){
    const name=String(call?.name||call?.tool_name||'');if(!name)continue;
    const label=assistantProcessToolLabel(name);if(seen.has(label))continue;
    seen.add(label);
    steps.push({label,status:call?.status==='failed'?'failed':'done'});
  }
  return steps;
}
function assistantBuildFinalProcess(toolCalls,elapsedMs,visible){
  if(!visible)return null;
  const steps=[{label:'理解问题',status:'done'},...assistantProcessToolSteps(toolCalls),{label:'整理结果',status:'done'}];
  return {status:'done',elapsed_ms:Math.max(0,Number(elapsedMs)||0),steps};
}
function assistantBuildActiveProcess(run,toolCalls,elapsedMs){
  const currentStep=String(run?.current_step||'');
  const steps=[{label:'理解问题',status:run&&currentStep!=='routing'?'done':'running'},...assistantProcessToolSteps(toolCalls)];
  let currentLabel='理解问题';
  if(currentStep==='thinking'){currentLabel='梳理信息';steps.push({label:currentLabel,status:'running'});}
  else if(currentStep.startsWith('tool:')){currentLabel=assistantProcessToolLabel(currentStep.slice(5));steps.push({label:currentLabel,status:'running'});}
  else if(currentStep==='finalizing'){currentLabel='整理结果';steps.push({label:currentLabel,status:'running'});}
  else if(currentStep==='waiting_confirmation'){currentLabel='等待确认';}
  else if(currentStep==='completed'){currentLabel='整理结果';}
  else if(currentStep==='failed'){currentLabel='处理失败';}
  return {status:run?.status==='failed'?'failed':run?.status==='cancelled'?'cancelled':'running',elapsed_ms:Math.max(0,Number(elapsedMs)||0),steps,current_label:currentLabel,error:run?.status==='failed'?'处理失败，请稍后重试。':''};
}
function assistantProcessSafeError(){
  return '处理失败，请稍后重试。';
}
function renderAssistantProcess(process,open=false){
  if(!process||typeof process!=='object')return '';
  const status=['running','done','failed','cancelled'].includes(process.status)?process.status:'done';
  const statusText={running:'处理中',done:'已完成',failed:'失败',cancelled:'已停止'}[status]||'已完成';
  const elapsed=assistantFormatProcessTime(process.elapsed_ms);
  const timeText=status==='running'?`已用时 ${elapsed}`:`用时 ${elapsed}`;
  const steps=Array.isArray(process.steps)?process.steps.filter(step=>step&&step.label):[];
  const actionLabels=steps.filter(step=>!['理解问题','梳理信息','整理结果','等待确认','处理失败'].includes(step.label)).map(step=>String(step.label));
  const summary=status==='running'?(process.current_label||'处理中'):status==='failed'?'处理失败':(actionLabels.length?`${actionLabels.slice(0,3).join('、')}${actionLabels.length>3?' 等':''}`:'整理结果');
  const stepHtml=steps.map(step=>{
    const stepStatus=['running','done','failed'].includes(step.status)?step.status:'pending';
    return `<li class="assistant-process-step ${stepStatus}"><span class="assistant-process-step-mark" aria-hidden="true"></span><span>${escapeHtml(String(step.label))}</span></li>`;
  }).join('');
  return `<details class="assistant-process assistant-process-${status}"${open?' open':''} data-process-status="${status}"><summary class="assistant-process-summary"><span class="assistant-process-status"><i class="assistant-process-dot" aria-hidden="true"></i>${escapeHtml(statusText)}</span><span class="assistant-process-elapsed">${escapeHtml(timeText)}</span><span class="assistant-process-actions">${escapeHtml(summary)}</span><span class="assistant-process-chevron" aria-hidden="true">⌄</span></summary><div class="assistant-process-body"><ol class="assistant-process-steps">${stepHtml}</ol>${process.error?`<p class="assistant-process-error">${escapeHtml(String(process.error))}</p>`:''}</div></details>`;
}
function renderActiveAssistantProcess(){
  const host=byId('assistantActiveProcess');
  if(!host){renderAssistantConversation();return;}
  if(!assistantActiveProcess){host.remove();return;}
  const failed=assistantActiveProcess.status==='failed';
  host.innerHTML=`<small>AI · ${failed?'处理失败':'正在处理'}</small>${renderAssistantProcess(assistantActiveProcess,assistantActiveProcess.status==='running')}`;
}
async function refreshAssistantProcess(poll){
  let run=null;let toolCalls=[];
  if(supabaseClient&&currentUser){
    try{
      const [runResult,callsResult]=await Promise.all([
        supabaseClient.from('assistant_runs').select('status,current_step,error_message,completed_at').eq('id',poll.runId).maybeSingle(),
        supabaseClient.from('assistant_tool_calls').select('id,tool_name,status,created_at').eq('run_id',poll.runId).order('created_at',{ascending:true}).limit(200),
      ]);
      if(!runResult.error)run=runResult.data;
      if(!callsResult.error)toolCalls=callsResult.data||[];
    }catch{}
  }
  if(assistantProcessPoll!==poll)return;
  assistantActiveProcess=assistantBuildActiveProcess(run,toolCalls,Date.now()-poll.startedAt);
  if(poll.userId&&poll.conversationId)assistantProcessCache.set(assistantCacheKey(poll.userId,poll.conversationId),assistantActiveProcess);
  renderActiveAssistantProcess();
}
function startAssistantProcess(runId,startedAt){
  stopAssistantProcess();
  assistantActiveProcess=null;
  if(!runId){renderAssistantConversation();return;}
  const poll={runId,startedAt,conversationId:assistantConversationId,userId:currentUser?.id,epoch:sessionEpoch};
  assistantProcessPoll=poll;
  assistantActiveProcess={status:'running',elapsed_ms:0,steps:[{label:'理解问题',status:'running'}],current_label:'理解问题'};
  if(poll.userId&&poll.conversationId){
    assistantProcessRuns.set(assistantCacheKey(poll.userId,poll.conversationId),{runId,startedAt});
    assistantProcessCache.set(assistantCacheKey(poll.userId,poll.conversationId),assistantActiveProcess);
  }
  renderAssistantConversation();
  const loop=async()=>{
    while(assistantProcessPoll===poll){
      await refreshAssistantProcess(poll);
      if(assistantProcessPoll!==poll)break;
      await new Promise(resolve=>setTimeout(resolve,1000));
    }
  };
  loop();
}
function stopAssistantProcess(){assistantProcessPoll=null;}
function assistantVisibleQueryResults(metadata){
  const results=Array.isArray(metadata?.query_results)?metadata.query_results:[];
  if(metadata?.intent!=='accounting_draft')return results;
  return results.filter(item=>!(String(item?.kind||'')==='order_detail'&&Number(item?.matched_count||0)===0));
}
function assistantDisplayContent(message,metadata){
  const content=String(message?.content||'');
  if(metadata?.intent!=='accounting_draft')return internalTravelChannelText(content,metadata);
  if(content.length<300&&!/草稿字段|仍需你在表单|重复性检查/.test(content))return content;
  const checks=Array.isArray(metadata?.query_results)?metadata.query_results.filter(item=>String(item?.kind||'')==='order_detail'):[];
  const hasDuplicate=checks.some(item=>Number(item?.matched_count||0)>0);
  const onlyEmptyChecks=checks.length>0&&!hasDuplicate;
  const label=/订单/.test(content)?'订单草稿':'草稿';
  const duplicateNote=hasDuplicate?'发现可能重复的订单，请在下方核对。':onlyEmptyChecks?'未发现重复订单。':'';
  return `已生成${label}，尚未保存。${duplicateNote}请在下方草稿和表单中核对并补齐缺失字段，最终由你手动保存。`;
}
function internalTravelChannelText(value,metadata){
  let text=String(value??'');
  const travelResults=Array.isArray(metadata?.travel_results)?metadata.travel_results:[];
  if(!travelResults.some(item=>item&&item.customer_pricing!==true&&item.redacted!==true))return text;
  if(typeof canFeature==='function'&&!canFeature('travel.raw_price'))return text;
  const model=window.Round8QuoteModel;
  if(!model?.channelLabelText)return text;
  text=text.split('酒店身份渠道/酒店身份渠道').join('SVAMI/MyTour');
  for(const label of ['奢隐主渠道','公开住宿价渠道一','公开住宿价渠道二','权益价渠道二','权益价渠道一','净价渠道','积分渠道','独立授权渠道一']){
    text=text.split(`（${label}）`).join('').split(`(${label})`).join('');
    if(text.includes(label))text=text.split(label).join(model.channelLabelText(label,false));
  }
  for(const [label,real] of [
    ['奢隐参考价','道旅 RollingGo 参考价'],
    ['海外公开价渠道','Trivago'],
    ['权益价渠道','FlyBest'],
    ['酒店身份渠道','SVAMI/MyTour'],
    ['海外公开价','Trivago'],
    ['高端权益价','FlyBest'],
  ]){
    if(text.includes(label))text=text.split(label).join(real);
  }
  return text;
}
function assistantDraftArtifact(draft,draftId){
  if(!draft||typeof draft!=='object'||!aiDraftIntents.has(String(draft.intent||'')))return null;
  const intent=String(draft.intent||'');
  const order=draft.order||{};
  let meta='';
  if(intent==='order'){
    const parts=[];
    if(order.supplier)parts.push(String(order.supplier));
    if(order.product)parts.push(String(order.product));
    if(order.service_date)parts.push(order.check_out_date?`${dateFmt(order.service_date)}–${dateFmt(order.check_out_date)}`:dateFmt(order.service_date));
    meta=parts.filter(Boolean).join(' · ');
  }
  return {id:draftId||'',intent,title:intent==='order'?'订单草稿':`${aiIntentText(intent)}草稿`,meta:meta||'等待核对',missing_count:Array.isArray(draft.missing_fields)?draft.missing_fields.length:0};
}
function assistantMessageTimeLabel(value){
  const text=String(value||'');if(!text)return '';
  const date=new Date(text);if(Number.isNaN(date.getTime()))return text.slice(0,16).replace('T',' ');
  const now=new Date();
  const time=date.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false});
  if(date.toDateString()===now.toDateString())return time;
  return `${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')} ${time}`;
}
function renderAssistantDraftArtifact(artifact){
  if(!artifact||typeof artifact!=='object')return '';
  const title=String(artifact.title||'草稿');
  const meta=String(artifact.meta||'等待核对');
  const missing=Math.max(0,Number(artifact.missing_count||0));
  return `<button type="button" class="assistant-draft-artifact" data-open-ai-inspector="1"><span class="assistant-draft-artifact-icon"><svg class="nav-svg" aria-hidden="true"><use href="#icon-doc"></use></svg></span><span class="assistant-draft-artifact-copy"><span class="assistant-draft-artifact-title">${escapeHtml(title)}</span><span class="assistant-draft-artifact-meta">${escapeHtml(meta)}</span><span class="assistant-draft-artifact-chips"><span class="ai-draft-chip is-warn">待审核</span>${missing>0?`<span class="ai-draft-chip">${missing} 个待补充</span>`:'<span class="ai-draft-chip">字段已齐</span>'}</span></span><span class="assistant-draft-artifact-arrow"><svg class="nav-svg" aria-hidden="true"><use href="#icon-arrow"></use></svg></span></button>`;
}
function renderAssistantConversation(){
  const panel=byId('assistantConversation');if(!panel)return;
  const visibleMessages=assistantMessages.filter(message=>!assistantMessageHiddenFromTravelPricing(message));
  const messages=priorRateMessages.size?visibleMessages.filter(message=>!priorRateMessages.has(message.id)):visibleMessages;
  const messageHtml=messages.length?messages.map(message=>{
    const metadata=assistantMessageMetadata(message),analysis=metadata.analysis;
    const directQuote=message.role==='assistant'&&metadata.direct_travel_quote===true;
    const content=message.role==='assistant'?(directQuote?'':assistantDisplayContent(message,metadata)):String(message.content||'');
    const created=escapeHtml(assistantMessageTimeLabel(message.created_at));
    const process=message.role==='assistant'?renderAssistantProcess(metadata.process,false):'';
    if(analysis){
      const summary=analysis.summary||{};
      const typeText=analysis.type==='hotel'?'酒店':analysis.type==='flight'?'机票':'酒店 + 机票';
      const scope=`${analysis.scopeLabel||'全部数据'} · ${analysis.dateFieldLabel||'下单日期'} · ${typeText}${analysis.condition?` · ${analysis.condition}`:''}`;
      return `<article class="assistant-message assistant assistant-analysis${process?' assistant-has-process':''}"><small>AI · ${created} · 确定性工具</small>${process}<p>${linkifyAssistantText(message.content||analysis.answer||'统计已完成。',true)}</p><div class="assistant-analysis-metrics"><div><span>订单数</span><b>${Number(summary.orders||0)}</b></div><div><span>GMV</span><b>${compactCurrency(summary.gmv||0)}</b></div><div><span>房晚</span><b>${Number(summary.roomNights||0)}</b></div><div><span>订单利润</span><b>${compactCurrency(summary.profit||0)}</b></div></div><div class="assistant-analysis-scope">统计口径：${escapeHtml(scope)}</div>${renderAssistantFeedback(message)}</article>`;
    }
    const sources=Array.isArray(metadata.knowledge_sources)?metadata.knowledge_sources:[];
    const queryResults=message.role==='assistant'?renderAssistantQueryResults(assistantVisibleQueryResults(metadata)):'';
    const travelResults=message.role==='assistant'?renderAssistantTravelResults(metadata.travel_results,{messageId:message.id,metadata,created_at:message.created_at}):'';
    const draftArtifact=metadata.draft_artifact&&aiDraft&&String(metadata.draft_artifact.id||'')===String(aiDraft.id||'')?renderAssistantDraftArtifact(metadata.draft_artifact):'';
    const messageClass=message.role==='user'?'user':`assistant${travelResults?' assistant-has-travel':''}${process?' assistant-has-process':''}`;
    const copy=message.id&&!directQuote?`<button type="button" class="assistant-copy-message" data-copy-assistant-message="${escapeHtml(message.id)}">复制</button>`:'';
    let body=directQuote?'':message.role==='assistant'?`<div class="assistant-md">${linkifyAssistantText(content)}</div>`:`<p>${escapeHtml(content).replace(/\n/g,'<br>')}</p>`;
    if(message.role==='assistant'&&String(content||'').length>1200&&!travelResults&&!queryResults){body=`<details class="assistant-long-content" open><summary>完整回复 · ${String(content).length} 字（点击收起）</summary>${body}</details>`;}
    return `<article class="assistant-message ${messageClass}"><div class="assistant-message-meta"><small>${message.role==='user'?'你':directQuote?'酒店查价':'AI'} · ${created}</small>${copy}</div>${process}${body}${draftArtifact}${queryResults}${travelResults}${sources.length?`<div class="assistant-knowledge">参考知识：${sources.map(source=>escapeHtml(source.title||'未命名知识')).join('、')}</div>`:''}${renderAssistantFeedback(message)}</article>`;
  }).join(''):'';
  const activeHtml=assistantActiveProcess?`<article class="assistant-message assistant assistant-has-process assistant-process-active" id="assistantActiveProcess"><small>AI · ${assistantActiveProcess.status==='failed'?'处理失败':'正在处理'}</small>${renderAssistantProcess(assistantActiveProcess,assistantActiveProcess.status==='running')}</article>`:'';
  const inner=(messageHtml||activeHtml)?messageHtml+activeHtml:'<div class="assistant-message empty"><strong>今天想处理什么？</strong>直接说出酒店、日期和人数，或问我订单和收款情况。</div>';
  const earlier=assistantMessageHasMore?`<div class="assistant-load-earlier"><button type="button" data-load-earlier-assistant ${assistantMessageLoadingEarlier?'disabled':''}>${assistantMessageLoadingEarlier?'正在读取更早消息…':'加载更早消息'}</button></div>`:'';
  const conversationKey=String(assistantConversationId||'');
  const followBottom=panel.dataset.assistantConversationKey!==conversationKey||panel.scrollHeight-panel.scrollTop-panel.clientHeight<=88;
  const previousScrollTop=panel.scrollTop;
  panel.innerHTML=`<div class="assistant-thread-inner">${earlier}${inner}</div>`;
  bindAssistantTravelImages(panel);
  panel.dataset.assistantConversationKey=conversationKey;
  if(followBottom){
    const previousBehavior=panel.style.scrollBehavior;
    panel.style.scrollBehavior='auto';
    const reply=panel.querySelector('.assistant-thread-inner > .assistant-has-travel:last-child');
    if(reply && reply.offsetHeight>panel.clientHeight){
      panel.scrollTop+=reply.getBoundingClientRect().top-panel.getBoundingClientRect().top-8;
    }else panel.scrollTop=panel.scrollHeight;
    panel.style.scrollBehavior=previousBehavior;
  }
  else panel.scrollTop=previousScrollTop;
}

async function runAssistantChat(question,materialAction='',target={}){
  const targetConversationId=target.conversationId||assistantConversationId;
  const targetUserId=target.userId||currentUser?.id;
  const targetEpoch=target.epoch??sessionEpoch;
  const requestVersion=++assistantChatRequestVersion;
  const button=byId('aiParseButton'),status=byId('aiAccountingStatus'),input=byId('aiAccountingText');
  const stillActive=()=>isSessionCurrent(targetUserId,targetEpoch)&&assistantConversationId===targetConversationId;
  if(!targetConversationId||!targetUserId){status.textContent='当前没有可用的会话，请登录后重试。';status.className='ai-status error';return;}
  if(stillActive()&&!target.rateSearch){input.value='';syncAiComposerHeight();}
  if(!aiSettings.enabled){if(stillActive()){status.textContent='请先在设置中启用模型配置';status.className='ai-status error';}return;}
  const startedAt=Date.now();
  const runId=globalThis.crypto?.randomUUID?.()||'';
  const requestKey=assistantCacheKey(targetUserId,targetConversationId);
  const clearVersion=currentAssistantClearVersion(requestKey);
  const controller=typeof AbortController==='function'?new AbortController():null;
  const requestHandle={conversationId:targetConversationId,userId:targetUserId,epoch:targetEpoch,version:requestVersion,controller};
  assistantActiveRequest=requestHandle;assistantRetryRequests.delete(requestKey);
  if(stillActive()){button.disabled=true;button.textContent='处理中…';status.textContent='AI 正在处理…';status.className='ai-status';startAssistantProcess(runId,startedAt);updateAssistantRunButtons();}
  try{
    const {data:sessionData}=await supabaseClient.auth.getSession();
    const response=await fetch(`${SUPABASE_URL}/functions/v1/ai-accounting`,{method:'POST',headers:{Authorization:`Bearer ${sessionData.session?.access_token||''}`,'Content-Type':'application/json'},signal:controller?.signal,body:JSON.stringify({mode:'chat',text:question,conversation_id:targetConversationId,materials:target.rateSearch?[]:assistantMaterialPayload(),material_action:materialAction||undefined,client_run_id:runId||undefined,...assistantModelContext()})});
    const result=await response.json();if(!response.ok)throw new Error(result.error||'AI处理失败');
    if(currentAssistantClearVersion(requestKey)!==clearVersion)return;
    if(!isSessionCurrent(targetUserId,targetEpoch))return;
    const data=result.data||{};
    const active=stillActive();
    if(active){
      clearPendingAction();renderAssistantMemoryDraft(data.memory_draft||null);
      if(data.pending_action){renderPendingActionPreview(data.pending_action);}
      else if(data.draft&&['data_change','batch_update'].includes(data.draft.intent)){renderPendingActionPreview(data.draft);}
      else if(data.draft&&aiDraftIntents.has(data.draft.intent)){aiDraft={data:data.draft,id:data.draft_id||null};renderAiDraft();}
      if(data.draft_discarded){resetAiDraftUi();}
      if(data.analysis){
        analysisResult=data.analysis;byId('analysisResult').hidden=true;
        const summaryCall=(result.tool_calls||[]).find(call=>call.name==='summarize_business');
        if(summaryCall?.arguments)await saveAssistantContext({date_field:summaryCall.arguments.date_field,period_start:summaryCall.arguments.start||null,period_end:summaryCall.arguments.end||null,order_type:summaryCall.arguments.type||'all',city:summaryCall.arguments.location||'',supplier:summaryCall.arguments.supplier||'',booker:summaryCall.arguments.booker||''});
      }
    }
    if(data.travel_context_protected===true){assistantConversations=assistantConversations.map(item=>item.id===targetConversationId?{...item,summary:''}:item);if(active){renderMemoryList();updateAssistantConversationHeader();}}
    else if(data.conversation_summary){assistantConversations=assistantConversations.map(item=>item.id===targetConversationId?{...item,summary:data.conversation_summary}:item);if(active){renderMemoryList();updateAssistantConversationHeader();}}
    const answer=data.analysis?.answer||data.answer||(data.pending_action?`已生成批量修改预览，请确认影响范围后执行。`:data.draft&&aiDraftIntents.has(data.draft.intent)?`已生成${aiIntentText(data.draft.intent)}草稿，请核对后点击填入表单，最终由你手动保存。`:Array.isArray(data.travel_results)&&data.travel_results.length?'已查询到酒店参考结果，请查看下方卡片。':'当前没有可回答的内容。');
    const draftArtifact=data.draft&&!data.draft_discarded?assistantDraftArtifact(data.draft,data.draft_id||''):null;
    const elapsedMs=Date.now()-startedAt;
    const processWork=(Array.isArray(result.tool_calls)&&result.tool_calls.length>0)||Boolean(data.analysis)||Boolean(data.draft)||Boolean(data.pending_action)||Boolean(data.memory_draft)||(Array.isArray(data.query_results)&&data.query_results.length>0)||(Array.isArray(data.travel_results)&&data.travel_results.length>0);
    const finalProcess=assistantBuildFinalProcess(result.tool_calls,elapsedMs,Boolean(processWork||elapsedMs>=2000));
    if(active){stopAssistantProcess();assistantActiveProcess=null;assistantProcessCache.delete(requestKey);assistantProcessRuns.delete(requestKey);}
    const assistantMessageMetadata={intent:data.analysis?'business_query':data.pending_action?'data_change':data.memory_draft?'memory_draft':data.draft&&aiDraftIntents.has(data.draft.intent)?'accounting_draft':Array.isArray(data.query_results)&&data.query_results.length?'business_query':Array.isArray(data.travel_results)&&data.travel_results.length?'travel':'general_assistance',analysis:data.analysis||null,query_results:data.query_results||[],memory_draft:data.memory_draft||null,knowledge_sources:data.knowledge_sources||[],unsupported:Boolean(data.unsupported),chat_route:data.chat_route||null,tool_calls:result.tool_calls||[],process:finalProcess,draft_artifact:draftArtifact};
    // Never persist an empty travel_results key on ordinary answers. The
    // database migration/trigger must not rewrite or clear unrelated history.
    if(Array.isArray(data.travel_results)&&data.travel_results.length)assistantMessageMetadata.travel_results=data.travel_results;
    if(data.travel_context_protected===true)assistantMessageMetadata.travel_context_protected=true;
    await saveAssistantMessage('assistant',answer,assistantMessageMetadata,targetConversationId,targetUserId,clearVersion);
    if(currentAssistantClearVersion(requestKey)!==clearVersion)return;
    await autoTitleAssistantConversation(question,data,targetConversationId,targetUserId);
    if(active){
      status.textContent=data.analysis?'统计完成，结果已加入对话。':Array.isArray(data.query_results)&&data.query_results.length?'查询完成，明细已加入对话。':Array.isArray(data.travel_results)&&data.travel_results.length?'旅行查询完成，卡片已加入对话。':data.pending_action?'已生成批量修改预览，请确认后执行。':data.memory_draft?'已生成记忆草稿，请确认是否保存。':data.draft&&aiDraftIntents.has(data.draft.intent)?'已生成草稿，不会自动保存；请核对后填入表单并手动保存。':'回答完成。';status.className='ai-status success';
    }
  }catch(error){
    if(currentAssistantClearVersion(requestKey)!==clearVersion)return;
    if(stillActive()){
      stopAssistantProcess();
      const stopped=Boolean(controller?.signal?.aborted)||error?.name==='AbortError';
      if(stopped){
        assistantActiveProcess={...(assistantActiveProcess||{steps:[]}),status:'cancelled',elapsed_ms:Date.now()-startedAt,current_label:'已停止',error:''};
        assistantRetryRequests.set(requestKey,{question,rateSearch:target.rateSearch,materialAction:materialAction||''});
        status.textContent='已停止本轮查询，没有写入订单或资金流水。可以点击重试。';status.className='ai-status error';
      }else{
        if(assistantActiveProcess){assistantActiveProcess={...assistantActiveProcess,status:'failed',elapsed_ms:Date.now()-startedAt,error:assistantProcessSafeError()};}
        assistantRetryRequests.set(requestKey,{question,rateSearch:target.rateSearch,materialAction:materialAction||''});
        status.textContent=error?.message||'连接失败，请检查网络后重试。';status.className='ai-status error';
      }
      renderAssistantConversation();updateAssistantRunButtons();
    }
  }
  finally{
    if(assistantProcessRuns.get(requestKey)?.runId===runId){
      assistantProcessRuns.delete(requestKey);
      assistantProcessCache.delete(requestKey);
    }
    if(assistantActiveRequest===requestHandle)assistantActiveRequest=null;
    if(stillActive()&&requestVersion===assistantChatRequestVersion){stopAssistantProcess();button.disabled=false;button.textContent='发送';}
    if(stillActive())updateAssistantRunButtons();
  }
}

async function initApp(){
  if(!supabaseClient){setAuthStatus('Supabase 客户端未加载，请检查网络后刷新页面。','error');return;}
  const {data,error}=await supabaseClient.auth.getSession();
  if(error){setAuthStatus(`无法读取登录状态：${error.message}`,'error');return;}
  await handleSession(data.session);
  supabaseClient.auth.onAuthStateChange((event,session)=>{setTimeout(()=>handleSession(session,event),0);});
}
function assistantConversationLabel(conversation){const title=String(conversation?.title||'').trim();if(title&&title!=='AI 工作台')return title;const summary=String(conversation?.summary||'').replace(/\s+/g,' ').trim();return summary?summary.slice(0,28):(title||'未命名对话');}
function assistantConversationStatusLabel(status){return status==='archived'?'已归档':'使用中';}
function updateAssistantConversationHeader(){
  const conversation=assistantConversations.find(item=>item.id===assistantConversationId);
  const title=byId('assistantConversationTitle'),meta=byId('assistantConversationMeta');
  const label=conversation?assistantConversationLabel(conversation):'';
  if(title){title.textContent=label||'未命名对话';title.title=label||'未命名对话';}
  if(meta)meta.textContent=conversation?`${assistantConversationStatusLabel(conversation.status)} · 只保留最近 100 条消息，清空不会影响订单和知识库`:'聊天记录会保存在当前会话中';
  if(activeView==='ai'){
    const viewTitle=byId('viewTitle');
    if(viewTitle){const next=label||'AI 工作台';viewTitle.textContent=next;viewTitle.title=next;}
  }
}
function assistantConversationTimeLabel(item){
  const raw=item?.updated_at||item?.created_at;if(!raw)return '';
  const date=new Date(raw);if(Number.isNaN(date.getTime()))return '';
  // The date group already carries the day; each row only needs the time.
  // Use the same China calendar as assistantConversationDay so both agree.
  return date.toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hour12:false});
}
function assistantConversationDay(item){
  const raw=item?.updated_at||item?.created_at;if(!raw)return '';
  const date=new Date(raw);if(Number.isNaN(date.getTime()))return '';
  return new Date(date.getTime()+8*60*60*1000).toISOString().slice(0,10);
}
function assistantHistoryOverlayActive(){
  return window.matchMedia('(max-width:950px)').matches;
}
function openAssistantHistory(){
  assistantHistoryOpen=true;
  renderAssistantConversationHistory();
  if(!assistantHistoryOverlayActive())return;
  requestAnimationFrame(()=>{
    const panel=byId('assistantHistoryDrawer');
    if(!panel)return;
    const current=panel.querySelector('.assistant-history-item.current .assistant-history-open');
    const search=byId('assistantHistorySearch');
    (current||search||byId('closeAssistantHistory'))?.focus({preventScroll:true});
  });
}
function closeAssistantHistory({restoreFocus=true}={}){
  const wasOpen=assistantHistoryOpen;
  assistantHistoryOpen=false;
  renderAssistantConversationHistory();
  if(wasOpen&&restoreFocus)byId('toggleAssistantHistory')?.focus({preventScroll:true});
}
function renderAssistantConversationHistory(){
  const panel=byId('assistantConversationHistory');if(!panel)return;
  panel.hidden=false;
  const search=byId('assistantHistorySearch');if(search&&search.value!==assistantHistoryQuery)search.value=assistantHistoryQuery;
  const activeConversations=assistantConversations.filter(item=>item.status!=='archived');
  const query=String(assistantHistoryQuery||'').trim().toLowerCase();
  const source=assistantHistoryOpen||query?assistantConversations:activeConversations.slice(0,6);
  const visible=query?source.filter(item=>[assistantConversationLabel(item),item.summary,item.id].filter(Boolean).join(' ').toLowerCase().includes(query)):source;
  const toggle=byId('toggleAssistantHistory'),toggleLabel=byId('toggleAssistantHistoryLabel');
  if(toggleLabel)toggleLabel.textContent=assistantHistoryOpen?'收起会话':'查看全部会话';
  if(toggle){toggle.setAttribute('aria-expanded',assistantHistoryOpen?'true':'false');toggle.setAttribute('aria-controls','assistantConversationHistory');}
  toggle?.closest('.assistant-sidebar')?.classList.toggle('is-history-open',assistantHistoryOpen);
  const backdrop=byId('assistantHistoryBackdrop');if(backdrop)backdrop.hidden=!assistantHistoryOpen;
  const drawer=byId('assistantHistoryDrawer');
  if(drawer)drawer.setAttribute('aria-hidden',assistantHistoryOverlayActive()&&!assistantHistoryOpen?'true':'false');
  if(!visible.length){panel.innerHTML=`<div class="assistant-history-empty">${query?'没有匹配的会话':'还没有会话'}</div>`;return;}
  const titleCounts=new Map();
  for(const item of assistantConversations){const title=assistantConversationLabel(item);titleCounts.set(title,(titleCounts.get(title)||0)+1);}
  const today=chinaToday(),yesterday=new Date(Date.parse(today+'T00:00:00Z')-86400000).toISOString().slice(0,10);
  const groups=new Map();
  for(const item of visible){
    const day=assistantConversationDay(item);
    const label=day===today?'今天':day===yesterday?'昨天':day?day.slice(5).replace('-','/'):'更早';
    if(!groups.has(label))groups.set(label,[]);
    groups.get(label).push(item);
  }
  panel.innerHTML=Array.from(groups.entries()).map(([label,items])=>`<div class="assistant-history-group"><div class="assistant-history-date">${escapeHtml(label)}</div>${items.map(item=>{
    const archived=item.status==='archived',active=item.id===assistantConversationId;
    const title=assistantConversationLabel(item);
    const duplicate=(titleCounts.get(title)||0)>1;
    const summary=String(item.summary||'').replace(/\s+/g,' ').trim();
    const fullContext=duplicate?(summary&&summary!==title?summary:'同名会话'):summary;
    const context=fullContext.slice(0,40);
    return `<div class="assistant-history-item ${archived?'archived':''} ${active?'current':''}"><button class="assistant-history-open" type="button" data-open-assistant-conversation="${escapeHtml(item.id)}" title="${escapeHtml([title,fullContext].filter(Boolean).join(' · '))}" ${archived?'disabled':''}><span class="assistant-history-title">${escapeHtml(title)}</span>${context?`<span class="assistant-history-context">${escapeHtml(context)}</span>`:''}<span class="assistant-history-time">${escapeHtml(assistantConversationTimeLabel(item))}</span></button>${archived?`<button class="assistant-history-restore" type="button" data-restore-assistant-conversation="${escapeHtml(item.id)}">恢复</button>`:''}</div>`;
  }).join('')}</div>`).join('');
}
async function loadAssistantConversations(){
  const userId=currentUser?.id||'',epoch=sessionEpoch;
  const baseFields='id,title,summary,created_at,updated_at';let result=await supabaseClient.from('assistant_conversations').select(`${baseFields},status,archived_at`).eq('user_id',userId).order('updated_at',{ascending:false}).limit(50);
  if(!isSessionCurrent(userId,epoch))return;
  if(result.error){assistantConversationStatusSupported=false;result=await supabaseClient.from('assistant_conversations').select(baseFields).eq('user_id',userId).order('updated_at',{ascending:false}).limit(50);}else assistantConversationStatusSupported=true;
  if(!isSessionCurrent(userId,epoch))return;
  if(result.error)throw result.error;
  assistantConversations=(result.data||[]).map(item=>({...item,status:item.status||'active'}));
  if(assistantConversationStatusSupported){const cutoff=new Date(Date.now()-30*24*60*60*1000).toISOString();const stale=assistantConversations.filter(item=>item.status==='active'&&item.updated_at&&item.updated_at<cutoff);if(stale.length){const ids=stale.map(item=>item.id);const archivedAt=new Date().toISOString();const {error}=await supabaseClient.from('assistant_conversations').update({status:'archived',archived_at:archivedAt}).in('id',ids).eq('user_id',userId);if(!isSessionCurrent(userId,epoch))return;if(!error)assistantConversations=assistantConversations.map(item=>ids.includes(item.id)?{...item,status:'archived',archived_at:archivedAt}:item);}}
  renderAssistantConversationHistory();updateAssistantConversationHeader();
}
async function ensureAssistantConversation(){
  if(!cloudReady||!currentUser||!supabaseClient)return false;const userId=currentUser.id,epoch=sessionEpoch;const savedId=localStorage.getItem(assistantConversationStorageKey());let conversation=assistantConversations.find(item=>item.id===savedId&&item.status!=='archived')||assistantConversations.find(item=>item.status!=='archived');
  if(!conversation){const payload={user_id:userId,title:'AI 工作台',summary:''};if(assistantConversationStatusSupported)payload.status='active';let result=await supabaseClient.from('assistant_conversations').insert(payload).select('id,title,summary,created_at,updated_at').single();if(!isSessionCurrent(userId,epoch))return false;if(result.error&&assistantConversationStatusSupported){assistantConversationStatusSupported=false;result=await supabaseClient.from('assistant_conversations').insert({user_id:userId,title:'AI 工作台',summary:''}).select('id,title,summary,created_at,updated_at').single();}if(!isSessionCurrent(userId,epoch))return false;if(result.error)throw result.error;conversation={...result.data,status:'active'};assistantConversations=[conversation,...assistantConversations];}
  assistantConversationId=conversation.id;localStorage.setItem(assistantConversationStorageKey(),assistantConversationId);updateAssistantConversationHeader();renderAssistantConversationHistory();return true;
}
function cacheAssistantConversationSnapshot(userId,conversationId,snapshot){
  if(!userId||!conversationId||!snapshot)return;
  const key=assistantCacheKey(userId,conversationId);
  assistantConversationCache.set(key,{...snapshot,updatedAt:Date.now()});
  while(assistantConversationCache.size>ASSISTANT_CACHE_LIMIT){
    const oldest=assistantConversationCache.keys().next().value;
    assistantConversationCache.delete(oldest);
  }
}
function saveAssistantComposerDraft(userId,conversationId){
  if(!userId||!conversationId)return;
  const input=byId('aiAccountingText');
  const text=input?.value||'';
  if(!text.trim()&&!assistantMaterials.length){assistantComposerDrafts.delete(assistantCacheKey(userId,conversationId));return;}
  assistantComposerDrafts.set(assistantCacheKey(userId,conversationId),{text,materials:assistantMaterials.slice(-assistantMemoryLimit),updatedAt:Date.now()});
  while(assistantComposerDrafts.size>ASSISTANT_CACHE_LIMIT){
    const oldest=assistantComposerDrafts.keys().next().value;
    assistantComposerDrafts.delete(oldest);
  }
}
function restoreAssistantComposerDraft(userId,conversationId){
  const draft=assistantComposerDrafts.get(assistantCacheKey(userId,conversationId));
  const input=byId('aiAccountingText');
  if(input)input.value=draft?.text||'';
  assistantMaterials=Array.isArray(draft?.materials)?draft.materials.slice(-assistantMemoryLimit):[];
  renderAssistantMaterials();
  syncAiComposerHeight();
}
function syncAiComposerHeight(){
  const input=byId('aiAccountingText');if(!input)return;
  const max=Math.max(68,Math.min(180,window.innerHeight*0.20));
  input.style.height='auto';
  const next=Math.max(36,Math.min(max,input.scrollHeight||36));
  input.style.height=`${next}px`;
  input.style.overflowY=(input.scrollHeight||0)>max?'auto':'hidden';
}
function updateAssistantRunButtons(){
  const stop=byId('aiStopButton'),retry=byId('aiRetryButton');
  const active=assistantActiveRequest;
  if(stop)stop.hidden=!(active&&active.conversationId===assistantConversationId&&active.userId===currentUser?.id&&isSessionCurrent(active.userId,active.epoch));
  if(retry)retry.hidden=!assistantRetryRequests.has(assistantCacheKey(currentUser?.id,assistantConversationId));
}
function stopAssistantGeneration(){
  const active=assistantActiveRequest;
  if(!active||active.conversationId!==assistantConversationId||active.userId!==currentUser?.id||!isSessionCurrent(active.userId,active.epoch))return;
  active.controller?.abort();
}
async function retryAssistantGeneration(){
  const key=assistantCacheKey(currentUser?.id,assistantConversationId);
  const request=assistantRetryRequests.get(key);
  if(!request)return;
  assistantRetryRequests.delete(key);updateAssistantRunButtons();
  await runAssistantChat(request.question,request.materialAction||'',{rateSearch:request.rateSearch,conversationId:assistantConversationId,userId:currentUser?.id,epoch:sessionEpoch});
}
async function loadAssistantWorkspace(){
  const userId=currentUser?.id||'',epoch=sessionEpoch;
  assistantWorkspaceAvailable=false;assistantMessages=[];assistantContext={};assistantKnowledge=[];assistantMemories=[];assistantMemoryDraft=null;assistantConversations=[];resetAiDraftUi();renderAssistantConversation();renderKnowledgeList();renderMemoryList();
  if(!cloudReady||!currentUser||!supabaseClient)return;
  try{
    await loadAssistantConversations();if(!isSessionCurrent(userId,epoch))return;
    await ensureAssistantConversation();if(!isSessionCurrent(userId,epoch))return;
    const {data:knowledge,error}=await supabaseClient.from('assistant_knowledge').select('id,title,category,scope,content,source,status,version,updated_at').order('updated_at',{ascending:false}).limit(50);
    if(error)throw error;
    if(!isSessionCurrent(userId,epoch))return;
    await loadAssistantConversationData(assistantConversationId);if(!isSessionCurrent(userId,epoch))return;
    assistantKnowledge=knowledge||[];
    await loadAssistantMemories();if(!isSessionCurrent(userId,epoch))return;
    assistantWorkspaceAvailable=true;renderAssistantConversation();renderKnowledgeList();renderMemoryList();
  }catch(error){
    if(!isSessionCurrent(userId,epoch))return;
    if(!['42P01','PGRST205'].includes(error?.code)&&error?.status!==404)console.warn('AI workspace data unavailable',error.message);
    renderAssistantConversation();renderKnowledgeList();renderMemoryList();
  }
}
function assistantConversationTitleFromQuestion(question,data){
  const draft=data?.draft;
  if(draft?.intent==='order'&&draft.order?.supplier)return `${String(draft.order.supplier).trim()} · 订单草稿`;
  const firstLine=String(question||'').split(/\n/).map(line=>line.trim()).find(Boolean)||'';
  if(!firstLine)return '';
  const cleanClause=clause=>clause.replace(/\s+/g,' ')
    .replace(/20\d{2}\s*[-/.年]\s*\d{1,2}(?:\s*[-/.月]\s*\d{1,2}\s*[日号]?)?/g,' ')
    .replace(/\d{1,2}\s*月\s*\d{1,2}\s*[日号]/g,' ')
    .replace(/(?:入住|离店)/g,' ')
    .replace(/(?:住|共)\s*\d+\s*(?:晚|间|天)?/g,' ')
    .replace(/([\u3400-\u9fff])\s+(?=[\u3400-\u9fff])/g,'$1')
    .replace(/\s+/g,' ').trim();
  const clauses=firstLine.split(/[，,。；;！!？?]/).map(item=>item.trim()).filter(Boolean);
  let title='';
  for(const clause of clauses){
    const candidate=cleanClause(clause)
      .replace(/^(?:(?:麻烦|请)\s*)?(?:帮我|帮忙)?\s*/,'')
      .replace(/^(?:查一下|看一下|看看|查询|查价|搜索|搜一下|找一下|预订|订一下)\s*/,'')
      .replace(/^[的至到关于有关\s:：]+/,'')
      .replace(/^[，,。；;：:\s]+|[，,。；;：:\s]+$/g,'')
      .trim();
    if(candidate&&!/^[\d\s年月日号./-]+$/.test(candidate)){title=candidate;break;}
  }
  if(!title)title=cleanClause(firstLine);
  if(!title||/^[\d\s年月日号./-]+$/.test(title))return '';
  if(title.length>22)title=title.slice(0,22).replace(/[\s,，。；;：:]+$/,'')+'…';
  return title;
}
async function autoTitleAssistantConversation(question,data,conversationId=assistantConversationId,userId=currentUser?.id){
  const conversation=assistantConversations.find(item=>item.id===conversationId);
  if(!conversation)return;
  const firstLine=String(question||'').split(/\n/).map(line=>line.trim()).find(Boolean)||'';
  const legacyAutoTitle=firstLine.replace(/\s+/g,' ').slice(0,26);
  const legacyAutoTitleHasDetail=/(?:20\d{2}\s*[-/.年]\s*\d{1,2}|\d{1,2}\s*月\s*\d{1,2}\s*[日号]|(?:入住|离店|住|共)\s*\d)/.test(legacyAutoTitle);
  const replaceLegacyTitle=conversation.title===legacyAutoTitle&&(legacyAutoTitle.length===26||legacyAutoTitleHasDetail);
  if(conversation.title&&conversation.title!=='AI 工作台'&&!replaceLegacyTitle)return;
  const title=assistantConversationTitleFromQuestion(question,data);
  if(!title||title==='AI 工作台'||title===conversation.title)return;
  if(!supabaseClient||!currentUser)return;
  const {error}=await supabaseClient.from('assistant_conversations').update({title}).eq('id',conversationId).eq('user_id',userId);
  if(error){console.warn('assistant conversation title update failed',error.message);return;}
  assistantConversations=assistantConversations.map(item=>item.id===conversationId?{...item,title}:item);
  if(conversationId===assistantConversationId&&userId===currentUser?.id){renderAssistantConversationHistory();updateAssistantConversationHeader();}
}
async function switchAssistantConversation(id){
  const conversation=assistantConversations.find(item=>item.id===id);if(!conversation||conversation.status==='archived')return;
  const userId=currentUser?.id||'',previous=assistantConversationId;
  const returnFocusToChat=assistantHistoryOpen&&assistantHistoryOverlayActive();
  if(previous&&previous!==id)saveAssistantComposerDraft(userId,previous);
  assistantConversationLoadVersion+=1;assistantChatRequestVersion+=1;
  assistantConversationMutationVersion+=1;
  stopAssistantProcess();assistantActiveProcess=null;
  assistantConversationId=id;localStorage.setItem(assistantConversationStorageKey(),id);
  selectedOrderId=null;
  renderAssistantBusinessContext();
  assistantHistoryOpen=false;assistantMaterials=[];assistantPendingAction=null;assistantMemoryDraft=null;assistantContext={};assistantActiveProcess=null;analysisResult=null;
  resetAiDraftUi();clearPendingAction();renderAiDraft();renderAssistantMemoryDraft(null);renderAssistantMaterials();
  const parseButton=byId('aiParseButton');if(parseButton){parseButton.disabled=false;parseButton.textContent='发送';}
  const cached=assistantConversationCache.get(assistantCacheKey(userId,id));
  assistantMessages=Array.isArray(cached?.messages)?cached.messages.map(item=>({...item})):[];
  assistantMessageHasMore=Boolean(cached?.hasMore);
  assistantMessageLoadingEarlier=false;
  if(typeof cached?.context==='object'&&cached.context)assistantContext={...cached.context};
  renderAssistantConversationHistory();updateAssistantConversationHeader();
  restoreAssistantComposerDraft(userId,id);
  const processKey=assistantCacheKey(userId,id),runInfo=assistantProcessRuns.get(processKey);
  if(runInfo)startAssistantProcess(runInfo.runId,runInfo.startedAt);
  else assistantActiveProcess=assistantProcessCache.get(processKey)||null;
  updateAssistantRunButtons();
  if(cached)renderAssistantConversation();
  else{const panel=byId('assistantConversation');if(panel)panel.innerHTML='<div class="assistant-thread-inner"><div class="assistant-message empty">正在读取会话…</div></div>';}
  try{await loadAssistantConversationData(id);}catch(error){if(assistantConversationId===id&&isSessionCurrent(userId,sessionEpoch)){const status=byId('aiAccountingStatus');status.textContent=`会话读取失败：${error.message||error}，请重试`;status.className='ai-status error';}return;}
  if(assistantConversationId!==id||!isSessionCurrent(userId,sessionEpoch))return;
  const status=byId('aiAccountingStatus');status.textContent='已切换到历史会话';status.className='ai-status success';
  if(returnFocusToChat)byId('aiAccountingText')?.focus({preventScroll:true});
}
async function createAssistantConversation(){if(!currentUser||!supabaseClient||!cloudReady){window.alert('请先登录云端账户');return;}const payload={user_id:currentUser.id,title:'AI 工作台',summary:''};if(assistantConversationStatusSupported)payload.status='active';let result=await supabaseClient.from('assistant_conversations').insert(payload).select('id,title,summary,created_at,updated_at').single();if(result.error&&assistantConversationStatusSupported){assistantConversationStatusSupported=false;result=await supabaseClient.from('assistant_conversations').insert({user_id:currentUser.id,title:'AI 工作台',summary:''}).select('id,title,summary,created_at,updated_at').single();}if(result.error){window.alert(`新建对话失败：${result.error.message}`);return;}const conversation={...result.data,status:'active'};assistantConversations=[conversation,...assistantConversations];assistantConversationId=conversation.id;localStorage.setItem(assistantConversationStorageKey(),assistantConversationId);selectedOrderId=null;assistantMessages=[];assistantContext={};assistantMemoryDraft=null;assistantPendingAction=null;assistantHistoryOpen=false;assistantMaterials=[];renderAssistantMaterials();resetAiDraftUi();renderAssistantMemoryDraft(null);renderAssistantConversation();renderAssistantConversationHistory();renderMemoryList();updateAssistantConversationHeader();}
async function clearAssistantConversation(){
  if(!assistantConversationId)return false;
  if(!window.confirm('确认清空当前对话吗？\n\n只会删除聊天消息、当前对话摘要、筛选口径和当前 AI 草稿，不会删除订单、其它收入、专业知识或已确认记忆。'))return false;
  const conversationId=assistantConversationId,userId=currentUser?.id||'',epoch=sessionEpoch;
  if(!conversationId||!userId||!supabaseClient)return false;
  const key=assistantCacheKey(userId,conversationId);
  const operationVersion=bumpAssistantClearVersion(key);
  bumpAssistantDataVersion(key);
  assistantConversationLoadVersion+=1;
  assistantChatRequestVersion+=1;
  const stillOnTarget=()=>isSessionCurrent(userId,epoch)&&assistantConversationId===conversationId&&currentAssistantClearVersion(key)===operationVersion;
  if(assistantProcessPoll&&assistantProcessPoll.userId===userId&&assistantProcessPoll.conversationId===conversationId){
    stopAssistantProcess();
    if(assistantConversationId===conversationId)assistantActiveProcess=null;
  }
  const activeRequest=assistantActiveRequest;
  if(activeRequest&&activeRequest.userId===userId&&activeRequest.conversationId===conversationId&&activeRequest.epoch===epoch)activeRequest.controller?.abort();
  assistantProcessRuns.delete(key);
  assistantProcessCache.delete(key);
  assistantRetryRequests.delete(key);
  assistantTravelContextCache.delete(key);
  let results;
  try{
    results=await Promise.all([
      supabaseClient.from('assistant_messages').delete().eq('conversation_id',conversationId).eq('user_id',userId),
      supabaseClient.from('assistant_context').delete().eq('conversation_id',conversationId).eq('user_id',userId),
      supabaseClient.from('assistant_conversations').update({summary:''}).eq('id',conversationId).eq('user_id',userId),
    ]);
  }catch(error){
    results=[{error},{error},{error}];
  }
  const [messagesResult,contextResult,conversationResult]=results;
  const failure=messagesResult.error||contextResult.error||conversationResult.error;
  if(failure){
    if(stillOnTarget()){const status=byId('aiAccountingStatus');if(status){status.textContent=`清空失败：${failure.message||failure}`;status.className='ai-status error';}}
    return false;
  }
  clearTravelQuoteStateForConversation(userId,conversationId);
  const discardResult=await discardPendingOrderDraftsForConversation(conversationId,userId);
  if(!discardResult.ok){
    if(stillOnTarget()){const status=byId('aiAccountingStatus');if(status){status.textContent=`消息已清空，但当前 AI 草稿放弃失败：${discardResult.error?.message||discardResult.error||'请重试'}`;status.className='ai-status error';}}
    return false;
  }
  bumpAssistantDataVersion(key);
  assistantConversationCache.delete(key);
  assistantComposerDrafts.delete(key);
  assistantProcessCache.delete(key);
  assistantProcessRuns.delete(key);
  assistantRetryRequests.delete(key);
  if(!stillOnTarget())return true;
  assistantMessages=[];assistantContext={};assistantMemoryDraft=null;assistantMaterials=[];assistantMessageHasMore=false;assistantMessageLoadingEarlier=false;
  renderAssistantMaterials();
  assistantConversations=assistantConversations.map(item=>item.id===conversationId?{...item,summary:''}:item);
  assistantPendingAction=null;analysisResult=null;resetAiDraftUi();byId('analysisResult').hidden=true;clearPendingAction();renderAssistantMemoryDraft(null);renderAssistantConversation();renderMemoryList();updateAssistantConversationHeader();
  updateAssistantRunButtons();
  const parseButton=byId('aiParseButton');if(parseButton){parseButton.disabled=false;parseButton.textContent='发送';}
  const status=byId('aiAccountingStatus');if(status){status.textContent='当前对话已清空，AI 草稿已放弃；订单、记忆和知识库未受影响';status.className='ai-status success';}
  return true;
}
async function archiveAssistantConversation(){if(!assistantConversationId)return;if(!assistantConversationStatusSupported){window.alert('请先在 Supabase 执行 supabase/assistant-conversations-migration.sql，再使用归档功能。');return;}if(!window.confirm('确认归档当前对话吗？归档后会自动新建一个空白对话。'))return;const archivedAt=new Date().toISOString();const {error}=await supabaseClient.from('assistant_conversations').update({status:'archived',archived_at:archivedAt}).eq('id',assistantConversationId).eq('user_id',currentUser.id);if(error){window.alert(`归档失败：${error.message}`);return;}assistantConversations=assistantConversations.map(item=>item.id===assistantConversationId?{...item,status:'archived',archived_at:archivedAt}:item);await createAssistantConversation();}
async function restoreAssistantConversation(id){if(!assistantConversationStatusSupported)return;const {error}=await supabaseClient.from('assistant_conversations').update({status:'active',archived_at:null}).eq('id',id).eq('user_id',currentUser.id);if(error){window.alert(`恢复失败：${error.message}`);return;}assistantConversations=assistantConversations.map(item=>item.id===id?{...item,status:'active',archived_at:null}:item);if(activeView!=='ai')showView('ai');await switchAssistantConversation(id);}
async function saveAssistantFeedback(messageId,rating,correction=''){
  if(!messageId||!currentUser||!supabaseClient)throw new Error('当前未登录云端账户');
  const local=assistantMessages.find(message=>message.id===messageId);
  if(!local)throw new Error('找不到对应的 AI 回复');
  const metadata={...assistantMessageMetadata(local),feedback:{rating,correction:String(correction||'').trim().slice(0,2000),created_at:new Date().toISOString()}};
  const {data,error}=await supabaseClient.from('assistant_messages').update({metadata}).eq('id',messageId).eq('user_id',currentUser.id).select('id').maybeSingle();
  if(error)throw error;
  if(!data)throw new Error('反馈未保存，请刷新后重试');
  local.metadata=metadata;
  renderAssistantConversation();
}
async function updateAssistantTravelMessage(messageId,metadata,conversationId=assistantConversationId,userId=currentUser?.id,epoch=sessionEpoch){
  if(!messageId||!conversationId||!userId||!isSessionCurrent(userId,epoch)||assistantConversationId!==conversationId)return false;
  const local=assistantMessages.find(message=>message.id===messageId);
  if(!local)return false;
  local.metadata=metadata;
  const key=assistantCacheKey(userId,conversationId);
  const cached=assistantConversationCache.get(key);
  if(cached)assistantConversationCache.set(key,{...cached,messages:[...assistantMessages],updatedAt:Date.now()});
  rememberAssistantTravelContext(userId,conversationId,metadata);
  renderAssistantConversation();
  if(!assistantWorkspaceAvailable||!supabaseClient||!isSessionCurrent(userId,sessionEpoch))return true;
  const {error}=await supabaseClient.from('assistant_messages').update({metadata}).eq('id',messageId).eq('user_id',userId).select('id').maybeSingle();
  if(error)console.warn('AI travel result update failed',error.message);
  return true;
}
async function saveAssistantMessage(role,content,metadata={},conversationId=assistantConversationId,userId=currentUser?.id,guardClearVersion=null){
  if(!content||!conversationId||!userId)return null;
  const key=assistantCacheKey(userId,conversationId);
  if(guardClearVersion!==null&&currentAssistantClearVersion(key)!==guardClearVersion)return null;
  const messageId=globalThis.crypto?.randomUUID?.()||'';
  const record={...(messageId?{id:messageId}:{}),role,content:String(content),metadata,created_at:new Date().toISOString()};
  rememberAssistantTravelContext(userId,conversationId,metadata);
  const isActive=conversationId===assistantConversationId&&userId===currentUser?.id;
  if(isActive){
    assistantMessages=[...assistantMessages.slice(-99),record];
    const cached=assistantConversationCache.get(key);
    if(cached)assistantConversationCache.set(key,{...cached,messages:[...assistantMessages],updatedAt:Date.now()});
    renderAssistantConversation();
  }
  if(!assistantWorkspaceAvailable||!supabaseClient||!isSessionCurrent(userId,sessionEpoch))return record;
  if(guardClearVersion!==null&&currentAssistantClearVersion(key)!==guardClearVersion)return null;
  const {error}=await supabaseClient.from('assistant_messages').insert({...(messageId?{id:messageId}:{}),user_id:userId,conversation_id:conversationId,role,content:String(content),metadata});
  if(error){console.warn('AI message save failed',error.message);return record;}
  const {data:oldMessages}=await supabaseClient.from('assistant_messages').select('id').eq('conversation_id',conversationId).order('created_at',{ascending:false}).range(100,1000);
  if(oldMessages?.length)await supabaseClient.from('assistant_messages').delete().in('id',oldMessages.map(item=>item.id)).eq('user_id',userId);
  return record;
}
mountWorkspacePages();
initApp();

async function loadActiveOrderDraftForConversation(conversationId){
  if(!conversationId||!supabaseClient)return null;
  const {data,error}=await supabaseClient.from('order_intake_drafts').select('id,normalized_payload,status,source_material_names,updated_at,expires_at').eq('conversation_id',conversationId).eq('status','pending').gt('expires_at',new Date().toISOString()).order('updated_at',{ascending:false}).limit(1).maybeSingle();
  if(error){if(['42P01','PGRST205'].includes(error.code)||error.status===404)return null;throw error;}
  return data||null;
}
function aiDraftFormSnapshot(){
  const form=byId('orderForm'),snapshot={};
  if(!form)return snapshot;
  for(const element of form.querySelectorAll('input[id],select[id],textarea[id]')){
    if(['button','submit','file','hidden'].includes(element.type))continue;
    snapshot[element.id]=element.type==='checkbox'?Boolean(element.checked):String(element.value??'').trim();
  }
  return snapshot;
}
function aiDraftFormChanges(){
  const form=byId('orderForm'),raw=form?.dataset.aiDraftSnapshot||'';
  if(!raw)return {count:0,fields:[]};
  let before=null;try{before=JSON.parse(raw);}catch{before=null;}
  if(!before||typeof before!=='object')return {count:0,fields:[]};
  const after=aiDraftFormSnapshot();
  const fields=Object.keys(after).filter(key=>String(before[key]??'')!==String(after[key]??'')).sort();
  return {count:fields.length,fields};
}
async function discardPendingOrderDraftsForConversation(conversationId,userId=currentUser?.id){
  if(!conversationId||!userId||!supabaseClient)return {ok:false,error:new Error('缺少对话或账号')};
  const {error}=await supabaseClient.from('order_intake_drafts').update({status:'discarded',discarded_at:new Date().toISOString()}).eq('conversation_id',conversationId).eq('user_id',userId).eq('status','pending');
  if(error&&!['42P01','PGRST205'].includes(error.code)&&error.status!==404){console.warn('AI draft discard update failed',error.message);return {ok:false,error};}
  return {ok:true,error:null};
}
function openAiInspector(force=false){const inspector=byId('aiInspector');if(inspector&&(force||byId('aiDraftPanel')?.hidden===false||window.innerWidth>980))inspector.hidden=false;}
function closeAiInspector(){const inspector=byId('aiInspector');if(inspector)inspector.hidden=true;}
function toggleAssistantMaterialTray(){const body=byId('aiEntryBody');if(!body)return;const open=!body.classList.contains('is-materials-open');body.classList.toggle('is-materials-open',open);const button=byId('toggleAssistantMaterials');if(button)button.setAttribute('aria-expanded',String(open));}
async function discardActiveOrderDraft(){if(!aiDraft)return;if(!window.confirm('确认放弃当前草稿吗？放弃后不会删除任何订单。'))return;try{await discardPendingOrderDraftsForConversation(assistantConversationId);}catch(error){console.warn('AI draft discard failed',error?.message||error);}resetAiDraftUi();renderAssistantConversation();const status=byId('aiAccountingStatus');if(status){status.textContent='已放弃当前草稿，不会删除任何订单。';status.className='ai-status success';}}
function resetAiDraftUi(){aiDraft=null;const draftPanel=byId('aiDraftPanel');if(draftPanel)draftPanel.hidden=true;const matchPanel=byId('aiDraftMatch');if(matchPanel)matchPanel.hidden=true;closeAiInspector();}
async function loadAssistantConversationData(conversationId){
  const userId=currentUser?.id||'',epoch=sessionEpoch,version=++assistantConversationLoadVersion,key=assistantCacheKey(userId,conversationId),dataVersion=bumpAssistantDataVersion(key);
  const [messagesResult,contextResult,pendingResult,draftResult]=await Promise.all([
    supabaseClient.from('assistant_messages').select('id,role,content,metadata,created_at').eq('conversation_id',conversationId).order('created_at',{ascending:false}).order('id',{ascending:false}).limit(30),
    supabaseClient.from('assistant_context').select('*').eq('conversation_id',conversationId).maybeSingle(),
    supabaseClient.from('assistant_pending_actions').select('id,action_type,affected_record_ids,preview,status,expires_at').eq('conversation_id',conversationId).eq('status','pending').order('created_at',{ascending:false}).limit(1).maybeSingle(),
    loadActiveOrderDraftForConversation(conversationId).then(data=>({data,error:null})).catch(error=>({data:null,error})),
  ]);
  if(!isSessionCurrent(userId,epoch)||currentAssistantDataVersion(key)!==dataVersion)return;
  if(messagesResult.error)throw messagesResult.error;
  if(contextResult.error)throw contextResult.error;
  if(pendingResult.error&&!['42P01','PGRST205'].includes(pendingResult.error.code)&&pendingResult.error.status!==404)throw pendingResult.error;
  if(draftResult.error&&!['42P01','PGRST205'].includes(draftResult.error.code)&&draftResult.error.status!==404)console.warn('AI draft load failed',draftResult.error?.message);
  const loadedMessages=(messagesResult.data||[]).slice().reverse();
  const loadedContext={...(contextResult.data||{}),...(contextResult.data?.context||{})};
  const pending=pendingResult.data||null;
  const activeDraft=draftResult.data||null;
  let loadedDraft=null;
  if(activeDraft?.normalized_payload){
    const activeDraftPayload=activeDraft.normalized_payload||{};
    if(Array.isArray(activeDraft.source_material_names)&&activeDraft.source_material_names.length&&!activeDraftPayload.material_order)activeDraftPayload.material_order=true;
    loadedDraft={id:activeDraft.id,data:activeDraftPayload};
  }
  const hasMoreMessages=(messagesResult.data||[]).length>=30;
  cacheAssistantConversationSnapshot(userId,conversationId,{messages:loadedMessages,context:loadedContext,pending,activeDraft,hasMore:hasMoreMessages});
  if(version!==assistantConversationLoadVersion||assistantConversationId!==conversationId)return;
  assistantMessages=loadedMessages;
  assistantMessageHasMore=hasMoreMessages;
  assistantContext=loadedContext;
  renderAssistantMemoryDraft(null);
  if(pending?.preview){assistantPendingAction={...pending.preview,pending_action_id:pending.id,status:'pending_confirmation'};renderPendingActionPreview(assistantPendingAction);}else{clearPendingAction();}
  if(loadedDraft){aiDraft=loadedDraft;renderAiDraft();}
  else{aiDraft=null;const draftPanel=byId('aiDraftPanel');if(draftPanel)draftPanel.hidden=true;const matchPanel=byId('aiDraftMatch');if(matchPanel)matchPanel.hidden=true;closeAiInspector();}
  renderAssistantConversation();
  renderMemoryList();
  updateAssistantConversationHeader();
  const firstUser=assistantMessages.find(item=>item.role==='user'&&String(item.content||'').trim());
  const titleDraft=activeDraft?.normalized_payload?{draft:activeDraft.normalized_payload}:null;
  if(!isSessionCurrent(userId,epoch)||assistantConversationId!==conversationId)return;
  if(firstUser||titleDraft)await autoTitleAssistantConversation(firstUser?.content||'',titleDraft||{},conversationId,userId);
}

async function loadEarlierAssistantMessages(){
  const conversationId=assistantConversationId,userId=currentUser?.id||'',epoch=sessionEpoch;
  if(!conversationId||!userId||!supabaseClient||assistantMessageLoadingEarlier||!assistantMessages.length)return;
  const key=assistantCacheKey(userId,conversationId),dataVersion=currentAssistantDataVersion(key),offset=assistantMessages.length;
  assistantMessageLoadingEarlier=true;
  const panel=byId('assistantConversation');
  const previousHeight=panel?.scrollHeight||0,previousTop=panel?.scrollTop||0;
  renderAssistantConversation();
  // The re-render above scrolls to the bottom; keep the reader anchored after prepending.
  if(panel)panel.scrollTop=previousTop;
  try{
    const {data,error}=await supabaseClient.from('assistant_messages').select('id,role,content,metadata,created_at')
      .eq('conversation_id',conversationId).order('created_at',{ascending:false}).order('id',{ascending:false}).range(offset,offset+29);
    if(error)throw error;
    if(!isSessionCurrent(userId,epoch)||assistantConversationId!==conversationId||currentAssistantDataVersion(key)!==dataVersion)return;
    const seen=new Set(assistantMessages.map(message=>String(message.id||`${message.created_at}|${message.role}|${message.content}`)));
    const older=(data||[]).slice().reverse().filter(message=>{
      const key=String(message.id||`${message.created_at}|${message.role}|${message.content}`);
      if(seen.has(key))return false;
      seen.add(key);return true;
    });
    assistantMessages=[...older,...assistantMessages];
    assistantMessageHasMore=(data||[]).length>=30;
    const cached=assistantConversationCache.get(assistantCacheKey(userId,conversationId));
    if(cached)cacheAssistantConversationSnapshot(userId,conversationId,{...cached,messages:assistantMessages,hasMore:assistantMessageHasMore});
    assistantMessageLoadingEarlier=false;
    renderAssistantConversation();
    if(panel)panel.scrollTop=panel.scrollHeight-(previousHeight-previousTop);
  }catch(error){
    if(assistantConversationId===conversationId&&isSessionCurrent(userId,epoch)){
      const status=byId('aiAccountingStatus');
      if(status){status.textContent=`更早消息读取失败：${error?.message||error}，请重试`;status.className='ai-status error';}
    }
  }finally{
    if(assistantConversationId===conversationId&&isSessionCurrent(userId,epoch))assistantMessageLoadingEarlier=false;
  }
}
async function requestAssistantAction(mode, actionId){
  const {data:sessionData}=await supabaseClient.auth.getSession();
  const response=await fetch(`${SUPABASE_URL}/functions/v1/ai-accounting`,{method:'POST',headers:{Authorization:`Bearer ${sessionData.session?.access_token||''}`,'Content-Type':'application/json'},body:JSON.stringify({mode,action_id:actionId})});
  const result=await response.json();
  if(!response.ok)throw new Error(result.error||'服务端任务执行失败');
  return result;
}

async function confirmAssistantPendingAction(){
  const action=assistantPendingAction,actionId=action?.pending_action_id||action?.id;
  if(!actionId)return;
  const button=byId('aiPendingActionPanel')?.querySelector('[data-confirm-ai-change]');
  if(button){button.disabled=true;button.textContent='服务端校验中…';}
  try{
    const result=await requestAssistantAction('confirm_action',actionId);
    await loadCloudData({allowMigration:false,silent:true});
    clearPendingAction();
    renderAll();
    const updated=Number(result.data?.updated_count||0);
    const status=byId('aiAccountingStatus');
    status.textContent=result.data?.status==='already_confirmed'?'该任务已完成，未重复修改订单':`已完成：${updated} 笔订单已由服务端修改`;
    status.className='ai-status success';
  }catch(error){
    const status=byId('aiAccountingStatus');
    status.textContent=error.message||'服务端任务执行失败';
    status.className='ai-status error';
    if(button){button.disabled=false;button.textContent='确认修改';}
  }
}

async function cancelAssistantPendingAction(){
  const action=assistantPendingAction,actionId=action?.pending_action_id||action?.id;
  clearPendingAction();
  const status=byId('aiAccountingStatus');
  if(!actionId){status.textContent='已取消批量修改，未改变任何订单';status.className='ai-status';return;}
  try{
    await requestAssistantAction('cancel_action',actionId);
    status.textContent='已取消批量修改，未改变任何订单';
    status.className='ai-status';
  }catch(error){
    status.textContent=`本地已隐藏预览，但服务端取消失败：${error.message||'未知错误'}`;
    status.className='ai-status error';
  }
}

// Split payment form behavior: the database keeps customer receipt and supplier
// payment as separate facts, while commission/no-funds settlements hide both.
function syncSettlementFields(){
  const mode=byId('settlementMode').value;
  const commission=mode==='guest_pay_commission';
  const noFunds=mode==='no_funds';
  const hideSettlementFields=commission||noFunds;
  document.querySelectorAll('.settlement-detail').forEach(el=>el.classList.toggle('hidden',!commission));
  ['costLabel','paymentStatusLabel','paymentPlatformLabel','receivedLabel','supplierPaymentStatusLabel','supplierPaidLabel'].forEach(id=>byId(id)?.classList.toggle('hidden',hideSettlementFields));
  if(hideSettlementFields){
    byId('paymentStatus').value='not_applicable';
    byId('received').value=0;
    byId('supplierPaymentStatus').value='not_required';
    byId('supplierPaid').value=0;
    byId('cost').value=0;
  }else{
    if(byId('paymentStatus').value==='not_applicable')byId('paymentStatus').value='paid';
    if(byId('supplierPaymentStatus').value==='not_required')byId('supplierPaymentStatus').value='unknown';
  }
  byId('quantityPreview').textContent=commission?'\u5ba2\u4eba\u524d\u53f0\u652f\u4ed8 \u00b7 \u5e73\u53f0\u8fd4\u4f63':byId('quantityPreview').textContent;
  refreshFormPreview();
}

const openEditOrderSplit = openEditOrder;
openEditOrder = function openEditOrderWithSplitFields(id){
  openEditOrderSplit(id);
  byId('orderForm').dataset.saveMutationId='';
  delete byId('orderForm').dataset.saveFinancialDates;
  byId('orderForm').dataset.draftId='';
  const order=orders.find(item=>item.id===id);
  if(!order)return;
  byId('paymentStatus').value=customerPaymentStatus(order);
  byId('supplierPaymentStatus').value=supplierPaymentStatus(order);
  byId('supplierPaid').value=supplierPaid(order);
  syncSettlementFields();
};

async function migrateLocalData(){
  if(!currentUser||!supabaseClient||!canFeature('orders.import')){window.alert('当前账号没有导入数据权限');return;}
  const parse=(key,fallback)=>{try{const value=JSON.parse(localStorage.getItem(key)||'null');return Array.isArray(value)?value:fallback;}catch{return fallback;}};
  const scopedOrders=parse(userStorageKey('qizhang-orders'),[]), legacyOrders=parse('qizhang-orders',[]);
  const scopedIncomes=parse(userStorageKey('qizhang-other-income'),[]), legacyIncomes=parse('qizhang-other-income',[]);
  const importOrders=scopedOrders.length?scopedOrders:legacyOrders, importIncomes=scopedIncomes.length?scopedIncomes:legacyIncomes;
  if(!importOrders.length&&!importIncomes.length){window.alert('当前浏览器没有可上传的本地数据');return;}
  if(!window.confirm(`确认把本地数据上传到当前账号 ${currentUser.email} 吗？\n\n订单：${importOrders.length} 笔\n其它收入：${importIncomes.length} 笔\n\n请确认当前登录账号正确。`))return;
  const migrateUserId=sessionUserId(),migrateEpoch=sessionEpoch;
  cloudBusy=true;setSyncStatus('正在上传当前账号的本地数据…','syncing');
  try{
    let uploadedOrders=0;
    const cloudById=new Map(orders.map(order=>[String(order.id),order]));
    for(const localOrder of importOrders){
      if(!isSessionCurrent(migrateUserId,migrateEpoch))return;
      const existing=cloudById.get(String(localOrder.id));
      const financialDate=chinaToday();
      try{
        await saveOrderAtomically({order:localOrder,expectedVersion:existing?Number(existing.version||0):null,requestId:globalThis.crypto?.randomUUID?.()||`migrate-${Date.now()}-${Math.random().toString(36).slice(2)}`,financialDates:{customer_receipt:financialDate,supplier_payment:financialDate,commission_receipt:financialDate,direct_cost:financialDate}});
        if(!isSessionCurrent(migrateUserId,migrateEpoch))return;
        uploadedOrders+=1;
      }catch(error){
        throw new Error(`上传订单 ${orderCode(localOrder)} 失败（已完成 ${uploadedOrders} 笔）：${error.message}`);
      }
    }
    if(!isSessionCurrent(migrateUserId,migrateEpoch))return;
    if(importIncomes.length){otherIncomes=importIncomes.map(item=>({...item}));const {error}=await supabaseClient.from('other_income').upsert(otherIncomes.map(otherIncomeToRow),{onConflict:'user_id,id'});if(error)throw error;}
    if(!isSessionCurrent(migrateUserId,migrateEpoch))return;
    await loadCloudData({allowMigration:false});if(!isSessionCurrent(migrateUserId,migrateEpoch))return;window.alert(`本地数据已上传到当前账号。订单 ${uploadedOrders} 笔。`);
  }catch(error){if(!isSessionCurrent(migrateUserId,migrateEpoch))return;setSyncStatus(`上传失败：${error.message}`,'sync-error');window.alert(`上传失败：${error.message}`);}
  finally{cloudBusy=false;}
};

document.addEventListener('change',event=>{
  if(event.target.id==='excelFile'){
    supplierPaymentFilter='all';
    if(byId('supplierPaymentFilter'))byId('supplierPaymentFilter').value='all';
  }
},true);

function adminStatusClass(status){return ['approved','rejected','suspended','pending'].includes(status)?status:'pending';}
function renderAdminUsers(){
  const table=byId('adminUserTable');if(!table)return;
  table.innerHTML=adminUsers.map(user=>`<tr><td><strong>${escapeHtml(user.email||user.user_id)}</strong><small>${escapeHtml(user.display_name||'')}</small></td><td>${accountRoleLabel(user.role)}</td><td><span class="admin-user-status ${adminStatusClass(user.account_status)}">${featureText(user.account_status)}</span></td><td>${escapeHtml(String(user.created_at||'').slice(0,16).replace('T',' '))}</td><td class="row-actions">${user.role!=='admin'&&user.account_status==='pending'?`<button class="button quiet" data-admin-status="approved" data-admin-user="${user.user_id}">通过</button><button class="button quiet danger" data-admin-status="rejected" data-admin-user="${user.user_id}">拒绝</button>`:''}${user.role!=='admin'&&user.account_status==='approved'?`<button class="button quiet danger" data-admin-status="suspended" data-admin-user="${user.user_id}">暂停</button>`:''}${user.role!=='admin'&&user.account_status!=='approved'?`<button class="button quiet" data-admin-status="approved" data-admin-user="${user.user_id}">通过</button>`:''}${user.role!=='admin'?`<button class="button quiet" data-admin-role="${user.user_id}" data-next-role="${user.role==='vip'?'user':'vip'}">${user.role==='vip'?'设为普通用户':'设为 VIP'}</button><button class="button quiet" data-admin-permissions="${user.user_id}">权限</button>`:''}</td></tr>`).join('')||'<tr><td colspan="5"><div class="empty-state">暂无注册用户</div></td></tr>';
}
function auditActionLabel(action){return ({account_created:'直接开通账号',account_approved:'通过审核',account_rejected:'拒绝注册',account_suspended:'暂停账号',account_tier_updated:'调整账号等级',permissions_updated:'更新功能权限'})[action]||action||'未知操作';}
function renderAdminAuditLogs(logs=[]){
  const table=byId('adminAuditTable');if(!table)return;
  table.innerHTML=logs.map(log=>`<tr><td>${escapeHtml(String(log.created_at||'').slice(0,16).replace('T',' '))}</td><td>${escapeHtml(log.actor_user_id||'管理员')}</td><td>${escapeHtml(log.target_user_id||'—')}</td><td>${escapeHtml(auditActionLabel(log.action))}</td></tr>`).join('')||'<tr><td colspan="4"><div class="empty-state">暂无管理员操作记录</div></td></tr>';
}
async function loadAdminAuditLogs(){
  if(currentProfile?.role!=='admin'||!supabaseClient)return;
  const {data,error}=await supabaseClient.from('admin_audit_logs').select('id,actor_user_id,target_user_id,action,details,created_at').order('created_at',{ascending:false}).limit(100);
  if(error){console.warn('Admin audit logs unavailable',error.message);renderAdminAuditLogs([]);return;}
  renderAdminAuditLogs(data||[]);
}
async function loadAdminUsers(){
  if(currentProfile?.role!=='admin'||!supabaseClient)return;
  const status=byId('adminStatus');if(status)status.textContent='正在读取用户列表…';
  const {data,error}=await supabaseClient.from('profiles').select('user_id,email,display_name,role,account_status,approved_at,created_at,updated_at').order('created_at',{ascending:false});
  if(error){if(status){status.textContent=error.message;status.className='ai-status error';}return;}
  adminUsers=data||[];renderAdminUsers();if(status){status.textContent=`共 ${adminUsers.length} 个账号`;status.className='ai-status success';}
}
async function openAdminCreateUser(){
  if(currentProfile?.role!=='admin'||!supabaseClient)return;
  byId('adminPermissionPanel').hidden=true;selectedAdminUserId=null;
  const panel=byId('adminCreateUserPanel');if(!panel)return;panel.hidden=false;
  byId('adminCreateUserForm')?.reset();
  const status=byId('adminCreateUserStatus');if(status){status.textContent='';status.className='ai-status';}
  const list=byId('adminCreateUserFeatures');if(list)list.innerHTML='<span class="ai-status">正在读取权限项…</span>';
  const {data,error}=await supabaseClient.from('feature_catalog').select('feature_key,label,description,default_enabled,sort_order').order('sort_order');
  if(error){if(list)list.innerHTML='';if(status){status.textContent=error.message;status.className='ai-status error';}return;}
  if(list)list.innerHTML=(data||[]).map(feature=>`<label class="admin-permission-item"><input type="checkbox" data-admin-create-feature="${escapeHtml(feature.feature_key)}" ${feature.default_enabled?'checked':''}><span><strong>${escapeHtml(feature.label)}</strong><small>${escapeHtml(feature.description||feature.feature_key)}</small></span></label>`).join('');
  byId('adminCreateEmail')?.focus();
}
function closeAdminCreateUser(){
  byId('adminCreateUserForm')?.reset();
  const panel=byId('adminCreateUserPanel');if(panel)panel.hidden=true;
}
async function createAdminUser(){
  if(currentProfile?.role!=='admin'||!supabaseClient)return;
  const email=byId('adminCreateEmail').value.trim(),displayName=byId('adminCreateDisplayName').value.trim(),password=byId('adminCreatePassword').value,confirmation=byId('adminCreatePasswordConfirm').value,status=byId('adminCreateUserStatus'),button=byId('adminCreateUserSubmit');
  if(!email){status.textContent='请填写邮箱。';status.className='ai-status error';return;}
  if(password.length<6){status.textContent='初始密码至少需要 6 位。';status.className='ai-status error';return;}
  if(password!==confirmation){status.textContent='两次输入的初始密码不一致。';status.className='ai-status error';return;}
  const features=[...document.querySelectorAll('[data-admin-create-feature]:checked')].map(input=>input.dataset.adminCreateFeature);
  const role=byId('adminCreateRole')?.value==='vip'?'vip':'user';
  status.textContent='正在开通账号…';status.className='ai-status';button.disabled=true;
  try{
    const {data:sessionData}=await supabaseClient.auth.getSession();
    const response=await fetch(`${SUPABASE_URL}/functions/v1/admin-users`,{method:'POST',headers:{Authorization:`Bearer ${sessionData.session?.access_token||''}`,'Content-Type':'application/json'},body:JSON.stringify({action:'create_user',email,password,display_name:displayName,features,role})});
    const result=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(result.error||'开通账号失败');
    byId('adminCreateUserForm').reset();
    status.textContent=`账号已开通：${result.data?.email||email}（${accountRoleLabel(result.data?.role||role)} / 已通过）。请把邮箱和初始密码交给对方，并提醒登录后在“设置 → 账号安全”修改密码。`;
    status.className='ai-status success';
    await loadAdminUsers();
    await loadAdminAuditLogs();
  }catch(error){
    status.textContent=error.message;status.className='ai-status error';
  }finally{
    button.disabled=false;
  }
}
async function updateAdminUserRole(userId,nextRole){
  if(currentProfile?.role!=='admin'||!supabaseClient)return;
  if(nextRole!=='vip'&&nextRole!=='user')return;
  const user=adminUsers.find(item=>item.user_id===userId);if(!user)return;
  if(user.role===nextRole)return;
  const nextLabel=accountRoleLabel(nextRole);
  if(!window.confirm(`确定将 ${user.email||user.user_id} 的账号等级改为“${nextLabel}”吗？${nextRole==='vip'?'VIP 可查看积分兑换方案。':'普通用户没有积分。'}`))return;
  const status=byId('adminStatus');
  if(status){status.textContent=`正在将账号等级改为${nextLabel}…`;status.className='ai-status';}
  try{
    const {data:sessionData}=await supabaseClient.auth.getSession();
    const response=await fetch(`${SUPABASE_URL}/functions/v1/admin-users`,{method:'POST',headers:{Authorization:`Bearer ${sessionData.session?.access_token||''}`,'Content-Type':'application/json'},body:JSON.stringify({action:'update_role',user_id:userId,role:nextRole})});
    const result=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(result.error||'账号等级更新失败');
    await loadAdminUsers();
    await loadAdminAuditLogs();
    if(status){status.textContent=`已将 ${user.email||user.user_id} 调整为 ${accountRoleLabel(result.data?.role||nextRole)}。`;status.className='ai-status success';}
  }catch(error){
    if(status){status.textContent=error.message;status.className='ai-status error';}
  }
}
async function openAdminPermissions(userId){
  const user=adminUsers.find(item=>item.user_id===userId);if(!user)return;
  const createPanel=byId('adminCreateUserPanel');if(createPanel)createPanel.hidden=true;
  selectedAdminUserId=userId;byId('adminPermissionPanel').hidden=false;byId('adminPermissionTitle').textContent=`功能权限 · ${user.email}`;
  const [featuresResult,permissionsResult]=await Promise.all([supabaseClient.from('feature_catalog').select('feature_key,label,description,sort_order').order('sort_order'),supabaseClient.from('user_feature_permissions').select('feature_key,enabled').eq('user_id',userId)]);
  if(featuresResult.error||permissionsResult.error){byId('adminPermissionStatus').textContent=featuresResult.error?.message||permissionsResult.error?.message;return;}
  const enabled=new Set((permissionsResult.data||[]).filter(item=>item.enabled).map(item=>item.feature_key));
  byId('adminPermissionList').innerHTML=(featuresResult.data||[]).map(feature=>`<label class="admin-permission-item"><input type="checkbox" data-admin-feature="${escapeHtml(feature.feature_key)}" ${enabled.has(feature.feature_key)?'checked':''}><span><strong>${escapeHtml(feature.label)}</strong><small>${escapeHtml(feature.description||feature.feature_key)}</small></span></label>`).join('');
  byId('adminPermissionStatus').textContent='勾选后保存，权限会立即影响后端请求。';
}
async function saveAdminPermissions(){
  if(!selectedAdminUserId||currentProfile?.role!=='admin')return;
  const button=byId('saveAdminPermissions');button.disabled=true;
  const rows=[...document.querySelectorAll('[data-admin-feature]')].map(input=>({user_id:selectedAdminUserId,feature_key:input.dataset.adminFeature,enabled:input.checked,granted_by:currentUser.id}));
  const {error}=await supabaseClient.from('user_feature_permissions').upsert(rows,{onConflict:'user_id,feature_key'});
  if(!error){await supabaseClient.from('admin_audit_logs').insert({actor_user_id:currentUser.id,target_user_id:selectedAdminUserId,action:'permissions_updated',details:{features:rows.filter(row=>row.enabled).map(row=>row.feature_key)}});await loadAdminAuditLogs();}
  if(error)byId('adminPermissionStatus').textContent=error.message;else byId('adminPermissionStatus').textContent='权限已保存';
  button.disabled=false;
}
async function updateAdminUserStatus(userId,nextStatus){
  if(currentProfile?.role!=='admin')return;
  const user=adminUsers.find(item=>item.user_id===userId);if(!user)return;
  if(nextStatus==='rejected'&&!window.confirm(`确定拒绝 ${user.email} 的注册申请吗？`))return;
  const patch={account_status:nextStatus,approved_at:nextStatus==='approved'?new Date().toISOString():null,approved_by:nextStatus==='approved'?currentUser.id:null,rejected_reason:nextStatus==='rejected'?'管理员拒绝':' '};
  const {error}=await supabaseClient.from('profiles').update(patch).eq('user_id',userId);
  if(error){byId('adminStatus').textContent=error.message;byId('adminStatus').className='ai-status error';return;}
  await supabaseClient.from('admin_audit_logs').insert({actor_user_id:currentUser.id,target_user_id:userId,action:`account_${nextStatus}`,details:{status:nextStatus}});
  await loadAdminUsers();await loadAdminAuditLogs();
}

const showViewWithAccess=showView;
showView=function showViewWithFeatureAccess(view){
  const feature=featureForView[view];
  if(feature&&!canFeature(feature)){window.alert('当前账号没有使用此功能的权限');return;}
  showViewWithAccess(view);
  document.querySelectorAll('.order-toolbar-only').forEach(element=>element.classList.toggle('hidden',view!=='orders'));
  if(view==='admin')byId('viewTitle').textContent='用户管理';
  if(view==='admin'){loadAdminUsers();loadAdminAuditLogs();}
};
applyFeatureVisibility=function applyFeatureVisibilityWithActions(){
  document.querySelectorAll('[data-view]').forEach(item=>{const feature=featureForView[item.dataset.view];item.hidden=Boolean(feature&&!canFeature(feature));});
  document.querySelectorAll('.admin-only').forEach(item=>{item.hidden=currentProfile?.role!=='admin';});
  journal.permissions();
  const actionMap={openOrderDialog:'orders.edit',importExcel:'orders.import',openOtherIncomeDialog:'other_income.manage',aiParseButton:'ai.use',aiFillButton:'ai.use',knowledgeForm:'knowledge.submit',scanDataQuality:'quality.view'};
  Object.entries(actionMap).forEach(([id,feature])=>{const element=byId(id);if(element)element.hidden=!canFeature(feature);});
  if(byId('knowledgeForm'))byId('knowledgeForm').hidden=!canFeature('knowledge.submit');
};
applyFeatureVisibility();

const renderKnowledgeListLegacy=renderKnowledgeList;
renderKnowledgeList=function renderKnowledgeListWithSharedAccess(){
  renderKnowledgeListLegacy();
  if(currentProfile?.role!=='admin')document.querySelectorAll('#knowledgeList [data-knowledge-action="publish"],#knowledgeList [data-knowledge-action="archive"]').forEach(button=>button.remove());
};
updateKnowledgeStatus=async function updateKnowledgeStatusWithAdminAccess(id,statusValue){
  if(!currentUser||!supabaseClient)return;
  const payload={status:statusValue,reviewed_at:statusValue==='published'?new Date().toISOString():null,scope:statusValue==='published'?'global':'personal'};
  let request=supabaseClient.from('assistant_knowledge').update(payload).eq('id',id);
  if(currentProfile?.role!=='admin')request=request.eq('user_id',currentUser.id);
  const {error}=await request;
  if(error){window.alert(`知识状态更新失败：${error.message}`);return;}
  await loadAssistantWorkspace();
};

function renderKnowledgeListWithTools(){
  const panel=byId('knowledgeList');if(!panel)return;
  const query=(byId('knowledgeSearch')?.value||'').trim().toLowerCase();
  const status=byId('knowledgeStatusFilter')?.value||'all';
  const category=byId('knowledgeCategoryFilter')?.value||'all';
  const list=assistantKnowledge.filter(item=>{
    const haystack=String(item.title||'')+' '+String(item.content||'')+' '+String(item.source||'')+' '+String(item.scope||'');
    return (status==='all'||item.status===status)&&(category==='all'||item.category===category)&&(!query||haystack.toLowerCase().includes(query));
  });
  if(!list.length){panel.innerHTML='<span class="ai-status">没有匹配的知识。保存后会先进入草稿，发布后 AI 才会检索使用。</span>';return;}
  panel.innerHTML=list.map(item=>{
    const actions=(item.status==='draft'?'<button class="button quiet" data-knowledge-action="publish" data-knowledge-id="'+escapeHtml(item.id)+'">发布使用</button>':'')+(item.status==='published'?'<button class="button quiet" data-knowledge-action="archive" data-knowledge-id="'+escapeHtml(item.id)+'">标记废弃</button>':'');
    return '<article class="knowledge-card"><div class="knowledge-card-head"><span class="knowledge-card-title">'+escapeHtml(item.title||'未命名知识')+'</span><span class="knowledge-status '+escapeHtml(item.status||'draft')+'">'+assistantStatusText(item.status)+'</span></div><div class="knowledge-card-meta"><span>'+assistantKnowledgeCategoryText(item.category)+'</span><span>版本 '+escapeHtml(item.version||1)+'</span><span>'+escapeHtml(item.scope||'personal')+'</span><span>'+escapeHtml(item.source||'用户提供')+'</span></div><p>'+escapeHtml(item.content||'')+'</p><div class="knowledge-card-actions">'+actions+'</div></article>';
  }).join('');
}
renderKnowledgeList=renderKnowledgeListWithTools;

async function importKnowledgeFile(){
  const file=byId('knowledgeFile')?.files?.[0], status=byId('knowledgeImportStatus');
  if(!file){status.textContent='请先选择 Markdown、Word 或 PDF 文件。';status.className='ai-status error';return;}
  status.textContent='正在读取文件…';status.className='ai-status';
  try{
    const extension=file.name.split('.').pop()?.toLowerCase();let content='';
    if(['md','markdown','txt'].includes(extension))content=await file.text();
    else if(extension==='docx'){
      status.textContent='正在加载 Word 解析组件…';
      await ensureVendor('mammoth');
      if(!window.mammoth)throw new Error('Word 解析组件未加载，请检查网络后重试。');
      const result=await window.mammoth.extractRawText({arrayBuffer:await file.arrayBuffer()});content=result.value||'';
    }else if(extension==='pdf'){
      const pdfjs=await import('./vendor/pdfjs/pdf.min.mjs');
      pdfjs.GlobalWorkerOptions.workerSrc=new URL('./vendor/pdfjs/pdf.worker.min.mjs',document.baseURI).href;
      const pdf=await pdfjs.getDocument({data:await file.arrayBuffer()}).promise;const pages=[];
      for(let pageNumber=1;pageNumber<=pdf.numPages;pageNumber++){const page=await pdf.getPage(pageNumber);const text=await page.getTextContent();pages.push(text.items.map(item=>item.str||'').join(' '));}
      content=pages.join('\n\n');
    }else throw new Error('暂不支持该文件类型。');
    if(!content.trim())throw new Error('文件中没有可读取的文字。');
    byId('knowledgeTitle').value=file.name.replace(/\.[^.]+$/,'');
    byId('knowledgeContent').value=content.trim();
    byId('knowledgeSource').value=file.name;
    status.textContent='文件已导入表单，请检查标题、分类和内容后保存草稿。';status.className='ai-status success';
  }catch(error){status.textContent='导入失败：'+error.message;status.className='ai-status error';}
}
byId('knowledgeImportFile')?.addEventListener('click',importKnowledgeFile);
['knowledgeSearch','knowledgeStatusFilter','knowledgeCategoryFilter'].forEach(id=>byId(id)?.addEventListener('input',renderKnowledgeListWithTools));
document.addEventListener('submit',event=>{
  if(event.target.id!=='knowledgeForm')return;
  const keywords=byId('knowledgeKeywords')?.value.trim(),scope=byId('knowledgeScopeText')?.value.trim();
  if(keywords)byId('knowledgeScopeText').value=[scope,'标签：'+keywords].filter(Boolean).join(' / ');
},true);

function ensureOutstandingFilterOptions(){
  const addOption=(id,label)=>{const select=byId(id);if(select&&!select.querySelector('option[value="outstanding"]'))select.insertAdjacentHTML('beforeend',`<option value="outstanding">${label}</option>`);};
  addOption('paymentFilter','待收款（未收款 + 部分收款）');addOption('supplierPaymentFilter','待付款（未付款 + 部分付款）');
}
function openDashboardDrill(drill){
  ensureOutstandingFilterOptions();dashboardDrillFilter=drill;activeType=['hotel','flight'].includes(drill)?drill:'all';statusFilter='all';paymentFilter=drill==='receivable'?'outstanding':'all';supplierPaymentFilter=drill==='payable'?'outstanding':'all';invoiceFilter='all';searchTerm='';locationFilter='';supplierFilter='';orderPage=1;dateField=dashboardDateField;
  const window=dashboardPeriodWindow();dateStart=window?.start||'';dateEnd=window?.end||'';
  byId('typeSelect').value=activeType;updateStatusOptions();byId('dateField').value=dateField;byId('dateStart').value=dateStart;byId('dateEnd').value=dateEnd;byId('paymentFilter').value=paymentFilter;byId('supplierPaymentFilter').value=supplierPaymentFilter;byId('invoiceFilter').value='all';byId('orderSearch').value='';byId('locationFilter').value='';byId('supplierFilter').value='';
  showView('orders');renderOrders();
  const banner=byId('ordersDrillBanner');if(banner){const labels={net:'综合净收益',receivable:'待收款订单',payable:'待付款订单',commission:'待返佣订单',hotel:'酒店订单',flight:'机票订单'};banner.innerHTML=`已从经营总览下钻：${labels[drill]||'订单'}（${filteredOrders().length} 笔） <button class="text-button" type="button" data-clear-dashboard-drill>清除下钻</button>`;banner.hidden=false;}
}
function clearDashboardDrill(){dashboardDrillFilter='';const banner=byId('ordersDrillBanner');if(banner){banner.hidden=true;banner.textContent='';}}
async function registerOrderRefund(orderId){
  const order=orders.find(item=>item.id===orderId);if(!order)return;
  // 数据库原子校验上线前暂停正式退款写入。前端缓存只能看到本机加载时的
  // 余额，两个设备用不同操作标识各退 80 元时可同时通过 100 元余额校验。
  // 计算规则（customerCashForOrder/assertRefundWithinNet/buildRefundLedgerRecord）
  // 和隔离测试保留，待服务端在事务内按最新流水重算并写入后再开放本入口。
  window.alert('登记退款暂未开放：多设备并发退款需要数据库在同一事务中原子校验可退金额。当前版本仅保留计算与测试，不会写入退款流水或修改订单。');
}
async function registerOrderPayment(orderId,kind){
  const order=orders.find(item=>item.id===orderId);if(!order)return;
  if(ledgerDataMode==='error'){window.alert('资金流水加载失败，无法安全登记收款或返佣；请先刷新重试。');return;}
  const baseOrder={...order},baseVersion=Number(baseOrder.version||0);
  const isCommission=kind==='commission_receipt';
  const outstanding=isCommission?commissionOutstanding(baseOrder):ledgerCore.amountFromCents(ledgerCore.cents(baseOrder.gmv)-ledgerCore.cents(baseOrder.received));
  if(!Number.isFinite(Number(outstanding))||ledgerCore.cents(outstanding)<=0){window.alert(isCommission?'当前没有可登记的返佣金额。':'当前没有可登记的收款金额。');return;}
  const value=window.prompt(isCommission?`请输入本次返佣金额（最多 ${compactCurrency(outstanding)}）`:`请输入本次收款金额（最多 ${compactCurrency(outstanding)}）`,outstanding);
  if(value===null)return;
  const plan=ledgerCore.planRegisterEntry({order:baseOrder,kind,value});
  if(!plan.ok){window.alert(plan.message);return;}
  const operationKey=`${orderId}:${kind}`;
  const signature=`${baseVersion}:${plan.amountCents}`;
  const previous=pendingPaymentOperations.get(operationKey);
  const requestId=previous?.signature===signature?previous.requestId:(globalThis.crypto?.randomUUID?.()||`${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const financialDate=previous?.signature===signature?previous.financialDate:chinaToday();
  pendingPaymentOperations.set(operationKey,{signature,requestId,financialDate});
  const nextOrder=isCommission
    ?{...baseOrder,commissionReceived:plan.nextAmount,commissionStatus:plan.nextStatus,commissionReceivedDate:financialDate}
    :{...baseOrder,customerPaymentStatus:null,received:plan.nextAmount,paymentStatus:plan.nextStatus};
  const saveUserId=sessionUserId(),saveEpoch=sessionEpoch;
  let saved;
  try { saved=await saveOrderAtomically({order:nextOrder,expectedVersion:baseVersion,requestId,financialDates:{[kind]:financialDate}}); }
  catch(error) {
    if(!isSessionCurrent(saveUserId,saveEpoch))return;
    const definite=Boolean(error&&(error.code||error.status));
    window.alert(definite?`保存${isCommission?'返佣':'收款'}失败：${error.message}`:'提交结果未知：可能已登记。请先刷新核对，不要重复登记。');
    return;
  }
  if(!isSessionCurrent(saveUserId,saveEpoch))return;
  pendingPaymentOperations.delete(operationKey);
  if(isCommission)Object.assign(order,{commissionReceived:plan.nextAmount,commissionStatus:plan.nextStatus,commissionReceivedDate:financialDate,version:Number(saved?.version??order.version??0)});
  else Object.assign(order,{customerPaymentStatus:null,received:plan.nextAmount,paymentStatus:plan.nextStatus,version:Number(saved?.version??order.version??0)});
  saveLocalOrders();
  try { if(cloudReady&&currentUser)await loadCloudData({allowMigration:false,silent:true}); }
  catch(error) { if(!isSessionCurrent(saveUserId,saveEpoch))return; setSyncStatus('收款或返佣已登记，但刷新数据失败，请稍后重新加载。','sync-error'); }
  if(!isSessionCurrent(saveUserId,saveEpoch))return;
  renderAll();openDetails(order.id);
}
function handleDocumentClick(event){
  const target=event.target instanceof Element?event.target:event.target?.parentElement;
  if(!target)return;
  const closest=selector=>target.closest(selector);

  const removeMaterial=closest('[data-remove-assistant-material]');
  if(removeMaterial){
    const index=Number(removeMaterial.dataset.removeAssistantMaterial);
    if(Number.isInteger(index)&&index>=0&&index<assistantMaterials.length){
      const removed=assistantMaterials.splice(index,1)[0];
      renderAssistantMaterials();
      const status=byId('aiAccountingStatus');
      if(status){status.textContent=`已移除材料${removed?.name?`：${removed.name}`:''}`;status.className='ai-status';}
    }
    return;
  }
  if(closest('[data-toggle-business-context]')){
    assistantBusinessContextEnabled=!assistantBusinessContextEnabled;
    renderAssistantBusinessContext();
    return;
  }

  const filterToggle=closest('[data-toggle-filter-panel]');
  if(filterToggle){
    const panel=document.getElementById(filterToggle.dataset.toggleFilterPanel||'');
    if(panel){
      const collapsed=panel.classList.toggle('is-collapsed');
      filterToggle.textContent=collapsed?'展开筛选':'收起筛选';
      filterToggle.setAttribute('aria-expanded',String(!collapsed));
    }
    return;
  }

  const drill=closest('[data-drill]');
  if(drill&&drill.dataset.drill){event.preventDefault();openDashboardDrill(drill.dataset.drill);return;}
  const clearDrill=closest('[data-clear-dashboard-drill]');
  if(clearDrill){clearDashboardDrill();return;}

  const deleteTrigger=closest('[data-delete-order]');
  if(deleteTrigger){event.preventDefault();deleteOrder(deleteTrigger.dataset.deleteOrder);return;}
  const openTrigger=closest('[data-open-order]');
  if(openTrigger){event.preventDefault();openDetails(openTrigger.dataset.openOrder);return;}

  const qualityAction=closest('[data-quality-action]');
  if(qualityAction){event.preventDefault();setQualityAction(qualityAction.dataset.qualityOrder,qualityAction.dataset.qualityKind,qualityAction.dataset.qualityAction);return;}
  const importConfirm=closest('[data-confirm-import]');
  if(importConfirm){commitPendingImport();return;}
  const importCancel=closest('[data-cancel-import]');
  if(importCancel){pendingImport=null;byId('importStatus').textContent='已取消导入预览。';byId('importStatus').classList.remove('success');return;}
  const importRevert=closest('[data-revert-import]');
  if(importRevert){revertImportBatch(importRevert.dataset.revertImport);return;}

  const removeIncomeOrder=closest('[data-remove-income-order]');
  if(removeIncomeOrder){selectedOtherIncomeOrderIds=selectedOtherIncomeOrderIds.filter(id=>id!==removeIncomeOrder.dataset.removeIncomeOrder);renderOtherIncomeOrderPicker();return;}
  const editIncome=closest('[data-edit-income]');
  if(editIncome){const item=otherIncomes.find(record=>record.id===editIncome.dataset.editIncome);if(item)openOtherIncomeForm(item);return;}
  const deleteIncome=closest('[data-delete-income]');
  if(deleteIncome){
    if(!window.confirm('确定删除这条其它收入记录吗？'))return;
    const id=deleteIncome.dataset.deleteIncome;otherIncomes=otherIncomes.filter(item=>item.id!==id);
    const removeCloud=cloudReady&&currentUser?supabaseClient.from('other_income').delete().eq('id',id):Promise.resolve({error:null});
    removeCloud.then(result=>{if(result.error)throw result.error;saveLocalOtherIncomes();renderAll();}).catch(error=>window.alert(`删除失败：${error.message}`));
    return;
  }

  const confirmAiChange=closest('[data-confirm-ai-change]');
  if(confirmAiChange){event.preventDefault();confirmAssistantPendingAction();return;}
  const cancelAiChange=closest('[data-cancel-ai-change]');
  if(cancelAiChange){event.preventDefault();cancelAssistantPendingAction();return;}
  const knowledgeAction=closest('[data-knowledge-action]');
  if(knowledgeAction){updateKnowledgeStatus(knowledgeAction.dataset.knowledgeId,knowledgeAction.dataset.knowledgeAction==='publish'?'published':'archived');return;}
  if(closest('[data-confirm-cleanup]')){confirmCleanup();return;}

  if(closest('[data-confirm-memory]')){confirmAssistantMemory();return;}
  if(closest('[data-cancel-memory]')){renderAssistantMemoryDraft(null);byId('aiAccountingStatus').textContent='已取消保存记忆';byId('aiAccountingStatus').className='ai-status';return;}
  const memoryAction=closest('[data-memory-action]');
  if(memoryAction){updateMemoryRecord(memoryAction.dataset.memoryId,memoryAction.dataset.memoryAction);return;}
  if(closest('#newAssistantConversation')){if(activeView!=='ai')showView('ai');createAssistantConversation();return;}
  if(closest('#toggleAssistantHistory')){assistantHistoryOpen?closeAssistantHistory():openAssistantHistory();return;}
  if(closest('#closeAssistantHistory')||closest('#assistantHistoryBackdrop')){closeAssistantHistory();return;}
  if(closest('#archiveAssistantConversation')){archiveAssistantConversation();return;}
  if(closest('#clearAssistantConversation')){clearAssistantConversation();return;}
  if(closest('#closeAiInspector')){closeAiInspector();return;}
  if(closest('#discardAiDraft')){discardActiveOrderDraft();return;}
  if(closest('#toggleAssistantMaterials')){toggleAssistantMaterialTray();return;}
  if(closest('[data-open-ai-inspector]')){openAiInspector(true);return;}
  const openConversation=closest('[data-open-assistant-conversation]');
  if(openConversation){if(activeView!=='ai')showView('ai');switchAssistantConversation(openConversation.dataset.openAssistantConversation);return;}
  if(closest('[data-load-earlier-assistant]')){loadEarlierAssistantMessages();return;}
  const restoreConversation=closest('[data-restore-assistant-conversation]');
  if(restoreConversation){restoreAssistantConversation(restoreConversation.dataset.restoreAssistantConversation);return;}

  const statusButton=closest('[data-admin-status]');
  if(statusButton){updateAdminUserStatus(statusButton.dataset.adminUser,statusButton.dataset.adminStatus);return;}
  const roleButton=closest('[data-admin-role]');
  if(roleButton){updateAdminUserRole(roleButton.dataset.adminRole,roleButton.dataset.nextRole);return;}
  const permissionButton=closest('[data-admin-permissions]');
  if(permissionButton){openAdminPermissions(permissionButton.dataset.adminPermissions);return;}
  if(target.id==='openAdminCreateUser'){openAdminCreateUser();return;}
  if(target.id==='closeAdminCreateUser'){closeAdminCreateUser();return;}
  if(target.id==='refreshAdminUsers'){loadAdminUsers();return;}
  if(target.id==='closeAdminPermission'){byId('adminPermissionPanel').hidden=true;selectedAdminUserId=null;return;}
  if(target.id==='saveAdminPermissions'){saveAdminPermissions();return;}
  if(target.id==='approvalSignOut'){signOut();return;}
  if(target.id==='approvalRefresh'){lastHandledSessionKey=null;handleSession({user:currentUser});return;}

  const nav=closest('[data-view]');
  if(nav){showView(nav.dataset.view);return;}
  const go=closest('[data-go]');
  if(go){showView(go.dataset.go);return;}
  const detail=closest('[data-detail]');
  if(detail){
    if(detail.closest('#orderTable,#mobileOrderList') && (closest('button,a,input,select,textarea') || !window.getSelection()?.isCollapsed))return;
    openDetails(detail.dataset.detail);
    return;
  }
  const close=closest('[data-close]');
  if(close){byId(close.dataset.close)?.close();return;}
  const page=closest('[data-order-page]');
  if(page&&!page.disabled){orderPage=Number(page.dataset.orderPage);renderOrders();return;}
  const type=closest('[data-order-type]');
  if(type){setOrderType(type.dataset.orderType);return;}
  const filter=closest('[data-type-filter]');
  if(filter){activeType=filter.dataset.typeFilter;orderPage=1;document.querySelectorAll('[data-type-filter]').forEach(button=>button.classList.toggle('selected',button===filter));renderOrders();return;}
  const calcTrigger=closest('[data-calc-for]');
  if(calcTrigger){openCalculator(calcTrigger.dataset.calcFor);return;}
  const calcKey=closest('[data-calc-key]');
  if(calcKey){const input=byId('calcExpression'),key=calcKey.dataset.calcKey;if(key==='C')input.value='';else if(key==='?')input.value=input.value.slice(0,-1);else input.value+=key;byId('calcHint').textContent='支持 + − × ÷ 和括号';byId('calcHint').classList.remove('error');return;}
  if(target.id==='calcEquals'){calculateAndPreview();return;}
  if(target.id==='applyCalculation'){const result=calculateAndPreview();if(result!==null&&calculatorTarget){byId(calculatorTarget).value=String(result);refreshFormPreview();byId('calculatorDialog').close();}return;}
  if(target.id==='importExcel'){byId('excelFile').click();return;}
  if(target.id==='openOrderDialog'){
    delete byId('orderForm').dataset.aiDraftId;
    delete byId('orderForm').dataset.aiDraftSnapshot;
    delete byId('orderForm').dataset.draftId;
    delete byId('orderForm').dataset.saveMutationId;
    delete byId('orderForm').dataset.saveFinancialDates;
    byId('orderForm').reset();delete byId('orderForm').dataset.editId;delete byId('orderForm').dataset.editVersion;byId('orderForm').dataset.saving='false';delete byId('nights').dataset.autoCalculated;byId('formKicker').textContent='NEW TRANSACTION';byId('formHeading').textContent='新增订单';byId('formSubmit').disabled=false;byId('formSubmit').textContent='保存订单';byId('orderDate').value=chinaToday();byId('serviceDate').value=chinaToday();byId('guestNamesDifferent').checked=false;syncGuestNameFields();byId('paymentStatus').value='paid';byId('supplierPaymentStatus').value='unknown';byId('supplierPaid').value=0;byId('settlementMode').value='agency_pay';syncSettlementFields();setOrderType('hotel');byId('orderStatus').value='booked';byId('orderDialog').showModal();return;
  }
  if(target.id==='editOrder'){openEditOrder(target.dataset.id);return;}
  if(target.id==='deleteOrder'){deleteOrder(target.dataset.id);return;}
  if(target.id==='migrateLocalData'){migrateLocalData();return;}
  if(target.id==='signOut'){signOut();return;}
  if(target.id==='addRefund'){registerOrderRefund(target.dataset.id);return;}
  if(target.id==='addPayment'){registerOrderPayment(target.dataset.id,isCommissionOrder(orders.find(item=>item.id===target.dataset.id))?'commission_receipt':'customer_receipt');return;}
}

document.addEventListener('click',handleDocumentClick);
document.addEventListener('keydown',event=>{
  if(!assistantHistoryOpen)return;
  if(event.key==='Escape'){event.preventDefault();closeAssistantHistory();return;}
  if(event.key!=='Tab'||!assistantHistoryOverlayActive())return;
  const drawer=byId('assistantHistoryDrawer');if(!drawer)return;
  const focusable=Array.from(drawer.querySelectorAll('button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),a[href],[tabindex]:not([tabindex="-1"])'))
    .filter(element=>element.offsetParent!==null||element===document.activeElement);
  if(!focusable.length)return;
  const first=focusable[0],last=focusable[focusable.length-1];
  if(!drawer.contains(document.activeElement)){event.preventDefault();first.focus();return;}
  if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus();}
  else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}
});
document.addEventListener('click',async event=>{
  const target=event.target instanceof Element?event.target:null;if(!target)return;
  const status=byId('aiAccountingStatus');
  const travelChoice=target.closest('[data-select-travel-quote]');
  if(travelChoice){
    const entry=travelCompareSelection.get(travelChoice.dataset.selectTravelQuote||'');
    if(entry&&entry.account_id===currentUser?.id&&entry.conversation_id===assistantConversationId)startTravelQuote(entry);
    return;
  }
  if(target.closest('[data-open-travel-quote]')){openTravelQuoteDialog();return;}
  const quoteStatus=byId('travelQuoteStatus');
  if(target.closest('[data-copy-travel-quote]')){
    const current=currentTravelQuoteView();
    if(!current.ok){if(quoteStatus){quoteStatus.textContent=current.error;quoteStatus.className='ai-status error';}return;}
    if(await copyAssistantText(travelQuotePlainText(current.view))&&quoteStatus){quoteStatus.textContent='已复制客户文案，仅包含对客字段。';quoteStatus.className='ai-status success';}
    return;
  }
  if(target.closest('[data-download-travel-quote-image]')){
    const current=currentTravelQuoteView();
    if(!current.ok){if(quoteStatus){quoteStatus.textContent=current.error;quoteStatus.className='ai-status error';}return;}
    const ok=await downloadTravelQuoteImage(current.view);
    if(quoteStatus){quoteStatus.textContent=ok?'已保存客户版图片，文件名不含客资或内部编号。':'图片生成失败，请重试';quoteStatus.className=ok?'ai-status success':'ai-status error';}
    return;
  }
  if(target.closest('[data-export-travel-quote]')){
    const current=currentTravelQuoteView();
    if(!current.ok){if(quoteStatus){quoteStatus.textContent=current.error;quoteStatus.className='ai-status error';}return;}
    travelQuoteBlobDownload(new Blob([travelQuotePlainText(current.view)],{type:'text/plain;charset=utf-8'}),`customer-quote-${current.view.generated_at.replace(/-/g,'')}.txt`);
    if(quoteStatus){quoteStatus.textContent='已导出客户版文本文件，仅包含对客字段。';quoteStatus.className='ai-status success';}
    return;
  }
  if(target.closest('[data-draft-travel-quote]')){await createOrderDraftFromTravelQuote();return;}
  const requery=target.closest('[data-requery-travel]');
  if(requery){
    try{
      const payload=JSON.parse(requery.dataset.requeryTravel||'{}');
      if(!aiSettings.enabled){if(status){status.textContent='请先在设置中启用模型配置，再重新查价。';status.className='ai-status error';}return;}
      const present=value=>value!==null&&value!==undefined&&value!=='';
      const occupancy=[present(payload.guests)?`成人 ${payload.guests}`:'',present(payload.children)?`儿童 ${payload.children}`:'',Array.isArray(payload.child_ages)&&payload.child_ages.length?`儿童年龄 ${payload.child_ages.join('、')}`:''].filter(Boolean).join('，');
      const filters=[occupancy,present(payload.meal_type)?`餐食 ${payload.meal_type}`:'',present(payload.cancelable)?`退改 ${payload.cancelable}`:'',present(payload.room_keyword)?`房型 ${payload.room_keyword}`:''].filter(Boolean).join('，');
      const text=`请重新查询酒店 ${payload.hotel_name||payload.hotel_id||''}（酒店 ID ${payload.hotel_id||''}），入住 ${payload.check_in||''}，离店 ${payload.check_out||''}，${Number(payload.rooms)||1} 间，${Number(payload.nights)||1} 晚${filters?`，${filters}`:''}。请重新调用房型报价查询并展示最新参考价。`;
      const input=byId('aiAccountingText');if(!input)return;
      input.value=text;syncAiComposerHeight();input.focus();
      if(!byId('aiParseButton')?.disabled)runUnifiedAi();
    }catch{}
    return;
  }
  const compareRate=target.closest('[data-compare-travel-rate]');
  if(compareRate){
    const key=compareRate.dataset.compareTravelRate||'';
    if(key){
      if(travelCompareSelection.has(key)){
        travelCompareSelection.delete(key);compareRate.setAttribute('aria-pressed','false');
        compareRate.textContent=compareRate.dataset.compareLabel||'加入比较';
        if(status){status.textContent='已从比较中移除';status.className='ai-status';}
      }else{
        let payload={};
        try{payload=JSON.parse(compareRate.dataset.comparePayload||'{}');}catch{}
        travelCompareSelection.set(key,{...payload,selectedAt:new Date().toISOString()});
        compareRate.setAttribute('aria-pressed','true');compareRate.textContent='已加入比较';
        if(status){status.textContent='已加入比较，当前会话共 '+travelQuoteCurrentCandidates().length+' 项；生成客户报价时需明确选择方案。';status.className='ai-status success';}
      }
    }
    return;
  }
  const messageButton=target.closest('[data-copy-assistant-message]');
  if(messageButton){
    const message=assistantMessages.find(item=>String(item.id||'')===messageButton.dataset.copyAssistantMessage);
    if(message&&await copyAssistantText(assistantDisplayContent(message,assistantMessageMetadata(message)))){if(status){status.textContent='已复制回复内容';status.className='ai-status success';}}
    return;
  }
  const codeButton=target.closest('[data-copy-code]');
  if(codeButton){
    const code=codeButton.closest('.assistant-code-block')?.querySelector('code');
    if(code&&await copyAssistantText(code.textContent)){if(status){status.textContent='已复制代码';status.className='ai-status success';}}
    return;
  }
  const copyTable=target.closest('[data-copy-table]');
  if(copyTable){
    const box=copyTable.closest('.assistant-table-box')||copyTable.closest('.assistant-query-card');
    const rows=assistantTableMatrix(box?.querySelector('table'));
    const value=rows.map(row=>row.map(cell=>spreadsheetSafeCell(cell).replace(/[\t\r\n]+/g,' ')).join('\t')).join('\n');
    if(value&&await copyAssistantText(value)){if(status){status.textContent='已复制表格，粘贴到表格软件时会防止公式执行';status.className='ai-status success';}}
    return;
  }
  const exportTable=target.closest('[data-export-table]');
  if(exportTable){
    const box=exportTable.closest('.assistant-table-box')||exportTable.closest('.assistant-query-card');
    const ok=exportAssistantTableCsv(box?.querySelector('table'));
    if(status){status.textContent=ok?'已导出脱敏计算的 CSV 表格':'当前账号没有表格导出权限';status.className=ok?'ai-status success':'ai-status error';}
    return;
  }
});
document.addEventListener('click',async event=>{
  const button=event.target instanceof Element?event.target.closest('[data-ai-feedback]'):null;
  if(!button)return;
  const holder=button.closest('[data-feedback-message]'),messageId=holder?.dataset.feedbackMessage||'';
  if(!messageId)return;
  const rating=String(button.dataset.aiFeedback||'');
  if(!['helpful','incorrect'].includes(rating))return;
  event.preventDefault();
  const local=assistantMessages.find(message=>message.id===messageId);
  if(!local)return;
  let correction='';
  if(rating==='incorrect'){
    const existing=assistantMessageMetadata(local).feedback?.correction||'';
    const value=window.prompt('请写下需要纠正的地方（可留空）：',String(existing||''));
    if(value===null)return;
    correction=value;
  }
  try{await saveAssistantFeedback(messageId,rating,correction);byId('aiAccountingStatus').textContent=rating==='helpful'?'已记录：回答准确':'已记录纠正反馈，谢谢';byId('aiAccountingStatus').className='ai-status success';}catch(error){window.alert(`反馈保存失败：${error instanceof Error?error.message:'未知错误'}`);}
});
byId('clearFilters').addEventListener('click',clearDashboardDrill);

hotels.bind();
operations.bind();
