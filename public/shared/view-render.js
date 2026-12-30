(function (global) {
  'use strict';

  // 数据变动时只标记版本，不立即重绘所有隐藏视图。切到某个视图时再按需补渲染，
  // 同一个数据版本内重复进入不会做第二次完整渲染。
  const createViewRenderScheduler = ({ renderers = {}, getActiveView = () => '' } = {}) => {
    let revision = 0;
    const renderedRevision = new Map();
    const renderCounts = {};
    let totalRenders = 0;
    const renderIfStale = (view = getActiveView()) => {
      const renderer = renderers[view];
      if (typeof renderer !== 'function') return false;
      if (renderedRevision.get(view) === revision) return false;
      renderer();
      renderedRevision.set(view, revision);
      renderCounts[view] = (renderCounts[view] || 0) + 1;
      totalRenders += 1;
      return true;
    };
    const invalidate = () => { revision += 1; };
    const renderAll = () => {
      revision += 1;
      return renderIfStale(getActiveView());
    };
    const reset = () => {
      revision += 1;
      renderedRevision.clear();
    };
    const state = () => ({ revision, rendered: [...renderedRevision.keys()], renderCounts: { ...renderCounts }, totalRenders });
    return Object.freeze({ invalidate, renderAll, renderIfStale, reset, state });
  };

  global.HotelOperationsViewRender = Object.freeze({ createViewRenderScheduler });
})(globalThis);
