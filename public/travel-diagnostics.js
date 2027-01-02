// Round 10 admin-only query diagnostics, offline replay and hotel identity panel.
const travelDiagnostics = (() => {
  const state = {
    container: null,
    traces: [],
    selectedTraceId: '',
    trace: null,
    identities: [],
    history: null,
    filters: { trace_id: '', hotel: '', channel: '', status: '', anomaly: false },
    identitySearch: '',
    identityStatus: '',
    busy: false,
    notice: '',
    replay: null,
    feedback: null,
  };

  const safe = value => (typeof escapeHtml === 'function' ? escapeHtml(value) : String(value ?? ''));
  const isAdmin = () => currentProfile?.role === 'admin';

  async function call(action, payload = {}) {
    if (!isAdmin()) throw new Error('仅专项管理员可用');
    const { data, error } = await supabaseClient.functions.invoke('admin-travel-diagnostics', {
      body: { action, ...payload },
    });
    if (error) throw new Error(error.message || `诊断接口失败（${action}）`);
    if (data?.error) throw new Error(data.error);
    return data?.data;
  }

  function timeText(value) {
    if (!value) return '—';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString('zh-CN', { hour12: false });
  }

  function shortJson(value) {
    try {
      const text = JSON.stringify(value, null, 2);
      return text.length > 4000 ? `${text.slice(0, 3997)}…` : text;
    } catch {
      return String(value ?? '');
    }
  }

  function statusText(status) {
    return ({ ok: '成功', not_found: '未返回', needs_input: '需补充', unavailable: '不可用', disabled: '已停用', error: '失败', not_applicable: '不适用' })[status] || status || '未知';
  }

  function renderSkeleton() {
    return `<div class="section-heading"><div><p class="eyebrow">TRAVEL DIAGNOSTICS</p><h2>AI 查询诊断</h2><p>按查询编号追踪供应商实收、解析、过滤、分组、权限与展示。普通聊天只显示安全查询编号，不开放诊断详情。</p></div><span class="knowledge-page-mark">◎</span></div>
      <section class="panel td-toolbar">
        <div class="td-filters">
          <label>查询编号<input id="tdTraceId" value="${safe(state.filters.trace_id)}" placeholder="trq-..." /></label>
          <label>酒店<input id="tdHotel" value="${safe(state.filters.hotel)}" placeholder="名称 / 城市" /></label>
          <label>渠道<select id="tdChannel"><option value="">全部</option>${['rollinggo','trivago','flybest','directrate','ctrip','mytour'].map(id => `<option value="${id}" ${state.filters.channel === id ? 'selected' : ''}>${id}</option>`).join('')}</select></label>
          <label>状态<select id="tdStatus">${['', 'completed', 'error', 'cancelled'].map(value => `<option value="${value}" ${state.filters.status === value ? 'selected' : ''}>${value || '全部'}</option>`).join('')}</select></label>
          <label class="td-check"><input id="tdAnomaly" type="checkbox" ${state.filters.anomaly ? 'checked' : ''} />只看异常</label>
        </div>
        <div class="td-actions"><button type="button" class="button primary" id="tdRefresh">查询</button><button type="button" class="button quiet" id="tdCleanup">执行过期清理</button></div>
        <p class="td-note" id="tdNotice" role="status">${safe(state.notice)}</p>
      </section>
      <div class="td-layout">
        <section class="panel td-list-panel"><div class="panel-head"><div><p class="eyebrow">TRACES</p><h3>查询记录</h3></div><span class="panel-caption">${state.traces.length} 条</span></div><div class="table-scroll"><table><thead><tr><th>编号 / 时间</th><th>酒店</th><th>入口</th><th>状态</th><th>酒店身份</th></tr></thead><tbody id="tdTraceList">${renderTraceRows()}</tbody></table></div></section>
        <section class="panel td-detail-panel" id="tdDetail">${renderTraceDetail()}</section>
      </div>
      <section class="panel td-identity-panel">
        <div class="panel-head"><div><p class="eyebrow">HOTEL IDENTITY</p><h3>酒店渠道身份与复用</h3><p class="panel-caption">这里只读展示匹配状态、来源与验证时间；编号字段仅服务端可信流程可写入。道旅/积分已有标识照常展示，未提供的渠道不猜填。未确认编号留存许可时不会自动保存。</p></div>
          <div class="td-inline-filters"><input id="tdIdentitySearch" value="${safe(state.identitySearch)}" placeholder="酒店 / 账号" /><select id="tdIdentityStatus"><option value="">全部状态</option>${['verified','pending_confirmation','suspended','unverified'].map(value => `<option value="${value}" ${state.identityStatus === value ? 'selected' : ''}>${value}</option>`).join('')}</select><button type="button" class="button quiet" id="tdIdentityRefresh">刷新</button></div>
        </div>
        <div class="table-scroll"><table><thead><tr><th>账号 / 酒店</th><th>城市</th><th>FlyBest / Sabre</th><th>道旅 / 积分标识</th><th>匹配状态</th><th>来源 / 验证时间</th><th>操作</th></tr></thead><tbody id="tdIdentityList">${renderIdentityRows()}</tbody></table></div>
        <div id="tdIdentityHistory">${renderHistory()}</div>
      </section>`;
  }

  function renderTraceRows() {
    if (!state.traces.length) return '<tr><td colspan="5"><div class="empty-state">暂无查询诊断记录</div></td></tr>';
    return state.traces.map(trace => {
      const query = trace.query || {};
      const selected = trace.trace_id === state.selectedTraceId;
      const role = trace.permission_snapshot?.customer_view ? (trace.permission_snapshot?.role === 'vip' ? 'VIP' : '普通用户') : '内部';
      return `<tr class="td-trace-row${selected ? ' is-selected' : ''}${trace.anomaly ? ' is-anomaly' : ''}" data-td-trace="${safe(trace.trace_id)}">
        <td><button type="button" class="td-link" data-td-open="${safe(trace.trace_id)}">${safe(trace.trace_id)}</button><small>${safe(timeText(trace.started_at))} · ${safe(trace.duration_ms)}ms</small></td>
        <td>${safe(query.hotel_name || '—')}<small>${safe([query.city, query.check_in, query.check_out].filter(Boolean).join(' · '))}</small></td>
        <td>${safe(trace.entry)} · ${role}${trace.parent_trace_id ? `<small>关联 ${safe(trace.parent_trace_id)}</small>` : ''}</td>
        <td><span class="td-chip td-status-${safe(trace.status)}">${safe(trace.status)}</span>${trace.anomaly ? '<span class="td-chip is-warn">异常</span>' : ''}<small>${(trace.result_summary?.row_summaries || []).length} 个渠道 · ${safe(trace.result_summary?.offer_sources ?? 0)} 条来源</small></td>
        <td>${safe(trace.decision?.identity_match_source || '未知')}<small>${trace.sample_allowed ? '含可重放样本' : '仅脱敏元数据'}</small></td>
      </tr>`;
    }).join('');
  }

  function renderTraceDetail() {
    if (!state.trace) return '<div class="empty-state">从左侧选择一条查询编号，查看时间线、逐条报价去向与离线重放。</div>';
    const trace = state.trace.trace;
    const channels = state.trace.channels || [];
    const offers = state.trace.offers || [];
    const displays = state.trace.displays || [];
    const alerts = state.trace.alerts || [];
    const replay = state.replay;
    return `<div class="td-detail-head"><div><p class="eyebrow">TRACE</p><h3>${safe(trace.trace_id)}</h3><p class="panel-caption">入口 ${safe(trace.entry)} · ${safe(timeText(trace.started_at))} · ${safe(trace.duration_ms)}ms · ${safe(trace.status)} · ${safe(trace.tool_name || '直接报价')}</p></div>
      <div class="td-actions"><button type="button" class="button quiet" data-td-copy="${safe(trace.trace_id)}">复制编号</button><button type="button" class="button quiet" data-td-export="${safe(trace.trace_id)}">导出 JSON</button><button type="button" class="button quiet danger" data-td-delete="${safe(trace.trace_id)}">删除</button></div></div>
      <div class="td-detail-scroll">
        <section class="td-section"><h4>查询与权限快照</h4><div class="td-kv">${Object.entries(trace.query || {}).map(([key, value]) => `<span><b>${safe(key)}</b>${safe(Array.isArray(value) ? value.join('、') : value)}</span>`).join('')}<span><b>权限</b>${safe(trace.permission_snapshot?.customer_view ? (trace.permission_snapshot?.customer_points_view ? 'VIP 对客视图（积分可见）' : '对客视图') : '内部视图')}</span><span><b>保留至</b>${safe(timeText(trace.retention_until))}</span><span><b>样本</b>${safe(trace.sample_storage)}${trace.sample_retention_until ? ` · ${safe(timeText(trace.sample_retention_until))}` : ''}</span><span><b>父查询</b>${safe(trace.parent_trace_id || '无')}</span></div></section>
        <section class="td-section"><h4>渠道与身份事件</h4><div class="table-scroll"><table><thead><tr><th>渠道</th><th>角色</th><th>状态</th><th>缓存/回源</th><th>上游声明 / 实收</th><th>耗时</th><th>说明</th></tr></thead><tbody>${channels.map(channel => `<tr><td>${safe(channel.channel_label || channel.channel_id)}<small>${safe(channel.channel_id)}</small></td><td>${safe(channel.role || '—')}</td><td>${safe(statusText(channel.status))}${channel.error_code ? `<small>${safe(channel.error_code)}</small>` : ''}</td><td>${channel.cache_hit ? `价格缓存命中${channel.cache_source_trace_id ? `<small>来源 ${safe(channel.cache_source_trace_id)}</small>` : ''}` : (channel.requested ? '真实回源' : '—')}</td><td>${channel.upstream_declared_rows ?? '—'} / ${channel.upstream_received_rows ?? '—'}${channel.upstream_truncated ? ' · 上游截断' : ''}</td><td>${channel.latency_ms ?? '—'}ms</td><td>${safe(channel.message || '')}<small>${channel.identity_lookup ? `辅助/身份来源：${safe(channel.identity_lookup)}` : ''}</small></td></tr>`).join('') || '<tr><td colspan="7">没有渠道层记录</td></tr>'}</tbody></table></div></section>
        <section class="td-section"><h4>报价逐条去向 <small>${offers.length} 个来源块</small></h4>
          <p class="td-note">“未知”表示没有客户端回执，不等于用户看过。相似方案可折叠但不会删除来源行。</p>
          <div class="table-scroll td-offer-scroll"><table><thead><tr><th>来源行 / 原始序号</th><th>渠道</th><th>解析</th><th>归类</th><th>可见性</th><th>筛选/消失原因</th><th>分组/页码</th><th>模型引用</th><th>实际展示</th><th>价格与方案</th></tr></thead><tbody>${offers.map(offer => `<tr class="${/pending|unknown|unbookable/.test(offer.parse_status || '') ? 'is-anomaly' : ''}">
            <td><code>${safe(offer.source_row_id || '—')}</code><small>#${offer.raw_index ?? '—'}</small></td>
            <td>${safe(offer.channel_id)}</td>
            <td>${safe(offer.parse_status || 'parsed')}<small>${safe((offer.parse_reasons || []).join('、'))}</small></td>
            <td>${safe(offer.classification || offer.price_kind)}</td>
            <td>${offer.visibility_internal ? '内部可见' : '内部不可见'}${offer.visibility_customer ? ' · 对客可见' : ' · 对客不可见'}</td>
            <td>${safe((offer.filter_reasons || []).join('、') || '—')}</td>
            <td>${offer.group_representative ? '代表' : '组员'}<small>第 ${offer.page ?? '—'} 页</small></td>
            <td>${offer.model_referenced ? '已引用' : '未引用'}</td>
            <td>${offer.display_status === 'rendered' ? '已回执渲染' : offer.display_status === 'not_rendered' ? '未渲染' : '未知（无回执）'}</td>
            <td>${safe(offer.room_name || '—')}<small>${safe([offer.rate_plan_name, offer.total_price, offer.currency].filter(Boolean).join(' · '))}</small><details><summary>字段依据</summary><pre>${safe(shortJson(offer.field_basis || {}))}</pre></details></td>
          </tr>`).join('') || '<tr><td colspan="10">没有报价来源行</td></tr>'}</tbody></table></div>
        </section>
        <section class="td-section"><h4>模型引用与客户端回执</h4><p class="td-note">模型引用：${safe((trace.model_referenced_offer_ids || []).join('、') || '无')}</p>${displays.length ? displays.map(receipt => `<div class="td-receipt"><strong>${safe(receipt.source)} · ${safe(timeText(receipt.received_at))}</strong><span>实际渲染 ${(receipt.rendered_offer_ids || []).length} 条 · 第 ${receipt.page} 页</span><details><summary>展开 ID 与筛选</summary><pre>${safe(shortJson({ rendered_offer_ids: receipt.rendered_offer_ids, filters: receipt.filters, collapsed_groups: receipt.collapsed_groups }))}</pre></details></div>`).join('') : '<p class="td-note">没有客户端回执：展示状态未知，不把服务端下发当成用户看过。</p>'}</section>
        <section class="td-section"><h4>标记与离线重放</h4><div class="td-actions"><button type="button" class="button quiet" data-td-feedback="misclassified">标记误归类</button><button type="button" class="button quiet" data-td-feedback="missing_benefit">标记遗漏权益</button><button type="button" class="button quiet" data-td-feedback="wrong_merge">标记错误合并</button><button type="button" class="button primary" id="tdReplay">离线重放</button><button type="button" class="button quiet" id="tdSaveSample">保存为本地测试样本</button></div>
          ${alerts.length ? `<ul class="td-alert-list">${alerts.map(alert => `<li><strong>${safe(alert.kind)}</strong> ${safe(alert.message || '')}<small>${safe(timeText(alert.created_at))}</small></li>`).join('')}</ul>` : ''}
          ${state.feedback ? `<p class="td-note" role="status">${safe(state.feedback)}</p>` : ''}
          ${replay ? `<div class="td-replay"><h5>重放差异 ${safe(replay.fixed_at)}</h5><p class="td-note">${safe(replay.note || '')}</p>${(replay.limitations || []).length ? `<p class="td-warn">重放限制：${safe(replay.limitations.join('；'))}</p>` : ''}<div class="td-replay-summary">${['added','removed','changed','before_offers','after_offers'].map(key => `<span><b>${safe(key)}</b>${safe(replay.diff?.summary?.[key] ?? '—')}</span>`).join('')}</div>${(replay.diff?.channel_differences || []).filter(channel => (channel.added || []).length || (channel.removed || []).length || (channel.changed || []).length || channel.before_status !== channel.after_status || channel.before_count !== channel.after_count).map(channel => `<details open><summary>${safe(channel.channel_id || channel.channel_label || '渠道')}：${channel.before_status} ${channel.before_count} → ${channel.after_status} ${channel.after_count}</summary><pre>${safe(shortJson({ added: channel.added, removed: channel.removed, changed: channel.changed }))}</pre></details>`).join('') || '<p class="td-note">渠道行数、状态和字段均无差异。</p>'}</div>` : ''}
        </section>
      </div>`;
  }

  function renderIdentityRows() {
    const rows = state.identities.filter(row => {
      if (!isAdmin()) return false;
      if (state.identityStatus && String(row.sabre_identity_status || 'unverified') !== state.identityStatus) return false;
      const search = state.identitySearch.trim().toLowerCase();
      if (search && ![row.hotel_name, row.hotel_name_en, row.city, row.owner_email, row.owner_name, row.match_key].join(' ').toLowerCase().includes(search)) return false;
      return true;
    });
    if (!rows.length) return '<tr><td colspan="7"><div class="empty-state">暂无匹配的酒店身份资料</div></td></tr>';
    return rows.map(row => {
      const status = row.sabre_identity_status || 'unverified';
      const codes = [row.chain_code, row.hotel_code].filter(Boolean).join(' ');
      return `<tr class="${status === 'pending_confirmation' ? 'is-anomaly' : ''}">
        <td><strong>${safe(row.hotel_name || row.hotel_name_en || '—')}</strong><small>${safe(row.owner_email || row.owner_name || row.user_id)}</small></td>
        <td>${safe(row.city || '—')}<small>${safe(row.country_code || '')}</small></td>
        <td>${codes ? `<code>${safe(codes)}</code>` : '<span class="td-muted">未保存</span>'}<small>${row.sabre_identity_aid ? `MyTour AID ${safe(row.sabre_identity_aid)}` : ''} ${row.sabre_code ? safe(row.sabre_code) : ''}</small></td>
        <td>${row.directrate_hotel_code ? `积分 ${safe(row.directrate_hotel_code)}` : '积分未填'}${row.loyalty_program ? ` · ${safe(row.loyalty_program)}` : ''}<small>道旅 ${safe(row.provider_id || '—')} · 积分${safe(row.points_eligibility || 'unknown')} / 权益${safe(row.perks_eligibility || 'unknown')}</small></td>
        <td><span class="td-chip td-id-${safe(status)}">${safe(status)}</span>${row.sabre_manual_lock ? '<span class="td-chip">人工锁定</span>' : ''}<small>${safe(row.sabre_validation_note || '')}</small></td>
        <td>${safe(row.sabre_identity_source || '—')}<small>${row.sabre_verified_at ? `验证 ${safe(timeText(row.sabre_verified_at))}` : '尚无验证时间'} · v${safe(row.identity_version || 1)}</small></td>
        <td class="td-row-actions"><button type="button" class="button quiet" data-td-identity-history="${safe(row.user_id)}" data-td-match-key="${safe(row.match_key)}">历史</button><button type="button" class="button quiet" data-td-identity-action="lock" data-td-user="${safe(row.user_id)}" data-td-match-key="${safe(row.match_key)}" ${row.sabre_manual_lock ? 'hidden' : ''}>锁定</button><button type="button" class="button quiet" data-td-identity-action="unlock" data-td-user="${safe(row.user_id)}" data-td-match-key="${safe(row.match_key)}" ${row.sabre_manual_lock ? '' : 'hidden'}>解锁</button><button type="button" class="button quiet" data-td-identity-action="confirm" data-td-user="${safe(row.user_id)}" data-td-match-key="${safe(row.match_key)}">确认/复核</button><button type="button" class="button quiet" data-td-identity-action="correct" data-td-user="${safe(row.user_id)}" data-td-match-key="${safe(row.match_key)}">纠正</button><button type="button" class="button quiet" data-td-identity-action="suspend" data-td-user="${safe(row.user_id)}" data-td-match-key="${safe(row.match_key)}">暂停</button><button type="button" class="button quiet danger" data-td-identity-action="unbind" data-td-user="${safe(row.user_id)}" data-td-match-key="${safe(row.match_key)}">解绑</button></td>
      </tr>`;
    }).join('');
  }

  function renderHistory() {
    const history = state.history;
    if (!history) return '';
    return `<div class="td-history"><div class="panel-head"><h4>身份变更历史 · ${safe(history.match_key)}</h4><button type="button" class="button quiet" id="tdCloseHistory">关闭</button></div><div class="table-scroll"><table><thead><tr><th>时间</th><th>变更</th><th>旧编码</th><th>新编码</th><th>状态 / 来源</th><th>备注</th></tr></thead><tbody>${(history.rows || []).map(item => `<tr><td>${safe(timeText(item.changed_at))}</td><td>${safe(item.change_type)}${item.changed_by ? `<small>管理员 ${safe(item.changed_by)}</small>` : '<small>自动</small>'}</td><td>${safe([item.previous_chain_code, item.previous_hotel_code].filter(Boolean).join(' ') || '—')}</td><td>${safe([item.new_chain_code, item.new_hotel_code].filter(Boolean).join(' ') || '—')}</td><td>${safe(item.new_status)}<small>${safe(item.source)}</small></td><td>${safe(item.note || '')}<small>${safe(item.trace_id || '')}</small></td></tr>`).join('') || '<tr><td colspan="6">暂无变更历史</td></tr>'}</tbody></table></div></div>`;
  }

  function paint(message = '') {
    if (!state.container) return;
    if (message) state.notice = message;
    const scroll = state.container.querySelector('.td-detail-scroll')?.scrollTop || 0;
    state.container.innerHTML = renderSkeleton();
    const detailScroll = state.container.querySelector('.td-detail-scroll');
    if (detailScroll) detailScroll.scrollTop = scroll;
  }

  async function loadTraces() {
    const data = await call('list_traces', { ...state.filters, limit: 100 });
    state.traces = data?.traces || [];
  }

  async function loadIdentities() {
    const data = await call('list_identities', { search: state.identitySearch, status: state.identityStatus });
    state.identities = data?.identities || [];
  }

  async function openTrace(traceId) {
    state.selectedTraceId = traceId;
    state.replay = null;
    state.feedback = '';
    state.trace = await call('get_trace', { trace_id: traceId });
    paint();
  }

  async function refreshAll() {
    if (state.busy) return;
    state.busy = true;
    try {
      await Promise.all([loadTraces(), loadIdentities()]);
      if (state.selectedTraceId && !state.traces.some(item => item.trace_id === state.selectedTraceId)) {
        state.selectedTraceId = '';
        state.trace = null;
      }
      paint();
    } catch (error) {
      state.notice = error instanceof Error ? error.message : '诊断读取失败';
      paint();
    } finally {
      state.busy = false;
    }
  }

  function bind() {
    const container = state.container;
    if (!container || container.dataset.tdBound === 'true') return;
    container.dataset.tdBound = 'true';
    container.addEventListener('click', async event => {
      const target = event.target.closest('button,a');
      if (!target) return;
      const notice = message => { state.notice = message; paint(); };
      try {
        if (target.id === 'tdRefresh') {
          state.filters = {
            trace_id: container.querySelector('#tdTraceId')?.value.trim() || '',
            hotel: container.querySelector('#tdHotel')?.value.trim() || '',
            channel: container.querySelector('#tdChannel')?.value || '',
            status: container.querySelector('#tdStatus')?.value || '',
            anomaly: container.querySelector('#tdAnomaly')?.checked === true,
          };
          state.busy = false;
          await refreshAll();
          return;
        }
        if (target.id === 'tdIdentityRefresh') {
          state.identitySearch = container.querySelector('#tdIdentitySearch')?.value.trim() || '';
          state.identityStatus = container.querySelector('#tdIdentityStatus')?.value || '';
          await loadIdentities();
          state.busy = false;
          paint();
          return;
        }
        if (target.id === 'tdCleanup') {
          if (!window.confirm('将按保留期限清理过期诊断元数据、样本与关联回执，是否继续？')) return;
          const data = await call('cleanup', {});
          notice(`清理完成：${JSON.stringify(data)}`);
          await loadTraces();
          paint();
          return;
        }
        const open = target.closest('[data-td-open]')?.dataset.tdOpen;
        if (open) { await openTrace(open); return; }
        const copy = target.closest('[data-td-copy]')?.dataset.tdCopy;
        if (copy) {
          await navigator.clipboard?.writeText(copy);
          notice(`已复制查询编号 ${copy}`);
          return;
        }
        const remove = target.closest('[data-td-delete]')?.dataset.tdDelete;
        if (remove) {
          if (!window.confirm(`确定删除 ${remove} 及其关联诊断明细吗？`)) return;
          await call('delete_trace', { trace_id: remove });
          state.selectedTraceId = '';
          state.trace = null;
          await loadTraces();
          notice('已删除并写入审计日志');
          return;
        }
        const exportId = target.closest('[data-td-export]')?.dataset.tdExport;
        if (exportId) {
          const data = await call('export_trace', { trace_id: exportId });
          const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
          const link = document.createElement('a');
          link.href = URL.createObjectURL(blob);
          link.download = `${exportId}.json`;
          link.click();
          setTimeout(() => URL.revokeObjectURL(link.href), 2000);
          notice('已经脱敏导出并写入审计日志。请勿把含未获许可供应商样本的文件上传或提交。');
          return;
        }
        if (target.id === 'tdReplay') {
          target.disabled = true;
          const data = await call('replay_trace', { trace_id: state.selectedTraceId });
          state.replay = data;
          state.feedback = '离线重放完成：未发送供应商/模型请求，未写订单、缓存、渠道统计或酒店身份资料。';
          paint();
          return;
        }
        const feedback = target.closest('[data-td-feedback]')?.dataset.tdFeedback;
        if (feedback) {
          const note = window.prompt('请填写误归类/遗漏权益/错误合并的简短说明（将进入脱敏标记）：', '') || '';
          await call('classify_trace', { trace_id: state.selectedTraceId, category: feedback, note });
          state.trace = await call('get_trace', { trace_id: state.selectedTraceId });
          state.feedback = '已记录标记；请审核脱敏后另存为测试样本。';
          paint();
          return;
        }
        if (target.id === 'tdSaveSample') {
          const data = await call('save_replay_sample', {
            trace_id: state.selectedTraceId,
            name: state.selectedTraceId,
            redaction_reviewed: true,
          });
          state.feedback = `已保存本地重放样本 ${data?.id || ''}（7 天自动过期）。`;
          paint();
          return;
        }
        const history = target.closest('[data-td-identity-history]');
        if (history) {
          const data = await call('identity_history', {
            user_id: history.dataset.tdIdentityHistory,
            match_key: history.dataset.tdMatchKey,
          });
          state.history = {
            match_key: history.dataset.tdMatchKey,
            rows: data?.history || [],
          };
          paint();
          return;
        }
        if (target.id === 'tdCloseHistory') {
          state.history = null;
          paint();
          return;
        }
        const actionButton = target.closest('[data-td-identity-action]');
        if (actionButton) {
          const operation = actionButton.dataset.tdIdentityAction;
          const payload = {
            user_id: actionButton.dataset.tdUser,
            match_key: actionButton.dataset.tdMatchKey,
            operation,
          };
          if (operation === 'correct') {
            const chain = window.prompt('Sabre 连锁码（2-3 位），例如 MC：', '');
            if (!chain) return;
            const hotel = window.prompt('Sabre 酒店编号（保留前导零），例如 00123：', '');
            if (!hotel) return;
            payload.chain_code = chain.trim();
            payload.hotel_code = hotel.trim();
          }
          if (['suspend', 'unbind', 'correct'].includes(operation)) {
            payload.note = window.prompt('请填写管理员备注（可留空）：', '') || '';
          }
          if (!window.confirm(`确定对这条酒店身份执行“${operation}”吗？管理员手动确认优先，自动流程不会覆盖。`)) return;
          const data = await call('identity_action', payload);
          await loadIdentities();
          state.notice = `身份操作完成：${data?.action || operation}（${data?.reason || ''}）`;
          paint();
          return;
        }
      } catch (error) {
        state.notice = error instanceof Error ? error.message : '操作未完成';
        paint();
      }
    });
  }

  function render() {
    const container = byId('travelDiagnosticsView');
    if (!container) return;
    state.container = container;
    if (!isAdmin()) {
      container.innerHTML = '<section class="panel"><div class="empty-state">仅专项管理员可以查看查询诊断。</div></section>';
      return;
    }
    container.innerHTML = renderSkeleton();
    bind();
    if (!state.traces.length && !state.busy) {
      void refreshAll();
    }
  }

  return { render };
})();
