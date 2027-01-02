(function () {
  'use strict';
  if (window.__shayinRound8QuoteUiLoaded) return;
  window.__shayinRound8QuoteUiLoaded = true;

  const M = window.Round8QuoteModel;
  const S = window.Round8QuoteStream;
  if (!M || !S) {
    console.warn('Round 8 quote UI requires model and stream modules');
    return;
  }

  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[ch]);
  const byId = id => document.getElementById(id);
  const numberFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
  const prefersReducedMotion = () => Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  const RATE_TABLE_DEFAULT_OFFERS = 5;
  // Round 10: 20 is a page size, not a permanent ceiling.
  const RATE_TABLE_PAGE_SIZE = 20;
  const roundMoney = value => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
  const ICONS = {
    pin: '<path d="M12 21s6-5.1 6-11a6 6 0 1 0-12 0c0 5.9 6 11 6 11Z"/><circle cx="12" cy="10" r="2.2"/>',
    calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4M16 3v4M3 10h18"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    coffee: '<path d="M4 8h13v6a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5V8Z"/><path d="M17 10h2a2.5 2.5 0 0 1 0 5h-2"/><path d="M7 3v2M11 3v2M15 3v2"/>',
    wallet: '<rect x="3" y="6" width="18" height="14" rx="2"/><path d="M3 10h18"/><circle cx="16.5" cy="14.5" r="1"/>',
    upgrade: '<path d="M12 19V5"/><path d="m5 12 7-7 7 7"/><path d="M5 21h14"/>',
    spark: '<path d="m12 3 1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6L12 3Z"/><path d="m19 15 .8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15Z"/>',
    check: '<path d="m5 12.5 4.2 4.2L19 7"/>',
    chevron: '<path d="m6 9 6 6 6-6"/>',
    close: '<path d="m6 6 12 12M18 6 6 18"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5h.01"/>',
    alert: '<path d="M12 4.5 21 20H3L12 4.5Z"/><path d="M12 10v4.5M12 17h.01"/>',
    shield: '<path d="M12 3 5 6v5c0 4.7 2.8 8.2 7 10 4.2-1.8 7-5.3 7-10V6l-7-3Z"/><path d="m9 12 2 2 4-4"/>',
    image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m21 15-4.5-4.5L9 18"/>',
    bed: '<path d="M3 18v-7M3 11h18v7M21 18v-4M7 11V8h5a3 3 0 0 1 3 3"/><path d="M3 18h18"/>',
    search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
    arrow: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
    sliders: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
  };
  function icon(name, className = 'r8-icon') {
    return `<svg class="${className}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${ICONS[name] || ICONS.spark}</svg>`;
  }
  function feature(name) {
    try { return typeof canFeature === 'function' && canFeature(name); } catch { return false; }
  }
  function currentUserValue() {
    try { return typeof currentUser !== 'undefined' ? currentUser : null; } catch { return null; }
  }
  function currentProfileValue() {
    try { return typeof currentProfile !== 'undefined' ? currentProfile : null; } catch { return null; }
  }
  function currentConversationValue() {
    try { return typeof assistantConversationId !== 'undefined' ? assistantConversationId || '' : ''; } catch { return ''; }
  }
  function sessionValid(userId, epoch) {
    try {
      if (typeof isSessionCurrent === 'function') return isSessionCurrent(userId, epoch);
      return Boolean(userId) && currentUserValue()?.id === userId && (typeof sessionEpoch === 'undefined' || sessionEpoch === epoch);
    } catch { return false; }
  }
  function selectionMap() {
    try { return typeof travelCompareSelection !== 'undefined' && travelCompareSelection instanceof Map ? travelCompareSelection : null; } catch { return null; }
  }
  function setAppStatus(message, kind = '') {
    const node = byId('aiAccountingStatus');
    if (!node) return;
    node.textContent = String(message || '');
    node.className = `ai-status${kind ? ` ${kind}` : ''}`;
  }
  function shortText(value, max = 180) {
    const valueText = String(value ?? '').trim();
    return valueText.length > max ? `${valueText.slice(0, max - 1)}…` : valueText;
  }
  function truncateMiddle(value, max = 26) {
    const valueText = String(value ?? '');
    if (valueText.length <= max) return valueText;
    const head = Math.ceil((max - 1) / 2);
    return `${valueText.slice(0, head)}…${valueText.slice(-(max - 1 - head))}`;
  }
  function isAtBottom(panel) {
    if (!panel) return true;
    return panel.scrollHeight - panel.scrollTop - panel.clientHeight <= 88;
  }

  const ui = {
    boards: new Map(),
    registry: new Map(),
    messageRegistry: new Map(),
    messageState: new Map(),
    live: new Map(),
    refreshVersions: new Map(),
    refreshBusy: new Set(),
    lastQuoteTrigger: null,
    lastImageTrigger: null,
    imageDialog: null,
    lastCanRaw: null,
    lastCanAi: null,
    formSource: 'form',
    formExtraQuery: null,
    formTrigger: null,
    newNoticeKey: '',
    noticeArticle: null,
    formSubmitAt: 0,
  };

  function boardState(scope) {
    let value = ui.boards.get(scope);
    if (!value) {
      value = {
        filters: { meal: 'all', freeCancel: false, bed: 'all' },
        unit: 'night',
        otherRoomsOpen: false,
        extrasOpen: new Set(),
        ratePages: new Map(),
        detailsOpen: new Set(),
        infoOpen: false,
        referenceOpen: false,
        staleNotice: '',
        quoteNotice: '',
        pendingSelection: null,
      };
      ui.boards.set(scope, value);
    }
    return value;
  }
  function messageState(key) {
    let value = ui.messageState.get(key);
    if (!value) { value = { selectedHotelScope: '' }; ui.messageState.set(key, value); }
    return value;
  }
  function filtersActive(filters) {
    return filters.meal !== 'all' || filters.freeCancel || filters.bed !== 'all';
  }
  function selectionPrefix(scope) { return `r8|${scope}|`; }
  function getSelectionForScope(scope) {
    const map = selectionMap();
    if (!map) return null;
    const prefix = selectionPrefix(scope);
    for (const [key, entry] of map) if (key.startsWith(prefix)) return { key, entry };
    return null;
  }
  function clearSelectionsForScope(scope, closePreview = false) {
    const map = selectionMap();
    if (map) {
      const prefix = selectionPrefix(scope);
      for (const key of [...map.keys()]) if (key.startsWith(prefix)) map.delete(key);
    }
    try {
      if (closePreview && typeof travelQuote !== 'undefined' && travelQuote?.plan?.r8Scope === scope) {
        travelQuote = null;
        byId('travelQuoteDialog')?.close();
      }
    } catch {}
  }
  function clearAllRound8Selections() {
    const map = selectionMap();
    if (!map) return;
    for (const key of [...map.keys()]) if (key.startsWith('r8|')) map.delete(key);
  }
  function selectionStatus(scope, result, viewState) {
    const mapSelection = getSelectionForScope(scope);
    const pending = viewState.pendingSelection;
    const offers = new Map(M.rowOffers(result).map(item => [item.view.id, item]));
    const selectedId = pending?.offerId || mapSelection?.entry?.r8OfferId || mapSelection?.entry?.offer_id || '';
    const selectedItem = selectedId ? offers.get(selectedId) || null : null;
    const isPending = Boolean(pending?.offerId && pending.offerId === selectedId);
    let quote = null;
    let invalidReason = '';
    if (mapSelection && !isPending) {
      if (!selectedItem) invalidReason = '已选方案不在当前结果中，请重新选择。';
      else {
        const check = M.quoteForOffer(result, selectedItem.offer);
        if (check.ok) quote = check.quote;
        else invalidReason = check.reason;
      }
    }
    return { selectedId, selectedItem, pending: isPending, mapSelection, quote, invalidReason };
  }

  function perkKind(perk) {
    const value = String(perk || '');
    if (/早餐|早/.test(value)) return 'coffee';
    if (/额度|消费|credit/i.test(value)) return 'wallet';
    if (/延迟退房|late/i.test(value)) return 'clock';
    if (/升级|upgrade/i.test(value)) return 'upgrade';
    return 'spark';
  }
  function renderPerk(perk, compact = false) {
    const label = String(perk ?? '').trim();
    if (!label) return '';
    return `<span class="r8-perk${compact ? ' is-compact' : ''}" title="${esc(label)}">${icon(perkKind(label), 'r8-icon r8-perk-icon')}<span>${esc(label)}</span></span>`;
  }
  function renderPerks(perks, compact = false) {
    return (Array.isArray(perks) ? perks : []).filter(Boolean).map(perk => renderPerk(perk, compact)).join('');
  }

  function renderHotelPhoto(result, hotelName) {
    const image = M.hotelImageUrl(result);
    const monogram = Array.from(hotelName.trim())[0] || '奢';
    const fallback = `<span class="r8-photo-fallback" aria-hidden="true"><i>${esc(monogram)}</i><span>酒店封面待确认</span></span>`;
    if (!image) return `<div class="r8-hotel-photo is-placeholder">${fallback}</div>`;
    return `<button type="button" class="r8-hotel-photo" data-r8-image-open aria-label="放大查看 ${esc(hotelName)} 酒店封面">${fallback}<img data-r8-image src="${esc(image)}" alt="${esc(hotelName)} 酒店封面" loading="lazy" decoding="async" referrerpolicy="no-referrer"></button>`;
  }

  function renderHero(result, query, scope, viewState, options) {
    const customer = options.customer === true;
    const name = M.hotelName(result);
    const location = [query.city, query.country].filter(Boolean).join(' · ') || '城市待确认';
    const retrieved = M.formatDateTime(result.retrieved_at || '');
    const activeRows = M.activeChannels(result);
    const offerRows = activeRows.filter(row => Array.isArray(row.offers) && row.offers.length);
    const withOffers = offerRows.length;
    const pointsOfferCount = offerRows.filter(row =>
      row.offers.every(offer => offer?.price_kind === 'points')).length;
    const offerChannelNames = Array.from(new Set(offerRows
      .map(row => M.channelLabelText(String(row.channel_label || row.channel_id || '渠道').trim(), customer))
      .filter(Boolean)));
    const filterPrefix = filtersActive(viewState.filters) ? '筛选前 ' : '';
    const childText = query.children
      ? `${query.children} 位儿童${query.child_ages.length ? `（${query.child_ages.join('、')} 岁）` : '（年龄未返回）'}`
      : '';
    const infoRows = [
      ['城市', location],
      ['入住', `${M.formatDate(query.check_in)} → ${M.formatDate(query.check_out)}`],
      ['行程', `${query.nights} 晚 · ${query.rooms} 间`],
      ['入住人数', `每间 ${query.adults_per_room} 位成人${childText ? ` · ${childText}` : ''}`],
      ['房型条件', query.room_keyword || '未限定'],
    ];
    if (!customer) {
      const hotel = result.planning?.hotel || {};
      if (hotel.hotel_code || hotel.provider_hotel_id) infoRows.push(['酒店标识', hotel.hotel_code || hotel.provider_hotel_id]);
      if (hotel.sabre_code) infoRows.push(['Sabre 编码', hotel.sabre_code]);
      if (hotel.profile_source) infoRows.push(['资料状态', hotel.profile_source === 'hotel_profile' ? '已核实酒店资料' : '待核实酒店资料']);
    }
    const imageNote = M.hotelImageUrl(result) ? '使用后端已验证的酒店封面；加载失败时回退统一占位图。' : '暂无授权酒店封面，使用统一占位图；不会用其他酒店或原型示例图替代。';
    const refreshDisabled = options.liveView && options.liveView.phase === 'querying';
    return `<header class="r8-hero">
      <div class="r8-hero-media">${renderHotelPhoto(result, name)}</div>
      <div class="r8-hero-copy">
        <div class="r8-hero-top">
          <div class="r8-hero-title-block">
            <div class="r8-kicker">${customer ? '对客参考 · HOTEL RATE' : '内部参考 · HOTEL RATE'}</div>
            <h3 class="r8-hotel-name">${esc(name)}</h3>
            <div class="r8-hotel-location">${icon('pin', 'r8-icon r8-meta-icon')}<span>${esc(location)}</span></div>
          </div>
          <div class="r8-hero-actions">
            <button type="button" class="r8-text-action" data-r8-info-toggle aria-expanded="${viewState.infoOpen ? 'true' : 'false'}" data-r8-focus="info:${esc(scope)}">${icon('info', 'r8-icon r8-inline-icon')}<span>酒店资料</span></button>
            <button type="button" class="r8-button r8-button-quiet" data-r8-requery data-r8-focus="requery:${esc(scope)}" ${refreshDisabled ? 'disabled' : ''}>${icon('clock', 'r8-icon r8-inline-icon')}<span>刷新报价</span></button>
          </div>
        </div>
        <div class="r8-stay-line">
          <div class="r8-stay-dates">
            ${icon('calendar', 'r8-icon r8-meta-icon')}
            <span>${esc(M.formatDate(query.check_in))}</span>
            <i class="r8-stay-dash" aria-hidden="true"></i>
            <span>${esc(M.formatDate(query.check_out))}</span>
            <span class="r8-stay-mini">${query.nights} 晚 · ${query.rooms} 间</span>
          </div>
          <div class="r8-stay-guests">${icon('users', 'r8-icon r8-meta-icon')}<span>每间 ${query.adults_per_room} 位成人${childText ? ` · ${childText}` : ''}</span></div>
        </div>
        <div class="r8-hero-meta">
          <span>${icon('clock', 'r8-icon r8-inline-icon')}${retrieved ? `取价 ${esc(retrieved)}` : '取价时间待返回'}</span>
          <span>${activeRows.length ? esc(`${filterPrefix}${withOffers} 家渠道有报价${pointsOfferCount ? '（含积分）' : ''}${offerChannelNames.length ? `：${offerChannelNames.join('、')}` : ''}`) : '等待渠道报价'}</span>
          ${query.room_keyword ? `<span class="r8-keyword">房型关键词：${esc(query.room_keyword)}</span>` : ''}
        </div>
        <div class="r8-hotel-info-panel" data-r8-hotel-info-panel ${viewState.infoOpen ? '' : 'hidden'}>
          <dl class="r8-hotel-info-grid">${infoRows.map(([label, value]) => `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>
          <div class="r8-hotel-info-note">${icon('image', 'r8-icon r8-inline-icon')}<span>${esc(imageNote)}</span></div>
        </div>
      </div>
    </header>`;
  }

  function progressSummary(view) {
    const entries = Array.isArray(view.progress) ? view.progress : [];
    const returned = entries.filter(entry => entry.resultAt).length;
    const started = entries.filter(entry => entry.state === 'started').length;
    const pending = entries.filter(entry => entry.state === 'pending').length;
    const failed = entries.filter(entry => entry.state === 'failed' || entry.state === 'incomplete').length;
    const ok = entries.filter(entry => entry.state === 'returned' && entry.status === 'ok' && entry.offers > 0).length;
    if (view.phase === 'querying') {
      return [`已返回 ${returned} 家`, started ? `另有 ${started} 家查询中` : '', pending ? `${pending} 家待开始` : '', failed ? `${failed} 家未返回报价` : ''].filter(Boolean).join(' · ');
    }
    if (view.phase === 'complete') {
      return [`查询完成`, ok ? `${ok} 家渠道有报价` : '暂无可比较报价', failed ? `${failed} 家未返回报价` : '', view.elapsedMs != null ? `${(Number(view.elapsedMs) / 1000).toFixed(1)} 秒` : ''].filter(Boolean).join(' · ');
    }
    if (view.phase === 'error' || view.phase === 'incomplete') {
      return `查询未完成${returned ? ` · 已保留 ${returned} 家返回结果` : ''}`;
    }
    return '正在建立查询…';
  }

  function progressEntryText(entry) {
    if (entry.state === 'pending') return '待开始';
    if (entry.state === 'started') return '查询中';
    if (entry.state === 'incomplete') return '未完成';
    if (entry.state === 'failed') return M.statusLabel(entry.status) || '未返回报价';
    if (entry.status === 'ok') return entry.offers > 1 ? `${entry.offers} 个方案` : '已有报价';
    return M.statusLabel(entry.status) || '未返回报价';
  }

  function renderProgress(view) {
    if (!view) return '';
    const entries = Array.isArray(view.progress) ? view.progress : [];
    const querying = view.phase === 'querying';
    const hasError = view.phase === 'error' || view.incomplete || view.phase === 'incomplete';
    const chips = entries.map(entry => {
      let mark = '';
      if (entry.state === 'started') mark = '<i class="r8-progress-spinner" aria-hidden="true"></i>';
      else if (entry.state === 'returned' && entry.status === 'ok' && entry.offers > 0) mark = icon('check', 'r8-icon r8-progress-icon');
      else if (entry.state === 'failed' || entry.state === 'incomplete') mark = icon('alert', 'r8-icon r8-progress-icon');
      else mark = '<i class="r8-progress-dot" aria-hidden="true"></i>';
      return `<span class="r8-progress-chip is-${esc(entry.state)}" title="${esc(entry.message || '')}">${mark}<span class="r8-progress-label">${esc(entry.label)}</span><span class="r8-progress-state">${esc(progressEntryText(entry))}</span></span>`;
    }).join('');
    const alert = hasError
      ? `<div class="r8-incomplete" role="status">${icon('alert', 'r8-icon r8-status-icon')}<div><strong>结果不完整</strong><div class="r8-incomplete-copy">${esc(view.error || '连接已中断，结果不完整。')}</div></div></div>`
      : '';
    return `<div class="r8-progress ${hasError ? 'has-error' : ''}" role="status" aria-live="polite">
      <div class="r8-progress-head">
        <span class="r8-progress-title">${view.phase === 'idle' ? '正在建立查询' : querying ? `<i class="r8-progress-pulse" aria-hidden="true"></i>正在查询酒店报价` : hasError ? '查询结果不完整' : '查询完成'}</span>
        <span class="r8-progress-summary">${esc(progressSummary(view))}</span>
      </div>
      ${chips ? `<div class="r8-progress-chips">${chips}</div>` : ''}
      ${alert}
    </div>`;
  }

  function renderSkeleton() {
    return `<div class="r8-skeleton" role="status" aria-label="正在等待渠道返回报价">
      <div class="r8-skeleton-head"><span></span><span></span></div>
      <div class="r8-skeleton-row"></div>
      <div class="r8-skeleton-row is-short"></div>
      <div class="r8-skeleton-row is-short"></div>
    </div>`;
  }

  function controlChip(label, attributes, pressed, disabled = false) {
    return `<button type="button" class="r8-chip${pressed ? ' is-active' : ''}" ${attributes} aria-pressed="${pressed ? 'true' : 'false'}" ${disabled ? 'disabled' : ''}>${esc(label)}</button>`;
  }

  function renderControls(result, query, scope, viewState, context) {
    const filters = viewState.filters;
    const bedClasses = M.availableBedClasses(result);
    if (filters.bed !== 'all' && !bedClasses.includes(filters.bed)) bedClasses.push(filters.bed);
    const hasFilters = filtersActive(filters);
    const mealButtons = [
      controlChip('全部', `data-r8-meal="all" data-r8-focus="meal:all:${esc(scope)}"`, filters.meal === 'all'),
      controlChip('无早', `data-r8-meal="none" data-r8-focus="meal:none:${esc(scope)}"`, filters.meal === 'none'),
      controlChip('含早', `data-r8-meal="double" data-r8-focus="meal:double:${esc(scope)}"`, filters.meal === 'double'),
    ].join('');
    const bedButtons = [
      controlChip('任意床型', `data-r8-bed="all" data-r8-focus="bed:all:${esc(scope)}"`, filters.bed === 'all'),
      ...bedClasses.map(value => controlChip(M.BED_LABELS[value] || value, `data-r8-bed="${esc(value)}" data-r8-focus="bed:${esc(value)}:${esc(scope)}"`, filters.bed === value)),
    ].join('');
    return `<div class="r8-controls">
      <div class="r8-filter-row">
        <div class="r8-filter-group">
          <span class="r8-control-label">早餐</span>
          <div class="r8-chip-row">${mealButtons}</div>
        </div>
        <div class="r8-filter-group">
          <span class="r8-control-label">退改</span>
          <div class="r8-chip-row">${controlChip('免费取消', `data-r8-cancel-free data-r8-focus="cancel-free:${esc(scope)}"`, filters.freeCancel)}</div>
        </div>
        <div class="r8-filter-group">
          <span class="r8-control-label">床型</span>
          <div class="r8-chip-row">${bedButtons}</div>
        </div>
        ${hasFilters ? `<button type="button" class="r8-text-button r8-clear-filters" data-r8-clear-filters data-r8-focus="clear-filters:${esc(scope)}">清空条件</button>` : ''}
      </div>
      <div class="r8-unit-toggle" role="group" aria-label="价格显示单位">
        <button type="button" class="r8-unit-button${viewState.unit === 'night' ? ' is-active' : ''}" data-r8-unit="night" data-r8-focus="unit:night:${esc(scope)}" aria-pressed="${viewState.unit === 'night' ? 'true' : 'false'}"><span class="r8-unit-label">每晚</span><span class="r8-unit-sub">每间每晚</span></button>
        <button type="button" class="r8-unit-button${viewState.unit === 'stay' ? ' is-active' : ''}" data-r8-unit="stay" data-r8-focus="unit:stay:${esc(scope)}" aria-pressed="${viewState.unit === 'stay' ? 'true' : 'false'}"><span class="r8-unit-label">全程</span><span class="r8-unit-sub">全部房间全程</span></button>
      </div>
    </div>`;
  }

  function cnyAmountText(value) {
    const amount = M.number(value);
    return amount === null ? '' : `≈ ${M.formatMoney(amount, 'CNY')}`;
  }
  function cnyAmountHtml(value) {
    const text = cnyAmountText(value);
    return text ? esc(text) : '';
  }
  function exchangeRateText(value) {
    const amount = M.number(value);
    if (amount === null || !(amount > 0)) return '';
    return String(Number(amount.toFixed(8)));
  }

  function renderPrices(view, viewState) {
    if (view.isReferenceText) {
      return `<div class="r8-price r8-price-night is-primary"><span class="r8-price-label">均价 / 晚</span><strong class="r8-price-value">见摘要</strong></div>
        <div class="r8-price r8-price-total"><span class="r8-price-label">全部房间全程</span><strong class="r8-price-value">—</strong></div>`;
    }
    const nightPrimary = viewState.unit === 'night';
    const nightText = view.perRoomNight !== null ? M.formatMoney(view.perRoomNight, view.currency) : '待核';
    const totalText = view.total !== null ? M.formatMoney(view.total, view.currency) : '待核';
    const showCny = view.currency && view.currency !== 'CNY';
    const nightCny = showCny ? cnyAmountHtml(view.perRoomNightCny) : '';
    const totalCny = showCny ? cnyAmountHtml(view.totalCny) : '';
    const currencyNote = view.currency ? '' : '<span class="r8-currency-note">币种待确认</span>';
    return `<div class="r8-price r8-price-night${nightPrimary ? ' is-primary' : ''}">
        <span class="r8-price-label">每间每晚</span>
        <strong class="r8-price-value">${esc(nightText)}${currencyNote}</strong>${nightCny ? `<span class="r8-price-cny">${nightCny}</span>` : ''}
      </div>
      <div class="r8-price r8-price-total${nightPrimary ? '' : ' is-primary'}">
        <span class="r8-price-label">全部房间全程${view.totalIsEstimate ? '<em class="r8-estimate">估算</em>' : ''}</span>
        <strong class="r8-price-value">${esc(totalText)}${currencyNote}</strong>${totalCny ? `<span class="r8-price-cny">${totalCny}</span>` : ''}
      </div>`;
  }

  function offerFlags(view) {
    const flags = [];
    if (view.isSandbox) flags.push(['sandbox', '沙盒价 · 不可报价']);
    if (view.taxIncluded === false) flags.push(['warn', '未含税']);
    else if (view.taxIncluded === null) flags.push(['warn', '税费未标明']);
    if (view.inventoryStatus !== 'known') flags.push(['muted', '库存未确认']);
    if (view.isOnRequest === true) flags.push(['warn', '需人工确认']);
    else if (view.isOnRequest === null) flags.push(['muted', '确认状态未知']);
    return flags.length ? `<div class="r8-offer-flags">${flags.map(([tone, label]) => `<span class="r8-flag is-${tone}">${esc(label)}</span>`).join('')}</div>` : '';
  }

  function commissionSummary(view) {
    const info = view.internal || view.customerCommission;
    if (!info) return null;
    if (info.commissionEstimate === null && info.commissionEstimatePercent === null && !info.commissionEstimateNote) return null;
    const currency = info.commissionEstimateCurrency || view.currency;
    const percent = info.commissionEstimatePercent ?? 8;
    let amountLine = '预计佣金待核';
    if (info.commissionKnown === true && info.commissionAmount !== null) {
      amountLine = `预计佣金 ${M.formatMoney(info.commissionAmount, currency)}`;
    } else if (info.commissionEstimate !== null) {
      amountLine = `预计佣金 ${M.formatMoney(info.commissionEstimate, currency)}`;
    }
    const detail = info.commissionEstimateNote
      || (info.commissionEstimate !== null && info.commissionPretaxTotal !== null
        ? `全程税前基础房费 ${M.formatMoney(info.commissionPretaxTotal, currency)} × ${percent}% 预估`
        : `按税前房费 × ${percent}% 预估，待核税前房费`);
    return { amountLine, detail, percent, currency };
  }

  function renderInternalCommission(view) {
    const summary = commissionSummary(view);
    if (!summary) return '';
    if (!view.internal && view.customerCommission) {
      return `<div class="r8-rate-commission">
        <strong>${esc(summary.amountLine)}</strong>
        <div>${esc(summary.detail)}</div>
        <span class="r8-internal-note">仅为预估，不是平台承诺或已到账。</span>
      </div>`;
    }
    return `<div class="r8-internal-block">
      <span class="r8-private-tag">内部收益参考</span>
      <strong>${esc(summary.amountLine)}</strong>
      <div>${esc(summary.detail)}</div>
      <span class="r8-internal-note">仅为预估，不是平台承诺或已到账；不进入客户报价。</span>
    </div>`;
  }

  function renderOfferFacts(view) {
    const mealPlan = view.mealPlan && view.mealPlan !== view.breakfastLabel ? view.mealPlan : '';
    const rows = [
      ['床型', `${view.bedLabel}${view.bedType && view.bedType !== view.bedLabel ? ` · ${view.bedType}` : ''}`],
      ['餐食', `${view.breakfastLabel}${mealPlan ? ` · ${mealPlan}` : ''}`],
      ['税费', view.taxLabel],
      ['库存', `${view.inventoryLabel} · ${view.onRequestLabel}`],
      ['取消政策', view.cancelPolicy || view.cancellationLabel],
    ];
    if (view.priceBasisLabel) rows.push(['价格口径', view.priceBasisLabel]);
    if (view.priceKind === 'perks' && view.priceBasisLabel !== '权益价') rows.push(['价格类型', '权益价']);
    return `<dl class="r8-facts">${rows.map(([label, value]) => `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>`;
  }

  function renderOffer(item, options) {
    const view = item.view;
    const { scope, result, customer, viewState, strictIds, selectedId } = options;
    const isSelected = selectedId === view.id;
    const detailsKey = `offer:${view.id}`;
    const detailsOpen = viewState.detailsOpen.has(detailsKey);
    const strictLowest = strictIds.has(view.id);
    const hasPerks = view.perks.length > 0;
    const canSelect = !customer && !view.isReferenceText;
    const mealPlan = view.mealPlan && view.mealPlan !== view.breakfastLabel ? view.mealPlan : '';
    const cancelClass = view.cancellationClass || 'unknown';
    const selectionLabel = isSelected ? `${icon('check', 'r8-icon r8-button-icon')}<span>已选</span>` : '<span>选择</span>';
    const commission = commissionSummary(view);
    return `<article class="r8-offer${isSelected ? ' is-selected' : ''}${strictLowest ? ' is-strict-lowest' : ''}" data-r8-offer-id="${esc(view.id)}" data-r8-row-id="${esc(view.rowId)}"${canSelect ? ` aria-selected="${isSelected ? 'true' : 'false'}"` : ''}>
      <div class="r8-offer-main">
        <div class="r8-offer-channel">
          <span class="r8-channel-name">${esc(view.channelLabel)}</span>
          ${view.ratePlanName ? `<span class="r8-channel-caption">方案：${esc(view.ratePlanName)}</span>` : ''}
          <div class="r8-channel-badges">
            ${strictLowest ? '<span class="r8-badge r8-badge-strict">组内最低</span>' : ''}
            ${view.priceKind === 'perks' && view.priceBasisLabel !== '权益价' ? '<span class="r8-badge r8-badge-soft">权益价</span>' : ''}
            ${view.internal && view.priceBasisLabel ? `<span class="r8-badge r8-badge-outline">${esc(view.priceBasisLabel)}</span>` : ''}
            ${commission ? `<span class="r8-badge r8-badge-commission" title="${esc(commission.detail)}">${esc(commission.amountLine)}</span>` : ''}
          </div>
          ${view.isSandbox ? '<span class="r8-channel-caption is-warning">沙盒诊断</span>' : ''}
        </div>
        <div class="r8-offer-terms">
          <div class="r8-term-block">
            <span class="r8-term-label">餐食</span>
            <strong class="r8-term-value r8-breakfast">${esc(view.breakfastLabel)}</strong>
            ${mealPlan ? `<span class="r8-term-sub">${esc(mealPlan)}</span>` : ''}
            ${hasPerks ? `<div class="r8-perks">${renderPerks(view.perks, true)}</div>` : ''}
          </div>
          <div class="r8-term-block">
            <span class="r8-term-label">退改</span>
            <strong class="r8-term-value r8-cancel-${esc(cancelClass)}">${esc(view.cancellationLabel)}</strong>
            ${view.cancelPolicy ? `<span class="r8-term-sub r8-cancel-policy">${esc(view.cancelPolicy)}</span>` : ''}
          </div>
        </div>
        <div class="r8-offer-prices">${renderPrices(view, viewState)}</div>
        ${canSelect ? `<div class="r8-offer-action"><button type="button" class="r8-select-button${isSelected ? ' is-selected' : ''}" data-r8-select-offer="${esc(view.id)}" data-r8-focus="select:${esc(view.id)}" aria-pressed="${isSelected ? 'true' : 'false'}">${selectionLabel}</button></div>` : ''}
      </div>
      ${offerFlags(view)}
      <details class="r8-offer-details" data-r8-details="${esc(detailsKey)}" ${detailsOpen ? 'open' : ''}>
        <summary data-r8-focus="details:${esc(view.id)}">${icon('chevron', 'r8-icon r8-chevron')}<span>权益及费用明细</span></summary>
        <div class="r8-offer-details-body">
          ${renderOfferFacts(view)}
          ${hasPerks ? `<div class="r8-perks-block"><span class="r8-detail-label">已返回权益</span><div class="r8-perks">${renderPerks(view.perks)}</div></div>` : ''}
          ${renderInternalCommission(view)}
          ${view.priceNote ? `<div class="r8-price-note">${icon('info', 'r8-icon r8-inline-icon')}<span>${esc(view.priceNote)}</span></div>` : ''}
          ${view.referenceText ? `<div class="r8-reference-text">${esc(view.referenceText)}</div>` : ''}
        </div>
      </details>
    </article>`;
  }

  function renderRoomGroup(group, options) {
    const { scope, result, customer, viewState, strictIds, selectedId, secondary } = options;
    const totalCount = group.representatives.length + group.extras.length;
    const extrasOpen = viewState.extrasOpen.has(group.key);
    const visibleExtras = extrasOpen ? group.extras : [];
    const items = [...group.representatives, ...visibleExtras];
    return `<section class="r8-room-group${secondary ? ' is-secondary' : ''}" data-r8-room="${esc(group.key)}">
      <div class="r8-room-head">
        <div class="r8-room-title-wrap">
          <h4 class="r8-room-title">${esc(group.roomName)}</h4>
          <div class="r8-room-sub">${icon('bed', 'r8-icon r8-inline-icon')}<span>${esc(group.bedLabel)}${group.bedType && group.bedType !== group.bedLabel ? ` · ${esc(group.bedType)}` : ''}</span></div>
        </div>
        <span class="r8-room-count">${totalCount} 个方案</span>
      </div>
      <div class="r8-offer-list">
        ${items.length ? items.map(item => renderOffer(item, { scope, result, customer, viewState, strictIds, selectedId })).join('') : ''}
      </div>
      ${group.extras.length ? `<button type="button" class="r8-more-button" data-r8-extras="${esc(group.key)}" data-r8-focus="extras:${esc(group.key)}" aria-expanded="${extrasOpen ? 'true' : 'false'}">${icon('chevron', `r8-icon r8-chevron${extrasOpen ? ' is-open' : ''}`)}<span>${extrasOpen ? '收起其余方案' : `展开其余 ${group.extras.length} 个方案`}</span></button>` : ''}
    </section>`;
  }

  function renderFilterEmptyState(scope, filters) {
    const details = [
      filters.meal === 'none' ? '无早' : filters.meal === 'double' ? '含早' : '',
      filters.freeCancel ? '免费取消' : '',
      filters.bed !== 'all' ? (M.BED_LABELS[filters.bed] || '指定床型') : '',
    ].filter(Boolean).join('、');
    return `<div class="r8-empty-state r8-empty-filter" role="status">
      ${icon('search', 'r8-empty-icon')}
      <div><strong>这些条件下暂时没有方案</strong><div class="r8-empty-copy">${esc(details || '当前筛选')}没有匹配到返回的房型。可以清空条件，或放宽早餐、退改、床型条件后再看；筛选不会发起新的查价。</div></div>
      <button type="button" class="r8-button r8-button-quiet" data-r8-clear-filters data-r8-focus="clear-empty:${esc(scope)}">清空条件</button>
    </div>`;
  }

  function renderNoOffersState(result, customer, scope) {
    const title = customer ? '当前没有可用的对客酒店报价' : '本次没有成功返回报价';
    const text = customer
      ? '可以稍后刷新报价，或联系奢隐专员确认酒店与日期。这里不会拿其他酒店或旧价格替代。'
      : '请检查渠道的启用与授权状态，或重新查询。失败渠道不会影响其他渠道，也不会自动重复扣费。';
    return `<div class="r8-empty-state" role="status">
      ${icon('alert', 'r8-empty-icon')}
      <div><strong>${esc(title)}</strong><div class="r8-empty-copy">${esc(text)}</div></div>
      <button type="button" class="r8-button r8-button-quiet" data-r8-requery data-r8-focus="retry-empty:${esc(scope)}">重新查询</button>
    </div>`;
  }

  function renderFailureRow(row, options) {
    const { internal, scope } = options;
    const status = String(row.status || 'error');
    const rawLabel = String(row.channel_label || row.channel_id || '渠道');
    const label = internal ? M.channelLabelText(rawLabel, false) : rawLabel;
    let message = String(row.message || '').trim();
    if (!message) message = M.statusLabel(status);
    if (status === 'not_found') message = `${message}${message.includes('无房') || message.includes('售罄') ? '' : '（未匹配到该酒店，不代表该酒店无房或售罄）'}`;
    if (status === 'needs_input') message = `${message}（补充酒店、日期或入住条件后可重新查询）`;
    return `<div class="r8-failure-row" role="status">
      <span class="r8-failure-icon">${icon('alert', 'r8-icon')}</span>
      <div class="r8-failure-copy"><strong>${esc(label)}</strong><span>${esc(message)}</span></div>
      ${internal && row.channel_id ? `<button type="button" class="r8-text-button" data-r8-retry-channel="${esc(row.channel_id)}" data-r8-retry-label="${esc(label)}" data-r8-focus="retry-channel:${esc(row.channel_id)}">单查此渠道</button>` : ''}
    </div>`;
  }

  function renderFailures(result, options) {
    const failures = M.failedRows(result);
    if (!failures.length) return '';
    return `<div class="r8-failures" aria-label="未返回报价的渠道">${failures.map(row => renderFailureRow(row, options)).join('')}</div>`;
  }

  function renderPointsPanel(result) {
    if (!result || result.customer_pricing === true) return '';
    const points = M.pointsOffers(result);
    const pointsRows = (Array.isArray(result.rows) ? result.rows : []).filter(row =>
      String(row?.channel_label || '') === '积分渠道' || String(row?.channel_id || '') === 'directrate'
      || (Array.isArray(row?.offers) && row.offers.some(offer => offer?.price_kind === 'points')));
    if (!points.length && !pointsRows.length) return '';
    if (!points.length) {
      const row = pointsRows[0];
      return `<section class="r8-points-panel is-empty" aria-label="积分参考">
        <div class="r8-points-head"><div><div class="r8-mini-kicker">AWARD STAY</div><h4 class="r8-points-title">积分参考</h4></div><span class="r8-private-tag">仅内部可见</span></div>
        <div class="r8-points-empty">积分查询没有返回可比较方案${row?.message ? `：${esc(row.message)}` : '。'}</div>
      </section>`;
    }
    const cards = points.map(item => {
      const view = item.view;
      const info = view.internal || {};
      const program = info.pointsProgram ? M.programLabel(info.pointsProgram) : '积分计划未返回';
      const value = info.pointsValuePer10k;
      const benchmark = info.pointsBenchmarkPer10k;
      const hasValue = value !== null && value !== undefined;
      const hasBenchmark = benchmark !== null && benchmark !== undefined;
      const cashText = info.pointsCashTotal !== null ? M.formatMoney(info.pointsCashTotal, info.pointsCashCurrency || info.pointsValueCurrency || view.currency) : '未返回';
      const copayText = info.pointsCopay !== null ? M.formatMoney(info.pointsCopay, view.currency) : '未返回';
      const feesText = info.pointsFees !== null ? M.formatMoney(info.pointsFees, view.currency) : '未返回';
      let verdict = '缺少可比的现金对照或参考基准，暂不判断是否划算。';
      let verdictTone = 'neutral';
      if (hasValue && hasBenchmark && info.pointsAdvantage === true) { verdict = `估值高于${program}参考基准。`; verdictTone = 'good'; }
      else if (hasValue && hasBenchmark && info.pointsAdvantage === false) { verdict = `估值低于${program}参考基准。`; verdictTone = 'low'; }
      else if (hasValue && hasBenchmark) { verdict = '估值与参考基准接近，暂不作优势判断。'; verdictTone = 'neutral'; }
      const valueText = hasValue ? M.formatMoney(value, info.pointsValueCurrency || view.currency) : '无法计算';
      const benchmarkText = hasBenchmark ? `${M.formatMoney(benchmark, info.pointsBenchmarkCurrency || view.currency)} / 万分` : '基准未返回';
      const markers = hasValue && hasBenchmark && value >= 0 && benchmark >= 0
        ? (() => {
          const max = Math.max(value, benchmark, 1) * 1.15;
          const valueLeft = Math.max(2, Math.min(98, (value / max) * 100));
          const benchLeft = Math.max(2, Math.min(98, (benchmark / max) * 100));
          return `<div class="r8-points-scale" aria-hidden="true">
            <div class="r8-points-track"><span class="r8-points-marker is-value" style="left:${valueLeft.toFixed(2)}%"></span><span class="r8-points-marker is-benchmark" style="left:${benchLeft.toFixed(2)}%"></span></div>
            <div class="r8-points-scale-labels"><span>本次兑换价值 ${esc(valueText)}</span><span>参考基准 ${esc(M.formatMoney(benchmark, info.pointsBenchmarkCurrency || view.currency))}</span></div>
          </div>`;
        })()
        : '';
      return `<div class="r8-points-card">
        <div class="r8-points-main">
          <div class="r8-points-score">
            <span class="r8-points-caption">全程积分</span>
            <strong class="r8-points-number">${esc(M.formatNumber(view.points))}<span class="r8-points-unit"> 分</span></strong>
            <span class="r8-points-per-night">${view.pointsPerNight !== null ? `每晚 ${esc(M.formatNumber(view.pointsPerNight))} 分` : '每晚积分未返回'}</span>
          </div>
          <div class="r8-points-grid">
            <div><span>现金补款</span><b>${esc(copayText)}</b></div>
            <div><span>额外费用</span><b>${esc(feesText)}</b></div>
            <div><span>同条件现金</span><b>${esc(cashText)}</b></div>
            <div><span>积分计划</span><b>${esc(program)}</b></div>
          </div>
        </div>
        <div class="r8-points-valuation">
          <div class="r8-valuation-top"><div><span class="r8-points-caption">每万分价值</span><strong>${esc(valueText)}</strong></div><div class="r8-valuation-benchmark"><span>参考基准 · ${esc(program)}</span><b>${esc(benchmarkText)}</b></div></div>
          ${markers}
          <div class="r8-points-verdict is-${verdictTone}">${esc(verdict)}</div>
          <div class="r8-points-basis">${esc(info.pointsValueBasis === 'same_condition_cash_minus_copay_and_fees' ? '口径：同条件现金总价扣除补款与额外费用后，除以全程积分，再折算每万分。' : '按服务端返回的积分与现金字段展示；缺少对照时不推算。')}${hasBenchmark ? ` 参考基准可调整，仅作内部参考。` : ''}</div>
        </div>
      </div>`;
    }).join('');
    return `<section class="r8-points-panel" aria-label="积分参考">
      <div class="r8-points-head"><div><div class="r8-mini-kicker">AWARD STAY</div><h4 class="r8-points-title">积分参考</h4></div><span class="r8-private-tag">仅内部可见 · 不参与现金最低价</span></div>
      ${cards}
    </section>`;
  }

  function groupOfferName(offer) {
    return String(offer?.channel_label || offer?.channel_id || '渠道');
  }
  function renderStrictGroups(result, viewState) {
    const groups = Array.isArray(result.comparable_groups) ? result.comparable_groups : [];
    if (!groups.length) return '';
    const lowestIds = M.strictLowestIds(result);
    return `<section class="r8-strict-groups" aria-label="严格可比条件组">
      <div class="r8-section-heading"><h4>可直接比较的条件组</h4><span>仅严格同条件组内比较最低价</span></div>
      ${groups.map(group => {
        const offers = Array.isArray(group.offers) ? group.offers : [];
        return `<div class="r8-strict-group">
          <div class="r8-strict-head"><span class="r8-badge r8-badge-strict">严格可比</span><strong>组内最低 ${esc(M.formatMoney(group.lowest_total_price ?? group.lowest_price_per_night, group.currency))}</strong><span class="r8-strict-count">${offers.length} 个同条件报价</span></div>
          ${group.basis ? `<div class="r8-group-basis">${esc(group.basis)}</div>` : ''}
          <div class="r8-strict-offers">${offers.map(offer => {
            const isLowest = offer.offer_id ? lowestIds.has(offer.offer_id) : false;
            return `<div class="r8-strict-offer${isLowest ? ' is-lowest' : ''}">
              <span class="r8-strict-offer-main"><b>${esc(groupOfferName(offer))}</b><span>${esc(offer.room_name || '')}${offer.meal_plan ? ` · ${esc(offer.meal_plan)}` : ''}${offer.cancel_policy ? ` · ${esc(offer.cancel_policy)}` : ''}</span></span>
              <span class="r8-strict-offer-price">${esc(M.formatMoney(offer.total_price ?? offer.price_per_night, offer.currency || group.currency))}${offer.total_price != null ? '<span class="r8-unit-note"> / 全程</span>' : '<span class="r8-unit-note"> / 晚</span>'}</span>
              ${isLowest ? '<span class="r8-badge r8-badge-strict">组内最低</span>' : ''}
            </div>`;
          }).join('')}</div>
        </div>`;
      }).join('')}
    </section>`;
  }

  function renderReference(result, scope, viewState, filters) {
    const groups = Array.isArray(result.reference_groups) ? result.reference_groups : [];
    if (!groups.length) return '';
    if (filtersActive(filters)) {
      return `<div class="r8-reference-paused">${icon('info', 'r8-icon r8-inline-icon')}<span>当前已筛选条件，原始参考比较组暂不在筛选中混合展示；清空条件后可查看。</span></div>`;
    }
    const summary = M.referenceSummary(result);
    const open = viewState.referenceOpen;
    const body = groups.map(group => {
      const offers = Array.isArray(group.offers) ? group.offers : [];
      return `<div class="r8-reference-group">
        <div class="r8-reference-head"><span class="r8-badge r8-badge-reference">参考比较 · 非严格最低价</span><span class="r8-reference-basis">${esc(group.basis || '')}</span></div>
        <div class="r8-reference-offers">${offers.map(offer => {
          const flags = (Array.isArray(offer.flags) ? offer.flags : []).filter(flag => flag !== 'is_sandbox').map(flag => M.flagLabel(flag)).filter(Boolean);
          return `<div class="r8-reference-offer">
            <div class="r8-reference-offer-main"><b>${esc(groupOfferName(offer))}</b><span>${esc(offer.room_name || '')}${offer.bed_type ? ` · ${esc(offer.bed_type)}` : ''}</span><span>${esc(offer.meal_plan || '')}${offer.cancel_policy ? ` · ${esc(offer.cancel_policy)}` : ''}</span></div>
            <strong class="r8-reference-price">${esc(M.formatMoney(offer.total_price ?? offer.price_per_night, offer.currency || group.currency))}${offer.total_price != null ? '<span class="r8-unit-note"> / 全程</span>' : '<span class="r8-unit-note"> / 晚</span>'}</strong>
            ${flags.length ? `<div class="r8-reference-flags">${flags.map(flag => `<span class="r8-flag is-muted">${esc(flag)}</span>`).join('')}</div>` : ''}
          </div>`;
        }).join('')}</div>
      </div>`;
    }).join('');
    return `<section class="r8-reference${open ? ' is-open' : ''}" aria-label="参考比较">
      <button type="button" class="r8-reference-toggle" data-r8-reference-toggle data-r8-focus="reference:${esc(scope)}" aria-expanded="${open ? 'true' : 'false'}">
        ${icon('chevron', `r8-icon r8-chevron${open ? ' is-open' : ''}`)}
        <span class="r8-reference-toggle-main"><span class="r8-badge r8-badge-reference">参考比较</span><span class="r8-reference-summary">${esc(summary || '仅作参考，不是严格最低价')}</span></span>
      </button>
      <div class="r8-reference-body" ${open ? '' : 'hidden'}>${body}<div class="r8-reference-disclaimer">参考组允许税费或库存未标明，仅供并列核对，不是全网最低价，也不会被标成严格最低。</div></div>
    </section>`;
  }

  function renderSelection(result, query, scope, viewState, selected, options) {
    const { customer } = options;
    if (customer) {
      return `<div class="r8-customer-note">${icon('shield', 'r8-icon r8-inline-icon')}<span>参考价，不锁价、不预订；预订请联系奢隐专员。</span></div>`;
    }
    const notice = viewState.staleNotice || viewState.quoteNotice || selected.invalidReason;
    const noticeHtml = notice ? `<div class="r8-selection-notice">${icon('alert', 'r8-icon r8-inline-icon')}<span>${esc(notice)}</span></div>` : '';
    const selectedId = selected.selectedId;
    const offer = selected.selectedItem;
    const quote = selected.quote;
    const pending = selected.pending;
    const canOrders = feature('orders.view');
    let detail = `<span class="r8-selection-empty-title">尚未选择方案</span><span class="r8-selection-empty-copy">选中心仪方案后，可在这里预览服务端生成的对客报价。</span>`;
    if (selectedId && offer) {
      if (pending) {
        const price = offer.view.total !== null ? M.formatMoney(offer.view.total, offer.view.currency) : '待核';
        detail = `<span class="r8-selection-empty-title">等待完整报价核对</span><span class="r8-selection-empty-copy"><b>${esc(offer.view.channelLabel)}</b> · ${esc(offer.view.roomName)} · ${esc(offer.view.breakfastLabel)} · ${esc(offer.view.cancellationLabel)} · ${esc(price)} <span>已选，服务端客户报价尚未到达</span></span>`;
      } else if (quote) {
        const total = M.formatMoney(quote.customer_total_price, quote.currency || offer.view.currency);
        detail = `<span class="r8-selection-empty-title">${icon('check', 'r8-icon r8-inline-icon')}已选方案</span><span class="r8-selection-empty-copy"><b>${esc(quote.channel_label || offer.view.channelLabel)}</b> · ${esc(quote.room_name || offer.view.roomName)} · ${esc(quote.meal_plan || offer.view.breakfastLabel)} · ${esc(quote.cancel_policy || offer.view.cancellationLabel)} · <strong class="r8-selection-quote">对客 ${esc(total)}</strong></span>`;
      } else {
        detail = `<span class="r8-selection-empty-title">已选方案</span><span class="r8-selection-empty-copy"><b>${esc(offer.view.channelLabel)}</b> · ${esc(offer.view.roomName)} <span>${esc(selected.invalidReason || '等待可用的服务端客户报价')}</span></span>`;
      }
    }
    let disabledReason = '';
    if (!selectedId) disabledReason = '请先选择方案';
    else if (pending) disabledReason = '等待完整报价';
    else if (!quote) disabledReason = selected.invalidReason || '缺少服务端客户报价';
    else if (viewState.staleNotice) disabledReason = '已选方案价格已更新，请重新选择';
    else if (!canOrders) disabledReason = '当前账号没有订单查看权限';
    const previewButton = `<button type="button" class="r8-button r8-button-primary" data-r8-open-quote data-r8-focus="preview:${esc(scope)}" ${disabledReason ? 'disabled' : ''} title="${esc(disabledReason)}">${icon('arrow', 'r8-icon r8-inline-icon')}<span>预览客户报价</span></button>`;
    const clearButton = selectedId ? `<button type="button" class="r8-text-button" data-r8-clear-selection data-r8-focus="clear-selection:${esc(scope)}">取消已选</button>` : '';
    return `<div class="r8-selection${selectedId ? ' has-selection' : ''}" data-r8-selection>
      <div class="r8-selection-copy"><span class="r8-selection-kicker">已选方案</span>${detail}</div>
      <div class="r8-selection-actions">${clearButton}${previewButton}</div>
      ${noticeHtml}
    </div>`;
  }

  function renderFoot(result, scope, viewState) {
    const notes = Array.isArray(result.notes) ? result.notes.filter(Boolean) : [];
    const notesKey = `notes:${scope}`;
    const notesOpen = viewState.detailsOpen.has(notesKey);
    const skipped = result?.customer_pricing === true
      ? []
      : (Array.isArray(result?.planning?.skipped) ? result.planning.skipped.filter(Boolean) : []);
    const planKey = `plan:${scope}`;
    const planOpen = viewState.detailsOpen.has(planKey);
    const planHtml = skipped.length
      ? `<details class="r8-plan-notes" data-r8-details="${esc(planKey)}" ${planOpen ? 'open' : ''}><summary data-r8-focus="plan:${esc(scope)}">${icon('info', 'r8-icon r8-inline-icon')}<span>查询范围与跳过说明 · ${skipped.length} 家</span>${icon('chevron', 'r8-icon r8-chevron')}</summary><ul>${skipped.map(item => `<li><span><b>${esc(M.channelLabelText(item.channel_label || item.channel_id || '渠道', result?.customer_pricing === true))}</b><em>${esc(M.roleLabel(item.role))}</em></span><span>${esc(item.reason || '本次未查询该渠道。')}</span></li>`).join('')}</ul></details>`
      : '';
    return `<footer class="r8-board-foot">
      <div class="r8-foot-line">${icon('shield', 'r8-icon r8-inline-icon')}<span>只读参考：不锁价、不预订、不支付，也不写入订单、GMV、成本或收款。</span></div>
      ${result?.trace_id ? `<div class="r8-foot-line"><span>查询编号</span><code data-r8-trace-code>${esc(result.trace_id)}</code><button type="button" class="r8-text-button" data-r8-copy-trace="${esc(result.trace_id)}" data-r8-focus="copy-trace:${esc(scope)}">复制</button></div>` : ''}
      ${planHtml}
      ${notes.length ? `<details class="r8-board-notes" data-r8-details="${esc(notesKey)}" ${notesOpen ? 'open' : ''}><summary data-r8-focus="notes:${esc(scope)}">${icon('info', 'r8-icon r8-inline-icon')}<span>价格与规则说明</span>${icon('chevron', 'r8-icon r8-chevron')}</summary><ul>${notes.map(note => `<li>${esc(note)}</li>`).join('')}</ul></details>` : ''}
    </footer>`;
  }

  function buildRateChannelGroups(result, filters = {}) {
    const rows = Array.isArray(result?.rows) ? result.rows : [];
    const all = M.rowOffers(result).filter(item => M.offerMatchesFilters(item.view, filters));
    const output = [];
    rows.forEach((row, rowIndex) => {
      const items = all.filter(item => item.rowIndex === rowIndex);
      if (!items.length) return;
      const rooms = [];
      const roomMap = new Map();
      for (const item of items) {
        const view = item.view;
        const key = `${String(view.roomName || '').trim().toLowerCase()}|${view.bedClass || 'unknown'}|${String(view.bedType || '').trim().toLowerCase()}`;
        if (!roomMap.has(key)) {
          const room = {
            key, roomName: view.roomName, bedClass: view.bedClass, bedType: view.bedType,
            bedLabel: view.bedLabel, items: [],
          };
          roomMap.set(key, room);
          rooms.push(room);
        }
        roomMap.get(key).items.push(item);
      }
      const first = items[0].view;
      const rowId = first.rowId || `row-${rowIndex}`;
      output.push({
        key: `rate:${rowId}`, rowId, rowIndex,
        channelLabel: first.channelLabel || M.channelLabelText(row?.channel_label || row?.channel_id || '渠道', result?.customer_pricing === true),
        channelId: first.channelId,
        isPoints: items.every(item => item.view.isPoints),
        rooms, allItems: items,
      });
    });
    return output;
  }

  function rateCreditText(perks) {
    const list = Array.isArray(perks) ? perks : [];
    const credit = list.find(perk => /额度|消费|credit/i.test(perk));
    if (!credit) return '';
    const symbols = { USD: '$', CNY: '¥', RMB: '¥', HKD: 'HK$', SGD: 'S$', JPY: '¥', EUR: '€', GBP: '£', AUD: 'A$', CAD: 'C$' };
    const symbol = credit.match(/(?:US\$|HK\$|S\$|A\$|C\$|[$¥£€])\s*\d[\d,]*(?:\.\d+)?/);
    if (symbol) return symbol[0].replace(/\s+/g, '');
    const code = credit.match(/\b(USD|CNY|RMB|HKD|SGD|JPY|EUR|GBP|AUD|CAD)\s*(\d[\d,]*(?:\.\d+)?)/i);
    return code ? `${symbols[code[1].toUpperCase()] || code[1].toUpperCase()}${code[2]}` : '';
  }

  function rateBenefitText(view) {
    const list = Array.isArray(view.perks) ? view.perks : [];
    const breakfast = view.breakfastLabel || '';
    const meal = /^含早/.test(breakfast)
      ? '含早'
      : /^(?:双早|单早|含早餐|\d+\s*份早餐)$/.test(breakfast) ? breakfast : '';
    const breakfastPerk = !meal
      && !/^(?:无早|不含早)/.test(breakfast)
      && /含早|早餐|双早|双人早餐|二人早餐|breakfast/i.test(list.join(' '))
      ? '含早'
      : '';
    const credit = rateCreditText(list);
    const promotion = list.find(perk => /^(?:住三付二|住四付三|住五付四)$/.test(perk)) || '';
    return [meal || breakfastPerk, credit, promotion].filter(Boolean).join(' + ');
  }

  function ratePlanLabel(view) {
    const name = view.ratePlanName || '';
    if (!name) return '';
    let kind = '';
    if (view.priceKind === 'perks' && view.priceBasisLabel !== '权益价') kind = '权益价';
    else if (view.priceKind === 'cash' && view.priceBasisLabel === '公开价') kind = '公开价';
    return kind && !name.includes(kind) ? `${name} · ${kind}` : name;
  }

  function rateCancelText(view) {
    if (view.cancellationClass === 'non_refundable') return view.cancellationLabel || view.cancelPolicy || '不可退';
    if (view.cancellationClass === 'unknown' && !view.cancelPolicy) return '—';
    return view.cancelPolicy || view.cancellationLabel || '退改未返回';
  }

  function rateCancelTone(view) {
    if (view.cancellationClass === 'free_cancel') return 'is-free';
    if (view.cancellationClass === 'non_refundable') return 'is-no';
    return 'is-neutral';
  }

  function rateMoneyText(value, currency, fallback = '待核') {
    return value === null || value === undefined ? fallback : M.formatMoney(value, currency);
  }

  function rateKv(label, valueHtml) {
    return `<div class="r8-rate-kv"><span>${esc(label)}</span><b>${valueHtml}</b></div>`;
  }

  function ratePointsMetrics(view) {
    const info = view.internal || {};
    const serverNumber = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
    const actualValue = serverNumber(info.pointsValuePer10k);
    const benchmark = serverNumber(info.pointsBenchmarkPer10k);
    const copay = serverNumber(info.pointsCopay);
    const fees = serverNumber(info.pointsFees);
    const cash = serverNumber(info.pointsCashTotal);
    return {
      pointsTotal: view.points,
      pointsPerNight: view.pointsPerNight,
      benchmark,
      benchmarkCurrency: info.pointsBenchmarkCurrency || info.pointsValueCurrency || view.currency || 'CNY',
      actualValue,
      actualValueCurrency: info.pointsValueCurrency || view.currency || 'CNY',
      copay, fees, cash,
      advantage: typeof info.pointsAdvantage === 'boolean' ? info.pointsAdvantage : null,
      basis: info.pointsValueBasis || '',
    };
  }

  function renderRatePointsDetail(view, query, currency, customer = false) {
    const p = ratePointsMetrics(view);
    const info = view.internal || {};
    const program = info.pointsProgram ? M.programLabel(info.pointsProgram) : '积分计划未返回';
    if (customer) {
      const safeProgram = view.pointsProgram ? M.programLabel(view.pointsProgram) : '积分计划未返回';
      const copay = view.pointsCopay !== null && view.pointsCopay !== undefined
        ? rateKv('现金补款', esc(M.formatMoney(view.pointsCopay, view.currency)))
        : '';
      const fees = view.pointsFees !== null && view.pointsFees !== undefined
        ? rateKv('额外费用', esc(M.formatMoney(view.pointsFees, view.currency)))
        : '';
      return {
        price: `<div class="r8-rate-detail-block">
          <div class="r8-rate-detail-label">积分兑换</div>
          ${rateKv('每晚积分', esc(view.pointsPerNight !== null ? `${M.formatNumber(view.pointsPerNight)} 分/晚` : '待核'))}
          ${rateKv('全程积分', esc(view.points !== null ? `${M.formatNumber(view.points)} 分` : '待核'))}
          ${rateKv('积分计划', esc(safeProgram))}
          ${copay}${fees}
        </div>`,
        compare: '',
      };
    }
    const price = `<div class="r8-rate-detail-block">
      <div class="r8-rate-detail-label">积分参考</div>
      ${rateKv('每晚积分', esc(view.pointsPerNight !== null ? `${M.formatNumber(view.pointsPerNight)} 分/晚` : '待核'))}
      ${rateKv('全程积分', esc(p.pointsTotal !== null ? `${M.formatNumber(p.pointsTotal)} 分` : '待核'))}
      ${rateKv('积分计划', esc(program))}
      ${rateKv('本次兑换价值', p.actualValue !== null ? `${esc(M.formatMoney(p.actualValue, p.actualValueCurrency))} / 万分` : '未返回（缺同条件现金或费用字段）')}
      ${rateKv('参考基准', p.benchmark !== null ? `${esc(M.formatMoney(p.benchmark, p.benchmarkCurrency))} / 万分` : '未返回')}
      ${p.advantage === true
        ? '<div class="r8-rate-detail-text r8-rate-conclusion">本次兑换价值高于服务端参考基准。</div>'
        : p.advantage === false
          ? '<div class="r8-rate-detail-text r8-rate-conclusion">本次兑换价值低于服务端参考基准。</div>'
          : '<div class="r8-rate-detail-text r8-rate-conclusion">缺同条件现金或基准，服务端未给出本次兑换价值判断。</div>'}
    </div>`;
    let compareBody = '';
    compareBody += rateKv('同条件现金', p.cash !== null ? `${esc(M.formatMoney(p.cash, currency))} / 全程` : '未返回');
    compareBody += rateKv('现金补款', p.copay !== null ? esc(M.formatMoney(p.copay, currency)) : '未返回');
    compareBody += rateKv('额外费用', p.fees !== null ? esc(M.formatMoney(p.fees, currency)) : '未返回');
    compareBody += p.actualValue !== null
      ? `<div class="r8-rate-detail-text">服务端按同条件现金扣除补款和额外费用后折算：每万分 ${esc(M.formatMoney(p.actualValue, p.actualValueCurrency))}。</div>`
      : '<div class="r8-rate-detail-text">同条件现金、补款或额外费用缺失，服务端未折算实际兑换价值。</div>';
    const compare = `<div class="r8-rate-detail-block r8-rate-cash-compare">
      <div class="r8-rate-detail-label">同条件现金对比</div>
      ${compareBody}
    </div>`;
    return { price, compare };
  }

  function renderRateDetail(group, item, options) {
    const view = item.view;
    const { customer, strictIds, query } = options;
    const info = view.internal || view.customerCommission || {};
    const isPoints = view.isPoints;
    const badges = [];
    const addBadge = (label, tone = 'outline') => {
      const value = String(label || '').trim();
      if (!value || badges.some(badge => badge.label === value)) return;
      badges.push({ label: value, tone });
    };
    if (isPoints) addBadge('积分', 'soft');
    else if (view.priceKind === 'perks') addBadge('权益价', 'soft');
    else if (view.isReferenceText) addBadge('摘要参考', 'outline');
    else if (view.priceBasisLabel) addBadge(view.priceBasisLabel, 'outline');
    if (view.priceKind === 'perks' && view.priceBasisLabel && view.priceBasisLabel !== '权益价') addBadge(view.priceBasisLabel, 'outline');
    if (view.breakfastLabel && view.breakfastLabel !== '餐食未返回') addBadge(view.breakfastLabel, /^含早/.test(view.breakfastLabel) ? 'soft' : 'outline');
    if (strictIds.has(view.id)) addBadge('组内最低', 'strict');
    if (view.isSandbox) addBadge('沙盒价 · 不可报价', 'warn');
    addBadge(view.taxLabel, view.taxIncluded === true ? 'soft' : view.taxIncluded === false ? 'warn' : 'outline');
    addBadge(view.inventoryLabel, 'outline');
    if (view.totalIsEstimate) addBadge('约价', 'outline');
    const badgeHtml = badges.map(badge => `<span class="r8-badge r8-badge-${badge.tone}">${esc(badge.label)}</span>`).join('');
    const perksBlock = view.perks.length
      ? `<div class="r8-rate-detail-block"><div class="r8-rate-detail-label">权益</div><div class="r8-perks">${renderPerks(view.perks)}</div></div>`
      : '';
    let priceBlock = '';
    let compareBlock = '';
    const showCny = Boolean(view.currency && view.currency !== 'CNY');
    const commission = (!customer || view.customerCommission) ? commissionSummary(view) : null;
    if (isPoints) {
      const points = renderRatePointsDetail(view, query, view.currency, customer);
      priceBlock = points.price;
      compareBlock = points.compare;
    } else if (view.isReferenceText) {
      priceBlock = `<div class="r8-rate-detail-block"><div class="r8-rate-detail-label">价格与费用</div><div class="r8-rate-detail-text">价格与条款见摘要，未返回结构化金额。</div></div>`;
    } else {
      const total = view.total !== null ? `${view.totalIsEstimate ? '<span class="r8-rate-approx">约</span>' : ''}${esc(M.formatMoney(view.total, view.currency))}` : '待核';
      const night = view.perRoomNight !== null ? esc(M.formatMoney(view.perRoomNight, view.currency)) : '待核';
      const totalCny = showCny ? cnyAmountHtml(view.totalCny) : '';
      const nightCny = showCny ? cnyAmountHtml(view.perRoomNightCny) : '';
      const pretaxCny = showCny && info.commissionPretaxTotalCny !== null && info.commissionPretaxTotalCny !== undefined
        ? `<span class="r8-cny-line">${cnyAmountHtml(info.commissionPretaxTotalCny)}</span>` : '';
      priceBlock = `<div class="r8-rate-detail-block">
        <div class="r8-rate-detail-label">价格与费用</div>
        ${rateKv('全程总价', `${total}${totalCny ? `<span class="r8-cny-line">${totalCny}</span>` : ''}`)}
        ${rateKv('每间每晚', `${night}${nightCny ? `<span class="r8-cny-line">${nightCny}</span>` : ''}`)}
        ${!customer && info.commissionPretaxTotal !== null && info.commissionPretaxTotal !== undefined ? rateKv('税前基础房费', `${esc(M.formatMoney(info.commissionPretaxTotal, view.currency))}${pretaxCny}`) : ''}
        ${rateKv('税费', esc(view.taxLabel))}
        ${showCny && view.exchangeRateToCny !== null ? rateKv('系统汇率', `1 ${esc(view.currency)} = ${esc(exchangeRateText(view.exchangeRateToCny))} CNY`) : ''}
      </div>`;
    }
    let commissionBlock = '';
    if (commission) {
      const commissionValue = info.commissionKnown === true && info.commissionAmount !== null
        ? info.commissionAmount
        : info.commissionEstimate;
      const commissionCnyValue = info.commissionKnown === true && info.commissionAmount !== null
        ? info.commissionAmountCny
        : info.commissionEstimateCny;
      const commissionMain = commissionValue !== null && commissionValue !== undefined
        ? esc(M.formatMoney(commissionValue, commission.currency))
        : '待核';
      const commissionCny = commission.currency !== 'CNY' ? cnyAmountHtml(commissionCnyValue) : '';
      commissionBlock = `<div class="r8-rate-commission">
        ${rateKv('预计佣金', `${commissionMain}${commissionCny ? `<span class="r8-cny-line">${commissionCny}</span>` : ''}`)}
        <div class="r8-rate-detail-text">${esc(commission.detail)}</div>
        ${!/不是平台承诺或已到账/.test(commission.detail) ? '<div class="r8-rate-detail-text">仅为预估，不是平台承诺或已到账。</div>' : ''}
      </div>`;
      const closeAt = priceBlock.lastIndexOf('</div>');
      priceBlock = closeAt >= 0
        ? `${priceBlock.slice(0, closeAt)}${commissionBlock}</div>`
        : `${priceBlock}${commissionBlock}`;
    }
    const cancelPolicy = view.cancelPolicy && view.cancelPolicy !== view.cancellationLabel
      ? `<div class="r8-rate-detail-text">${esc(view.cancelPolicy)}</div>` : '';
    const cancelBlock = `<div class="r8-rate-detail-block">
      <div class="r8-rate-detail-label">取消与确认</div>
      ${rateKv('取消规则', esc(view.cancellationLabel))}
      ${cancelPolicy}
      ${rateKv('库存', esc(view.inventoryLabel))}
      ${rateKv('确认状态', esc(view.onRequestLabel))}
    </div>`;
    let internalBlock = '';
    let internalFoot = '';
    if (!customer) {
      let internalBody = '';
      if (view.priceBasisLabel && isPoints) internalBody += rateKv('价格口径', esc(view.priceBasisLabel));
      if (isPoints) internalBody += '<div class="r8-rate-detail-text">积分房仅内部参考；不进入客户报价，也不参与现金最低价。</div>';
      if (view.rowStale) internalBody += `<div class="r8-rate-detail-text">本次刷新未成功，保留上次成功结果；取价时间 ${esc(M.formatDateTime(view.rowRetrievedAt) || '待核')}。${esc(view.rowStaleNotice || '')}</div>`;
      if (internalBody) {
        internalBlock = `<div class="r8-rate-detail-block r8-rate-internal">
          <div class="r8-rate-detail-label">内部口径</div>
          ${internalBody}
        </div>`;
      }
      const refresh = view.channelId
        ? `<button type="button" class="r8-text-button r8-rate-refresh" data-r8-retry-channel="${esc(view.channelId)}" data-r8-retry-label="${esc(view.channelLabel)}" data-r8-focus="retry-channel:${esc(view.channelId)}">${icon('clock', 'r8-icon r8-inline-icon')}刷新此渠道</button>`
        : '';
      internalFoot = `<div class="r8-rate-detail-internal-foot">${refresh}<div class="r8-rate-private-line">内部信息，不进入客户报价。</div></div>`;
    }
    const footnotes = [];
    if (view.priceNote) footnotes.push(view.priceNote);
    if (view.referenceText && !footnotes.includes(view.referenceText)) footnotes.push(view.referenceText);
    const footnoteHtml = footnotes.length
      ? footnotes.map(note => `<div class="r8-rate-footnote">${icon('info', 'r8-icon r8-inline-icon')}<span>${esc(note)}</span></div>`).join('')
      : '';
    return `<div class="r8-rate-panel${customer ? ' is-customer' : ''}" data-r8-rate-panel="${esc(view.id)}">
      <div class="r8-rate-panel-head">
        <div>
          <span class="r8-rate-panel-kicker">方案详情 · ${esc(view.channelLabel)}</span>
          <strong class="r8-rate-panel-title">${esc([ratePlanLabel(view), view.roomName].filter(Boolean).join(' · '))}</strong>
          <span class="r8-rate-panel-sub">${esc(view.bedLabel)}${view.bedType && view.bedType !== view.bedLabel ? ` · ${esc(view.bedType)}` : ''}</span>
        </div>
        <button type="button" class="r8-rate-panel-close" data-r8-rate-details="${esc(view.id)}">收起</button>
      </div>
      <div class="r8-rate-panel-badges">${badgeHtml}</div>
      <div class="r8-rate-detail-grid">${perksBlock}${priceBlock}${compareBlock}${cancelBlock}${internalBlock}</div>
      ${internalFoot}
      ${footnoteHtml}
    </div>`;
  }

  function renderRateRow(group, item, options) {
    const view = item.view;
    const { scope, result, customer, viewState, strictIds, selectedId, query } = options;
    const isSelected = selectedId === view.id;
    const detailsKey = `offer:${view.id}`;
    const open = viewState.detailsOpen.has(detailsKey);
    const points = view.isPoints;
    const canSelect = !customer && !view.isReferenceText && !points;
    const plan = ratePlanLabel(view);
    const benefit = rateBenefitText(view);
    const bedDetail = view.bedType
      ? view.bedType.replace(/\s*[（(][^）)]*[）)]\s*$/, '').trim()
      : '';
    const bedTag = view.bedClass && view.bedClass !== 'unknown'
      ? `<span class="r8-rate-bed" title="${esc([view.bedLabel, view.bedType].filter(Boolean).join(' · '))}">${esc(bedDetail || view.bedLabel)}</span>`
      : '';
    const nightPrimary = viewState.unit === 'night';
    const currencyNote = view.currency ? '' : '<span class="r8-rate-currency">币种待确认</span>';
    let nightText = '待核';
    let totalText = '待核';
    if (points) {
      nightText = view.pointsPerNight !== null ? `${M.formatNumber(view.pointsPerNight)} 分/晚` : '待核';
      totalText = view.points !== null ? `${M.formatNumber(view.points)} 分` : '—';
    } else if (view.isReferenceText) {
      nightText = '见摘要';
      totalText = '—';
    } else {
      nightText = view.perRoomNight !== null ? `${esc(M.formatMoney(view.perRoomNight, view.currency))}` : '待核';
      totalText = view.total !== null
        ? `${view.totalIsEstimate ? '<span class="r8-rate-approx">约</span>' : ''}${esc(M.formatMoney(view.total, view.currency))}`
        : '待核';
    }
    const showCny = Boolean(view.currency && view.currency !== 'CNY');
    const nightCny = showCny ? cnyAmountHtml(view.perRoomNightCny) : '';
    const totalCny = showCny ? cnyAmountHtml(view.totalCny) : '';
    const selection = isSelected ? `${icon('check', 'r8-icon r8-button-icon')}<span>已选</span>` : '<span>选择</span>';
    const actions = customer ? '' : `<td class="r8-rate-actions">
      <button type="button" class="r8-rate-detail-button" data-r8-rate-details="${esc(view.id)}" data-r8-focus="rate-details:${esc(view.id)}" aria-expanded="${open ? 'true' : 'false'}">${open ? '收起' : '详情'}</button>
      ${canSelect ? `<button type="button" class="r8-select-button r8-rate-select${isSelected ? ' is-selected' : ''}" data-r8-select-offer="${esc(view.id)}" data-r8-focus="select:${esc(view.id)}" aria-pressed="${isSelected ? 'true' : 'false'}">${selection}</button>` : ''}
    </td>`;
    const detailRow = open
      ? `<tr class="r8-rate-detail-row" data-r8-rate-detail-row="${esc(view.id)}"><td class="r8-rate-detail-cell" colspan="${customer ? 6 : 7}">${renderRateDetail(group, item, { customer, strictIds, query })}</td></tr>`
      : '';
    return `<tr class="r8-rate-row${isSelected ? ' is-selected' : ''}${open ? ' is-open' : ''}${points ? ' is-points' : ''}${strictIds.has(view.id) ? ' is-strict-lowest' : ''}" data-r8-rate-row data-r8-offer-id="${esc(view.id)}" data-r8-row-id="${esc(view.rowId)}">
        <td class="r8-rate-channel">${esc(view.channelLabel)}${view.rowStale ? `<span class="r8-rate-stale" title="${esc(view.rowStaleNotice || '本次刷新失败，保留上次成功结果')}">旧价 · ${esc(M.formatDateTime(view.rowRetrievedAt) || '时间待核')}</span>` : ''}</td>
        <td class="r8-rate-room">
          <span class="r8-rate-room-name">${esc(view.roomName)}${bedTag}</span>
          ${plan ? `<span class="r8-rate-plan">${esc(plan)}</span>` : ''}
          ${benefit ? `<span class="r8-rate-benefit">${esc(benefit)}</span>` : ''}
          ${view.isSandbox ? '<span class="r8-flag is-sandbox r8-rate-row-flag">沙盒价 · 不可报价</span>' : ''}
          ${strictIds.has(view.id) ? '<span class="r8-badge r8-badge-strict r8-rate-strict">组内最低</span>' : ''}
        </td>
        <td class="r8-rate-meal">${esc(view.breakfastLabel)}</td>
        <td class="r8-rate-num r8-rate-avg${nightPrimary ? ' is-primary' : ''}">${nightText}${currencyNote}${nightCny ? `<span class="r8-rate-cny">${nightCny}</span>` : ''}</td>
        <td class="r8-rate-num r8-rate-total${nightPrimary ? '' : ' is-primary'}">${totalText}${currencyNote}${totalCny ? `<span class="r8-rate-cny">${totalCny}</span>` : ''}</td>
        <td class="r8-rate-cancel ${rateCancelTone(view)}">${esc(rateCancelText(view))}</td>
        ${actions}
      </tr>${detailRow}`;
  }

  function renderRateBlock(group, options) {
    const { scope, result, customer, viewState, strictIds, selectedId, query } = options;
    const expanded = viewState.extrasOpen.has(group.key);
    const orderedItems = group.rooms.flatMap(room => room.items);
    const pageLimit = expanded
      ? Math.max(RATE_TABLE_PAGE_SIZE, Number(viewState.ratePages.get(group.key) || RATE_TABLE_PAGE_SIZE))
      : RATE_TABLE_DEFAULT_OFFERS;
    const visibleCount = Math.min(orderedItems.length, pageLimit);
    const visibleItems = orderedItems.slice(0, visibleCount);
    const remainingOffers = Math.max(0, orderedItems.length - visibleCount);
    const hasMore = orderedItems.length > RATE_TABLE_DEFAULT_OFFERS;
    const bodyId = `r8-rate-rows-${group.rowIndex}`;
    const colgroup = customer
      ? '<col class="r8-col-channel" /><col class="r8-col-room" /><col class="r8-col-meal" /><col class="r8-col-avg" /><col class="r8-col-total" /><col class="r8-col-cancel" />'
      : '<col class="r8-col-channel" /><col class="r8-col-room" /><col class="r8-col-meal" /><col class="r8-col-avg" /><col class="r8-col-total" /><col class="r8-col-cancel" /><col class="r8-col-actions" />';
    const head = customer
      ? '<tr><th scope="col">渠道</th><th scope="col">房型</th><th scope="col">餐食</th><th scope="col" class="r8-rate-head-num">均价</th><th scope="col" class="r8-rate-head-num">总价</th><th scope="col">取消规则</th></tr>'
      : '<tr><th scope="col">渠道</th><th scope="col">房型 / 方案</th><th scope="col">餐食</th><th scope="col" class="r8-rate-head-num">均价</th><th scope="col" class="r8-rate-head-num">总价</th><th scope="col">取消规则</th><th scope="col" class="r8-rate-head-actions">操作</th></tr>';
    const rowsHtml = visibleItems.map(item => renderRateRow(group, item, { scope, result, customer, viewState, strictIds, selectedId, query })).join('');
    const moreHtml = hasMore
      ? `<tr class="r8-rate-more-row"><td colspan="${customer ? 6 : 7}">
          <button type="button" class="r8-rate-more" ${expanded && remainingOffers > 0 ? `data-r8-rate-more="${esc(group.key)}"` : `data-r8-extras="${esc(group.key)}"`} data-r8-focus="${expanded && remainingOffers > 0 ? 'rate-more' : 'extras'}:${esc(group.key)}" aria-expanded="${expanded ? 'true' : 'false'}" aria-controls="${bodyId}">
            ${icon('chevron', `r8-icon r8-chevron${expanded ? ' is-open' : ''}`)}
            <span class="r8-rate-more-label">${expanded
              ? (remainingOffers > 0 ? `加载更多方案（剩余 ${remainingOffers} 个）` : '收起其余方案')
              : `展开其余 ${Math.max(0, orderedItems.length - RATE_TABLE_DEFAULT_OFFERS)} 个方案`}</span>
            <span class="r8-rate-more-hint">当前共 ${group.allItems.length} 个方案 · ${group.rooms.length} 个房型 · 已展示 ${visibleCount} 个${orderedItems.length > RATE_TABLE_PAGE_SIZE ? ` · 每次加载 ${RATE_TABLE_PAGE_SIZE} 个` : ''}</span>
          </button>
        </td></tr>`
      : '';
    return `<section class="r8-rate-block" aria-label="${esc(group.channelLabel)} 报价">
        <div class="r8-rate-block-head">
          <span class="r8-rate-block-name">${esc(group.channelLabel)}</span>
          ${group.isPoints ? '<span class="r8-badge r8-badge-soft">积分</span>' : ''}
          <span class="r8-rate-block-count">${group.rooms.length} 个房型 · ${group.allItems.length} 个方案</span>
          ${!customer && group.channelId ? `<button type="button" class="r8-text-button r8-rate-refresh" data-r8-retry-channel="${esc(group.channelId)}" data-r8-retry-label="${esc(group.channelLabel)}" data-r8-focus="retry-channel:${esc(group.channelId)}">刷新此渠道</button>` : ''}
        </div>
        <table class="r8-rate-table">
          <caption>${esc(group.channelLabel)} 房型与价格参考</caption>
          <colgroup>${colgroup}</colgroup>
          <thead>${head}</thead>
          <tbody id="${bodyId}">
            ${rowsHtml}
            ${moreHtml}
          </tbody>
        </table>
      </section>`;
  }

  function renderRateGroups(groups, options) {
    return `<div class="r8-rate-groups">${groups.map(group => renderRateBlock(group, options)).join('')}</div>`;
  }

  function renderDynamic(result, query, scope, viewState, options) {
    const { customer, internal, strictIds, selected, liveView } = options;
    const querying = liveView?.phase === 'querying';
    if (liveView && !liveView.query) return '';
    const filtered = filtersActive(viewState.filters);
    const allRateGroups = buildRateChannelGroups(result, {});
    const rateGroups = buildRateChannelGroups(result, viewState.filters);
    const totalOffers = allRateGroups.reduce((sum, group) => sum + group.allItems.length, 0);
    const totalRooms = allRateGroups.reduce((sum, group) => sum + group.rooms.length, 0);
    const filteredOffers = rateGroups.reduce((sum, group) => sum + group.allItems.length, 0);
    const filteredRooms = rateGroups.reduce((sum, group) => sum + group.rooms.length, 0);
    const hasOffers = allRateGroups.length > 0;
    const displayedIds = new Set(rateGroups.flatMap(group => group.allItems.map(item => item.view.id)));
    const selectedHidden = Boolean(selected.selectedId && selected.selectedItem && hasOffers && !displayedIds.has(selected.selectedId));
    const countText = filtered
      ? `筛选结果：${rateGroups.length} 个渠道 · ${filteredOffers} 个方案 · ${filteredRooms} 个房型（筛选前 ${allRateGroups.length} 个渠道 · ${totalOffers} 个方案 · ${totalRooms} 个房型）`
      : `${allRateGroups.length} 个渠道 · ${totalOffers} 个方案 · ${totalRooms} 个房型`;
    const rowSummaries = (Array.isArray(result.rows) ? result.rows : [])
      .map(row => row?.match_summary)
      .filter(summary => summary && typeof summary === 'object');
    const upstreamTruncated = rowSummaries.some(summary => summary.upstream_truncated === true);
    const localTruncated = rowSummaries.some(summary => summary.truncated === true);
    const truncated = result.truncated === true || result.is_truncated === true
      || result.result_truncated === true || localTruncated || upstreamTruncated;
    const summaryKeywordMiss = rowSummaries.some(summary => summary.fallback_used === true || summary.keyword_matched === false);
    const failures = renderFailures(result, { internal, scope });
    let html = '';
    if (hasOffers) {
      html += renderControls(result, query, scope, viewState, {});
      html += `<div class="r8-result-meta r8-rate-meta">
        <div class="r8-rate-section-title"><h4>价格参考</h4><span class="r8-rate-view-badge">${customer ? '对客参考' : '内部参考'}</span></div>
        <div class="r8-result-count" role="status">${esc(countText)}</div>
        ${filtered ? `<div class="r8-filter-note">筛选只影响当前展示：早餐、床型或退改信息未返回的方案不会出现在对应筛选条件下；顶部“筛选前”数字是完整结果。</div>` : ''}
        ${truncated ? `<div class="r8-truncated-note">${upstreamTruncated ? '供应商提示其返回方案已截断，以下不是该渠道的全部方案。' : '返回结果可能已截断，当前展示为接口返回的部分方案。'}</div>` : ''}
      </div>`;
      if (selectedHidden) html += `<div class="r8-selection-hidden">${icon('info', 'r8-icon r8-inline-icon')}<span>已选方案被当前筛选隐藏，选择仍然保留。</span><button type="button" class="r8-text-button" data-r8-clear-filters data-r8-focus="clear-hidden:${esc(scope)}">清空条件</button></div>`;
      if (query.room_keyword && totalOffers) {
        const keyword = query.room_keyword.toLowerCase();
        const matched = M.rowOffers(result).some(item => [item.view.roomName, item.view.bedType, item.view.bedLabel, item.view.bedClass].join(' ').toLowerCase().includes(keyword));
        if (!matched || summaryKeywordMiss) html += `<div class="r8-keyword-miss" role="status">${icon('info', 'r8-icon r8-inline-icon')}<span>未找到与“${esc(query.room_keyword)}”匹配的房型，以下是其他房型，不能视为指定房型报价。</span></div>`;
      }
      if (rateGroups.length) {
        html += renderRateGroups(rateGroups, { scope, result, customer, viewState, strictIds, selectedId: selected.selectedId, query });
      } else {
        html += renderFilterEmptyState(scope, viewState.filters);
      }
      html += failures;
    } else if (querying) {
      html += renderSkeleton();
      html += failures;
    } else {
      html += failures;
      html += renderNoOffersState(result, customer, scope);
    }
    html += renderStrictGroups(result, viewState);
    html += renderReference(result, scope, viewState, viewState.filters);
    if (!M.pointsOffers(result).length) html += renderPointsPanel(result);
    html += renderSelection(result, query, scope, viewState, selected, { customer });
    html += renderFoot(result, scope, viewState);
    return html;
  }

  function renderBoard(inputResult, context = {}, options = {}) {
    const customer = inputResult?.customer_pricing === true;
    const result = M.sanitizeResultForAudience(inputResult);
    const scope = options.scope || M.resultScope(result, context, options.scopeIndex || 0);
    const viewState = boardState(scope);
    const query = M.normalizeQuery(result);
    const liveView = options.liveView || null;
    const internal = !customer;
    const strictIds = M.strictLowestIds(result);
    const selected = selectionStatus(scope, result, viewState);
    ui.registry.set(scope, { scope, result, context, liveView, live: Boolean(liveView) });
    const progress = liveView ? renderProgress(liveView) : '';
    const hero = !liveView || liveView.query ? renderHero(result, query, scope, viewState, { customer, liveView }) : '';
    const dynamic = renderDynamic(result, query, scope, viewState, {
      customer, internal, strictIds, selected, liveView,
    });
    return `<section class="r8-quote-board ${customer ? 'is-customer' : 'is-internal'}" data-r8-board="${esc(scope)}" data-r8-mode="${customer ? 'customer' : 'internal'}" aria-label="酒店查价：${esc(M.hotelName(result))}">
      <div class="r8-progress-host" data-r8-progress>${progress}</div>
      ${hero}
      <div class="r8-dynamic-host" data-r8-dynamic>${dynamic}</div>
    </section>`;
  }

  function renderCandidateGrid(candidates, selectedScope) {
    if (candidates.length <= 1) return '';
    const duplicateCount = new Map();
    for (const candidate of candidates) {
      const key = `${candidate.name.toLowerCase()}|${candidate.query.city.toLowerCase()}`;
      duplicateCount.set(key, (duplicateCount.get(key) || 0) + 1);
    }
    return `<section class="r8-candidates" aria-label="酒店候选">
      <div class="r8-candidates-head"><h4>先选酒店</h4><span>${candidates.length} 家候选 · 按酒店稳定标识分别展示，不跨酒店拼房型或排名</span></div>
      <div class="r8-candidate-grid">${candidates.map(candidate => {
        const key = `${candidate.name.toLowerCase()}|${candidate.query.city.toLowerCase()}`;
        const duplicate = (duplicateCount.get(key) || 0) > 1;
        const selected = candidate.scope === selectedScope;
        const image = M.hotelImageUrl(candidate.result);
        const monogram = Array.from(candidate.name.trim())[0] || '奢';
        const offerCount = M.rowOffers(candidate.result).filter(item => !item.view.isPoints).length;
        return `<button type="button" class="r8-candidate${selected ? ' is-selected' : ''}" data-r8-select-hotel="${esc(candidate.scope)}" data-r8-focus="candidate:${esc(candidate.scope)}" aria-pressed="${selected ? 'true' : 'false'}">
          <span class="r8-candidate-media">${image ? `<img src="${esc(image)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" data-r8-image>` : `<span class="r8-candidate-monogram" aria-hidden="true">${esc(monogram)}</span>`}</span>
          <span class="r8-candidate-copy"><span class="r8-candidate-kicker">${duplicate ? `同名候选 ${candidate.index + 1}` : '酒店'}</span><strong>${esc(candidate.name)}</strong><span class="r8-candidate-meta">${esc([candidate.query.city, candidate.query.check_in, candidate.query.check_out].filter(Boolean).join(' · ') || '条件待确认')}</span><em>${selected ? '已展开报价' : offerCount ? `${offerCount} 个方案` : '查看报价'}</em></span>
          ${selected ? icon('check', 'r8-icon r8-candidate-check') : ''}
        </button>`;
      }).join('')}</div>
    </section>`;
  }

  function hotelResultsHtml(list, context, messageKey) {
    const key = messageKey || context?.messageId || M.hashString(list.map(result => `${M.hotelIdentity(result)}|${JSON.stringify(result.query || {})}`).join(';;'));
    ui.messageRegistry.set(key, { results: list, context });
    const viewState = messageState(key);
    const candidates = list.map((result, index) => ({
      result, index, scope: M.resultScope(result, context, index),
      name: M.hotelName(result), query: M.normalizeQuery(result),
    }));
    if (list.length === 1) {
      viewState.selectedHotelScope = candidates[0].scope;
      return `<div class="r8-hotel-results ${candidates[0].result.customer_pricing === true ? 'is-customer-view' : 'is-internal-view'}" data-r8-hotel-key="${esc(key)}">${renderBoard(list[0], context, { scope: candidates[0].scope, scopeIndex: 0 })}</div>`;
    }
    const selected = candidates.find(candidate => candidate.scope === viewState.selectedHotelScope) || null;
    const grid = renderCandidateGrid(candidates, selected?.scope || '');
    const board = selected ? renderBoard(selected.result, context, { scope: selected.scope, scopeIndex: selected.index }) : `<div class="r8-candidate-hint">请选择一家酒店查看报价；未选择前不会对每家酒店发起收费查询。</div>`;
    return `<div class="r8-hotel-results is-multi" data-r8-hotel-key="${esc(key)}">${grid}${board}</div>`;
  }

  function renderHotelResults(results, context = {}) {
    const list = (Array.isArray(results) ? results : []).filter(item => M.isRound8Result(item));
    if (!list.length) return '';
    const canInternal = feature('travel.raw_price');
    const visible = [];
    let blocked = 0;
    for (const item of list) {
      if (item?.customer_pricing === true || canInternal) visible.push(M.sanitizeResultForAudience(item));
      else blocked += 1;
    }
    let html = visible.length ? hotelResultsHtml(visible, context, context?.messageId || '') : '';
    if (blocked) {
      html += `<div class="r8-blocked" role="status">${icon('shield', 'r8-icon r8-status-icon')}<div><strong>内部报价已隐藏</strong><div class="r8-blocked-copy">当前账号已不具备原价查看权限，原内部报价卡片不再展示。重新查价可查看当前权限允许的对客参考。</div></div></div>`;
    }
    if (visible.length) scheduleDisplayReceipt();
    return html;
  }

  function findBoard(scope) {
    for (const node of document.querySelectorAll('[data-r8-board]')) {
      if (node.dataset.r8Board === scope) return node;
    }
    return null;
  }
  function captureFocus(root) {
    if (!root) return '';
    const active = document.activeElement;
    if (!active || !root.contains(active)) return '';
    return active.getAttribute?.('data-r8-focus') || '';
  }
  function restoreFocus(root, focusKey) {
    if (!root || !focusKey) return;
    const target = [...root.querySelectorAll('[data-r8-focus]')].find(node => node.getAttribute('data-r8-focus') === focusKey);
    if (target && !target.disabled) target.focus({ preventScroll: true });
  }
  function registryHtml(scope) {
    const entry = ui.registry.get(scope);
    if (!entry) return '';
    return renderBoard(entry.result, entry.context, { scope, liveView: entry.liveView || null });
  }
  function replaceDynamicFromHtml(board, html) {
    if (!board || !html) return;
    const temp = document.createElement('div');
    temp.innerHTML = html;
    const next = temp.firstElementChild;
    if (!next) return;
    // The initial "establishing query" card is intentionally painted before
    // query_started arrives, so it has no hero yet. Insert the hero once the
    // stream supplies the query, without replacing the whole card (focus and
    // the progress host stay alive).
    const currentHero = board.querySelector('.r8-hero');
    const nextHero = next.querySelector('.r8-hero');
    if (nextHero && !currentHero) {
      board.querySelector('[data-r8-progress]')?.insertAdjacentElement('afterend', nextHero);
    } else if (!nextHero && currentHero) {
      currentHero.remove();
    }
    const nextLabel = next.getAttribute('aria-label');
    if (nextLabel) board.setAttribute('aria-label', nextLabel);
    const currentDynamic = board.querySelector('[data-r8-dynamic]');
    const nextDynamic = next.querySelector('[data-r8-dynamic]');
    if (currentDynamic && nextDynamic) currentDynamic.innerHTML = nextDynamic.innerHTML;
    const currentProgress = board.querySelector('[data-r8-progress]');
    const nextProgress = next.querySelector('[data-r8-progress]');
    if (currentProgress && nextProgress) currentProgress.innerHTML = nextProgress.innerHTML;
  }
  function refreshBoard(scope, focusKey = '') {
    const board = findBoard(scope);
    if (!board) return;
    const html = registryHtml(scope);
    if (!html) return;
    const key = focusKey || captureFocus(board);
    replaceDynamicFromHtml(board, html);
    restoreFocus(board, key);
    scheduleDisplayReceipt();
  }

  let receiptTimer = null;
  let lastReceiptSignature = '';
  function scheduleDisplayReceipt() {
    if (receiptTimer) clearTimeout(receiptTimer);
    receiptTimer = setTimeout(() => reportDisplayReceipt(), 500);
  }
  function reportDisplayReceipt() {
    receiptTimer = null;
    try {
      if (typeof supabaseClient === 'undefined' || !currentUserValue()) return;
      const view = currentVisibleTravelView();
      if (!view || !view.result?.trace_id) return;
      const signature = `${view.result.trace_id}|${view.order.map(item => item.offer_id).join(',')}|${JSON.stringify(view.filters)}|${view.unit}`;
      if (signature === lastReceiptSignature) return;
      lastReceiptSignature = signature;
      const groups = buildRateChannelGroups(view.result, {});
      void supabaseClient.functions.invoke('ai-accounting', {
        body: {
          mode: 'travel_trace_receipt',
          trace_id: view.result.trace_id,
          rendered_offer_ids: view.order.map(item => item.offer_id),
          filters: view.filters,
          page: 1,
          collapsed_groups: groups.map(group => group.key).filter(key => !view.expandedGroups.includes(key)),
          source: 'round8_quote_ui',
        },
      }).catch(() => {});
    } catch {
      // Display receipts are best effort; never interrupt quote rendering.
    }
  }

  /**
   * Snapshot the actually rendered offer order for the last completed board.
   * The chat model must see the same filter/expanded state the user sees, not
   * a default all-rooms order. Live partial boards are skipped.
   */
  function currentVisibleTravelView() {
    const boards = Array.from(document.querySelectorAll('[data-r8-board]')).reverse();
    for (const board of boards) {
      const scope = board.dataset.r8Board || '';
      const entry = ui.registry.get(scope);
      if (!entry || !entry.result || entry.live || entry.liveView) continue;
      const viewState = boardState(scope);
      const groups = buildRateChannelGroups(entry.result, viewState.filters);
      const order = [];
      const expandedGroups = [];
      let globalIndex = 0;
      for (const group of groups) {
        const expanded = viewState.extrasOpen.has(group.key);
        if (expanded) expandedGroups.push(group.key);
        const orderedItems = group.rooms.flatMap((room, roomIndex) => room.items.map(item => ({ item, roomIndex })));
        const pageLimit = expanded
          ? Math.max(RATE_TABLE_PAGE_SIZE, Number(viewState.ratePages.get(group.key) || RATE_TABLE_PAGE_SIZE))
          : RATE_TABLE_DEFAULT_OFFERS;
        const visibleCount = Math.min(orderedItems.length, pageLimit);
        let channelVisibleIndex = 0;
        orderedItems.slice(0, visibleCount).forEach(({ item, roomIndex }) => {
          globalIndex += 1;
          channelVisibleIndex += 1;
          order.push({
            offer_id: item.view.id,
            channel_label: item.view.channelLabel,
            room_name: item.view.roomName,
            ...(entry.result.customer_pricing === true ? {} : { bed_type: item.view.bedType }),
            room_index: roomIndex,
            display_index: globalIndex,
            channel_visible_index: channelVisibleIndex,
            current_visible: true,
          });
        });
      }
      return {
        conversationId: currentConversationValue(),
        scope,
        result: entry.result,
        order,
        filters: {
          meal: viewState.filters.meal,
          freeCancel: viewState.filters.freeCancel === true,
          bed: viewState.filters.bed,
        },
        unit: viewState.unit,
        expandedGroups,
      };
    }
    return null;
  }

  function openImageDialog(button) {
    const img = button?.querySelector('img[data-r8-image]');
    if (!img || button.classList.contains('is-broken')) return;
    let dialog = ui.imageDialog;
    if (!dialog) {
      dialog = document.createElement('dialog');
      dialog.className = 'r8-image-dialog';
      dialog.innerHTML = `<div class="r8-image-dialog-shell"><button type="button" class="r8-image-dialog-close" data-r8-image-close aria-label="关闭大图">${icon('close', 'r8-icon')}</button><img alt=""><div class="r8-image-dialog-caption"></div></div>`;
      document.body.appendChild(dialog);
      dialog.addEventListener('click', event => {
        if (event.target === dialog || event.target.closest?.('[data-r8-image-close]')) dialog.close();
      });
      dialog.addEventListener('close', () => {
        const trigger = ui.lastImageTrigger;
        ui.lastImageTrigger = null;
        if (trigger?.isConnected) trigger.focus({ preventScroll: true });
      });
      ui.imageDialog = dialog;
    }
    const big = dialog.querySelector('img');
    big.src = img.currentSrc || img.src;
    big.alt = img.alt || '酒店封面大图';
    dialog.querySelector('.r8-image-dialog-caption').textContent = img.alt || '';
    ui.lastImageTrigger = button;
    if (!dialog.open) dialog.showModal();
  }
  function closeImageDialog() {
    if (ui.imageDialog?.open) ui.imageDialog.close();
  }

  function parseChildAges(raw) {
    return String(raw || '').split(/[、,，;；\s]+/).map(part => part.trim()).filter(Boolean).map(part => Number(part));
  }
  function quoteUserText(query) {
    const nights = M.computeNights(query.check_in, query.check_out) || 1;
    return `请查 ${query.hotel_name || '酒店'}${query.city ? `（${query.city}）` : ''}，${query.check_in || '入住日期'} 至 ${query.check_out || '离店日期'}，${nights} 晚 ${query.rooms || 1} 间，每间 ${query.adults || 1} 位成人${Number(query.children) ? `，${query.children} 位儿童（${(query.child_ages || []).join('、')} 岁）` : ''}${query.room_keyword ? `，房型 ${query.room_keyword}` : ''}。`;
  }
  function cleanQueryPayload(query) {
    const output = {};
    const stringFields = ['hotel_name', 'hotel_name_en', 'city', 'country', 'check_in', 'check_out', 'currency', 'room_keyword', 'directrate_chain', 'directrate_hotel_code'];
    for (const field of stringFields) {
      const value = String(query?.[field] ?? '').trim();
      if (value) output[field] = value;
    }
    for (const field of ['adults', 'rooms', 'children']) {
      const value = Number(query?.[field]);
      if (Number.isFinite(value)) output[field] = value;
    }
    if (Array.isArray(query?.child_ages) && query.child_ages.length) output.child_ages = query.child_ages.map(Number).filter(Number.isFinite);
    else if (Number(query?.children) > 0) output.child_ages = [];
    if (Array.isArray(query?.channels) && query.channels.length) output.channels = query.channels.map(item => String(item)).filter(Boolean);
    if (Array.isArray(query?.exclude_channels) && query.exclude_channels.length) output.exclude_channels = query.exclude_channels.map(item => String(item)).filter(Boolean);
    return output;
  }
  function fieldValue(id) { return byId(id)?.value?.trim?.() || ''; }
  function setFieldInvalid(id, invalid) {
    const field = byId(id);
    if (!field) return;
    field.setAttribute('aria-invalid', invalid ? 'true' : 'false');
    field.classList.toggle('is-invalid', Boolean(invalid));
  }
  function resetFormInvalid() {
    for (const id of ['round8QuoteHotel', 'round8QuoteCheckIn', 'round8QuoteCheckOut', 'round8QuoteRooms', 'round8QuoteAdults', 'round8QuoteChildren', 'round8QuoteChildAges']) setFieldInvalid(id, false);
  }
  function setFormStatus(message, kind = '') {
    const node = byId('round8QuoteFormStatus');
    if (!node) return;
    node.textContent = String(message || '');
    node.className = `r8-form-status${kind ? ` is-${kind}` : ''}`;
  }
  function openQuoteForm(options = {}) {
    if (!feature('ai.use')) { setAppStatus('当前账号没有 AI 工作台权限，不能直接查价。', 'error'); return false; }
    const sheet = byId('round8QuoteSheet');
    if (!sheet) return false;
    const field = id => byId(id);
    const assign = (id, value) => { const node = field(id); if (node && value !== undefined && value !== null && value !== '') node.value = String(value); };
    field('round8QuoteHotel').value = '';
    field('round8QuoteCity').value = '';
    field('round8QuoteCheckIn').value = '';
    field('round8QuoteCheckOut').value = '';
    field('round8QuoteRooms').value = '1';
    field('round8QuoteAdults').value = '2';
    field('round8QuoteChildren').value = '0';
    field('round8QuoteChildAges').value = '';
    field('round8QuoteCurrency').value = 'CNY';
    field('round8QuoteRoomKeyword').value = '';
    ui.formSource = String(options.source || 'form');
    ui.formExtraQuery = options.extraQuery && typeof options.extraQuery === 'object' ? { ...options.extraQuery } : null;
    ui.formTrigger = options.trigger || (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const prefill = options.prefill && typeof options.prefill === 'object' ? options.prefill : {};
    assign('round8QuoteHotel', prefill.hotel_name ?? prefill.hotel);
    assign('round8QuoteCity', prefill.city);
    assign('round8QuoteCheckIn', prefill.check_in);
    assign('round8QuoteCheckOut', prefill.check_out);
    assign('round8QuoteRooms', prefill.rooms);
    assign('round8QuoteAdults', prefill.adults_per_room ?? prefill.adults);
    assign('round8QuoteChildren', prefill.children);
    if (Array.isArray(prefill.child_ages) && prefill.child_ages.length) assign('round8QuoteChildAges', prefill.child_ages.join('、'));
    const currencyValue = String(prefill.currency || '').toUpperCase();
    if (currencyValue) {
      const currencySelect = field('round8QuoteCurrency');
      if (currencySelect && currencySelect.tagName === 'SELECT' && ![...currencySelect.options].some(option => option.value === currencyValue)) {
        const option = document.createElement('option');
        option.value = currencyValue;
        option.textContent = currencyValue;
        currencySelect.appendChild(option);
      }
      assign('round8QuoteCurrency', currencyValue);
    }
    assign('round8QuoteRoomKeyword', prefill.room_keyword);
    if (!prefill.hotel_name && options.hintsText) {
      const hints = M.parseQuoteHints(options.hintsText);
      if (!field('round8QuoteHotel').value && hints.hotel) field('round8QuoteHotel').value = hints.hotel;
      if (!field('round8QuoteCheckIn').value && hints.check_in) field('round8QuoteCheckIn').value = hints.check_in;
      if (!field('round8QuoteCheckOut').value && hints.check_out) field('round8QuoteCheckOut').value = hints.check_out;
      if (hints.rooms) field('round8QuoteRooms').value = String(Math.max(1, hints.rooms));
      if (hints.adults) field('round8QuoteAdults').value = String(Math.max(1, hints.adults));
      if (hints.children !== undefined) field('round8QuoteChildren').value = String(Math.max(0, hints.children));
      if (Array.isArray(hints.child_ages) && hints.child_ages.length) field('round8QuoteChildAges').value = hints.child_ages.join('、');
      if (!field('round8QuoteRoomKeyword').value && hints.room_keyword) field('round8QuoteRoomKeyword').value = hints.room_keyword;
    }
    if (!field('round8QuoteCurrency').value) field('round8QuoteCurrency').value = 'CNY';
    resetFormInvalid();
    setFormStatus('');
    const title = byId('round8QuoteSheetTitle');
    const submit = byId('round8QuoteFormSubmit');
    if (title) title.textContent = ui.formSource === 'refresh' ? '重新查询报价' : '酒店查价';
    if (submit) submit.textContent = ui.formSource === 'refresh' ? '确认查价' : '开始查价';
    sheet.hidden = false;
    sheet.setAttribute('data-r8-open', 'true');
    const composer = byId('aiAccountingText');
    if (options.clearComposer && composer) {
      composer.value = '';
      if (typeof syncAiComposerHeight === 'function') { try { syncAiComposerHeight(); } catch {} }
    }
    const focusOrder = ['round8QuoteHotel', 'round8QuoteCheckIn', 'round8QuoteCheckOut'];
    const firstEmpty = focusOrder.find(id => !field(id).value) || 'round8QuoteHotel';
    setTimeout(() => {
      const node = field(firstEmpty);
      node?.focus?.();
      sheet.scrollIntoView?.({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    }, 0);
    return true;
  }
  function closeQuoteForm() {
    const sheet = byId('round8QuoteSheet');
    if (!sheet) return;
    sheet.hidden = true;
    sheet.removeAttribute('data-r8-open');
    resetFormInvalid();
    setFormStatus('');
    const trigger = ui.formTrigger;
    ui.formTrigger = null;
    ui.formSource = 'form';
    ui.formExtraQuery = null;
    if (trigger?.isConnected) trigger.focus({ preventScroll: true });
  }
  function readQuoteForm() {
    const rooms = Number(fieldValue('round8QuoteRooms'));
    const adults = Number(fieldValue('round8QuoteAdults'));
    const children = Number(fieldValue('round8QuoteChildren')) || 0;
    const childAges = parseChildAges(fieldValue('round8QuoteChildAges'));
    const query = {
      hotel_name: fieldValue('round8QuoteHotel'), city: fieldValue('round8QuoteCity'),
      check_in: fieldValue('round8QuoteCheckIn'), check_out: fieldValue('round8QuoteCheckOut'),
      adults, rooms, children, child_ages: childAges,
      currency: fieldValue('round8QuoteCurrency') || 'CNY',
      ...(fieldValue('round8QuoteRoomKeyword') ? { room_keyword: fieldValue('round8QuoteRoomKeyword') } : {}),
      ...(ui.formExtraQuery || {}),
    };
    const checks = [
      ['round8QuoteHotel', query.hotel_name, '请填写酒店名称'],
      ['round8QuoteCheckIn', query.check_in, '请选择入住日期'],
      ['round8QuoteCheckOut', query.check_out, '请选择离店日期'],
    ];
    const missing = checks.find(([, value]) => !value);
    if (missing) return { ok: false, field: missing[0], message: missing[2] };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(query.check_in) || !/^\d{4}-\d{2}-\d{2}$/.test(query.check_out)) return { ok: false, field: 'round8QuoteCheckOut', message: '日期格式不正确，请重新选择。' };
    if (query.check_out <= query.check_in) return { ok: false, field: 'round8QuoteCheckOut', message: '离店日期必须晚于入住日期。' };
    if (!Number.isInteger(rooms) || rooms < 1) return { ok: false, field: 'round8QuoteRooms', message: '间数必须是大于 0 的整数。' };
    if (!Number.isInteger(adults) || adults < 1) return { ok: false, field: 'round8QuoteAdults', message: '每间成人数量必须是大于 0 的整数。' };
    if (!Number.isInteger(children) || children < 0) return { ok: false, field: 'round8QuoteChildren', message: '儿童人数必须是非负整数。' };
    if (children > 0) {
      if (!childAges.length) return { ok: false, field: 'round8QuoteChildAges', message: `请填写 ${children} 位儿童的年龄，用顿号或逗号分隔。` };
      if (childAges.length !== children) return { ok: false, field: 'round8QuoteChildAges', message: `儿童人数为 ${children}，请补充对应的 ${children} 个年龄。` };
      if (childAges.some(age => !Number.isInteger(age) || age < 0 || age > 17)) return { ok: false, field: 'round8QuoteChildAges', message: '儿童年龄需为 0–17 岁，请核对。' };
    } else {
      query.child_ages = [];
    }
    return { ok: true, query };
  }
  async function handleQuoteFormSubmit(event) {
    event.preventDefault();
    // Enter/double-click can fire two submits before the sheet hides.
    const now = Date.now();
    if (now - ui.formSubmitAt < 800) return;
    const validation = readQuoteForm();
    resetFormInvalid();
    if (!validation.ok) {
      setFieldInvalid(validation.field, true);
      setFormStatus(validation.message, 'error');
      byId(validation.field)?.focus?.();
      return;
    }
    const currentUser = currentUserValue();
    const conversationId = currentConversationValue();
    if (!currentUser || !conversationId) { setFormStatus('请先登录并打开一个会话。', 'error'); return; }
    ui.formSubmitAt = now;
    const query = cleanQueryPayload(validation.query);
    const userText = quoteUserText(query);
    const source = ui.formSource;
    closeQuoteForm();
    // City is never asked from the user. A resolved city (for example from an
    // existing result/refresh) can still use the direct SSE quote. For a new
    // search the AI model resolves city + hotel identity from the natural
    // language, then calls the same comparison tools.
    if (!query.city && source !== 'refresh') {
      if (typeof saveAssistantMessage === 'function') {
        try { await saveAssistantMessage('user', userText, {}, conversationId, currentUser.id); } catch {}
      }
      if (typeof runAssistantChat === 'function') {
        await runAssistantChat(userText, '', {
          conversationId,
          userId: currentUser.id,
          epoch: typeof sessionEpoch !== 'undefined' ? sessionEpoch : 0,
        });
      } else {
        setAppStatus('酒店城市待 AI 识别，请稍后重试。', 'error');
      }
      return;
    }
    startDirectQuote({
      query, userText, conversationId, userId: currentUser.id,
      epoch: typeof sessionEpoch !== 'undefined' ? sessionEpoch : 0,
      source, allowFallback: true,
    }).catch(() => {});
  }

  function ensureNewQuoteNotice(article) {
    const panel = byId('assistantConversation');
    if (!panel || !article) return;
    let notice = byId('r8NewQuoteNotice');
    if (!notice) {
      notice = document.createElement('button');
      notice.type = 'button';
      notice.id = 'r8NewQuoteNotice';
      notice.className = 'r8-new-quote-notice';
      notice.hidden = true;
      notice.setAttribute('aria-label', '有新报价，点击定位到最新一条');
      notice.addEventListener('click', () => {
        notice.hidden = true;
        const lives = [...document.querySelectorAll('.r8-live-message')];
        const target = lives[lives.length - 1] || ui.noticeArticle || article;
        target?.scrollIntoView?.({ block: 'end', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
      });
    }
    const thread = panel.querySelector('.assistant-thread-inner') || panel;
    if (notice.parentElement !== thread || thread.firstElementChild !== notice) {
      thread.insertBefore(notice, thread.firstChild);
    }
    ui.noticeArticle = article;
    notice.innerHTML = `${icon('spark', 'r8-icon')}<span>有新报价</span>`;
    notice.hidden = false;
  }
  function hideNewQuoteNotice() {
    const notice = byId('r8NewQuoteNotice');
    if (notice) notice.hidden = true;
  }
  function removeNewQuoteNotice() {
    const notice = byId('r8NewQuoteNotice');
    if (notice) notice.remove();
  }

  function animateNewOffers(host, live) {
    if (!host || !live || prefersReducedMotion()) return;
    const offers = [...host.querySelectorAll('[data-r8-offer-id]')];
    let index = 0;
    for (const offer of offers) {
      const id = offer.getAttribute('data-r8-offer-id');
      if (!id || live.seenOffers.has(id)) continue;
      live.seenOffers.add(id);
      const delay = Math.min(index, 5) * 32;
      offer.animate([
        { opacity: 0, transform: 'translateY(4px)' },
        { opacity: 1, transform: 'translateY(0)' },
      ], { duration: 180, delay, easing: 'cubic-bezier(0.23, 1, 0.32, 1)', fill: 'backwards' });
      index += 1;
    }
  }
  function reconcileLiveSelection(scope, result, view, live) {
    const viewState = boardState(scope);
    const offers = new Map(M.rowOffers(result).map(item => [item.view.id, item]));
    const final = Boolean(view.result);
    if (viewState.pendingSelection) {
      const pending = viewState.pendingSelection;
      const item = offers.get(pending.offerId);
      if (!item || M.offerSignature(item.row, item.offer) !== pending.signature) {
        viewState.pendingSelection = null;
        viewState.staleNotice = '已选方案在完整结果中发生变化或消失，请重新确认后再预览客户报价。';
      } else if (final) {
        const check = M.quoteForOffer(result, item.offer);
        if (!check.ok) {
          viewState.pendingSelection = null;
          viewState.quoteNotice = check.reason;
        } else {
          clearSelectionsForScope(scope, false);
          const map = selectionMap();
          if (map) {
            const key = `r8|${scope}|${item.view.id}`;
            map.set(key, {
              ...check.quote,
              account_id: live.userId, conversation_id: live.conversationId,
              selectedAt: new Date().toISOString(), r8Scope: scope,
              r8OfferId: item.view.id, r8Signature: pending.signature,
            });
          }
          viewState.pendingSelection = null;
          viewState.staleNotice = '';
          viewState.quoteNotice = '';
        }
      }
    }
    const mapSelection = getSelectionForScope(scope);
    if (mapSelection) {
      const entry = mapSelection.entry;
      const item = offers.get(entry.r8OfferId || entry.offer_id);
      const signature = item ? M.offerSignature(item.row, item.offer) : '';
      const check = item ? M.quoteForOffer(result, item.offer) : { ok: false, reason: '已选方案不在当前结果中，请重新选择。' };
      if (!item || signature !== entry.r8Signature || !check.ok) {
        clearSelectionsForScope(scope, false);
        viewState.staleNotice = item ? (check.ok ? '已选方案价格已更新，请重新确认后再预览客户报价。' : check.reason) : '已选方案不在当前结果中，请重新选择。';
      }
    }
  }

  function updateLiveArticle(live, view) {
    const panel = byId('assistantConversation');
    if (!panel || !view) return;
    if (!sessionValid(live.userId, live.epoch) || currentConversationValue() !== live.conversationId) return;
    const customer = live.customerPricing;
    const retrieved = [...(Array.isArray(view.rows) ? view.rows : [])].map(row => row?.retrieved_at).filter(Boolean).sort().at(-1) || '';
    const rawResult = view.result || {
      kind: 'hotel_channel_comparison', query: view.query || {}, retrieved_at: retrieved,
      customer_pricing: customer, rows: view.rows || [], comparable_groups: [], reference_groups: [],
      customer_quotes: [], planning: customer ? undefined : (view.plan || null), notes: [], read_only: true,
    };
    const result = M.sanitizeResultForAudience(rawResult);
    const context = {
      requestId: view.requestId,
      metadata: { round8_query: { request_id: view.requestId, elapsed_ms: view.elapsedMs ?? null, source: live.source } },
    };
    const scope = M.resultScope(result, context, 0);
    const viewState = boardState(scope);
    reconcileLiveSelection(scope, result, view, live);
    const html = renderBoard(result, context, { scope, liveView: view });
    let article = live.article && live.article.isConnected ? live.article : byId(`r8-live-${live.requestId}`);
    const wasAtBottom = isAtBottom(panel);
    const previousScrollTop = panel.scrollTop;
    if (!article) {
      const thread = panel.querySelector('.assistant-thread-inner');
      if (!thread) return;
      thread.querySelector('.assistant-message.empty')?.remove();
      article = document.createElement('article');
      article.id = `r8-live-${live.requestId}`;
      article.className = 'assistant-message assistant assistant-has-travel r8-live-message';
      const labelTime = new Date(view.startedAt || Date.now()).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false });
      article.innerHTML = `<div class="assistant-message-meta"><span>酒店查价 · ${esc(labelTime)}</span></div><div class="r8-live-host"></div>`;
      thread.appendChild(article);
      live.article = article;
    }
    const host = article.querySelector('.r8-live-host');
    if (!host) return;
    const focusKey = captureFocus(host);
    const existingBoard = host.querySelector('[data-r8-board]');
    if (existingBoard) replaceDynamicFromHtml(existingBoard, html);
    else host.innerHTML = html;
    restoreFocus(article, focusKey);
    animateNewOffers(host, live);
    if (wasAtBottom) {
      const previousBehavior = panel.style.scrollBehavior;
      panel.style.scrollBehavior = 'auto';
      panel.scrollTop = panel.scrollHeight;
      panel.style.scrollBehavior = previousBehavior;
      hideNewQuoteNotice();
    } else {
      panel.scrollTop = previousScrollTop;
      ensureNewQuoteNotice(article);
    }
    if (view.rows?.some(row => (row.offers || []).length) && !live.firstOfferAt) live.firstOfferAt = Date.now();
    live.liveView = view;
  }

  function cleanupLive(live) {
    if (!live) return;
    if (live.timeoutId) { clearTimeout(live.timeoutId); live.timeoutId = null; }
    if (ui.live.get(live.requestId) === live) ui.live.delete(live.requestId);
  }
  function cancelLive(live, reason, remove = true) {
    if (!live) return;
    live.cancelled = true;
    live.abortedReason = reason;
    live.removeOnAbort = remove;
    if (remove) {
      live.article?.remove();
      live.article = null;
      if (live.requestId && ui.live.get(live.requestId) === live) ui.live.delete(live.requestId);
      if (live.timeoutId) { clearTimeout(live.timeoutId); live.timeoutId = null; }
    }
    try { live.controller?.abort(); } catch {}
  }
  function cancelAllLive(reason = '已取消', remove = true) {
    for (const live of [...ui.live.values()]) cancelLive(live, reason, remove);
  }
  function looksLikeUnsupportedDirectQuote(status, message) {
    if (status === 404 || status === 405) return true;
    // Before the Round 8 function is deployed, the old handler ignores
    // `mode: travel_quote` and validates the (absent) `text` field, returning
    // this generic 400. Treat that legacy response as unsupported so the page
    // keeps the old chat fallback instead of showing a misleading form error.
    return status === 400 && /travel_quote|unknown mode|invalid mode|unsupported mode|不支持的\s*mode|未知.*mode|不支持.*模式|请输入\s*1\s*到\s*2000\s*字的内容/i.test(String(message || ''));
  }
  async function showDirectError(live, message) {
    const safe = String(message || '查价未完成，请稍后再试。');
    setAppStatus(safe, 'error');
    if (!live || !sessionValid(live.userId, live.epoch) || currentConversationValue() !== live.conversationId) return;
    if (typeof saveAssistantMessage === 'function') {
      try { await saveAssistantMessage('assistant', `查价未完成：${safe}`, { round8_error: true }, live.conversationId, live.userId); } catch {}
    }
  }
  async function finalizeDirectQuote(live, view) {
    const focusSource = live.article && live.article.isConnected ? live.article : document.querySelector('.r8-live-message');
    const focusKey = captureFocus(focusSource);
    const result = M.sanitizeResultForAudience(view.result);
    const context = {
      requestId: live.requestId,
      metadata: { round8_query: { request_id: live.requestId, elapsed_ms: view.elapsedMs ?? null, source: live.source } },
    };
    const scope = M.resultScope(result, context, 0);
    const boardView = boardState(scope);
    reconcileLiveSelection(scope, result, view, live);
    if (boardView.staleNotice || boardView.quoteNotice) {
      // The chosen offer changed or lacks a safe server quote; keep the notice visible in the final card.
    }
    const metadata = {
      travel_results: [result], direct_travel_quote: true,
      round8_query: { request_id: live.requestId, conversation_id: live.conversationId, elapsed_ms: view.elapsedMs ?? null, source: live.source },
    };
    let saved = null;
    if (typeof saveAssistantMessage === 'function') {
      try {
        saved = await saveAssistantMessage('assistant', '酒店查价结果', metadata, live.conversationId, live.userId);
      } catch (error) {
        saved = null;
      }
    }
    if (saved) {
      live.article?.remove();
      live.article = null;
      if (focusKey) {
        const savedBoard = findBoard(scope);
        if (savedBoard) restoreFocus(savedBoard, focusKey);
      }
    } else {
      // Keep the final live card usable if local persistence is unavailable.
      updateLiveArticle(live, view);
    }
    const offered = M.activeChannels(result).filter(row => (row.offers || []).length).length;
    setAppStatus(offered ? `查价完成，已返回 ${offered} 家渠道报价。` : '查价完成，暂无可比较报价。', 'success');
    hideNewQuoteNotice();
  }

  function mergeChannelRefreshResult(original, refreshed, channelId, label, failureMessage = '') {
    if (typeof M.mergeChannelRefreshResult === 'function') {
      return M.mergeChannelRefreshResult(original, refreshed, channelId, label, failureMessage);
    }
    const copy = JSON.parse(JSON.stringify(original));
    const incoming = (Array.isArray(refreshed?.rows) ? refreshed.rows : []).find(row => String(row?.channel_id || '') === String(channelId));
    const oldIndex = (copy.rows || []).findIndex(row => String(row?.channel_id || '') === String(channelId));
    const oldRow = oldIndex >= 0 ? copy.rows[oldIndex] : null;
    const success = Boolean(incoming && incoming.status === 'ok' && Array.isArray(incoming.offers) && incoming.offers.length);
    let outcome = 'failed';
    let reason = String(failureMessage || incoming?.message || '该渠道本次未返回有效报价').slice(0, 240);
    if (success) {
      const row = JSON.parse(JSON.stringify(incoming));
      delete row.stale;
      delete row.stale_notice;
      if (oldIndex >= 0) copy.rows[oldIndex] = row;
      else copy.rows.push(row);
      outcome = 'updated';
    } else if (oldRow && Array.isArray(oldRow.offers) && oldRow.offers.length) {
      oldRow.stale = true;
      oldRow.stale_notice = `本次刷新失败：${reason}；保留上次成功结果。`;
      outcome = 'stale';
    } else if (incoming) {
      const row = JSON.parse(JSON.stringify(incoming));
      delete row.stale;
      delete row.stale_notice;
      if (oldIndex >= 0) copy.rows[oldIndex] = row;
      else copy.rows.push(row);
    } else if (oldRow) {
      oldRow.status = 'error';
      oldRow.message = reason;
      oldRow.offers = [];
    }
    // A single-channel refresh cannot prove cross-channel lowest prices any
    // more. Clear stale groups rather than showing an old "lowest" badge.
    copy.comparable_groups = [];
    copy.reference_groups = [];
    const offerIds = new Set((copy.rows || []).flatMap(row => (Array.isArray(row?.offers) ? row.offers : []).map(offer => String(offer?.offer_id || ''))).filter(Boolean));
    if (Array.isArray(copy.customer_quotes)) {
      copy.customer_quotes = copy.customer_quotes.filter(quote => !quote?.offer_id || offerIds.has(String(quote.offer_id)));
    }
    const times = (copy.rows || []).map(row => String(row?.retrieved_at || '')).filter(Boolean).sort();
    if (times.length) copy.retrieved_at = times[times.length - 1];
    copy.notes = Array.isArray(copy.notes) ? copy.notes.slice() : [];
    const note = success
      ? `单渠道刷新：仅重新查询「${label}」，其余渠道保留上次结果；跨渠道最低价分组已重置。`
      : outcome === 'stale'
        ? `单渠道刷新失败：保留「${label}」上次成功结果并标记为旧价；其它渠道未改动。`
        : `单渠道刷新失败：${label} 未返回有效报价；其它渠道结果保留。`;
    if (!copy.notes.includes(note)) copy.notes.push(note);
    if (copy.planning && success) copy.planning.cache = { hits: [], misses: [channelId] };
    return { result: copy, outcome, reason };
  }

  async function finishChannelRefresh(live, refreshed, failureMessage = '') {
    if (!live || live.finished) return;
    live.finished = true;
    const target = live.refreshTarget;
    if (!target || ui.refreshVersions.get(target.scope) !== target.version) return;
    if (!sessionValid(target.userId, target.epoch) || currentConversationValue() !== target.conversationId) return;
    if (typeof assistantMessages === 'undefined' || typeof updateAssistantTravelMessage !== 'function') return;
    const local = assistantMessages.find(message => message.id === target.messageId);
    if (!local) return;
    const merged = mergeChannelRefreshResult(target.originalResult, refreshed, target.channelId, target.label, failureMessage);
    const previous = local.metadata && typeof local.metadata === 'object' ? local.metadata : {};
    const results = Array.isArray(previous.travel_results) ? previous.travel_results.slice() : [];
    const targetIdentity = M.hotelIdentity(target.originalResult);
    const targetQuery = JSON.stringify(target.originalResult.query || {});
    let replaced = false;
    for (let index = 0; index < results.length; index += 1) {
      const item = results[index];
      if (!M.isRound8Result(item)) continue;
      if (M.hotelIdentity(item) === targetIdentity && JSON.stringify(item.query || {}) === targetQuery) {
        results[index] = merged.result;
        replaced = true;
        break;
      }
    }
    if (!replaced) {
      if (results.length === 1) results[0] = merged.result;
      else results.push(merged.result);
    }
    const metadata = {
      ...previous,
      travel_results: results,
      ...(previous.direct_travel_quote === true ? { direct_travel_quote: true } : {}),
      round8_query: {
        ...(previous.round8_query && typeof previous.round8_query === 'object' ? previous.round8_query : {}),
        refreshed_at: new Date().toISOString(),
        refreshed_channel: target.channelId,
      },
    };
    const updated = await updateAssistantTravelMessage(target.messageId, metadata, target.conversationId, target.userId, target.epoch);
    if (!updated) {
      if (sessionValid(target.userId, target.epoch) && currentConversationValue() === target.conversationId) {
        setAppStatus('会话已切换，刷新结果未应用。', 'error');
      }
      return;
    }
    setAppStatus(
      merged.outcome === 'updated'
        ? `已只刷新「${target.label}」，其余渠道保留原结果。`
        : `刷新「${target.label}」未成功，已保留旧结果并标记取价时间。`,
      merged.outcome === 'updated' ? 'success' : 'error',
    );
  }

  async function startChannelRefresh(entry, channelId, label) {
    const target = entry?.result;
    const scope = entry?.scope || '';
    const messageId = entry?.context?.messageId || '';
    if (!entry || !target || !scope || !channelId) return;
    if (ui.refreshBusy.has(scope)) {
      setAppStatus('当前渠道正在刷新，请稍候。');
      return;
    }
    const user = currentUserValue();
    const conversationId = currentConversationValue();
    const epoch = typeof sessionEpoch !== 'undefined' ? sessionEpoch : 0;
    if (!messageId || typeof updateAssistantTravelMessage !== 'function') {
      setAppStatus('这条历史报价缺少可更新的消息定位，请重新查询。', 'error');
      return;
    }
    if (!user || !conversationId || !sessionValid(user.id, epoch) || !feature('travel.raw_price')) return;
    const version = (ui.refreshVersions.get(scope) || 0) + 1;
    ui.refreshVersions.set(scope, version);
    ui.refreshBusy.add(scope);
    const board = findBoard(scope);
    board?.classList.add('is-refreshing');
    board?.setAttribute('aria-busy', 'true');
    const requestId = globalThis.crypto?.randomUUID?.() || `r8-refresh-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const query = cleanQueryPayload(M.queryFromResult(target, { channels: [channelId] }));
    const controller = new AbortController();
    let timedOut = false;
    const timeoutMs = Number(window.__round8QuoteTimeoutMs || 30000);
    const timeoutId = setTimeout(() => {
      timedOut = true;
      try { controller.abort(); } catch {}
    }, timeoutMs);
    const live = {
      requestId, conversationId, userId: user.id, epoch, controller, finished: false,
      refreshTarget: { scope, channelId, label, messageId, originalResult: target, version, conversationId, userId: user.id, epoch },
    };
    try {
      let token = '';
      try {
        const sessionResult = await supabaseClient.auth.getSession();
        token = sessionResult?.data?.session?.access_token || '';
      } catch {}
      if (!sessionValid(user.id, epoch) || currentConversationValue() !== conversationId) return;
      let response;
      try {
        response = await fetch(`${SUPABASE_URL}/functions/v1/ai-accounting`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
          body: JSON.stringify({ mode: 'travel_quote', request_id: requestId, conversation_id: conversationId, query, refresh_channels: [channelId] }),
          signal: controller.signal,
        });
      } catch {
        if (timedOut) await finishChannelRefresh(live, null, '刷新超时');
        else await finishChannelRefresh(live, null, '刷新连接中断');
        return;
      }
      const contentType = response.headers.get('content-type') || '';
      if (!response.ok || !contentType.toLowerCase().includes('text/event-stream')) {
        const payload = await response.json().catch(() => ({}));
        await finishChannelRefresh(live, null, String(payload?.error || `刷新失败（HTTP ${response.status}）`));
        return;
      }
      const run = S.createTravelQuoteRun({
        requestId, conversationId, customerPricing: false,
        canReadInternal: () => feature('travel.raw_price') && sessionValid(user.id, epoch) && currentConversationValue() === conversationId,
      });
      try {
        await S.decodeSseResponse(response, event => {
          if (!sessionValid(user.id, epoch) || currentConversationValue() !== conversationId) {
            try { controller.abort(); } catch {}
            return;
          }
          const accepted = run.acceptEvent(event);
          if (!accepted.accepted && (accepted.reason === 'permission_changed' || accepted.reason === 'audience_mismatch')) {
            try { controller.abort(); } catch {}
          }
        }, { signal: controller.signal, onParseError: () => {} });
      } catch {
        await finishChannelRefresh(live, null, timedOut ? '刷新超时' : '刷新连接中断，结果不完整');
        return;
      }
      if (run.hasFinal()) {
        const view = run.getView();
        if (!view?.result || !view.result.rows?.some(row => String(row?.channel_id || '') === String(channelId))) {
          await finishChannelRefresh(live, null, '刷新未返回目标渠道结果');
          return;
        }
        await finishChannelRefresh(live, view.result);
      } else {
        const view = run.getView();
        await finishChannelRefresh(live, null, timedOut ? '刷新超时' : (view?.error || '刷新连接中断，结果不完整'));
      }
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      ui.refreshBusy.delete(scope);
      const current = findBoard(scope);
      current?.classList.remove('is-refreshing');
      current?.removeAttribute('aria-busy');
    }
  }

  async function startDirectQuote(input = {}) {
    const query = cleanQueryPayload(input.query || {});
    const user = currentUserValue();
    const conversationId = String(input.conversationId || currentConversationValue() || '');
    const userId = String(input.userId || user?.id || '');
    const epoch = input.epoch ?? (typeof sessionEpoch !== 'undefined' ? sessionEpoch : 0);
    if (!query.hotel_name || !query.check_in || !query.check_out) { setAppStatus('酒店、入住日期和离店日期不完整，无法查价。', 'error'); return; }
    if (!userId || !conversationId || !sessionValid(userId, epoch)) { setAppStatus('请先登录并打开一个会话再查价。', 'error'); return; }
    if (!feature('ai.use')) { setAppStatus('当前账号没有 AI 工作台权限，不能直接查价。', 'error'); return; }
    if (typeof supabaseClient === 'undefined' || !supabaseClient) { setAppStatus('Supabase 客户端未加载，请刷新后重试。', 'error'); return; }
    const requestId = String(input.requestId || (globalThis.crypto?.randomUUID?.() || `r8-${Date.now()}-${Math.random().toString(36).slice(2)}`));
    const userText = String(input.userText || quoteUserText(query) || '酒店查价').trim();
    if (typeof saveAssistantMessage === 'function') {
      try { await saveAssistantMessage('user', userText, {}, conversationId, userId); } catch {}
    }
    if (!sessionValid(userId, epoch) || currentConversationValue() !== conversationId) return;
    let token = '';
    try {
      const sessionResult = await supabaseClient.auth.getSession();
      token = sessionResult?.data?.session?.access_token || '';
    } catch {}
    if (!sessionValid(userId, epoch) || currentConversationValue() !== conversationId) return;
    const customerPricing = !feature('travel.raw_price');
    const run = S.createTravelQuoteRun({
      requestId, conversationId, customerPricing,
      canReadInternal: () => feature('travel.raw_price') && sessionValid(userId, epoch) && currentConversationValue() === conversationId,
    });
    const controller = new AbortController();
    const live = {
      requestId, run, controller, userId, epoch, conversationId, customerPricing,
      liveView: run.getView(), article: null, seenOffers: new Set(), query, source: input.source || 'form',
      startedAt: Date.now(), timeoutId: null, abortedReason: '', removeOnAbort: false, finished: false, cancelled: false,
    };
    ui.live.set(requestId, live);
    const timeoutMs = Number(window.__round8QuoteTimeoutMs || 30000);
    live.timeoutId = setTimeout(() => {
      if (ui.live.get(requestId) !== live || live.finished) return;
      live.abortedReason = 'timeout';
      live.timeoutId = null;
      try { controller.abort(); } catch {}
    }, timeoutMs);
    setAppStatus('正在查询酒店报价…');
    // Create the card immediately so two overlapping requests keep their
    // start order, and so a slower A response can never replace B's card.
    updateLiveArticle(live, run.getView());
    try {
      const refreshChannels = Array.isArray(input.refreshChannels) && input.refreshChannels.length
        ? input.refreshChannels.map(item => String(item || '')).filter(Boolean)
        : input.source === 'refresh' ? ['all'] : [];
      const body = {
        mode: 'travel_quote', request_id: requestId, conversation_id: conversationId, query,
        ...(refreshChannels.length ? { refresh_channels: refreshChannels } : {}),
      };
      let response;
      try {
        response = await fetch(`${SUPABASE_URL}/functions/v1/ai-accounting`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
          body: JSON.stringify(body), signal: controller.signal,
        });
      } catch (error) {
        if (live.cancelled) return;
        if (live.abortedReason === 'remove') return;
        if (live.abortedReason === 'timeout') {
          run.markIncomplete('查询超时，结果不完整。请重新查询。');
          live.liveView = run.getView();
          updateLiveArticle(live, live.liveView);
          setAppStatus('查询超时，结果不完整。请重新查询。', 'error');
          return;
        }
        if (live.abortedReason === 'permission') return;
        run.markIncomplete('查价连接中断，结果不完整。请重新查询。');
        live.liveView = run.getView();
        updateLiveArticle(live, live.liveView);
        setAppStatus('查价连接中断，结果不完整。请重新查询。', 'error');
        return;
      }
      const contentType = response.headers.get('content-type') || '';
      if (!response.ok || !contentType.toLowerCase().includes('text/event-stream')) {
        const payload = await response.json().catch(() => ({}));
        const message = String(payload?.error || `查价失败（HTTP ${response.status}）`);
        if (input.allowFallback !== false && looksLikeUnsupportedDirectQuote(response.status, message)) {
          live.article?.remove();
          live.article = null;
          cleanupLive(live);
          setAppStatus('直接询价接口暂未上线，已切换为 AI 对话查价。');
          if (typeof runAssistantChat === 'function') {
            await runAssistantChat(userText, '', { conversationId, userId, epoch });
          } else {
            setAppStatus(message, 'error');
          }
          return;
        }
        live.article?.remove();
        live.article = null;
        cleanupLive(live);
        await showDirectError(live, message);
        return;
      }
      await S.decodeSseResponse(response, event => {
        if (ui.live.get(requestId) !== live || live.finished) return;
        if (!sessionValid(userId, epoch) || currentConversationValue() !== conversationId) {
          live.abortedReason = 'remove';
          controller.abort();
          return;
        }
        const accepted = run.acceptEvent(event);
        if (!accepted.accepted) {
          if (accepted.reason === 'permission_changed' || accepted.reason === 'audience_mismatch') {
            live.abortedReason = 'permission';
            controller.abort();
          }
          return;
        }
        live.liveView = run.getView();
        updateLiveArticle(live, live.liveView);
      }, { signal: controller.signal, onParseError: () => {} });
      if (ui.live.get(requestId) !== live || live.finished) return;
      if (run.hasFinal()) {
        live.finished = true;
        await finalizeDirectQuote(live, run.getView());
        return;
      }
      if (live.abortedReason === 'permission') return;
      if (live.abortedReason === 'timeout') {
        run.markIncomplete('查询超时，结果不完整。请重新查询。');
      } else if (!run.isEnded()) {
        run.markIncomplete('连接已中断，结果不完整。请重新查询。');
      }
      live.liveView = run.getView();
      updateLiveArticle(live, live.liveView);
      if (live.liveView.error) setAppStatus(live.liveView.error, 'error');
    } catch (error) {
      if (live.cancelled) return;
      if (live.abortedReason === 'remove') return;
      if (live.abortedReason === 'permission') return;
      if (live.abortedReason !== 'timeout') run.markIncomplete('查价连接中断，结果不完整。请重新查询。');
      else run.markIncomplete('查询超时，结果不完整。请重新查询。');
      live.liveView = run.getView();
      updateLiveArticle(live, live.liveView);
      setAppStatus(live.liveView.error || '查价未完成，结果不完整。', 'error');
    } finally {
      live.finished = true;
      cleanupLive(live);
    }
  }

  function selectOffer(scope, offerId) {
    const entry = ui.registry.get(scope);
    if (!entry) return;
    const result = entry.result;
    if (result.customer_pricing === true) return;
    const viewState = boardState(scope);
    const item = M.rowOffers(result).find(rowItem => rowItem.view.id === offerId);
    if (!item) return;
    const isPartial = Boolean(entry.live && entry.liveView && !entry.liveView.result);
    viewState.staleNotice = '';
    viewState.quoteNotice = '';
    if (isPartial) {
      viewState.pendingSelection = { offerId, signature: M.offerSignature(item.row, item.offer) };
      clearSelectionsForScope(scope, false);
      refreshBoard(scope, `select:${offerId}`);
      setAppStatus('已选择方案，等待完整报价返回后核对客户报价。');
      return;
    }
    const check = M.quoteForOffer(result, item.offer);
    if (!check.ok) {
      viewState.quoteNotice = check.reason;
      refreshBoard(scope, `select:${offerId}`);
      return;
    }
    viewState.pendingSelection = null;
    clearSelectionsForScope(scope, false);
    const map = selectionMap();
    if (map) {
      const key = `r8|${scope}|${offerId}`;
      map.set(key, {
        ...check.quote,
        account_id: currentUserValue()?.id || '',
        conversation_id: currentConversationValue(),
        selectedAt: new Date().toISOString(),
        r8Scope: scope, r8OfferId: offerId,
        r8Signature: M.offerSignature(item.row, item.offer),
      });
    }
    refreshBoard(scope, `select:${offerId}`);
    setAppStatus('已选择方案；预览客户报价时只使用服务端生成的对客字段。', 'success');
  }
  function scopeLiveRequestId(scope) {
    const parts = String(scope || '').split(':');
    return parts.length >= 2 ? parts[1] : '';
  }
  function clearSelection(scope) {
    clearSelectionsForScope(scope, true);
    const viewState = boardState(scope);
    viewState.pendingSelection = null;
    viewState.staleNotice = '';
    viewState.quoteNotice = '';
    refreshBoard(scope, '');
    setAppStatus('已取消已选方案。');
  }
  function openSelectedQuote(scope, trigger) {
    const mapSelection = getSelectionForScope(scope);
    const entry = ui.registry.get(scope);
    if (!mapSelection || !entry) { setAppStatus('请先选择方案。', 'error'); return; }
    const item = M.rowOffers(entry.result).find(rowItem => rowItem.view.id === (mapSelection.entry.r8OfferId || mapSelection.entry.offer_id));
    if (!item) { setAppStatus('已选方案不在当前结果中，请重新选择。', 'error'); return; }
    const check = M.quoteForOffer(entry.result, item.offer);
    if (!check.ok) {
      boardState(scope).quoteNotice = check.reason;
      refreshBoard(scope, `preview:${scope}`);
      return;
    }
    if (!feature('orders.view')) { setAppStatus('当前账号没有订单查看权限，不能预览客户报价。', 'error'); return; }
    const user = currentUserValue();
    const finalEntry = { ...mapSelection.entry, ...check.quote, account_id: mapSelection.entry.account_id || user?.id || '', conversation_id: mapSelection.entry.conversation_id || currentConversationValue() };
    if (typeof startTravelQuote !== 'function') { setAppStatus('当前页面不支持客户报价预览。', 'error'); return; }
    try {
      startTravelQuote(finalEntry);
      ui.lastQuoteTrigger = trigger || document.activeElement;
      const dialog = byId('travelQuoteDialog');
      if (dialog && !dialog.open) dialog.showModal();
    } catch (error) {
      setAppStatus(`无法打开客户报价预览：${error?.message || '未知错误'}`, 'error');
    }
  }

  function handleHotelCandidateClick(scope) {
    const container = document.querySelector(`[data-r8-select-hotel="${CSS.escape(scope)}"]`)?.closest('[data-r8-hotel-key]');
    if (!container) return;
    const key = container.getAttribute('data-r8-hotel-key') || '';
    const entry = ui.messageRegistry.get(key);
    if (!entry) return;
    messageState(key).selectedHotelScope = scope;
    const html = hotelResultsHtml(entry.results, entry.context, key);
    const temp = document.createElement('div');
    temp.innerHTML = html;
    const fresh = temp.firstElementChild;
    if (!fresh) return;
    container.replaceWith(fresh);
    const selectedButton = fresh.querySelector('[data-r8-select-hotel][aria-pressed="true"]');
    const board = fresh.querySelector('[data-r8-board]');
    (board || selectedButton)?.scrollIntoView?.({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    selectedButton?.focus?.({ preventScroll: true });
  }
  function handleRetryChannel(button) {
    const board = button.closest('[data-r8-board]');
    if (!board) return;
    const scope = board.dataset.r8Board || '';
    const entry = ui.registry.get(scope);
    if (!entry) return;
    const channelId = button.dataset.r8RetryChannel || '';
    const label = button.dataset.r8RetryLabel || channelId;
    if (!channelId) return;
    const user = currentUserValue();
    const conversationId = currentConversationValue();
    if (!user || !conversationId) return;
    if (!feature('travel.raw_price')) return;
    if (entry.live || entry.liveView?.phase === 'querying') { setAppStatus('当前查询仍在进行中，请稍候。'); return; }
    if (!window.confirm(`将只重新查询「${label}」这一家渠道的当前酒店报价。供应商查询可能产生费用，是否继续？`)) return;
    const messageId = entry.context?.messageId || '';
    if (messageId && typeof updateAssistantTravelMessage === 'function') {
      startChannelRefresh(entry, channelId, label).catch(error => {
        setAppStatus(error?.message || '单渠道刷新失败。', 'error');
      });
      return;
    }
    const query = M.queryFromResult(entry.result, { channels: [channelId] });
    startDirectQuote({
      query, userText: `请重新查询 ${M.hotelName(entry.result)} 在「${label}」的酒店报价。`,
      conversationId, userId: user.id, epoch: typeof sessionEpoch !== 'undefined' ? sessionEpoch : 0,
      source: 'retry-channel', allowFallback: false, refreshChannels: [channelId],
    }).catch(() => {});
  }
  function openRequery(board, trigger) {
    const scope = board?.dataset.r8Board || '';
    const entry = ui.registry.get(scope);
    if (!entry) return;
    if (entry.live && entry.liveView?.phase === 'querying') { setAppStatus('当前查询仍在进行中，请稍候。'); return; }
    const prefill = M.queryFromResult(entry.result);
    const requested = Array.isArray(entry.result.query?.requested_channels) ? entry.result.query.requested_channels.filter(Boolean) : [];
    const extra = {};
    if (requested.length) extra.channels = requested;
    if (prefill.hotel_name_en) extra.hotel_name_en = prefill.hotel_name_en;
    if (prefill.directrate_chain) extra.directrate_chain = prefill.directrate_chain;
    if (prefill.directrate_hotel_code) extra.directrate_hotel_code = prefill.directrate_hotel_code;
    if (Array.isArray(prefill.exclude_channels) && prefill.exclude_channels.length) extra.exclude_channels = prefill.exclude_channels;
    openQuoteForm({
      prefill, source: 'refresh', trigger,
      extraQuery: Object.keys(extra).length ? extra : null,
    });
  }

  function onDocumentClick(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const hotelAsk = target.closest('[data-ask="hotel"]');
    const hotelPrompt = target.closest('[data-prompt]');
    if (hotelAsk || (hotelPrompt && /帮我比较酒店|酒店比价|酒店查价/.test(hotelPrompt.dataset.prompt || ''))) {
      if (feature('ai.use')) {
        setTimeout(() => {
          const composer = byId('aiAccountingText');
          openQuoteForm({ hintsText: composer?.value || '', clearComposer: true, trigger: target });
        }, 0);
      }
      return;
    }
    if (target.closest('#round8QuoteEntry')) {
      const composer = byId('aiAccountingText');
      openQuoteForm({ hintsText: composer?.value || '', clearComposer: Boolean(composer?.value?.trim()), trigger: target });
      return;
    }
    if (target.closest('#round8QuoteSheetClose') || target.closest('#round8QuoteFormCancel')) { closeQuoteForm(); return; }
    const candidate = target.closest('[data-r8-select-hotel]');
    if (candidate) { event.preventDefault(); handleHotelCandidateClick(candidate.dataset.r8SelectHotel || ''); return; }
    const board = target.closest('[data-r8-board]');
    if (board) {
      const scope = board.dataset.r8Board || '';
      const viewState = boardState(scope);
      if (target.closest('[data-r8-select-offer]')) { event.preventDefault(); selectOffer(scope, target.closest('[data-r8-select-offer]').dataset.r8SelectOffer || ''); return; }
      if (target.closest('[data-r8-clear-selection]')) { event.preventDefault(); clearSelection(scope); return; }
      if (target.closest('[data-r8-open-quote]')) { event.preventDefault(); openSelectedQuote(scope, target.closest('[data-r8-open-quote]')); return; }
      const meal = target.closest('[data-r8-meal]');
      if (meal) { viewState.filters.meal = meal.dataset.r8Meal || 'all'; refreshBoard(scope, `meal:${viewState.filters.meal}:${scope}`); return; }
      if (target.closest('[data-r8-cancel-free]')) { viewState.filters.freeCancel = !viewState.filters.freeCancel; refreshBoard(scope, `cancel-free:${scope}`); return; }
      const bed = target.closest('[data-r8-bed]');
      if (bed) { viewState.filters.bed = bed.dataset.r8Bed || 'all'; refreshBoard(scope, `bed:${viewState.filters.bed}:${scope}`); return; }
      const unit = target.closest('[data-r8-unit]');
      if (unit) { viewState.unit = unit.dataset.r8Unit === 'stay' ? 'stay' : 'night'; refreshBoard(scope, `unit:${viewState.unit}:${scope}`); return; }
      if (target.closest('[data-r8-clear-filters]')) { viewState.filters = { meal: 'all', freeCancel: false, bed: 'all' }; refreshBoard(scope, `clear-filters:${scope}`); return; }
      const rateDetails = target.closest('[data-r8-rate-details]');
      if (rateDetails) {
        const offerId = rateDetails.dataset.r8RateDetails || '';
        if (offerId) {
          const key = `offer:${offerId}`;
          if (viewState.detailsOpen.has(key)) viewState.detailsOpen.delete(key); else viewState.detailsOpen.add(key);
          refreshBoard(scope, `rate-details:${offerId}`);
        }
        return;
      }
      const extras = target.closest('[data-r8-extras]');
      if (extras) {
        const key = extras.dataset.r8Extras || '';
        if (viewState.extrasOpen.has(key)) {
          viewState.extrasOpen.delete(key);
          viewState.ratePages.delete(key);
        } else {
          viewState.extrasOpen.add(key);
          viewState.ratePages.set(key, RATE_TABLE_PAGE_SIZE);
        }
        refreshBoard(scope, `extras:${key}`);
        return;
      }
      const copyTrace = target.closest('[data-r8-copy-trace]');
      if (copyTrace) {
        const traceId = copyTrace.dataset.r8CopyTrace || '';
        if (traceId) {
          try {
            void Promise.resolve(navigator.clipboard?.writeText(traceId)).then(() => {
              setAppStatus(`已复制查询编号 ${traceId}（仅安全编号，不含诊断详情）。`, 'success');
            }).catch(() => {
              setAppStatus(`查询编号：${traceId}`, '');
            });
          } catch {
            setAppStatus(`查询编号：${traceId}`, '');
          }
          copyTrace.blur();
        }
        return;
      }
      const rateMore = target.closest('[data-r8-rate-more]');
      if (rateMore) {
        const key = rateMore.dataset.r8RateMore || '';
        const current = Math.max(RATE_TABLE_PAGE_SIZE, Number(viewState.ratePages.get(key) || RATE_TABLE_PAGE_SIZE));
        viewState.ratePages.set(key, current + RATE_TABLE_PAGE_SIZE);
        refreshBoard(scope, `rate-more:${key}`);
        return;
      }
      if (target.closest('[data-r8-other-rooms]')) { viewState.otherRoomsOpen = !viewState.otherRoomsOpen; refreshBoard(scope, `other-rooms:${scope}`); return; }
      if (target.closest('[data-r8-reference-toggle]')) { viewState.referenceOpen = !viewState.referenceOpen; refreshBoard(scope, `reference:${scope}`); return; }
      if (target.closest('[data-r8-info-toggle]')) {
        viewState.infoOpen = !viewState.infoOpen;
        const button = target.closest('[data-r8-info-toggle]');
        button?.setAttribute('aria-expanded', viewState.infoOpen ? 'true' : 'false');
        const panel = board.querySelector('[data-r8-hotel-info-panel]');
        if (panel) panel.hidden = !viewState.infoOpen;
        return;
      }
      if (target.closest('[data-r8-image-open]')) { openImageDialog(target.closest('[data-r8-image-open]')); return; }
      if (target.closest('[data-r8-requery]')) { openRequery(board, target.closest('[data-r8-requery]')); return; }
      if (target.closest('[data-r8-retry-channel]')) { handleRetryChannel(target.closest('[data-r8-retry-channel]')); return; }
      if (!target.closest('button, summary, a, input, select, label')) {
        const rateRow = target.closest('[data-r8-rate-row]');
        if (rateRow) {
          const offerId = rateRow.dataset.r8OfferId || '';
          if (offerId) {
            const key = `offer:${offerId}`;
            if (viewState.detailsOpen.has(key)) viewState.detailsOpen.delete(key); else viewState.detailsOpen.add(key);
            refreshBoard(scope, `rate-details:${offerId}`);
          }
          return;
        }
      }
      return;
    }
    if (target.closest('[data-r8-image-open]')) { openImageDialog(target.closest('[data-r8-image-open]')); }
  }
  function onDocumentToggle(event) {
    const details = event.target;
    if (!(details instanceof HTMLDetailsElement) || !details.matches('details[data-r8-details]')) return;
    const board = details.closest('[data-r8-board]');
    const key = details.getAttribute('data-r8-details') || '';
    if (!board || !key) return;
    const viewState = boardState(board.dataset.r8Board || '');
    if (details.open) viewState.detailsOpen.add(key); else viewState.detailsOpen.delete(key);
  }
  function onDocumentError(event) {
    const image = event.target;
    if (!(image instanceof HTMLImageElement) || !image.matches('img[data-r8-image]')) return;
    const holder = image.closest('.r8-hotel-photo, .r8-candidate-media');
    if (holder) holder.classList.add('is-broken');
    image.style.visibility = 'hidden';
  }

  function syncEntryVisibility() {
    const entry = byId('round8QuoteEntry');
    if (entry) entry.hidden = !feature('ai.use') || !currentUserValue();
    if (!feature('ai.use')) {
      const sheet = byId('round8QuoteSheet');
      if (sheet && !sheet.hidden) closeQuoteForm();
    }
  }
  function resetAllUiForSession() {
    cancelAllLive('账户已切换。', true);
    ui.boards.clear();
    ui.registry.clear();
    ui.messageRegistry.clear();
    ui.messageState.clear();
    ui.lastQuoteTrigger = null;
    removeNewQuoteNotice();
    closeQuoteForm();
    closeImageDialog();
    // clearSessionScopedState() hides the shell but does not repaint the
    // thread. Drop the rendered quote DOM so a signed-out or switched account
    // cannot read internal channel names/commissions from hidden nodes.
    const panel = byId('assistantConversation');
    if (panel) panel.replaceChildren();
  }
  function onConversationSwitch() {
    cancelAllLive('已切换会话，原查询已停止。', true);
    clearAllRound8Selections();
    ui.boards.clear();
    ui.registry.clear();
    ui.messageRegistry.clear();
    ui.messageState.clear();
    removeNewQuoteNotice();
    closeQuoteForm();
    closeImageDialog();
    try {
      if (typeof travelQuote !== 'undefined' && travelQuote) {
        travelQuote = null;
        byId('travelQuoteDialog')?.close();
      }
    } catch {}
  }
  function revokeInternalUi() {
    for (const live of [...ui.live.values()]) {
      if (!live.customerPricing) cancelLive(live, 'permission', true);
    }
    clearAllRound8Selections();
    ui.boards.clear();
    ui.registry.clear();
    ui.messageRegistry.clear();
    ui.messageState.clear();
    closeImageDialog();
    try {
      if (typeof travelQuote !== 'undefined' && travelQuote) {
        travelQuote = null;
        byId('travelQuoteDialog')?.close();
      }
    } catch {}
    if (typeof activeView !== 'undefined' && activeView === 'ai' && typeof renderAssistantConversation === 'function') {
      try { renderAssistantConversation(); } catch {}
    }
  }
  function renderRedactedHistory(entries) {
    const note = entries.map(item => String(item?.note || '').trim()).find(Boolean)
      || '含内部旅行价格、佣金或估值的历史结果已隐藏，请按当前账号权限重新查询。';
    return `<div class="r8-blocked r8-history-redacted" role="status">${icon('shield', 'r8-icon r8-status-icon')}<div><strong>历史报价已隐藏</strong><div class="r8-blocked-copy">${esc(note)} 如需查看最新价格，请重新发送同一查询。</div></div></div>`;
  }
  function installHooks() {
    const previousRender = window.renderAssistantTravelResults;
    window.renderAssistantTravelResults = function (results, context = {}) {
      if (!Array.isArray(results) || !results.length) return typeof previousRender === 'function' ? previousRender.apply(this, arguments) : '';
      const redactedResults = results.filter(item => item && (item.redacted === true || item.travel_history_redacted === true));
      const newHotelResults = results.filter(item => !redactedResults.includes(item) && M.isRound8Result(item));
      const others = results.filter(item => !newHotelResults.includes(item) && !redactedResults.includes(item));
      let hotelHtml = redactedResults.length ? renderRedactedHistory(redactedResults) : '';
      if (newHotelResults.length) hotelHtml += renderHotelResults(newHotelResults, context || {});
      const otherHtml = others.length && typeof previousRender === 'function' ? previousRender.call(this, others, context) : '';
      return `${hotelHtml}${otherHtml}`;
    };
    const previousApply = window.applyFeatureVisibility;
    if (typeof previousApply === 'function') {
      window.applyFeatureVisibility = function () {
        const beforeRaw = ui.lastCanRaw, beforeAi = ui.lastCanAi;
        const result = previousApply.apply(this, arguments);
        const canRaw = feature('travel.raw_price'), canAi = feature('ai.use');
        ui.lastCanRaw = canRaw;
        ui.lastCanAi = canAi;
        syncEntryVisibility();
        if (beforeRaw === true && !canRaw) revokeInternalUi();
        if (beforeAi === true && !canAi) { cancelAllLive('权限已变更。', true); closeQuoteForm(); }
        return result;
      };
    }
    const previousClear = window.clearSessionScopedState;
    if (typeof previousClear === 'function') {
      window.clearSessionScopedState = function () {
        try { resetAllUiForSession(); } catch {}
        return previousClear.apply(this, arguments);
      };
    }
    const previousSwitch = window.switchAssistantConversation;
    if (typeof previousSwitch === 'function') {
      window.switchAssistantConversation = function () {
        const result = previousSwitch.apply(this, arguments);
        try { onConversationSwitch(); } catch {}
        return result;
      };
    }
  }
  function init() {
    installHooks();
    // app.js starts loading the session before this script is evaluated. If
    // its first await resolved early, the saved messages were painted by the
    // legacy renderer; repaint them once so round-8 history uses this board.
    try {
      if (typeof renderAssistantConversation === 'function') renderAssistantConversation();
    } catch {}
    syncEntryVisibility();
    ui.lastCanRaw = feature('travel.raw_price');
    ui.lastCanAi = feature('ai.use');
    document.addEventListener('click', onDocumentClick);
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      const sheet = byId('round8QuoteSheet');
      if (sheet && !sheet.hidden) {
        event.preventDefault();
        closeQuoteForm();
        return;
      }
      if (ui.imageDialog?.open) closeImageDialog();
    });
    document.addEventListener('toggle', onDocumentToggle, true);
    document.addEventListener('error', onDocumentError, true);
    const form = byId('round8QuoteForm');
    form?.addEventListener('submit', handleQuoteFormSubmit);
    const dialog = byId('travelQuoteDialog');
    dialog?.addEventListener('close', () => {
      const trigger = ui.lastQuoteTrigger;
      ui.lastQuoteTrigger = null;
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    });
    const panel = byId('assistantConversation');
    panel?.addEventListener('scroll', () => {
      if (isAtBottom(panel)) hideNewQuoteNotice();
    }, { passive: true });
    window.addEventListener('beforeunload', () => cancelAllLive('页面即将关闭。', true));
  }

  window.Round8QuoteUI = {
    renderHotelResults, renderBoard, renderProgress, openQuoteForm, closeQuoteForm,
    startDirectQuote, cancelAllLive, currentVisibleTravelView,
  };
  window.Round8QuoteEntry = {
    openForm: openQuoteForm, closeForm: closeQuoteForm, startDirectQuote,
  };
  init();
})();
