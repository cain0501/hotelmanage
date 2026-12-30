/**
 * Pure helpers for deciding whether a chat request must produce an order draft
 * from uploaded material. Kept outside index.ts so the decision can be unit
 * tested without a browser, model, or Supabase runtime.
 */

export const MATERIAL_ORDER_DRAFT_ACTION = 'order_draft';

const ORDER_DRAFT_REQUEST_PATTERN = /(建单|录单|订单草稿|订单识别|生成.{0,8}草稿|建立.{0,6}订单|新增.{0,6}订单|录入.{0,6}订单|登记.{0,6}订单|保存.{0,6}订单|根据.{0,8}材料.{0,12}(生成|建立|录入|登记|保存|建单)|读取.{0,8}材料.{0,12}(订单|建单))/;
const READ_ONLY_REQUEST_PATTERN = /(只读|仅分析|只分析|只做分析|先不建单|不要建单|不用建单|别建单|不要生成草稿|别生成草稿|不生成草稿|先不要生成草稿|暂不生成草稿|先不录入|不要录入|先不要录入|暂不保存|先不保存|不用保存|不要保存|仅识别|只识别|只核对|仅核对|只查重|仅查重|新增.{0,8}(?:前|之前).{0,8}(?:先)?查重|先查重)/;

/**
 * A material order draft is forced only when the caller explicitly chooses the
 * material-draft action, or when the text clearly asks for an order draft and
 * does not also ask for read-only analysis.
 */
export function isMaterialOrderDraftRequest(text: unknown, materialCount: number, action?: unknown): boolean {
  if (!Number.isFinite(materialCount) || materialCount <= 0) return false;
  if (String(action || '') === MATERIAL_ORDER_DRAFT_ACTION) return true;

  const value = String(text || '').trim();
  if (!value) return false;
  if (READ_ONLY_REQUEST_PATTERN.test(value)) return false;
  return ORDER_DRAFT_REQUEST_PATTERN.test(value);
}

/**
 * The model can still phrase a draft as "I will submit/save it after you
 * confirm". That is not true in this system: the user must click the fill-form
 * action and save manually. Apply this narrow textual safety net whenever a
 * draft is returned; do not use it to rewrite ordinary conversation.
 */
export function rewriteDraftSaveClaim(answer: string): string {
  const value = String(answer || '');
  if (!value) return value;
  const replacement = '请核对后点击“填入对应表单”，最终由你手动保存';
  return value
    .replace(/确认后我(?:再|会|来|将)?(?:为你)?(?:提交|保存)[^。！!\n]*/g, replacement)
    .replace(/确认后(?:再)?提交保存[^。！!\n]*/g, replacement);
}
