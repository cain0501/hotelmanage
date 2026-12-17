/**
 * Recover the most recent hotel search result for a conversation.
 *
 * Dida's nextPageToken is valid for two hours. The chat transport only keeps
 * user/assistant text between turns, so without this small state loader a
 * follow-up like "换一批" cannot reuse the previous hotel cursor.
 */

export type RecentTravelSearchState = {
  retrieved_at: string;
  query: Record<string, unknown>;
  next_page_token: string | null;
  displayed_count: number;
};

type TravelStateClient = {
  from(table: string): any;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export function extractRecentTravelSearch(result: unknown, createdAt: string): RecentTravelSearchState | null {
  if (!isRecord(result)) return null;
  const reference = result.travel_reference;
  if (!isRecord(reference) || reference.kind !== 'hotel_reference_search') return null;
  const query = isRecord(reference.query) ? reference.query : {};
  const token = typeof reference.next_page_token === 'string' && reference.next_page_token.trim()
    ? reference.next_page_token.trim()
    : null;
  const displayedCount = Array.isArray(reference.hotels) ? reference.hotels.length : 0;
  return {
    retrieved_at: typeof reference.retrieved_at === 'string' && reference.retrieved_at ? reference.retrieved_at : createdAt,
    query,
    next_page_token: token,
    displayed_count: displayedCount,
  };
}

export async function loadRecentTravelSearch(
  client: TravelStateClient,
  options: { conversationId: string | null; userId: string; now?: Date; maxAgeMs?: number },
): Promise<RecentTravelSearchState | null> {
  const { conversationId, userId } = options;
  if (!client || !conversationId || !userId) return null;
  const now = options.now || new Date();
  const maxAgeMs = Number.isFinite(options.maxAgeMs) && Number(options.maxAgeMs) > 0
    ? Number(options.maxAgeMs)
    : 2 * 60 * 60 * 1000;
  const since = new Date(now.getTime() - maxAgeMs).toISOString();
  const { data, error } = await client
    .from('assistant_tool_calls')
    .select('result,created_at')
    .eq('conversation_id', conversationId)
    .eq('user_id', userId)
    .eq('tool_name', 'search_travel_hotels')
    .eq('status', 'completed')
    .gte('created_at', since)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    console.warn('recent travel search unavailable', error.message);
    return null;
  }
  return extractRecentTravelSearch(data?.result, String(data?.created_at || ''));
}
