import { runTravelHotelComparison } from './travel-comparison.ts';
import type {
  HotelComparisonProgressEvent,
  HotelComparisonRequest,
  TravelComparisonContext,
} from './travel-comparison.ts';

/**
 * Real incremental delivery for the direct travel quote endpoint. Each
 * channel result is written as soon as its adapter settles; no event is
 * fabricated by a timer. The final snapshot is always the last event.
 */
export function createTravelQuoteStream(
  request: HotelComparisonRequest,
  context: TravelComparisonContext,
  options: {
    requestId: string;
    conversationId?: string | null;
    customerPricing: boolean;
    now?: () => Date;
  },
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const now = options.now || (() => new Date());
  const startedAt = Date.now();
  const abort = new AbortController();
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let cancelled = false;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      let seq = 0;
      const writeRaw = (text: string) => {
        if (closed || cancelled) return;
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          closed = true;
          abort.abort();
        }
      };
      const writeEvent = (event: Record<string, unknown>) => {
        writeRaw(`data: ${JSON.stringify(event)}\n\n`);
      };
      const withBase = (event: Record<string, unknown>) => ({
        ...event,
        request_id: options.requestId,
        conversation_id: options.conversationId ?? null,
        seq: ++seq,
        at: now().toISOString(),
        customer_pricing: options.customerPricing,
      });
      const onProgress = async (event: HotelComparisonProgressEvent) => {
        if (closed || cancelled) return;
        const payload: Record<string, unknown> = { ...event };
        if (event.type === 'query_started') {
          payload.customer_pricing = options.customerPricing;
        }
        writeEvent(withBase(payload));
      };
      heartbeat = setInterval(() => {
        if (!closed && !cancelled) writeRaw(': keepalive\n\n');
      }, 15000);
      const finish = () => {
        if (heartbeat) clearInterval(heartbeat);
        heartbeat = undefined;
        if (!closed && !cancelled) {
          closed = true;
          try { controller.close(); } catch { /* already closed */ }
        }
      };
      void (async () => {
        try {
          const result = await runTravelHotelComparison(request, {
            ...context,
            requestId: options.requestId,
            conversationId: options.conversationId ?? null,
            onProgress,
            signal: abort.signal,
          });
          if (!closed && !cancelled) {
            writeEvent(withBase({
              type: 'query_completed',
              elapsed_ms: Math.max(0, Date.now() - startedAt),
              result,
            }));
          }
        } catch {
          try {
            await context.trace?.complete?.(null, {
              status: 'error',
              warning: { query_error: true },
            });
          } catch { /* diagnostics only */ }
          if (!closed && !cancelled) {
            writeEvent(withBase({
              type: 'query_error',
              error: '旅行查询暂时不可用，请稍后再试。',
            }));
          }
        } finally {
          finish();
        }
      })();
    },
    cancel() {
      // Stop launching new channel tasks. Already-issued supplier requests may
      // still complete and be billed; the final snapshot is not re-queried.
      abort.abort();
      void Promise.resolve(context.trace?.complete?.(null, {
        status: 'cancelled',
        warning: { client_cancelled: true },
      })).catch(() => {});
      cancelled = true;
      if (heartbeat) clearInterval(heartbeat);
      heartbeat = undefined;
    },
  });
}
