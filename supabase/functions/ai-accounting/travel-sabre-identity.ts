/**
 * Round 10: verified Sabre hotel identity helpers.
 *
 * Supplier codes are identity data, not prices. This module is pure and has
 * no network or database access so it can be exercised in local replay and
 * unit tests. Store writes live in travel-sabre-store.ts and are only called
 * from trusted server flows after a FlyBest response has verified the pair.
 */

export type SabreCodeFields = {
  chainCode?: unknown;
  hotelCode?: unknown;
  sabreCode?: unknown;
};

export type SabreCodeResolution = {
  chainCode?: string;
  hotelCode?: string;
  sabreCode?: string;
  state: 'valid' | 'missing' | 'conflict' | 'invalid';
  source: 'fields' | 'combined' | 'none';
  reasons: string[];
};

const CHAIN_PATTERN = /^[A-Z0-9]{2,3}$/;
// Sabre hotel codes in the FlyBest responses are numeric strings. Keeping the
// pattern numeric also makes an English word such as "ambiguous" fail closed
// instead of being split into a fake chain/hotel pair.
const HOTEL_PATTERN = /^[0-9]{1,8}$/;

function cleanCode(value: unknown): string {
  return String(value ?? '').normalize('NFKC').trim();
}

export function normalizeSabreChain(value: unknown): string {
  const text = cleanCode(value).toUpperCase();
  return CHAIN_PATTERN.test(text) ? text : '';
}

/** Hotel codes are strings; leading zeroes (for example 00123) are kept. */
export function normalizeSabreHotelCode(value: unknown): string {
  const text = cleanCode(value).toUpperCase();
  return HOTEL_PATTERN.test(text) ? text : '';
}

export function parseSabreCode(value: unknown): { chainCode?: string; hotelCode?: string } {
  const text = cleanCode(value);
  if (!text) return {};
  const match = text.match(/^([A-Za-z0-9]{2,3})\s*[:\- ]?\s*([A-Za-z0-9]{1,8})$/);
  if (!match) return {};
  const chainCode = normalizeSabreChain(match[1]);
  const hotelCode = normalizeSabreHotelCode(match[2]);
  return chainCode && hotelCode ? { chainCode, hotelCode } : {};
}

export function formatSabreCode(chainCode: string | undefined, hotelCode: string | undefined): string {
  return chainCode && hotelCode ? `${chainCode} ${hotelCode}` : '';
}

/**
 * Resolve explicit chain_code/hotel_code and the combined sabre_code field.
 * If both representations exist and disagree, the profile is conflicting and
 * no code is returned for an automatic paid query. Never drop leading zeroes
 * or reuse only one half of a conflicting pair.
 */
export function resolveSabreCodes(fields: SabreCodeFields | undefined): SabreCodeResolution {
  const chain = normalizeSabreChain(fields?.chainCode);
  const hotel = normalizeSabreHotelCode(fields?.hotelCode);
  const combined = parseSabreCode(fields?.sabreCode);
  const rawChain = cleanCode(fields?.chainCode);
  const rawHotel = cleanCode(fields?.hotelCode);
  const rawCombined = cleanCode(fields?.sabreCode);

  if (rawChain && !chain) return { state: 'invalid', source: 'none', reasons: ['invalid_chain_code'] };
  if (rawHotel && !hotel) return { state: 'invalid', source: 'none', reasons: ['invalid_hotel_code'] };
  if (rawCombined && !combined.chainCode) return { state: 'invalid', source: 'none', reasons: ['invalid_combined_sabre_code'] };

  const fieldsValid = Boolean(chain && hotel);
  const combinedValid = Boolean(combined.chainCode && combined.hotelCode);
  if (fieldsValid && combinedValid) {
    if (chain !== combined.chainCode || hotel !== combined.hotelCode) {
      return { state: 'conflict', source: 'none', reasons: ['explicit_and_combined_codes_conflict'] };
    }
    return {
      chainCode: chain,
      hotelCode: hotel,
      sabreCode: formatSabreCode(chain, hotel),
      state: 'valid',
      source: 'fields',
      reasons: [],
    };
  }
  if (chain && !hotel && combinedValid) {
    if (chain !== combined.chainCode) {
      return { state: 'conflict', source: 'none', reasons: ['chain_partial_conflicts_with_combined'] };
    }
    return {
      chainCode: chain,
      hotelCode: combined.hotelCode,
      sabreCode: formatSabreCode(chain, combined.hotelCode),
      state: 'valid',
      source: 'combined',
      reasons: [],
    };
  }
  if (hotel && !chain && combinedValid) {
    if (hotel !== combined.hotelCode) {
      return { state: 'conflict', source: 'none', reasons: ['hotel_partial_conflicts_with_combined'] };
    }
    return {
      chainCode: combined.chainCode,
      hotelCode: hotel,
      sabreCode: formatSabreCode(combined.chainCode, hotel),
      state: 'valid',
      source: 'combined',
      reasons: [],
    };
  }
  if (fieldsValid) {
    return {
      chainCode: chain,
      hotelCode: hotel,
      sabreCode: formatSabreCode(chain, hotel),
      state: 'valid',
      source: 'fields',
      reasons: [],
    };
  }
  if (combinedValid) {
    return {
      chainCode: combined.chainCode,
      hotelCode: combined.hotelCode,
      sabreCode: formatSabreCode(combined.chainCode, combined.hotelCode),
      state: 'valid',
      source: 'combined',
      reasons: [],
    };
  }
  return { state: 'missing', source: 'none', reasons: ['sabre_codes_missing'] };
}

/** Backwards-compatible pair-only view used by planning and adapters. */
export function sabreCodesFromProfile(profile: SabreCodeFields | undefined): { chainCode?: string; hotelCode?: string } {
  const resolved = resolveSabreCodes(profile);
  return resolved.state === 'valid'
    ? { chainCode: resolved.chainCode, hotelCode: resolved.hotelCode }
    : {};
}

export function sabreCodeState(profile: SabreCodeFields | undefined): 'valid' | 'missing' | 'conflict' | 'invalid' {
  return resolveSabreCodes(profile).state;
}

export function sabrePairMatches(
  left: { chainCode?: unknown; hotelCode?: unknown },
  right: { chainCode?: unknown; hotelCode?: unknown },
): boolean {
  return normalizeSabreChain(left.chainCode) === normalizeSabreChain(right.chainCode)
    && normalizeSabreHotelCode(left.hotelCode) === normalizeSabreHotelCode(right.hotelCode)
    && Boolean(normalizeSabreChain(left.chainCode) && normalizeSabreHotelCode(left.hotelCode));
}

export type VerifiedFlyBestIdentity = {
  chainCode: string;
  hotelCode: string;
  sabreCode: string;
  aid?: string;
  source: 'mytour+flybest_response' | 'profile+flybest_response';
  candidateCount: number;
  candidateName: string;
  candidateCity?: string;
  candidateCountry?: string;
  responseHotelCode: string;
  verifiedAt: string;
  uniqueCandidate: boolean;
  /** True only after FlyBest's own response header/structured payload matched the pair. */
  verified: boolean;
  reason?: string;
};

export function normalizeResponseHotelCode(value: unknown, chainCode?: string): string {
  let text = cleanCode(value).toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!text) return '';
  const chain = normalizeSabreChain(chainCode);
  if (chain && text.startsWith(chain) && text.length > chain.length) {
    const maybe = text.slice(chain.length);
    if (HOTEL_PATTERN.test(maybe)) text = maybe;
  }
  return text;
}

/**
 * FlyBest may echo its own resolved hotel in metadata. That echo is not proof:
 * the requested Sabre pair must be visible in the actual supplier response
 * (for example the rate header "4 rates for hotel 046333" or a structured
 * hotel_code field), and it must match the candidate pair exactly.
 */
export function flyBestResponseHotelCode(input: {
  payload?: unknown;
  text?: string;
  chainCode?: string;
}): string {
  const direct: string[] = [];
  const visit = (value: unknown, depth: number) => {
    if (!value || depth > 5 || direct.length > 8) return;
    if (Array.isArray(value)) {
      for (const item of value.slice(0, 300)) visit(item, depth + 1);
      return;
    }
    if (typeof value !== 'object') return;
    const record = value as Record<string, unknown>;
    for (const key of ['hotel_code', 'hotelCode', 'sabre_hotel_code', 'sabreHotelCode', 'hotel_id', 'hotelId']) {
      if (typeof record[key] === 'string' || typeof record[key] === 'number') direct.push(String(record[key]));
    }
    if (record.hotel && typeof record.hotel === 'object') {
      const hotel = record.hotel as Record<string, unknown>;
      for (const key of ['code', 'hotel_code', 'hotelCode', 'id']) {
        if (typeof hotel[key] === 'string' || typeof hotel[key] === 'number') direct.push(String(hotel[key]));
      }
    }
    for (const key of ['data', 'result', 'meta', 'hotels', 'hotel_rates', 'rates']) {
      if (record[key] && typeof record[key] === 'object') visit(record[key], depth + 1);
    }
  };
  visit(input.payload, 0);
  const text = String(input.text || '').normalize('NFKC');
  for (const match of text.matchAll(/\b\d+\s+rates?\s+for\s+hotel\s+([A-Za-z0-9-]+)/gi)) direct.push(match[1]);
  for (const match of text.matchAll(/\bhotel[_ -]?code\s*[:=]\s*([A-Za-z0-9-]+)/gi)) direct.push(match[1]);
  for (const match of text.matchAll(/\bSHOWING\s+\d+\s+OF\s+\d+\s+ROWS(?:\s+for\s+hotel\s+([A-Za-z0-9-]+))?/gi)) {
    if (match[1]) direct.push(match[1]);
  }
  const normalized = direct
    .map(value => normalizeResponseHotelCode(value, input.chainCode))
    .filter(Boolean);
  return normalized.length ? normalized[0] : '';
}

export function buildVerifiedFlyBestIdentity(input: {
  chainCode?: unknown;
  hotelCode?: unknown;
  aid?: unknown;
  source: 'mytour+flybest_response' | 'profile+flybest_response';
  candidateCount?: number;
  uniqueCandidate?: boolean;
  candidateName: string;
  candidateCity?: string;
  candidateCountry?: string;
  responseHotelCode?: unknown;
  verifiedAt: string;
}): VerifiedFlyBestIdentity | undefined {
  const chainCode = normalizeSabreChain(input.chainCode);
  const hotelCode = normalizeSabreHotelCode(input.hotelCode);
  if (!chainCode || !hotelCode) return undefined;
  const responseHotelCode = normalizeResponseHotelCode(input.responseHotelCode, chainCode);
  const uniqueCandidate = input.uniqueCandidate !== false;
  const verified = Boolean(
    responseHotelCode
    && responseHotelCode === hotelCode
    && uniqueCandidate
    && input.candidateName,
  );
  return {
    chainCode,
    hotelCode,
    sabreCode: formatSabreCode(chainCode, hotelCode),
    ...(cleanCode(input.aid) ? { aid: cleanCode(input.aid) } : {}),
    source: input.source,
    candidateCount: Math.max(0, Math.trunc(Number(input.candidateCount) || 0)),
    candidateName: input.candidateName,
    ...(input.candidateCity ? { candidateCity: input.candidateCity } : {}),
    ...(input.candidateCountry ? { candidateCountry: input.candidateCountry } : {}),
    responseHotelCode,
    verifiedAt: input.verifiedAt,
    uniqueCandidate,
    verified,
    ...(!verified ? {
      reason: !responseHotelCode
        ? 'flybest_response_code_missing'
        : responseHotelCode !== hotelCode
          ? 'flybest_response_code_mismatch'
          : !uniqueCandidate
            ? 'identity_candidate_ambiguous'
            : 'identity_incomplete',
    } : {}),
  };
}

/** Explicit supplier identity failures only; no inventory/auth/rate errors. */
export function isExplicitInvalidSabreError(text: unknown): boolean {
  const value = String(text || '').normalize('NFKC');
  if (!value) return false;
  if (/rate\s*limit|too\s+many\s+requests|timeout|timed\s+out|unauthori[sz]ed|forbidden|expired|no\s+priced\s+rate|no\s+rates?\s+for\s+hotel|sold\s+out|no\s+availability|not\s+available/i.test(value)) return false;
  return /(?:invalid|unknown|unrecognized|unrecognised)\s+(?:sabre\s+)?(?:chain|hotel)?\s*(?:code|id)\b|(?:hotel|chain|property)\s+(?:code\s+|id\s+)?(?:is\s+)?(?:invalid|unknown|not\s+found|not\s+recogni[sz]ed|not\s+valid)|no\s+such\s+(?:hotel|chain|property)|code\s+(?:does\s+not\s+exist|not\s+found|not\s+valid)|identity\s+mismatch/i.test(value);
}

export type SabreIdentityStatus = 'unverified' | 'verified' | 'pending_confirmation' | 'suspended';

export type HotelIdentityRow = {
  userId?: string;
  matchKey: string;
  city?: string;
  hotelName?: string;
  hotelNameEn?: string;
  providerId?: string;
  address?: string;
  aliases?: string[];
  chainCode?: string;
  hotelCode?: string;
  sabreCode?: string;
  sabreIdentityStatus?: string;
  sabreIdentitySource?: string;
  sabreIdentityAid?: string;
  sabreVerifiedAt?: string;
  sabreValidationNote?: string;
  sabreManualLock?: boolean;
  identityVersion?: number;
};

export type SabreIdentityWriteCandidate = {
  identity: VerifiedFlyBestIdentity;
  /** User-entered/alias names that should match this profile next time. */
  queryNames?: string[];
  hotelName?: string;
  hotelNameEn?: string;
  city?: string;
  countryCode?: string;
  explicitInvalidOld?: boolean;
  traceId?: string;
  now?: Date;
};

export type SabreIdentityWritePlan = {
  action: 'create' | 'update' | 'suspend' | 'mark_pending' | 'noop' | 'skip';
  reason: string;
  existing?: HotelIdentityRow;
  canonicalMatchKey: string;
  patch?: Record<string, unknown>;
  createRow?: Record<string, unknown>;
  history?: Record<string, unknown>;
  verified?: boolean;
};

export function normalizeProfileToken(value: unknown): string {
  return String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, '');
}

export function profileCanonicalMatchKey(city: unknown, name: unknown): string {
  const cityPart = normalizeProfileToken(city).replace(/市$/, '');
  const namePart = normalizeProfileToken(name);
  return JSON.stringify([cityPart, namePart]);
}

function sameCity(left?: string, right?: string): boolean {
  const a = normalizeProfileToken(left).replace(/市$/, '');
  const b = normalizeProfileToken(right).replace(/市$/, '');
  if (!a || !b) return true;
  return a === b || a.includes(b) || b.includes(a);
}

function rowResolvedCodes(row: HotelIdentityRow): { chainCode?: string; hotelCode?: string; state: string } {
  return resolveSabreCodes({
    chainCode: row.chainCode,
    hotelCode: row.hotelCode,
    sabreCode: row.sabreCode,
  });
}

function appendAlias(target: string[], values: unknown[], exclude?: string): string[] {
  const result = [...target];
  for (const raw of values) {
    const value = String(raw ?? '').trim();
    if (!value || value === exclude) continue;
    if (!result.some(item => normalizeProfileToken(item) === normalizeProfileToken(value))) result.push(value);
  }
  return result.slice(0, 20);
}

/**
 * Pure write policy. Callers must already have verified identity evidence and
 * confirmed retention permission. This function never overwrites a manual
 * lock or an existing different verified pair automatically.
 */
export function planSabreIdentityWrite(
  existingRows: HotelIdentityRow[],
  candidate: SabreIdentityWriteCandidate,
): SabreIdentityWritePlan {
  const identity = candidate.identity;
  const canonicalMatchKey = profileCanonicalMatchKey(
    identity.candidateCity || candidate.city || '',
    candidate.hotelName || identity.candidateName,
  );
  if (!identity.verified) {
    return { action: 'skip', reason: identity.reason || 'identity_not_verified', canonicalMatchKey, verified: false };
  }
  if (identity.candidateCount > 1 && !identity.uniqueCandidate) {
    return { action: 'skip', reason: 'identity_candidate_ambiguous', canonicalMatchKey, verified: false };
  }
  const rows = Array.isArray(existingRows) ? existingRows : [];
  const pairMatches = rows.filter(row => rowResolvedCodes(row).chainCode === identity.chainCode
    && rowResolvedCodes(row).hotelCode === identity.hotelCode);
  const nameCityCandidates = rows.filter(row => {
    const names = [row.hotelName, row.hotelNameEn, ...(row.aliases || [])].filter(Boolean) as string[];
    const nameMatched = names.some(name => normalizeProfileToken(name) === normalizeProfileToken(identity.candidateName)
      || normalizeProfileToken(name) === normalizeProfileToken(candidate.hotelName || '')
      || (candidate.queryNames || []).some(query => normalizeProfileToken(query) === normalizeProfileToken(name)));
    return nameMatched && sameCity(row.city, identity.candidateCity || candidate.city);
  });
  const exactKey = rows.find(row => row.matchKey === canonicalMatchKey);
  const codesExistInRow = pairMatches.length ? pairMatches[0] : undefined;
  const target = codesExistInRow || exactKey || nameCityCandidates[0];
  const nowIso = (candidate.now || new Date()).toISOString();
  const patchVerified = {
    chain_code: identity.chainCode,
    hotel_code: identity.hotelCode,
    sabre_code: identity.sabreCode,
    sabre_identity_status: 'verified',
    sabre_identity_source: identity.source,
    sabre_identity_aid: identity.aid || '',
    sabre_verified_at: identity.verifiedAt || nowIso,
    sabre_validation_note: '',
    profile_verified_at: identity.verifiedAt || nowIso,
    identity_updated_at: nowIso,
  };
  if (!target) {
    const aliases = appendAlias([], [identity.candidateName, candidate.hotelName, candidate.hotelNameEn, ...(candidate.queryNames || [])]);
    const hotelName = candidate.hotelName || identity.candidateName;
    const hotelNameEn = candidate.hotelNameEn || (/[\u3400-\u9fff]/.test(identity.candidateName) ? '' : identity.candidateName);
    return {
      action: 'create',
      reason: 'verified_identity_created',
      canonicalMatchKey,
      verified: true,
      createRow: {
        match_key: canonicalMatchKey,
        city: identity.candidateCity || candidate.city || '',
        hotel_name: hotelName,
        hotel_name_en: hotelNameEn,
        aliases,
        ...(candidate.countryCode ? { country_code: candidate.countryCode } : {}),
        ...patchVerified,
        sabre_manual_lock: false,
        identity_version: 1,
      },
      history: {
        previous_chain_code: '',
        previous_hotel_code: '',
        previous_sabre_code: '',
        new_chain_code: identity.chainCode,
        new_hotel_code: identity.hotelCode,
        new_sabre_code: identity.sabreCode,
        new_status: 'verified',
        change_type: 'verified_saved',
        source: identity.source,
        aid: identity.aid || '',
        trace_id: candidate.traceId || null,
        changed_at: nowIso,
      },
    };
  }
  const existingCodes = rowResolvedCodes(target);
  if (target.sabreManualLock) {
    const same = existingCodes.chainCode === identity.chainCode && existingCodes.hotelCode === identity.hotelCode;
    return {
      action: same ? 'noop' : 'mark_pending',
      reason: same ? 'manual_identity_already_same' : 'manual_identity_conflict',
      existing: target,
      canonicalMatchKey: target.matchKey,
      verified: true,
      patch: same ? {
        sabre_verified_at: identity.verifiedAt || nowIso,
        sabre_validation_note: '',
        identity_updated_at: nowIso,
      } : {
        sabre_identity_status: 'pending_confirmation',
        sabre_validation_note: 'manual_identity_conflict',
        identity_updated_at: nowIso,
      },
      history: {
        previous_chain_code: existingCodes.chainCode || '',
        previous_hotel_code: existingCodes.hotelCode || '',
        previous_sabre_code: formatSabreCode(existingCodes.chainCode, existingCodes.hotelCode),
        new_chain_code: existingCodes.chainCode || '',
        new_hotel_code: existingCodes.hotelCode || '',
        new_sabre_code: formatSabreCode(existingCodes.chainCode, existingCodes.hotelCode),
        new_status: same ? (target.sabreIdentityStatus || 'verified') : 'pending_confirmation',
        change_type: same ? 'revalidated' : 'manual_conflict',
        source: identity.source,
        aid: identity.aid || '',
        note: same ? '' : 'manual_identity_conflict',
        trace_id: candidate.traceId || null,
        changed_at: nowIso,
      },
    };
  }
  if (existingCodes.state === 'conflict' || existingCodes.state === 'invalid') {
    return {
      action: 'mark_pending',
      reason: 'existing_profile_codes_conflict',
      existing: target,
      canonicalMatchKey: target.matchKey,
      verified: true,
      patch: {
        sabre_identity_status: 'pending_confirmation',
        sabre_validation_note: 'existing_profile_codes_conflict',
        identity_updated_at: nowIso,
      },
      history: {
        previous_chain_code: target.chainCode || '',
        previous_hotel_code: target.hotelCode || '',
        previous_sabre_code: target.sabreCode || '',
        new_chain_code: target.chainCode || '',
        new_hotel_code: target.hotelCode || '',
        new_sabre_code: target.sabreCode || '',
        new_status: 'pending_confirmation',
        change_type: 'conflict_detected',
        source: identity.source,
        note: 'existing_profile_codes_conflict',
        trace_id: candidate.traceId || null,
        changed_at: nowIso,
      },
    };
  }
  const hasExistingPair = Boolean(existingCodes.chainCode && existingCodes.hotelCode);
  const existingDifferent = hasExistingPair
    && (existingCodes.chainCode !== identity.chainCode || existingCodes.hotelCode !== identity.hotelCode);
  if (existingDifferent && !candidate.explicitInvalidOld) {
    return {
      action: 'mark_pending',
      reason: 'different_verified_identity_conflict',
      existing: target,
      canonicalMatchKey: target.matchKey,
      verified: true,
      patch: {
        sabre_identity_status: 'pending_confirmation',
        sabre_validation_note: 'different_verified_identity_conflict',
        identity_updated_at: nowIso,
      },
      history: {
        previous_chain_code: existingCodes.chainCode || '',
        previous_hotel_code: existingCodes.hotelCode || '',
        previous_sabre_code: formatSabreCode(existingCodes.chainCode, existingCodes.hotelCode),
        new_chain_code: existingCodes.chainCode || '',
        new_hotel_code: existingCodes.hotelCode || '',
        new_sabre_code: formatSabreCode(existingCodes.chainCode, existingCodes.hotelCode),
        new_status: 'pending_confirmation',
        change_type: 'identity_conflict',
        source: identity.source,
        note: 'different_verified_identity_conflict',
        trace_id: candidate.traceId || null,
        changed_at: nowIso,
      },
    };
  }
  const previousStatus = target.sabreIdentityStatus || 'unverified';
  const samePair = existingCodes.chainCode === identity.chainCode && existingCodes.hotelCode === identity.hotelCode;
  const aliases = appendAlias(target.aliases || [], [identity.candidateName, candidate.hotelName, candidate.hotelNameEn, ...(candidate.queryNames || [])], target.hotelName);
  const patch: Record<string, unknown> = {
    ...patchVerified,
    ...(aliases.length ? { aliases } : {}),
    ...(candidate.countryCode && !target.city ? { city: identity.candidateCity || candidate.city || '' } : {}),
    ...(!target.hotelNameEn && candidate.hotelNameEn ? { hotel_name_en: candidate.hotelNameEn } : {}),
    identity_version: Math.max(1, Number(target.identityVersion) || 1) + 1,
  };
  if (!target.hotelName && !target.city) {
    patch.city = identity.candidateCity || candidate.city || '';
    patch.hotel_name = candidate.hotelName || identity.candidateName;
  }
  return {
    action: samePair && previousStatus === 'verified' ? 'noop' : 'update',
    reason: samePair ? 'identity_revalidated' : (candidate.explicitInvalidOld ? 'invalid_identity_replaced' : 'verified_identity_updated'),
    existing: target,
    canonicalMatchKey: target.matchKey,
    verified: true,
    patch,
    history: {
      previous_chain_code: existingCodes.chainCode || '',
      previous_hotel_code: existingCodes.hotelCode || '',
      previous_sabre_code: formatSabreCode(existingCodes.chainCode, existingCodes.hotelCode),
      new_chain_code: identity.chainCode,
      new_hotel_code: identity.hotelCode,
      new_sabre_code: identity.sabreCode,
      new_status: 'verified',
      change_type: samePair ? 'revalidated' : (candidate.explicitInvalidOld ? 'recovered_after_invalid' : 'verified_updated'),
      source: identity.source,
      aid: identity.aid || target.sabreIdentityAid || '',
      trace_id: candidate.traceId || null,
      changed_at: nowIso,
    },
  };
}

export function planSabreIdentitySuspension(
  existingRows: HotelIdentityRow[],
  input: {
    matchKey?: string;
    chainCode?: string;
    hotelCode?: string;
    reason: string;
    traceId?: string;
    now?: Date;
  },
): SabreIdentityWritePlan {
  const rows = Array.isArray(existingRows) ? existingRows : [];
  const target = rows.find(row => input.matchKey && row.matchKey === input.matchKey)
    || rows.find(row => {
      const codes = rowResolvedCodes(row);
      return parseSabreCode(`${input.chainCode || ''} ${input.hotelCode || ''}`).chainCode === codes.chainCode
        && parseSabreCode(`${input.chainCode || ''} ${input.hotelCode || ''}`).hotelCode === codes.hotelCode
        && Boolean(codes.chainCode && codes.hotelCode);
    });
  if (!target) {
    return { action: 'skip', reason: 'identity_row_not_found', canonicalMatchKey: input.matchKey || '' };
  }
  const nowIso = (input.now || new Date()).toISOString();
  const codes = rowResolvedCodes(target);
  const note = String(input.reason || 'invalid_sabre_identity').slice(0, 120);
  const history = {
    previous_chain_code: codes.chainCode || '',
    previous_hotel_code: codes.hotelCode || '',
    previous_sabre_code: formatSabreCode(codes.chainCode, codes.hotelCode),
    new_chain_code: codes.chainCode || '',
    new_hotel_code: codes.hotelCode || '',
    new_sabre_code: formatSabreCode(codes.chainCode, codes.hotelCode),
    new_status: target.sabreManualLock ? (target.sabreIdentityStatus || 'verified') : 'suspended',
    change_type: target.sabreManualLock ? 'manual_conflict' : 'suspended_invalid',
    source: 'flybest_response',
    note,
    trace_id: input.traceId || null,
    changed_at: nowIso,
  };
  if (target.sabreManualLock) {
    // A manual mapping is never silently paused. Surface the conflict for an
    // administrator and keep the confirmed pair in use until they decide.
    return {
      action: 'skip',
      reason: 'manual_identity_locked_conflict',
      existing: target,
      canonicalMatchKey: target.matchKey,
      verified: false,
      history: { ...history, change_type: 'manual_conflict' },
    };
  }
  return {
    action: 'suspend',
    reason: note,
    existing: target,
    canonicalMatchKey: target.matchKey,
    patch: {
      sabre_identity_status: 'suspended',
      sabre_validation_note: note,
      identity_updated_at: nowIso,
      identity_version: Math.max(1, Number(target.identityVersion) || 1) + 1,
    },
    history,
  };
}
