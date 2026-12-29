/**
 * Cloudflare Turnstile 前端錯誤分類、重試與告警降噪策略（純函式，方便單元測試）。
 *
 * 設計目的：
 * 1. 自動化／內建瀏覽器（Antigravity、HeadlessChrome、Playwright 等）被 Turnstile 攔下屬正常防護，
 *    停止無限背景重試、也不回報故障告警，避免誤洗管理員聊天室。
 * 2. 真人偶發的 300* / 600* / 200* 暫時性錯誤先自動重試 1 次，重試成功就完全無感；
 *    連試 2 次仍失敗才顯示「重新驗證」按鈕與友善提示，並只記匿名次數不發即時故障警報。
 * 3. 110* / 400*（網域未授權、Sitekey 錯誤）或 render / load timeout 代表網站設定或載入真故障，
 *    維持即時告警，確保第一時間收到通知。
 */

export type TurnstileErrorKind = 'config' | 'transient' | 'unknown';

export interface BrowserEnvLike {
  webdriver?: boolean;
  userAgent?: string;
}

export interface TurnstileErrorDecision {
  kind: TurnstileErrorKind;
  shouldAutoRetry: boolean;
  shouldTrackStatFailCode: boolean;
  shouldTrackStatCountOnly: boolean;
  shouldReportBackend: boolean;
  userMessage: string;
}

const AUTOMATED_UA_RX = /Antigravity\/|HeadlessChrome|Playwright|Puppeteer|PhantomJS|Selenium|WebDriver/i;
const CONFIG_CODE_RX = /^(?:100|102|103|104|105|106|110|400)\d{3}$/;
const TRANSIENT_CODE_RX = /^(?:200|300|600)\d{3}$/;

export function isAutomatedBrowser(env?: BrowserEnvLike): boolean {
  const webdriver =
    env && 'webdriver' in env
      ? Boolean(env.webdriver)
      : typeof navigator !== 'undefined' && Boolean((navigator as Navigator & {webdriver?: boolean}).webdriver);
  if (webdriver) return true;

  const ua =
    env && 'userAgent' in env
      ? String(env.userAgent || '')
      : typeof navigator !== 'undefined'
      ? String(navigator.userAgent || '')
      : '';
  return AUTOMATED_UA_RX.test(ua);
}

export function classifyTurnstileErrorCode(code?: string): TurnstileErrorKind {
  const raw = String(code ?? '')
    .trim()
    .replace(/^turnstile:/i, '');
  if (!raw) return 'unknown';
  if (raw === 'turnstile-render' || raw === 'turnstile-timeout' || CONFIG_CODE_RX.test(raw)) {
    return 'config';
  }
  if (TRANSIENT_CODE_RX.test(raw)) {
    return 'transient';
  }
  return 'unknown';
}

export function decideTurnstileErrorAction(input: {
  code?: string;
  retryCount: number;
  automated: boolean;
}): TurnstileErrorDecision {
  const kind = classifyTurnstileErrorCode(input.code);

  if (input.automated) {
    return {
      kind,
      shouldAutoRetry: false,
      shouldTrackStatFailCode: false,
      shouldTrackStatCountOnly: false,
      shouldReportBackend: false,
      userMessage: '偵測到自動化或內建瀏覽器環境，無法完成人機驗證；請改用一般 Chrome / Safari 瀏覽器開啟。',
    };
  }

  if (kind === 'config') {
    return {
      kind,
      shouldAutoRetry: false,
      shouldTrackStatFailCode: true,
      shouldTrackStatCountOnly: false,
      shouldReportBackend: true,
      userMessage: '人機驗證載入異常，請點「重新驗證」或稍後重新整理頁面。',
    };
  }

  if (kind === 'transient') {
    if (input.retryCount < 1) {
      return {
        kind,
        shouldAutoRetry: true,
        shouldTrackStatFailCode: false,
        shouldTrackStatCountOnly: false,
        shouldReportBackend: false,
        userMessage: '人機驗證連線不穩，正在自動重試…',
      };
    }
    return {
      kind,
      shouldAutoRetry: false,
      shouldTrackStatFailCode: false,
      shouldTrackStatCountOnly: true,
      shouldReportBackend: false,
      userMessage: '人機驗證未通過，請點「重新驗證」；若持續失敗，請暫時關閉廣告攔截器或改用無痕視窗。',
    };
  }

  if (input.retryCount < 1) {
    return {
      kind,
      shouldAutoRetry: true,
      shouldTrackStatFailCode: false,
      shouldTrackStatCountOnly: false,
      shouldReportBackend: false,
      userMessage: '人機驗證暫時中斷，正在自動重試…',
    };
  }

  return {
    kind,
    shouldAutoRetry: false,
    shouldTrackStatFailCode: true,
    shouldTrackStatCountOnly: false,
    shouldReportBackend: true,
    userMessage: '人機驗證未通過，請點「重新驗證」或重新整理頁面再試。',
  };
}
