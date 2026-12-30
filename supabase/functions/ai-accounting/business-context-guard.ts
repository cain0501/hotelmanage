import {
  ACCOUNTING_TOOL_NAMES,
  DATA_CHANGE_TOOL_NAMES,
  QUERY_TOOL_NAMES,
} from './chat-routing.ts';
import { EXPLICIT_NEW_ORDER } from './read-only-intent.ts';

/**
 * Server-only metadata for a rejected selected order. It is never sent to the
 * model; the dispatch boundary uses it to stop tool calls that still depend on
 * the stale/forbidden object even when the model ignores the prompt rule.
 */
export type RejectedSelectedOrderGuard = {
  kind: 'selected_order';
  id?: string;
  order_code?: string;
  reason: string;
  /** Whether this account currently has orders.view. */
  order_access_allowed: boolean;
};

const ORDER_SCOPED_TOOLS = new Set([
  ...QUERY_TOOL_NAMES,
  ...ACCOUNTING_TOOL_NAMES,
  ...DATA_CHANGE_TOOL_NAMES,
]);

const DEICTIC_SELECTED_ORDER = /(?:这笔|这单|这个订单|这份订单|该订单|此单|当前订单|刚才选中的订单|刚选中的订单|选中的订单|刚才那个订单)/i;
const ORDER_IDENTIFIER = /(?:ORD-\d+|S\d{4,}|[A-Za-z]{1,4}-?\d{3,})/gi;

/**
 * Block only object-dependent calls (or all order tools when orders.view is
 * missing). An explicitly named different order remains queryable when the
 * account has orders.view; a new-order draft for an explicit "新增订单" request
 * is not tied to the rejected selection and remains available.
 */
export function rejectedBusinessContextBlocksToolCall(input: {
  guard: RejectedSelectedOrderGuard | null | undefined;
  toolName: string;
  args: unknown;
  userText: string;
}): boolean {
  const guard = input.guard;
  if (!guard || !ORDER_SCOPED_TOOLS.has(input.toolName)) return false;
  const text = String(input.userText || '').normalize('NFKC').toLowerCase();
  const blockedTokens = [guard.id, guard.order_code]
    .map(value => String(value || '').trim().toLowerCase())
    .filter(Boolean);
  let argsText = '';
  try { argsText = JSON.stringify(input.args ?? {}).toLowerCase(); } catch { argsText = ''; }
  if (blockedTokens.some(token => {
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^a-z0-9])${escaped}(?=$|[^a-z0-9])`, 'i').test(argsText);
  })) return true;

  const deictic = DEICTIC_SELECTED_ORDER.test(text);
  const mentionedIdentifiers = Array.from(text.matchAll(ORDER_IDENTIFIER), match => match[0].toLowerCase());
  const mentionsAnotherOrder = mentionedIdentifiers.some(token => !blockedTokens.includes(token));

  if (!guard.order_access_allowed) {
    // A direct, explicit new-order draft is not a read of the rejected order and
    // does not depend on it. Everything else order-scoped requires order access.
    if (input.toolName === 'draft_accounting' && EXPLICIT_NEW_ORDER.test(text) && !deictic) return false;
    return true;
  }
  if (mentionsAnotherOrder) return false;
  return deictic;
}
