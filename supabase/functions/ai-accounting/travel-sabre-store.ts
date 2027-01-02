/**
 * Service-role persistence for verified Sabre hotel identities.
 *
 * Automatic writes are conditional on the row's identity_version so a slow
 * query can never overwrite an administrator's later manual change. The
 * hotel_profiles trigger remains the final boundary: authenticated clients
 * cannot write any identity/verification field directly.
 */
import {
  formatSabreCode,
  normalizeSabreChain,
  normalizeSabreHotelCode,
  planSabreIdentitySuspension,
  planSabreIdentityWrite,
  resolveSabreCodes,
  type HotelIdentityRow,
  type SabreIdentityWritePlan,
} from './travel-sabre-identity.ts';
import type { SabreIdentityEvent } from './travel-comparison.ts';

export type SabreStoreResult = {
  ok: boolean;
  saved: boolean;
  action: string;
  reason: string;
  matchKey?: string;
  before?: {
    chainCode: string;
    hotelCode: string;
    sabreCode: string;
    status: string;
    version: number;
    manualLock: boolean;
  };
  after?: {
    chainCode: string;
    hotelCode: string;
    sabreCode: string;
    status: string;
    version: number;
    manualLock: boolean;
  };
  historySaved?: boolean;
  error?: string;
};

type AdminLike = any;

function mapRow(row: Record<string, unknown>): HotelIdentityRow {
  const timestamp = (value: unknown): string | undefined =>
    value instanceof Date ? value.toISOString() : typeof value === 'string' ? value : undefined;
  return {
    userId: typeof row.user_id === 'string' ? row.user_id : undefined,
    matchKey: String(row.match_key || ''),
    city: typeof row.city === 'string' ? row.city : undefined,
    hotelName: typeof row.hotel_name === 'string' ? row.hotel_name : undefined,
    hotelNameEn: typeof row.hotel_name_en === 'string' ? row.hotel_name_en : undefined,
    providerId: typeof row.provider_id === 'string' ? row.provider_id : undefined,
    address: typeof row.address === 'string' ? row.address : undefined,
    aliases: Array.isArray(row.aliases) ? row.aliases.map(String) : [],
    chainCode: typeof row.chain_code === 'string' ? row.chain_code : undefined,
    hotelCode: typeof row.hotel_code === 'string' ? row.hotel_code : undefined,
    sabreCode: typeof row.sabre_code === 'string' ? row.sabre_code : undefined,
    sabreIdentityStatus: typeof row.sabre_identity_status === 'string' ? row.sabre_identity_status : undefined,
    sabreIdentitySource: typeof row.sabre_identity_source === 'string' ? row.sabre_identity_source : undefined,
    sabreIdentityAid: typeof row.sabre_identity_aid === 'string' ? row.sabre_identity_aid : undefined,
    sabreVerifiedAt: timestamp(row.sabre_verified_at),
    sabreValidationNote: typeof row.sabre_validation_note === 'string' ? row.sabre_validation_note : undefined,
    sabreManualLock: row.sabre_manual_lock === true,
    identityVersion: Number.isFinite(Number(row.identity_version)) ? Math.max(1, Math.trunc(Number(row.identity_version))) : 1,
  };
}

export async function loadHotelIdentityRows(adminClient: AdminLike, userId: string): Promise<HotelIdentityRow[]> {
  if (!adminClient?.from || !userId) return [];
  const { data, error } = await adminClient
    .from('hotel_profiles')
    .select('*')
    .eq('user_id', userId);
  if (error || !Array.isArray(data)) return [];
  return data.filter((row: unknown) => row && typeof row === 'object').map((row: Record<string, unknown>) => mapRow(row));
}

function summary(row: HotelIdentityRow | undefined): SabreStoreResult['before'] {
  if (!row) return undefined;
  return {
    chainCode: row.chainCode || '',
    hotelCode: row.hotelCode || '',
    sabreCode: row.sabreCode || formatSabreCode(row.chainCode, row.hotelCode),
    status: row.sabreIdentityStatus || 'unverified',
    version: Math.max(1, Number(row.identityVersion) || 1),
    manualLock: row.sabreManualLock === true,
  };
}

function historyRow(
  userId: string,
  plan: SabreIdentityWritePlan,
  changedBy: string | null,
): Record<string, unknown> | undefined {
  if (!plan.history) return undefined;
  return {
    user_id: userId,
    match_key: plan.canonicalMatchKey,
    channel: 'flybest',
    previous_chain_code: String(plan.history.previous_chain_code || ''),
    previous_hotel_code: String(plan.history.previous_hotel_code || ''),
    previous_sabre_code: String(plan.history.previous_sabre_code || ''),
    new_chain_code: String(plan.history.new_chain_code || ''),
    new_hotel_code: String(plan.history.new_hotel_code || ''),
    new_sabre_code: String(plan.history.new_sabre_code || ''),
    new_status: String(plan.history.new_status || 'unverified'),
    change_type: String(plan.history.change_type || 'identity_change'),
    source: String(plan.history.source || ''),
    aid: String(plan.history.aid || ''),
    note: String(plan.history.note || '').slice(0, 240),
    trace_id: plan.history.trace_id || null,
    changed_by: changedBy,
    changed_at: plan.history.changed_at,
  };
}

async function writeHistory(
  adminClient: AdminLike,
  userId: string,
  plan: SabreIdentityWritePlan,
  changedBy: string | null,
): Promise<boolean> {
  const row = historyRow(userId, plan, changedBy);
  if (!row) return true;
  try {
    const { error } = await adminClient.from('hotel_profile_identity_history').insert(row);
    return !error;
  } catch {
    return false;
  }
}

async function applyPlan(
  adminClient: AdminLike,
  userId: string,
  plan: SabreIdentityWritePlan,
  changedBy: string | null,
): Promise<SabreStoreResult> {
  const before = summary(plan.existing);
  if (!['create', 'update', 'mark_pending', 'suspend'].includes(plan.action)) {
    return {
      ok: true,
      saved: false,
      action: plan.action,
      reason: plan.reason,
      ...(plan.existing ? { matchKey: plan.existing.matchKey } : {}),
      ...(before ? { before, after: before } : {}),
    };
  }
  let current = plan.existing;
  // One compare-and-set retry handles a concurrent manual edit or a racing
  // first lookup. Never retry with the stale manual interpretation: reload
  // and re-evaluate the policy against the latest version.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (plan.action === 'create') {
      const row = { ...(plan.createRow || {}), user_id: userId };
      try {
        const { data, error } = await adminClient.from('hotel_profiles').insert(row).select('*');
        if (!error && Array.isArray(data) && data.length) {
          const afterRow = mapRow(data[0] as Record<string, unknown>);
          const historySaved = await writeHistory(adminClient, userId, plan, changedBy);
          return {
            ok: true,
            saved: true,
            action: 'create',
            reason: plan.reason,
            matchKey: afterRow.matchKey,
            after: summary(afterRow),
            historySaved,
          };
        }
        // Unique violation from a concurrent first query: reload and let the
        // policy decide between update/noop/conflict.
        if (error && ['23505', '409'].includes(String((error as { code?: string }).code || ''))) {
          const rows = await loadHotelIdentityRows(adminClient, userId);
          const same = rows.find(item => item.matchKey === plan.canonicalMatchKey);
          if (!same) return { ok: false, saved: false, action: 'create', reason: 'concurrent_create_retry_unresolved', error: 'retry' };
          const createRow = { ...(plan.createRow || {}) };
          delete createRow.match_key;
          delete createRow.user_id;
          delete createRow.identity_version;
          const latestCodes = resolveSabreCodes(same);
          const desiredCodes = resolveSabreCodes(createRow);
          if (same.sabreManualLock || (latestCodes.state === 'valid' && latestCodes.state === 'valid'
            && (latestCodes.chainCode !== desiredCodes.chainCode || latestCodes.hotelCode !== desiredCodes.hotelCode))) {
            return {
              ok: true,
              saved: false,
              action: 'mark_pending',
              reason: same.sabreManualLock ? 'manual_identity_locked_conflict' : 'concurrent_identity_conflict',
              matchKey: same.matchKey,
              before: summary(same),
              after: summary(same),
            };
          }
          // The concurrent insert is for the same canonical row and no manual
          // or different confirmed mapping exists: adopt it with a versioned
          // update instead of creating a duplicate profile.
          plan = {
            ...plan,
            action: 'update',
            existing: same,
            reason: 'concurrent_create_adopted',
            patch: { ...createRow, identity_version: Math.max(1, Number(same.identityVersion) || 1) + 1 },
          };
          current = same;
          continue;
        }
        return { ok: false, saved: false, action: superAction(plan.action), reason: plan.reason, error: 'insert_failed' };
      } catch {
        return { ok: false, saved: false, action: 'create', reason: plan.reason, error: 'insert_failed' };
      }
    }
    if (!current?.matchKey) {
      return { ok: true, saved: false, action: plan.action, reason: plan.reason };
    }
    const patch = { ...(plan.patch || {}) };
    const version = Math.max(1, Number(current.identityVersion) || 1);
    try {
      let query = adminClient
        .from('hotel_profiles')
        .update(patch)
        .eq('user_id', userId)
        .eq('match_key', current.matchKey);
      if (typeof query.eq === 'function') query = query.eq('identity_version', version);
      const { data, error } = await query.select('*');
      if (!error && Array.isArray(data) && data.length) {
        const afterRow = mapRow(data[0] as Record<string, unknown>);
        const historySaved = await writeHistory(adminClient, userId, plan, changedBy);
        return {
          ok: true,
          saved: true,
          action: superAction(plan.action),
          reason: plan.reason,
          matchKey: afterRow.matchKey,
          before,
          after: summary(afterRow),
          historySaved,
        };
      }
      // Version miss or RLS conflict: reload. Manual locks are re-evaluated by
      // the caller in the event entry point; for the store retry we only allow
      // an idempotent same-pair update.
      const rows = await loadHotelIdentityRows(adminClient, userId);
      const latest = rows.find(row => row.matchKey === current?.matchKey);
      if (!latest) return { ok: false, saved: false, action: superAction(plan.action), reason: plan.reason, error: 'row_missing' };
      const latestCodes = resolveSabreCodes(latest);
      const patchCodes = resolveSabreCodes({
        chainCode: patch.chain_code ?? latest.chainCode,
        hotelCode: patch.hotel_code ?? latest.hotelCode,
        sabreCode: patch.sabre_code ?? latest.sabreCode,
      });
      if (latest.sabreManualLock || latestCodes.state === 'conflict' || patchCodes.state === 'conflict') {
        return {
          ok: true,
          saved: false,
          action: 'mark_pending',
          reason: 'concurrent_manual_change',
          matchKey: latest.matchKey,
          before: summary(latest),
          after: summary(latest),
        };
      }
      current = latest;
      plan = { ...plan, patch: { ...patch, identity_version: Math.max(1, Number(latest.identityVersion) || 1) + 1 } };
    } catch {
      return { ok: false, saved: false, action: superAction(plan.action), reason: plan.reason, error: 'update_failed' };
    }
  }
  return { ok: false, saved: false, action: superAction(plan.action), reason: plan.reason, error: 'version_retry_exhausted' };
}

function superAction(action: string): string {
  return action === 'mark_pending' || action === 'suspend' ? action : 'update';
}

export type SabreEventResult = SabreStoreResult & {
  skippedReason?: string;
  retentionPermitted?: boolean;
};

/**
 * Entry point used after a live FlyBest query. `retentionPermitted` must be
 * explicitly confirmed by configuration; without it no identity data is
 * written and the quote flow continues unaffected.
 */
export async function applySabreIdentityEvent(
  adminClient: AdminLike,
  input: {
    userId: string;
    event: SabreIdentityEvent;
    retentionPermitted: boolean;
    traceId?: string;
    now?: Date;
  },
): Promise<SabreEventResult> {
  if (!input.retentionPermitted) {
    return { ok: true, saved: false, action: 'skip', reason: 'retention_permission_not_confirmed', skippedReason: 'retention_permission_not_confirmed', retentionPermitted: false };
  }
  const { userId, event } = input;
  if (!userId || !adminClient?.from) {
    return { ok: false, saved: false, action: 'skip', reason: 'invalid_scope', error: 'missing_user_or_admin_client' };
  }
  const rows = await loadHotelIdentityRows(adminClient, userId);
  const now = input.now || new Date();
  const traceId = input.traceId || event.traceId;
  let plan: SabreIdentityWritePlan;
  const verifiedReplacement = event.kind === 'verified' && event.identity?.verified === true && event.replacedInvalidOld === true;
  const explicitInvalid = event.kind === 'invalid'
    || event.reason === 'identity_mismatch'
    || event.reason === 'explicit_sabre_identity_invalid'
    || (event.explicitInvalid === true && event.kind !== 'verified');
  if (explicitInvalid) {
    plan = planSabreIdentitySuspension(rows, {
      chainCode: event.identity?.chainCode || event.chainCode,
      hotelCode: event.identity?.hotelCode || event.hotelCode,
      reason: event.reason || 'explicit_sabre_identity_invalid',
      traceId,
      now,
    });
    const result = await applyPlan(adminClient, userId, plan, null);
    return {
      ...result,
      ...(plan.reason === 'manual_identity_locked_conflict' ? {
        saved: false,
        reason: 'manual_identity_locked_conflict',
        historySaved: await writeHistory(adminClient, userId, plan, null),
      } : {}),
    };
  }
  if (event.kind !== 'verified' || !event.identity) {
    return { ok: true, saved: false, action: 'skip', reason: event.reason || 'identity_not_verified' };
  }
  plan = planSabreIdentityWrite(rows, {
    identity: event.identity,
    queryNames: [event.query.hotelName, event.query.hotelNameEn, ...(event.aliases || [])].filter(Boolean) as string[],
    hotelName: event.identity.candidateName || event.query.hotelName,
    hotelNameEn: event.query.hotelNameEn || event.identity.candidateName,
    city: event.identity.candidateCity || event.query.city,
    countryCode: event.identity.candidateCountry || event.query.country,
    explicitInvalidOld: verifiedReplacement || event.replacedInvalidOld === true,
    traceId,
    now,
  });
  const result = await applyPlan(adminClient, userId, plan, null);
  return result;
}

export async function adminUpdateSabreIdentity(
  adminClient: AdminLike,
  input: {
    actorId: string;
    userId: string;
    matchKey: string;
    action: 'lock' | 'unlock' | 'confirm' | 'unbind' | 'suspend' | 'correct';
    chainCode?: string;
    hotelCode?: string;
    sabreCode?: string;
    aid?: string;
    note?: string;
    now?: Date;
  },
): Promise<SabreStoreResult> {
  const rows = await loadHotelIdentityRows(adminClient, input.userId);
  const target = rows.find(row => row.matchKey === input.matchKey);
  if (!target) return { ok: false, saved: false, action: 'admin_update', reason: 'identity_row_not_found', error: 'row_not_found' };
  const nowIso = (input.now || new Date()).toISOString();
  const currentCodes = resolveSabreCodes(target);
  let patch: Record<string, unknown> = {};
  let chain = currentCodes.chainCode || '';
  let hotel = currentCodes.hotelCode || '';
  let status = target.sabreIdentityStatus || 'unverified';
  let manualLock = target.sabreManualLock === true;
  let changeType = `admin_${input.action}`;
  let newAid = target.sabreIdentityAid || '';
  let note = String(input.note || '').slice(0, 240);
  if (input.action === 'lock') {
    manualLock = true;
    patch = { sabre_manual_lock: true, identity_updated_at: nowIso };
  } else if (input.action === 'unlock') {
    manualLock = false;
    patch = { sabre_manual_lock: false, identity_updated_at: nowIso };
  } else if (input.action === 'confirm') {
    if (currentCodes.state !== 'valid') return { ok: false, saved: false, action: 'admin_confirm', reason: 'identity_codes_not_valid', error: 'invalid_codes' };
    status = 'verified';
    manualLock = true;
    note = '';
    patch = {
      sabre_identity_status: 'verified',
      sabre_identity_source: 'admin_confirmed',
      sabre_verified_at: nowIso,
      sabre_validation_note: '',
      sabre_manual_lock: true,
      identity_updated_at: nowIso,
    };
  } else if (input.action === 'unbind') {
    chain = '';
    hotel = '';
    status = 'unverified';
    manualLock = true;
    patch = {
      chain_code: '',
      hotel_code: '',
      sabre_code: '',
      sabre_identity_aid: '',
      sabre_identity_status: 'unverified',
      sabre_identity_source: 'admin_unbound',
      sabre_verified_at: null,
      sabre_validation_note: note || 'admin_unbound',
      sabre_manual_lock: true,
      identity_updated_at: nowIso,
    };
  } else if (input.action === 'suspend') {
    status = 'suspended';
    patch = {
      sabre_identity_status: 'suspended',
      sabre_validation_note: note || 'admin_suspended',
      identity_updated_at: nowIso,
    };
  } else if (input.action === 'correct') {
    const resolved = resolveSabreCodes({
      chainCode: input.chainCode,
      hotelCode: input.hotelCode,
      sabreCode: input.sabreCode,
    });
    if (resolved.state !== 'valid') return { ok: false, saved: false, action: 'admin_correct', reason: 'invalid_codes', error: 'invalid_codes' };
    chain = resolved.chainCode!;
    hotel = resolved.hotelCode!;
    status = 'verified';
    manualLock = true;
    if (input.aid) newAid = input.aid;
    patch = {
      chain_code: chain,
      hotel_code: hotel,
      sabre_code: resolved.sabreCode,
      sabre_identity_aid: newAid,
      sabre_identity_status: 'verified',
      sabre_identity_source: 'admin_corrected',
      sabre_verified_at: nowIso,
      sabre_validation_note: '',
      sabre_manual_lock: true,
      identity_updated_at: nowIso,
    };
  }
  patch.identity_version = Math.max(1, Number(target.identityVersion) || 1) + 1;
  const { data, error } = await adminClient
    .from('hotel_profiles')
    .update(patch)
    .eq('user_id', input.userId)
    .eq('match_key', input.matchKey)
    .eq('identity_version', Math.max(1, Number(target.identityVersion) || 1))
    .select('*');
  if (error || !Array.isArray(data) || !data.length) {
    return { ok: false, saved: false, action: `admin_${input.action}`, reason: 'admin_update_failed', error: 'update_failed' };
  }
  const afterRow = mapRow(data[0] as Record<string, unknown>);
  const plan: SabreIdentityWritePlan = {
    action: 'update',
    reason: `admin_${input.action}`,
    existing: target,
    canonicalMatchKey: target.matchKey,
    history: {
      previous_chain_code: currentCodes.chainCode || '',
      previous_hotel_code: currentCodes.hotelCode || '',
      previous_sabre_code: formatSabreCode(currentCodes.chainCode, currentCodes.hotelCode),
      new_chain_code: chain,
      new_hotel_code: hotel,
      new_sabre_code: formatSabreCode(chain, hotel),
      new_status: status,
      change_type: changeType,
      source: 'admin',
      aid: newAid,
      note,
      changed_at: nowIso,
    },
  };
  const historySaved = await writeHistory(adminClient, input.userId, plan, input.actorId);
  return {
    ok: true,
    saved: true,
    action: `admin_${input.action}`,
    reason: `admin_${input.action}`,
    matchKey: input.matchKey,
    before: summary(target),
    after: summary(afterRow),
    historySaved,
  };
}
