(function (global) {
  'use strict';

  // 实时事件先合并到内存状态，再在短时间窗口内只刷新一次。失败不会吞掉错误，
  // 由调用方决定显示/记录；批次只负责调度和去重。
  const createRealtimeBatcher = ({ flush, delayMs = 16, schedule, cancel, onError } = {}) => {
    if (typeof flush !== 'function') throw new Error('实时批次缺少 flush 回调');
    if (!Number.isFinite(delayMs) || delayMs < 0) throw new Error('实时批次延迟必须为非负数');
    const scheduleTask = typeof schedule === 'function'
      ? schedule
      : callback => global.setTimeout(callback, delayMs);
    const cancelTask = typeof cancel === 'function'
      ? cancel
      : handle => global.clearTimeout(handle);
    let handle = null;
    const run = () => {
      handle = null;
      try {
        flush();
      } catch (error) {
        if (typeof onError === 'function') onError(error);
        else (global.console || console).warn('实时批次刷新失败', error?.message || error);
      }
    };
    const request = () => {
      if (handle !== null) return false;
      handle = scheduleTask(run);
      return true;
    };
    const flushNow = () => {
      if (handle !== null) {
        cancelTask(handle);
        handle = null;
      }
      run();
    };
    const cancelPending = () => {
      if (handle !== null) {
        cancelTask(handle);
        handle = null;
      }
    };
    const isPending = () => handle !== null;
    return Object.freeze({ request, flushNow, cancel: cancelPending, isPending, delayMs });
  };

  global.HotelOperationsRealtimeBatch = Object.freeze({ createRealtimeBatcher });
})(globalThis);
