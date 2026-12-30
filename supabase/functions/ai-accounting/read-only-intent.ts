/**
 * Single read-only decision shared by ordinary chat, material recognition,
 * quick material actions and active-draft handling. Classifiers must not keep
 * their own parallel refusal lists.
 */
import { orderDirectiveText } from './order-directive.ts';

export const EXPLICIT_NEW_ORDER = /(?:新增.{0,6}订单|新建.{0,6}订单|新订单|再建.{0,4}(?:一单|订单)|另建|另一单|重新生成|重新建|再下一单)/i;

export const DUPLICATE_QUERY = /(查重|查重复|查一下.{0,12}重复|有没有.{0,6}重复|是否.{0,6}重复|订单.{0,6}重复|重复订单|重复预订|重复录入|重复的.{0,4}(?:订单|预订)|同一订单|同一笔订单|撞单|(?:这笔|该笔|此单|这个订单|这份订单|订单).{0,12}(?:是不是|是否|有没有).{0,10}(?:已经)?(?:录过|录入|录了|登记过|登记|入账|记过|记入)|(?:这笔|这单|这个|该笔|此单|这个订单|这份订单|订单).{0,12}(?:已经)?(?:录过|录入|录了|录|登记过|登记|入账|记过|记入).{0,4}(?:吗|么|没|没有|？|\?)|(?:核实|核对|确认|检查|查询|查).{0,16}(?:是否|是不是|有没有).{0,10}(?:已经)?(?:录入|录过|录了|登记过|登记|入账|记过|重复)|(?:是否|是不是).{0,8}(?:已经)?(?:录入|录过|登记过|入账))/i;

/** The union of all historical literal read-only expressions plus the chat refusal forms. */
export const READ_ONLY_REQUEST_PATTERN = /(只读|仅分析|只分析|只做分析|先不建单|不要建单|不用建单|别建单|不要生成草稿|别生成草稿|不生成草稿|先不要生成草稿|暂不生成草稿|先不录入|不要录入|先不要录入|暂不保存|先不保存|不用保存|不要保存|仅识别|只识别|只核对|仅核对|只查重|仅查重|先查重|新增.{0,8}(?:前|之前).{0,8}(?:先)?查重|(?:不要|别|先不|暂不|暂缓|勿|不需要|不用).{0,10}(?:录入|新增|建单|生成.{0,6}草稿|创建.{0,6}订单|入账)|(?:先|先要|请先|先帮我|先给我).{0,8}(?:查重|查重复|查询|核对|检查).{0,24}(?:不要|别|先不|暂不|不).{0,10}(?:录入|新增|建单|生成.{0,6}草稿|创建.{0,6}订单|入账)|(?:只|仅).{0,6}(?:查重|查询|核对|检查)|查重后(?:再|才)(?:决定|确认|说|告诉我))/i;

export const PRECONDITION_CHECK = /(?:(?:新增|新建|录入|建单|创建订单).{0,12}(?:前|之前).{0,10}(?:先|要|需要|必须)?(?:查重|查重复|查询|核对|检查)|(?:先|先要|请先|先帮我|先给我).{0,8}(?:查重|查重复|查询|核对|检查).{0,16}(?:再|才|后).{0,8}(?:新增|新建|录入|建单|生成.{0,6}草稿|创建.{0,6}订单)|(?:新增|新建|录入|建单).{0,8}(?:前|之前).{0,8}(?:先|需要|必须).{0,6}(?:查重|查重复|核对|检查))/i;

export type ReadOnlyIntent = {
  directive: string;
  explicitRefusal: boolean;
  preconditionCheck: boolean;
  explicitNewOrder: boolean;
  explicitNewAllowed: boolean;
  duplicateInquiry: boolean;
  writeBlocked: boolean;
};

/**
 * The caller's raw message is reduced to the instruction text first, so a
 * pasted order's hotel name, amount or note can never become a user command.
 * All read-only consumers use this same result.
 */
export function resolveReadOnlyIntent(rawText: unknown): ReadOnlyIntent {
  const directive = orderDirectiveText(rawText);
  const explicitRefusal = READ_ONLY_REQUEST_PATTERN.test(directive);
  const preconditionCheck = PRECONDITION_CHECK.test(directive);
  const explicitNewOrder = EXPLICIT_NEW_ORDER.test(directive);
  const duplicateInquiry = DUPLICATE_QUERY.test(directive);
  const explicitNewAllowed = explicitNewOrder && !explicitRefusal && !preconditionCheck;
  const writeBlocked = explicitRefusal || preconditionCheck || (duplicateInquiry && !explicitNewAllowed);
  return { directive, explicitRefusal, preconditionCheck, explicitNewOrder, explicitNewAllowed, duplicateInquiry, writeBlocked };
}
