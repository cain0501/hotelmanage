/**
 * Shared order-instruction extraction. Both ordinary chat routing and material
 * intent detection must classify only the user's directive text, never values
 * such as a hotel name, amount or free-text remark inside a pasted field sheet.
 */
const STRUCTURED_ORDER_LABEL_LIST = [
  '下单日期', '预定日期', '预订日期', '入住日期', '离店日期', '退房日期', '出发日期',
  '入住酒店', '酒店名称', '酒店', '供应商', '入住房型', '房型', '房间类型', '房数', '间数', '房间数', '晚数',
  '餐型', '早餐', '入住人', '入住姓名', '乘机人', '预定姓名', '预订姓名', '预订人', '预定人', '客户', '入住人数', '人数',
  '取消政策', 'GMV', '售价', '销售价', '卖价', 'GMV / 售价', '售价 / GMV', '成本金额', '成本', '客户已收金额', '已收金额', '供应商 / 平台已付金额',
  '供应商/平台已付金额', '供应商已付金额', '平台已付金额', '结算模式', '客户收款状态', '客户付款状态',
  '供应商 / 平台付款状态', '供应商/平台付款状态', '供应商付款状态', '平台付款状态', '供应商 / 平台付款方式',
  '供应商/平台付款方式', '供应商付款方式', '付款方式', '开票状态', '是否开票', '开票公司', '订单状态', '订单渠道', '渠道',
  '预定平台', '预订平台', '付款平台', '支付平台', '确认号', '酒店确认号', '平台订单号', '订单号', '票号', '航班', '备注', '订单备注',
];

export function normalizeOrderText(value: unknown): string {
  return String(value || '').normalize('NFKC').toLowerCase();
}

export function structuredLabelKey(value: unknown): string {
  return normalizeOrderText(value).replace(/[\s/／·]/g, '');
}

const STRUCTURED_ORDER_LABELS = new Set(STRUCTURED_ORDER_LABEL_LIST.map(structuredLabelKey));
const STRUCTURED_ORDER_LINE = /^[ \t]*(?:\d+[.、)][ \t]*|[-*•][ \t]*)?([^:\r\n]{1,42}?)[ \t]*:[ \t]*(.*)$/gm;

export function splitOrderFieldSheet(normalized: string) {
  const fields: Array<{ key: string; label: string; value: string }> = [];
  const remaining = normalized.replace(STRUCTURED_ORDER_LINE, (line: string, label: string, value: string) => {
    const key = structuredLabelKey(label);
    if (!STRUCTURED_ORDER_LABELS.has(key)) return line;
    fields.push({ key, label: label.trim(), value: value.trim() });
    return '';
  });
  return {
    fields,
    keys: new Set(fields.map(field => field.key)),
    remaining: remaining.replace(/[ \t]+\n/g, '\n').trim(),
  };
}

/** Remove pasted order field rows and return only the user's free-text instruction. */
export function orderDirectiveText(value: unknown): string {
  const normalized = normalizeOrderText(value);
  const structured = splitOrderFieldSheet(normalized);
  return structured.fields.length >= 3 ? structured.remaining : normalized;
}
