import assert from 'node:assert/strict';
import {
  normalizeOrderText,
  orderDirectiveText,
  splitOrderFieldSheet,
  structuredLabelKey,
} from '../supabase/functions/ai-accounting/order-directive.ts';

const baseSheet = `入住酒店：示例酒店
入住日期：2027-01-04
离店日期：2027-01-10
入住房型：双卧套房`;

// Recheck-5 unit boundary: empty field rows terminate at the end of their own
// line for Chinese/ASCII colons, LF/CRLF and several empty labels.
for (const emptyLabel of ['备注', '入住人', '供应商', '订单备注']) {
  for (const colon of ['：', ':']) {
    for (const eol of ['\n', '\r\n']) {
      const text = `${baseSheet}${eol}${emptyLabel}${colon}${eol}只读`;
      const structured = splitOrderFieldSheet(normalizeOrderText(text));
      const field = structured.fields.find(item => item.key === structuredLabelKey(emptyLabel));
      assert.ok(field, `${emptyLabel}${colon} must be parsed as a field`);
      assert.equal(field.value, '', `${emptyLabel}${colon} (${eol === '\r\n' ? 'CRLF' : 'LF'}) must keep an empty value`);
      assert.equal(orderDirectiveText(text), '只读', `${emptyLabel}${colon} (${eol === '\r\n' ? 'CRLF' : 'LF'}) must not consume the next instruction`);
      assert.equal(structured.fields.some(item => item.value.includes('只读')), false, 'the next-line instruction must not become a field value');
    }
  }
}

for (const colon of ['：', ':']) {
  for (const eol of ['\n', '\r\n']) {
    const fieldValueOnly = `${baseSheet}${eol}备注${colon}不要生成草稿`;
    assert.equal(orderDirectiveText(fieldValueOnly).trim(), '', `a refusal phrase inside 备注${colon} must remain a field value`);
    assert.notEqual(splitOrderFieldSheet(normalizeOrderText(fieldValueOnly)).fields.at(-1)?.value, undefined);
    assert.equal(splitOrderFieldSheet(normalizeOrderText(fieldValueOnly)).fields.at(-1)?.value, '不要生成草稿');

    const withDirective = `${baseSheet}${eol}备注${colon}${eol}不要生成草稿`;
    assert.equal(orderDirectiveText(withDirective), '不要生成草稿', `a real directive after an empty 备注${colon} must survive`);
    assert.equal(withDirective.includes('备注'), true);
    assert.equal(orderDirectiveText(`${baseSheet}${eol}备注${colon}${eol}新增订单，GMV 见下方`), '新增订单,gmv 见下方', 'normal new-order directives after an empty field must survive');
  }
}

console.log('Order directive empty-field cross-line regression tests passed');
