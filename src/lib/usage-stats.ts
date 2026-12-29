'use client';

/**
 * 點亮詩意 Pro 匿名使用漏斗統計 ＋ 前端嚴重錯誤即時通報
 *
 * 隱私底線：
 * - 匿名統計只送「次數、錯誤短碼、裝置類型、來源類型、版本號」給 Akai recordByokUsage
 * - 絕不送姓名、Email、照片、詩句內容或個人識別碼
 * - 老師可於頁尾隨時關閉（localStorage: photopoet.noStats = '1'）
 * - 嚴重前端錯誤（未捕獲例外、長輩圖匯出失敗、公開詩作失敗等）另送 /api/client-error 即時通知管理員
 */

export const APP_VERSION_TAG = 'v1.2.0';

const ALLOWED_HOSTS = new Set(['cagoooo.github.io', 'photopoet-ha364.web.app']);
const RECORD_BYOK_URL = 'https://asia-east1-akai-e693f.cloudfunctions.net/recordByokUsage';

const KEY_NO_STATS = 'photopoet.noStats';
const KEY_DAY_STATE = 'photopoet.statsDay';
const KEY_ERR_DEDUPE = 'photopoet.clientErrSent';

export type StatCountKey =
  | 'open'
  | 'dayOpen'
  | 'firstOpen'
  | 'loginClick'
  | 'loginOk'
  | 'loginFail'
  | 'photoAdd'
  | 'photoReject'
  | 'urlFetchOk'
  | 'urlFetchFail'
  | 'poemOk'
  | 'poemFail'
  | 'poemRegen'
  | 'publishWall'
  | 'downloadImg'
  | 'copyPoem'
  | 'printPoem'
  | 'sharePoem'
  | 'ttsPlay'
  | 'turnstileFail'
  | 'quotaOut'
  | 'skillClick'
  | 'stuck'
  | 'jsError';

type DayState = {date: string; fail: number; ok: boolean; stuck: boolean};

let pendingCounts: Record<string, number> = {};
let pendingCodes: Record<string, number> = {};
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let started = false;
let jsErrorCount = 0;

function isProductionHost(): boolean {
  if (typeof window === 'undefined') return false;
  return ALLOWED_HOSTS.has(window.location.hostname);
}

function statsEndpoint(): string {
  return isProductionHost() ? RECORD_BYOK_URL : '';
}

function todayKey(): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Taipei',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
}

function removeStorage(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

function readDayState(): DayState {
  const today = todayKey();
  try {
    const raw = readStorage(KEY_DAY_STATE);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<DayState>;
      if (parsed.date === today) {
        return {
          date: today,
          fail: Number(parsed.fail) || 0,
          ok: Boolean(parsed.ok),
          stuck: Boolean(parsed.stuck),
        };
      }
    }
  } catch {
    /* ignore */
  }
  return {date: today, fail: 0, ok: false, stuck: false};
}

function writeDayState(state: DayState): void {
  writeStorage(KEY_DAY_STATE, JSON.stringify(state));
}

export function isStatsEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  return readStorage(KEY_NO_STATS) !== '1';
}

export function setStatsEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  if (enabled) {
    removeStorage(KEY_NO_STATS);
  } else {
    writeStorage(KEY_NO_STATS, '1');
    pendingCounts = {};
    pendingCodes = {};
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
  }
}

export function detectDevice(): 'mobile' | 'tablet' | 'desktop' {
  if (typeof navigator === 'undefined') return 'desktop';
  const ua = navigator.userAgent || '';
  if (
    /iPad|Tablet/i.test(ua) ||
    (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ||
    (/Android/i.test(ua) && !/Mobile/i.test(ua))
  ) {
    return 'tablet';
  }
  return /Mobi|iPhone|Android/i.test(ua) ? 'mobile' : 'desktop';
}

function detectSource(): string {
  if (typeof navigator === 'undefined' || typeof document === 'undefined') return 'direct';
  const ua = navigator.userAgent || '';
  if (/\bLine\//i.test(ua)) return 'line';
  if (/Barcelona|\bThreads\//i.test(ua)) return 'threads';
  if (/FBAN|FBAV|FB_IAB|Messenger/i.test(ua)) return 'facebook';
  if (/Instagram/i.test(ua)) return 'instagram';
  let host = '';
  try {
    if (!document.referrer) return 'direct';
    host = new URL(document.referrer).hostname.toLowerCase();
  } catch {
    return 'direct';
  }
  if (host === 'cagoooo.github.io') return 'akai';
  if (/threads\.(net|com)$/.test(host)) return 'threads';
  if (/facebook\.com$|fb\.com$/.test(host)) return 'facebook';
  if (/instagram\.com$/.test(host)) return 'instagram';
  if (/line\.me$/.test(host)) return 'line';
  if (/(^|\.)google\./.test(host)) return 'google';
  if (/\.edu\.tw$/.test(host)) return 'school';
  return 'other';
}

export function trackStat(key: StatCountKey, n = 1): void {
  const url = statsEndpoint();
  if (!url || !isStatsEnabled() || n <= 0) return;
  pendingCounts[key] = (pendingCounts[key] || 0) + n;
  if (key === 'poemOk') {
    const day = readDayState();
    if (!day.ok) {
      day.ok = true;
      writeDayState(day);
    }
  }
  if (!flushTimer) {
    flushTimer = setTimeout(flushStats, 4000);
  }
}

export function trackStatFail(key: StatCountKey, code: string, countsTowardStuck = true): void {
  const url = statsEndpoint();
  if (!url || !isStatsEnabled()) return;
  const cleanCode = code || 'other';
  pendingCodes[cleanCode] = (pendingCodes[cleanCode] || 0) + 1;
  trackStat(key, 1);
  if (countsTowardStuck) {
    const day = readDayState();
    day.fail += 1;
    if (day.fail >= 3 && !day.ok && !day.stuck) {
      day.stuck = true;
      trackStat('stuck', 1);
    }
    writeDayState(day);
  }
}

export function trackScriptError(kind: string | undefined, line: number): void {
  const url = statsEndpoint();
  if (!url || !isStatsEnabled()) return;
  jsErrorCount += 1;
  if (jsErrorCount > 3) return;
  const safeKind =
    /^(TypeError|ReferenceError|RangeError|SyntaxError|QuotaExceededError|InvalidStateError|NotAllowedError)$/.test(
      kind || ''
    )
      ? kind!
      : 'Error';
  const safeLine = Math.max(0, Math.min(99999, Math.round(Number(line) || 0)));
  pendingCodes[`js:${safeKind}:app:${safeLine}`] = (pendingCodes[`js:${safeKind}:app:${safeLine}`] || 0) + 1;
  trackStat('jsError', 1);
}

export function flushStats(): void {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  const url = statsEndpoint();
  const counts = pendingCounts;
  const codes = pendingCodes;
  pendingCounts = {};
  pendingCodes = {};
  if (!url || !isStatsEnabled() || Object.keys(counts).length === 0) return;

  const body = JSON.stringify({
    tool: 'photopoet',
    version: APP_VERSION_TAG,
    device: detectDevice(),
    source: detectSource(),
    counts,
    codes,
  });

  try {
    if (!(navigator.sendBeacon && navigator.sendBeacon(url, body))) {
      fetch(url, {method: 'POST', body, keepalive: true}).catch(() => {});
    }
  } catch {
    /* ignore */
  }
}

/**
 * 即時上報嚴重前端錯誤給 PhotoPoet 後端 /api/client-error → 小工具專屬 Google Chat 聊天室。
 * 同場 session 內同類型錯誤去重（上限 4 則），絕不阻塞或影響畫面。
 */
export function reportClientErrorToBackend(input: {
  stage: string;
  code?: string;
  message: string;
}): void {
  if (!isProductionHost()) return;
  const msg = String(input.message || '').trim();
  if (!msg) return;

  try {
    const raw = window.sessionStorage.getItem(KEY_ERR_DEDUPE);
    const seen: string[] = raw ? JSON.parse(raw) : [];
    const sig = `${input.stage}:${input.code || msg.slice(0, 40)}`;
    if (seen.includes(sig) || seen.length >= 4) return;
    seen.push(sig);
    window.sessionStorage.setItem(KEY_ERR_DEDUPE, JSON.stringify(seen));
  } catch {
    /* ignore */
  }

  const apiBase = process.env.NEXT_PUBLIC_API_BASE || '';
  const payload = JSON.stringify({
    stage: input.stage,
    code: input.code || '',
    message: msg.slice(0, 280),
    version: APP_VERSION_TAG,
    device: detectDevice(),
    path: typeof window !== 'undefined' ? window.location.pathname : '/',
  });

  fetch(`${apiBase}/api/client-error`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: payload,
    keepalive: true,
  }).catch(() => {});
}

export function startUsageStats(): () => void {
  if (typeof window === 'undefined' || started) return () => {};
  started = true;

  const onVis = () => {
    if (document.visibilityState === 'hidden') flushStats();
  };
  const onError = (e: ErrorEvent) => {
    const msg = e.message || e.error?.message || '';
    if (!msg || /ResizeObserver loop|Script error\.?$/i.test(msg)) return;
    trackScriptError(e.error?.name, e.lineno || 0);
    reportClientErrorToBackend({
      stage: 'window-error',
      code: e.error?.name || 'Error',
      message: `${msg}${e.lineno ? ` (L${e.lineno})` : ''}`,
    });
  };
  const onRejection = (e: PromiseRejectionEvent) => {
    const reason = e.reason;
    const msg = reason instanceof Error ? reason.message : String(reason || '');
    const name = reason instanceof Error ? reason.name : 'Error';
    if (!msg || /AbortError|popup-closed-by-user|Failed to fetch|Load failed/i.test(`${name} ${msg}`)) return;
    trackScriptError(name, 0);
    reportClientErrorToBackend({
      stage: 'unhandled-rejection',
      code: name,
      message: msg,
    });
  };

  document.addEventListener('visibilitychange', onVis);
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);

  if (statsEndpoint() && isStatsEnabled()) {
    const raw = readStorage(KEY_DAY_STATE);
    const today = todayKey();
    if (!raw) {
      trackStat('firstOpen', 1);
    }
    const prevDate = (() => {
      try {
        return raw ? (JSON.parse(raw) as {date?: string}).date : '';
      } catch {
        return '';
      }
    })();
    if (prevDate !== today) {
      trackStat('dayOpen', 1);
      writeDayState({date: today, fail: 0, ok: false, stuck: false});
    }
    trackStat('open', 1);
  }

  return () => {
    document.removeEventListener('visibilitychange', onVis);
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onRejection);
    started = false;
  };
}
