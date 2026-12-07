// ホームページの日程（data/events.json）を読む
import { fallbackEvents, CALENDAR_URL } from './menus.js';

// ホームページのカレンダーを読む（5分間キャッシュ）。読めなければ公開時点のコピーを使う。
export async function loadEvents(fetcher = fetch) {
  try {
    const res = await fetcher(CALENDAR_URL, { cf: { cacheTtl: 300, cacheEverything: true }, signal: AbortSignal.timeout(4000) });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data)) return { events: data, source: 'live' };
    }
  } catch (e) {
    // 読めなかったときは下のコピーを使う
  }
  return { events: fallbackEvents, source: 'fallback' };
}

