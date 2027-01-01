const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type AdminCreateUserInput = {
  email: string;
  password: string;
  displayName: string;
  featureKeys: string[];
  /**
   * Customer tier chosen by the administrator. `user` is the new ordinary
   * customer without award/points access; `vip` is the existing customer tier
   * with award/points access. `admin` is deliberately not accepted here.
   */
  role: 'user' | 'vip';
};

export function normalizeAdminCreateUserInput(body: unknown): { input?: AdminCreateUserInput; error?: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: '请求格式不正确' };
  const record = body as Record<string, unknown>;
  const email = String(record.email ?? '').trim().toLowerCase();
  const password = String(record.password ?? '');
  const displayName = String(record.display_name ?? '').trim().slice(0, 80);
  const role = String(record.role ?? 'user').trim().toLowerCase();
  const rawFeatures = Array.isArray(record.features) ? record.features : [];
  const featureKeys = [...new Set(rawFeatures.map((item) => String(item ?? '').trim()).filter(Boolean))];
  if (!email || email.length > 254 || !EMAIL_PATTERN.test(email)) return { error: '请输入有效的邮箱地址' };
  if (password.length < 6) return { error: '初始密码至少需要 6 位' };
  if (new TextEncoder().encode(password).length > 72) return { error: '初始密码过长，请控制在 72 字节以内' };
  if (featureKeys.length > 100) return { error: '初始权限数量过多' };
  if (role !== 'user' && role !== 'vip') return { error: '账号等级只能是 VIP 或普通用户' };
  return { input: { email, password, displayName, featureKeys, role } };
}
