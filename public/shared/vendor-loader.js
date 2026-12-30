(function (global) {
  'use strict';

  const manifest = Object.freeze({
    xlsx: Object.freeze({ src: 'vendor/xlsx/xlsx.full.min.js', globalName: 'XLSX', label: 'Excel 解析组件' }),
    mammoth: Object.freeze({ src: 'vendor/mammoth/mammoth.browser.min.js', globalName: 'mammoth', label: 'Word 解析组件' }),
    echarts: Object.freeze({ src: 'vendor/echarts/echarts.min.js', globalName: 'echarts', label: '图表组件' }),
  });
  const pending = new Map();

  const isReady = name => {
    const entry = manifest[name];
    return Boolean(entry && global[entry.globalName]);
  };

  const resolveSrc = (name, baseUri) => {
    const entry = manifest[name];
    if (!entry) return '';
    try {
      return new URL(entry.src, baseUri || global.document?.baseURI || global.location?.href || 'http://localhost/').href;
    } catch {
      return entry.src;
    }
  };

  const ensure = (name, options = {}) => {
    const entry = manifest[name];
    if (!entry) return Promise.reject(new Error(`未知前端组件：${name}`));
    if (isReady(name)) return Promise.resolve(global[entry.globalName]);
    if (pending.has(name)) return pending.get(name);
    const doc = options.document || global.document;
    if (!doc || typeof doc.createElement !== 'function') {
      return Promise.reject(new Error('当前环境无法加载前端组件'));
    }

    const promise = new Promise((resolveLoad, rejectLoad) => {
      const script = doc.createElement('script');
      script.src = resolveSrc(name, options.baseUri);
      script.async = true;
      if (script.dataset) script.dataset.vendor = name;
      else if (typeof script.setAttribute === 'function') script.setAttribute('data-vendor', name);
      let settled = false;
      const finish = error => {
        if (settled) return;
        settled = true;
        script.onload = null;
        script.onerror = null;
        if (!error && isReady(name)) {
          resolveLoad(global[entry.globalName]);
          return;
        }
        try { script.remove?.(); } catch {}
        rejectLoad(error || new Error(`${entry.label}加载后未完成初始化，请重试`));
      };
      script.onload = () => finish(null);
      script.onerror = () => finish(new Error(`${entry.label}加载失败，请检查网络后重试`));
      try {
        (doc.head || doc.body || doc.documentElement).appendChild(script);
      } catch (error) {
        finish(new Error(`${entry.label}加载失败：${error.message}`));
      }
    });
    pending.set(name, promise);
    promise.catch(() => { if (pending.get(name) === promise) pending.delete(name); });
    return promise;
  };

  const resetForTests = () => { pending.clear(); };

  global.HotelOperationsVendorLoader = Object.freeze({ manifest, isReady, ensure, resolveSrc, resetForTests });
})(globalThis);
