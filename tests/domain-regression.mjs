import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import vm from 'node:vm';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = await readFile(resolve(root, 'public/shared/domain.js'), 'utf8');
const context = {};
vm.createContext(context);
vm.runInContext(source, context);
const domain = context.HotelOperationsDomain;
assert.ok(domain, 'shared domain must load in the browser runtime');

const commission = { settlement_mode: 'guest_pay_commission', commission_received: 132.21, direct_cost: 10, profit_override: 999 };
assert.equal(Number(domain.orderProfit(commission).toFixed(2)), 122.21, 'commission profit must use received commission minus direct cost');
assert.equal(domain.isReceivable({ gmv: 100, received: 99.99, customer_payment_status: 'paid' }), false, 'paid order with rounding difference is not receivable');
assert.equal(domain.isReceivable({ gmv: 100, received: 0, customer_payment_status: 'unknown' }), false, 'unknown customer receipt is a data-quality issue, not confirmed receivable');
assert.equal(domain.isReceivable({ gmv: 100, received: 0, customer_payment_status: 'unpaid' }), true);
assert.equal(domain.isReceivable({ gmv: 100, received: 0, customer_payment_status: 'unpaid', status: 'refunded' }), false);
assert.equal(domain.dateKeyInChina(new Date('2026-10-22T19:30:00.000Z')), '2026-10-23', 'China date must not use UTC calendar date');
assert.equal(domain.localDateKey(vm.runInContext('new Date(2026, 9, 11)', context)), '2026-10-11', 'Excel Date values must use local date parts');

const positiveAmount = domain.parseFinancialAmount('100.50', { allowZero: true, field: '金额' });
assert.equal(positiveAmount.ok, true);
assert.equal(positiveAmount.value, 100.5);
assert.equal(positiveAmount.cents, 10050);
assert.equal(domain.parseFinancialAmount('0.50', { allowZero: true }).value, 0.5);
assert.equal(domain.parseFinancialAmount('0', { allowZero: true }).value, 0);
assert.equal(domain.parseFinancialAmount('0').reason, 'non_positive');
assert.equal(domain.parseFinancialAmount('').reason, 'empty');
for (const bad of ['0x10', '0X10', '1e2', '1E2', '100.555', '100.', '+100', '1,000', 'Infinity', 'NaN', '1e999']) {
  const parsed = domain.parseFinancialAmount(bad, { allowZero: true, field: '金额' });
  assert.equal(parsed.ok, false, `${bad} must not be accepted as a financial input`);
  assert.equal(parsed.reason, 'invalid', `${bad} must be rejected as an invalid decimal format`);
  assert.match(parsed.message, /有效数字|普通十进制/);
}
assert.equal(domain.parseFinancialAmount('-1', { allowZero: true }).reason, 'non_positive', 'negative numbers are never valid financial inputs');

const validCommissionOrder = {
  settlement_mode: 'guest_pay_commission', gmv: 300, cost: 0, received: 0,
  payment_status: 'not_applicable', customer_payment_status: 'not_applicable',
  supplier_paid: 0, supplier_payment_status: 'not_required',
  commission_expected: 100, commission_received: 0, commission_status: 'pending', direct_cost: 0,
};
assert.equal(domain.orderFinancialConsistencyError(validCommissionOrder), '', 'a pending commission order with no receipt is valid');
assert.match(domain.orderFinancialConsistencyError({ ...validCommissionOrder, commission_received: 80 }), /待返佣状态不能填写已收佣金/);
assert.match(domain.orderFinancialConsistencyError({ ...validCommissionOrder, commission_received: 0, commission_status: 'received' }), /已返佣状态要求预计返佣大于 0 且已收佣金等于预计返佣/);
assert.match(domain.orderFinancialConsistencyError({ ...validCommissionOrder, commission_received: 120, commission_status: 'partial' }), /返佣到账金额不能超过预计返佣/);
assert.equal(domain.orderFinancialConsistencyError({ ...validCommissionOrder, commission_received: 80, commission_status: 'partial' }), '');
assert.equal(domain.orderFinancialConsistencyError({ ...validCommissionOrder, commission_received: 100, commission_status: 'received' }), '');
assert.equal(domain.orderFinancialConsistencyError({ ...validCommissionOrder, commission_expected: 0, commission_received: 0, commission_status: 'none' }), '');
assert.equal(domain.orderFinancialConsistencyError({ ...validCommissionOrder, commission_expected: 0, commission_received: 0 }), '', 'pending with no expected commission can still be recorded before the platform confirms it');
assert.match(domain.orderFinancialConsistencyError({ ...validCommissionOrder, commission_status: 'none' }), /无佣金状态不能填写预计返佣或已收佣金/);
assert.match(domain.orderFinancialConsistencyError({ ...validCommissionOrder, commission_expected: 0, commission_received: 0, commission_status: 'received' }), /已返佣状态要求预计返佣大于 0/);

const validAgencyOrder = {
  settlement_mode: 'agency_pay', gmv: 100, cost: 30, received: 100,
  payment_status: 'paid', customer_payment_status: 'paid',
  supplier_paid: 0, supplier_payment_status: 'unknown',
  commission_expected: 0, commission_received: 0, commission_status: 'none', direct_cost: 0,
};
assert.equal(domain.orderFinancialConsistencyError(validAgencyOrder), '');
assert.match(domain.orderFinancialConsistencyError({ ...validAgencyOrder, payment_status: 'paid', customer_payment_status: 'unpaid' }), /旧付款状态与客户收款状态必须一致/);
assert.match(domain.orderFinancialConsistencyError({ ...validAgencyOrder, supplier_paid: 20, supplier_payment_status: 'unknown' }), /待核对的供应商付款状态不能填写已付金额/);
assert.equal(domain.orderFinancialConsistencyError({ ...validAgencyOrder, supplier_paid: 0, supplier_payment_status: 'unknown' }), '');
assert.match(domain.orderFinancialConsistencyError({ ...validAgencyOrder, commission_status: 'pending' }), /普通或无需资金结算模式不能填写返佣或直接费用/);
assert.equal(domain.orderFinancialFieldsChanged({ ...validCommissionOrder, booker: '甲' }, { ...validCommissionOrder, booker: '乙' }), false, 'non-financial edits must remain allowed for historical abnormal orders');
assert.equal(domain.orderFinancialFieldsChanged(validCommissionOrder, { ...validCommissionOrder, commission_received: 80 }), true);
assert.equal(domain.orderFinancialFieldsChanged(null, validAgencyOrder), true, 'a new order always needs financial validation');

console.log('Domain regression tests passed');
