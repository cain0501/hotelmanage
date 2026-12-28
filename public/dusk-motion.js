(() => {
  'use strict';

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)');
  const reduced = () => reduceMotion.matches;
  const appShell = document.getElementById('appShell');
  const nav = appShell ? appShell.querySelector('.main-nav') : null;
  const marker = document.getElementById('navMarker');

  /* A small, honest clock on the login ticker. */
  const clock = document.getElementById('authClock');
  function updateClock() {
    if (!clock) return;
    const now = new Date();
    clock.dateTime = now.toISOString();
    clock.textContent = now.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  }
  updateClock();
  if (clock) window.setInterval(updateClock, 30000);

  /* Sliding nav marker. It only exists for the main rail; settings and admin keep their own active pill. */
  function updateMarker() {
    if (!nav || !marker) return;
    if (!appShell || appShell.hidden) { marker.style.opacity = '0'; return; }
    const active = nav.querySelector('.nav-item.active');
    if (!active || active.hidden) { marker.style.opacity = '0'; return; }
    marker.style.height = `${active.offsetHeight}px`;
    marker.style.transform = `translate3d(0, ${active.offsetTop}px, 0)`;
    marker.style.opacity = '1';
  }
  if (nav) {
    new MutationObserver(updateMarker).observe(nav, { subtree: true, attributes: true, attributeFilter: ['class', 'hidden'] });
    nav.addEventListener('click', () => {
      window.requestAnimationFrame(updateMarker);
      window.setTimeout(updateMarker, 80);
    });
  }
  if (appShell) {
    new MutationObserver(updateMarker).observe(appShell, { attributes: true, attributeFilter: ['hidden', 'class'] });
  }
  window.addEventListener('resize', () => window.requestAnimationFrame(updateMarker), { passive: true });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(updateMarker).catch(() => {});

  /* Material-style feedback of the click point, always clipped to the control. */
  const rippleSelector = '.button, .nav-item, .travel-book-btn, .page-button, .ai-model-pill, .assistant-history-open, .assistant-draft-artifact';
  document.addEventListener('click', (event) => {
    if (reduced()) return;
    const target = event.target && event.target.closest ? event.target.closest(rippleSelector) : null;
    if (!target || target.disabled) return;
    const rect = target.getBoundingClientRect();
    const size = Math.max(rect.width, rect.height) * 1.9;
    const ripple = document.createElement('span');
    ripple.className = 'dusk-ripple';
    ripple.setAttribute('aria-hidden', 'true');
    ripple.style.width = `${size}px`;
    ripple.style.height = `${size}px`;
    ripple.style.left = `${event.clientX - rect.left}px`;
    ripple.style.top = `${event.clientY - rect.top}px`;
    target.appendChild(ripple);
    const remove = () => ripple.remove();
    ripple.addEventListener('animationend', remove, { once: true });
    window.setTimeout(remove, 750);
  });

  /* Dashboard numbers count up when the view is entered or the data changes. */
  const counterIds = [
    'heroGmv', 'heroMargin', 'receivable', 'payable', 'commissionReceivable',
    'hotelOrders', 'roomNights', 'flightOrders', 'ticketCount', 'platformTotal', 'cityTotal',
  ];
  const counterSelector = counterIds.map((id) => `#${id}`).join(',');
  const counterTargets = counterIds.map((id) => document.getElementById(id)).filter(Boolean);
  const counterSet = new Set(counterTargets);
  const lastCounterText = new WeakMap();
  const animatingCounters = new WeakSet();
  const counterAnimations = new WeakMap();

  function parseCounter(value) {
    const raw = String(value == null ? '' : value).trim();
    if (!raw || /[−-]/.test(raw) || !/\d/.test(raw)) return null;
    const match = raw.match(/^([^\d-]*)([\d,]+(?:\.\d+)?)([^\d]*)$/);
    if (!match) return null;
    const number = Number(match[2].replace(/,/g, ''));
    if (!Number.isFinite(number)) return null;
    return {
      prefix: match[1] || '',
      number,
      suffix: match[3] || '',
      decimals: (match[2].split('.')[1] || '').length,
    };
  }

  function formatCounter(parts, value) {
    const rounded = Number(value.toFixed(parts.decimals));
    return `${parts.prefix}${rounded.toLocaleString('zh-CN', {
      minimumFractionDigits: parts.decimals,
      maximumFractionDigits: parts.decimals,
    })}${parts.suffix}`;
  }

  function startCounter(element, fromValue, toText) {
    const parts = parseCounter(toText);
    if (!parts) { element.textContent = toText; return; }
    if (reduced() || !Number.isFinite(fromValue) || Math.abs(fromValue - parts.number) < 0.0001) {
      element.textContent = toText;
      return;
    }
    const state = { cancelled: false };
    counterAnimations.set(element, state);
    animatingCounters.add(element);
    const duration = 760;
    const startedAt = performance.now();
    const tick = (now) => {
      if (state.cancelled) return;
      const t = Math.min(1, (now - startedAt) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      element.textContent = formatCounter(parts, fromValue + (parts.number - fromValue) * eased);
      if (t < 1) {
        window.requestAnimationFrame(tick);
        return;
      }
      element.textContent = toText;
      animatingCounters.delete(element);
      if (counterAnimations.get(element) === state) counterAnimations.delete(element);
    };
    window.requestAnimationFrame(tick);
  }

  function updateCounter(element) {
    if (!element || !counterSet.has(element) || animatingCounters.has(element)) return;
    const text = element.textContent.trim();
    if (!parseCounter(text)) { lastCounterText.delete(element); return; }
    const previous = lastCounterText.get(element);
    lastCounterText.set(element, text);
    if (previous === text) return;
    const previousParts = previous ? parseCounter(previous) : null;
    const fromValue = previousParts && previousParts.prefix === parseCounter(text).prefix && previousParts.suffix === parseCounter(text).suffix
      ? previousParts.number
      : 0;
    startCounter(element, fromValue, text);
  }

  function isDashboardVisible() {
    const view = document.getElementById('dashboardView');
    return Boolean(appShell && !appShell.hidden && view && view.classList.contains('active'));
  }

  function replayCounters() {
    if (reduced() || !isDashboardVisible()) return;
    counterTargets.forEach((element) => {
      if (animatingCounters.has(element)) return;
      const text = element.textContent.trim();
      if (!parseCounter(text)) return;
      lastCounterText.set(element, text);
      startCounter(element, 0, text);
    });
  }

  if (counterTargets.length) {
    const counterObserver = new MutationObserver((entries) => {
      if (reduced()) return;
      for (const entry of entries) {
        const node = entry.target.nodeType === 1 ? entry.target : entry.target.parentElement;
        const target = node && node.closest ? node.closest(counterSelector) : null;
        if (target) updateCounter(target);
      }
    });
    counterTargets.forEach((element) => {
      element.dataset.duskCount = 'true';
      lastCounterText.set(element, element.textContent.trim());
      counterObserver.observe(element, { characterData: true, childList: true, subtree: true });
    });
  }

  const dashboardView = document.getElementById('dashboardView');
  if (dashboardView) {
    new MutationObserver(() => {
      if (dashboardView.classList.contains('active')) window.setTimeout(replayCounters, 80);
    }).observe(dashboardView, { attributes: true, attributeFilter: ['class'] });
  }
  if (appShell) {
    new MutationObserver(() => {
      if (!appShell.hidden) window.setTimeout(replayCounters, 120);
    }).observe(appShell, { attributes: true, attributeFilter: ['hidden'] });
    appShell.addEventListener('click', (event) => {
      if (event.target && event.target.closest && event.target.closest('[data-view="dashboard"]')) {
        window.setTimeout(replayCounters, 100);
      }
    });
  }
  if (reduceMotion.addEventListener) {
    reduceMotion.addEventListener('change', () => {
      if (!reduced()) return;
      counterTargets.forEach((element) => {
        const state = counterAnimations.get(element);
        if (!state) return;
        state.cancelled = true;
        counterAnimations.delete(element);
        animatingCounters.delete(element);
        const text = lastCounterText.get(element);
        if (text) element.textContent = text;
      });
    });
  }

  /* The one pointer-driven gesture belongs to the login card. */
  const loginCard = document.querySelector('#authShell .auth-card');
  if (loginCard && finePointer.matches) {
    loginCard.addEventListener('pointermove', (event) => {
      if (reduced() || window.innerWidth < 900) return;
      const rect = loginCard.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const x = Math.max(-0.5, Math.min(0.5, (event.clientX - rect.left) / rect.width - 0.5));
      const y = Math.max(-0.5, Math.min(0.5, (event.clientY - rect.top) / rect.height - 0.5));
      loginCard.style.transform = `perspective(900px) rotateX(${(-y * 5).toFixed(2)}deg) rotateY(${(x * 6).toFixed(2)}deg)`;
    });
    loginCard.addEventListener('pointerleave', () => { loginCard.style.transform = ''; });
  }

  /* ECharts reads its text colors from the canvas, so hand it a Dusk theme before any chart is created. */
  function installChartTheme() {
    const echarts = globalThis.echarts;
    if (!echarts || typeof echarts.registerTheme !== 'function' || typeof echarts.init !== 'function') return;
    const style = getComputedStyle(document.documentElement);
    const token = (name) => style.getPropertyValue(name).trim();
    const ink = token('--color-ink');
    const muted = token('--color-muted');
    const line = token('--color-line-soft');
    const rule = token('--color-rule-2');
    const paper = token('--color-paper-2');
    const theme = {
      color: ['--chart-1', '--chart-2', '--chart-3', '--chart-4', '--chart-5', '--chart-6', '--chart-7', '--chart-8'].map(token),
      backgroundColor: 'transparent',
      textStyle: { color: muted, fontFamily: token('--font-body') },
      title: { textStyle: { color: ink } },
      legend: { textStyle: { color: muted } },
      tooltip: {
        backgroundColor: paper,
        borderColor: rule,
        textStyle: { color: ink },
        axisPointer: { lineStyle: { color: rule }, crossStyle: { color: rule } },
      },
      categoryAxis: {
        axisLine: { lineStyle: { color: rule } },
        axisTick: { lineStyle: { color: rule } },
        axisLabel: { color: muted },
        splitLine: { lineStyle: { color: line } },
        nameTextStyle: { color: muted },
      },
      valueAxis: {
        axisLine: { lineStyle: { color: rule } },
        axisTick: { lineStyle: { color: rule } },
        axisLabel: { color: muted },
        splitLine: { lineStyle: { color: line } },
        nameTextStyle: { color: muted },
      },
      logAxis: {
        axisLine: { lineStyle: { color: rule } },
        axisLabel: { color: muted },
        splitLine: { lineStyle: { color: line } },
      },
    };
    echarts.registerTheme('dusk', theme);
    const baseInit = echarts.init;
    echarts.init = function initWithDusk(dom, themeName, opts) {
      return baseInit.call(this, dom, themeName || 'dusk', opts);
    };
  }
  installChartTheme();

  window.requestAnimationFrame(updateMarker);
})();
