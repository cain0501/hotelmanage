(function () {
  'use strict';
  if (window.__shayinExchangeRatesLoaded) return;
  window.__shayinExchangeRatesLoaded = true;

  const panel = document.getElementById('exchangeRatePanel');
  if (!panel) return;
  const list = document.getElementById('exchangeRateList');
  const summary = document.getElementById('exchangeRateSummary');
  const statusNode = document.getElementById('exchangeRateStatus');
  const dirtyNode = document.getElementById('exchangeRateDirty');
  const saveButton = document.getElementById('saveExchangeRates');
  const refreshButton = document.getElementById('refreshExchangeRates');

  const state = {
    rates: [],
    drafts: new Map(),
    loaded: false,
    loading: false,
    saving: false,
    refreshing: false,
    dirty: false,
    schemaReady: true,
    schemaMessage: '',
    baseCurrency: 'CNY',
    provider: '',
    lastUpdatedAt: null,
    lastOnlineUpdatedAt: null,
  };

  const SOURCE_LABELS = { seed: '初始快照', manual: '手动保存', online: '在线更新', unset: '未设置' };
  const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  const byId = id => document.getElementById(id);

  function adminNow() {
    return Boolean(currentProfile && currentProfile.role === 'admin' && currentUser && supabaseClient);
  }

  function setStatus(message, kind = '') {
    if (!statusNode) return;
    statusNode.textContent = String(message || '');
    statusNode.className = `ai-status exchange-rate-status ${kind || ''}`.trim();
  }

  function formatDateTime(value) {
    if (!value) return '—';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return date.toLocaleString('zh-CN', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false,
    }).replace(/\//g, '-');
  }

  function rateInputValue(value) {
    if (value === null || value === undefined || value === '') return '';
    const number = Number(value);
    if (!Number.isFinite(number)) return '';
    return String(Number(number.toFixed(8)));
  }

  function applyData(data, { resetDrafts = true } = {}) {
    state.rates = Array.isArray(data?.rates) ? data.rates : [];
    state.schemaReady = data?.schemaReady !== false;
    state.schemaMessage = String(data?.schemaMessage || '');
    state.baseCurrency = String(data?.baseCurrency || 'CNY');
    state.provider = String(data?.provider || '');
    state.lastUpdatedAt = data?.lastUpdatedAt || null;
    state.lastOnlineUpdatedAt = data?.lastOnlineUpdatedAt || null;
    if (resetDrafts) {
      state.drafts.clear();
      for (const rate of state.rates) state.drafts.set(rate.currency_code, rateInputValue(rate.cny_per_unit));
      state.dirty = false;
    }
    state.loaded = true;
    render();
  }

  async function callRates(action, payload = {}) {
    if (!adminNow()) throw new Error('仅管理员可以查看和修改系统汇率');
    const { data: sessionData, error: sessionError } = await supabaseClient.auth.getSession();
    if (sessionError || !sessionData?.session?.access_token) throw new Error('登录状态已过期，请重新登录');
    let response;
    try {
      response = await fetch(`${SUPABASE_URL}/functions/v1/exchange-rates`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${sessionData.session.access_token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...payload }),
      });
    } catch (error) {
      throw new Error(`无法连接汇率设置接口：${error instanceof Error ? error.message : '网络错误'}`);
    }
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `汇率设置接口返回 HTTP ${response.status}（请确认已部署 exchange-rates）`);
    return result.data || {};
  }

  function updateButtons() {
    const busy = state.loading || state.saving || state.refreshing;
    const available = state.loaded && state.schemaReady && adminNow();
    if (saveButton) saveButton.disabled = !available || state.saving || state.refreshing || !state.dirty;
    if (refreshButton) refreshButton.disabled = !available || state.saving || state.refreshing;
    panel.querySelectorAll('input[data-fx-code]').forEach(input => { input.disabled = !available || state.saving || state.refreshing; });
    if (dirtyNode) {
      dirtyNode.textContent = !state.loaded
        ? '正在读取汇率…'
        : !state.schemaReady
          ? '汇率表尚未建立，保存和在线更新暂不可用。'
          : state.dirty
            ? '有未保存的手动汇率，请保存后再用于新查询。'
            : '当前使用服务端已保存的汇率。';
      dirtyNode.className = `exchange-rate-dirty${state.dirty ? ' is-dirty' : ''}`;
    }
  }

  function renderSummary() {
    if (!summary) return;
    const formula = `<span class="is-formula">换算规则：<b>1 单位外币 = 人民币金额</b>；人民币为基准。</span>`;
    const updated = state.lastUpdatedAt
      ? `<span>最近更新：<b>${esc(formatDateTime(state.lastUpdatedAt))}</b>（北京时间）</span>`
      : '';
    const online = state.lastOnlineUpdatedAt
      ? `<span>在线快照：<b>${esc(formatDateTime(state.lastOnlineUpdatedAt))}</b></span>`
      : '<span>在线快照：尚未通过一键更新写入</span>';
    const provider = state.provider ? `<span>在线来源：<b>${esc(state.provider)}</b></span>` : '';
    const warning = state.schemaReady ? '' : `<span class="is-warn">${esc(state.schemaMessage || '汇率表不可用')}</span>`;
    summary.innerHTML = `${formula}${updated}${online}${provider}${warning}`;
  }

  function renderRates() {
    if (!list) return;
    if (!state.rates.length) {
      list.innerHTML = `<div class="ai-status">${state.loading ? '正在读取汇率…' : '尚未读取汇率。'}</div>`;
      return;
    }
    list.innerHTML = state.rates.map(rate => {
      const value = state.drafts.has(rate.currency_code) ? state.drafts.get(rate.currency_code) : rateInputValue(rate.cny_per_unit);
      const source = SOURCE_LABELS[rate.source] || SOURCE_LABELS.unset;
      const stamp = rate.source_updated_at || rate.updated_at;
      const stampHtml = stamp ? ` · ${esc(formatDateTime(stamp))}` : '';
      return `<label class="exchange-rate-item" for="exchangeRate_${esc(rate.currency_code)}">
        <span class="exchange-rate-item-head">
          <span><span class="exchange-rate-code">${esc(rate.currency_code)}</span><span class="exchange-rate-name">${esc(rate.currency_name || '')}</span></span>
          <span class="exchange-rate-source">${esc(source)}${stampHtml}</span>
        </span>
        <span class="exchange-rate-input">
          <input id="exchangeRate_${esc(rate.currency_code)}" data-fx-code="${esc(rate.currency_code)}" type="number" inputmode="decimal" min="0.000001" step="0.000001" autocomplete="off" value="${esc(value)}" aria-label="${esc(rate.currency_name || rate.currency_code)} 兑人民币汇率" />
          <span>CNY<br />/ 1 ${esc(rate.currency_code)}</span>
        </span>
      </label>`;
    }).join('');
  }

  function render() {
    renderSummary();
    renderRates();
    updateButtons();
  }

  async function loadRates() {
    if (!adminNow() || state.loading || state.saving || state.refreshing) return;
    state.loading = true;
    setStatus('正在读取汇率…');
    updateButtons();
    try {
      const data = await callRates('list');
      if (!adminNow()) return;
      applyData(data, { resetDrafts: true });
      setStatus(state.schemaReady ? '' : (data.schemaMessage || '汇率表尚未建立'), state.schemaReady ? '' : 'error');
    } catch (error) {
      setStatus(error instanceof Error ? error.message : '汇率读取失败', 'error');
    } finally {
      state.loading = false;
      state.loaded = true;
      updateButtons();
      renderRates();
    }
  }

  function collectManualRates() {
    for (const rate of state.rates) {
      const raw = state.drafts.get(rate.currency_code);
      const num = Number(raw);
      if (!Number.isFinite(num) || num <= 0) throw new Error(`${rate.currency_code} 的汇率必须是大于 0 的有效数字`);
      rate.cny_per_unit = num;
      state.drafts.set(rate.currency_code, raw);
    }
    return state.rates.map(rate => ({ currency_code: rate.currency_code, cny_per_unit: Number(rate.cny_per_unit) }));
  }

  async function saveManualRates() {
    if (!adminNow() || state.saving || state.refreshing) return;
    let rates;
    try {
      rates = collectManualRates();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : '汇率填写不完整', 'error');
      return;
    }
    state.saving = true;
    setStatus('正在保存手动汇率…');
    updateButtons();
    try {
      const data = await callRates('save', { rates });
      if (!adminNow()) return;
      applyData(data, { resetDrafts: true });
      setStatus('手动汇率已保存，后续新查询会按新汇率显示人民币参考。', 'success');
    } catch (error) {
      setStatus(error instanceof Error ? error.message : '汇率保存失败', 'error');
    } finally {
      state.saving = false;
      updateButtons();
    }
  }

  async function refreshOnlineRates() {
    if (!adminNow() || state.saving || state.refreshing) return;
    if (!window.confirm('将联网获取最新汇率并覆盖当前所有手动汇率，继续吗？')) return;
    state.refreshing = true;
    setStatus('正在获取在线汇率…');
    updateButtons();
    try {
      const data = await callRates('refresh');
      if (!adminNow()) return;
      applyData(data, { resetDrafts: true });
      setStatus('在线汇率已更新，后续新查询会按新汇率显示人民币参考。', 'success');
    } catch (error) {
      setStatus(error instanceof Error ? error.message : '在线汇率更新失败，现有汇率未修改', 'error');
    } finally {
      state.refreshing = false;
      updateButtons();
    }
  }

  list?.addEventListener('input', event => {
    const input = event.target.closest?.('input[data-fx-code]');
    if (!input) return;
    state.drafts.set(input.dataset.fxCode, input.value);
    state.dirty = true;
    updateButtons();
  });
  saveButton?.addEventListener('click', saveManualRates);
  refreshButton?.addEventListener('click', refreshOnlineRates);

  if (typeof window.showView === 'function') {
    const previousShowView = window.showView;
    window.showView = function (view) {
      const result = previousShowView.apply(this, arguments);
      if (view === 'settings' && adminNow() && !state.loaded && !state.loading) loadRates();
      return result;
    };
  }
  if (typeof window.applyFeatureVisibility === 'function') {
    const previousApplyFeatureVisibility = window.applyFeatureVisibility;
    window.applyFeatureVisibility = function () {
      const result = previousApplyFeatureVisibility.apply(this, arguments);
      if (adminNow()) {
        if (typeof activeView === 'string' && activeView === 'settings' && !state.loaded && !state.loading) loadRates();
      }
      return result;
    };
  }
  if (adminNow() && typeof activeView === 'string' && activeView === 'settings') loadRates();
  updateButtons();
})();
