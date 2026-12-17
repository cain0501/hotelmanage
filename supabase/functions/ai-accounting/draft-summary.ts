const DRAFT_LABELS: Record<string, string> = {
  order: '订单',
  other_income: '其它收入',
  other_expense: '其它支出',
  payment: '收付款',
  commission: '返佣',
};

export function buildDraftAnswer(draft: Record<string, unknown> | null | undefined, queryResults: Record<string, unknown>[] = []): string {
  if (!draft || typeof draft !== 'object') return '';
  const intent = String(draft.intent || '');
  const label = DRAFT_LABELS[intent];
  if (!label) return '';
  const orderDetailCards = queryResults.filter((item) => String(item?.kind || '') === 'order_detail');
  const hasDuplicate = orderDetailCards.some((item) => Number(item?.matched_count || 0) > 0);
  const onlyEmptyChecks = orderDetailCards.length > 0 && !hasDuplicate;
  const parts = [`已生成${label}草稿，尚未保存。`];
  if (intent === 'order') {
    if (hasDuplicate) parts.push('发现可能重复的订单，请在下方核对。');
    else if (onlyEmptyChecks) parts.push('未发现重复订单。');
  }
  parts.push('请在下方草稿和表单中核对并补齐缺失字段，最终由你手动保存。');
  return parts.join('');
}

export function visibleQueryResultsForDraft(
  draft: Record<string, unknown> | null | undefined,
  queryResults: Record<string, unknown>[] = [],
): Record<string, unknown>[] {
  if (!draft) return queryResults;
  return queryResults.filter((item) => !(String(item?.kind || '') === 'order_detail' && Number(item?.matched_count || 0) === 0));
}
