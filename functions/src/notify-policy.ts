/**
 * PhotoPoet 通知降噪、錯誤分類與公開姓名去識別化規則（純函式，方便單元測試）。
 *
 * 原則：
 * - 一般寫詩成功、每日 3 首上限用完 → 不洗版即時推播，統一由每日 07:30 小工具摘要與 Firestore stats 彙整。
 * - 真實故障（Gemini 失敗／逾時／安全攔截／存詩失敗／圖片代理例外／每日備份失敗／前端崩潰／匯出失敗）→
 *   即時推送到小工具專屬 Google Chat 聊天室（10 分鐘同類節流）。
 * - 公開詩牆一律對作者姓名做去識別化處理（如 戴O恩、王O）。
 */

export type GeminiErrorCategory =
  | 'quota-exhausted'
  | 'overload'
  | 'timeout'
  | 'safety-blocked'
  | 'empty-output'
  | 'internal';

export interface ClassifiedGeminiError {
  category: GeminiErrorCategory;
  httpStatus: number;
  userMessage: string;
  alertStatus: 'failed' | 'warning';
  alertTitle: string;
  alertHero?: string;
  footerNote: string;
}

const CJK_RX = /[\u4e00-\u9fff]/;

/**
 * 公開詩牆作者名稱去識別化：
 * - 中文 2 字 → 首字 + O（例：王明 → 王O）
 * - 中文 3 字以上 → 首字 + O... + 尾字（例：戴思恩 → 戴O恩）
 * - 英文 / 混合名稱 → 保留首字與尾字，中間遮蔽（例：Kevin → K***n）
 * - 空白或「匿名詩人」→ 匿名詩人
 */
export function maskDisplayName(raw: string | null | undefined): string {
  const cleaned = String(raw || '').trim();
  if (!cleaned) return '匿名詩人';
  if (cleaned === '匿名' || cleaned === '匿名詩人') return '匿名詩人';
  // 若已去識別化（例：戴O恩、王O）不再重複破壞
  if (/^[\u4e00-\u9fff][O○＊*]+[\u4e00-\u9fff]?$/.test(cleaned)) return cleaned;

  // 拿掉可能附帶的括號備註或 email 網域
  const base = cleaned.includes('@') ? cleaned.split('@')[0].trim() : cleaned;
  const chars = Array.from(base);
  if (chars.length <= 1) return `${chars[0]}O`;

  if (CJK_RX.test(base)) {
    // 若含空白（如 "王 小明"），先壓縮空白再遮蔽中文姓名
    const compact = Array.from(base.replace(/\s+/g, ''));
    if (compact.length === 2) return `${compact[0]}O`;
    return `${compact[0]}${'O'.repeat(compact.length - 2)}${compact[compact.length - 1]}`;
  }

  if (chars.length === 2) return `${chars[0]}*`;
  return `${chars[0]}${'*'.repeat(Math.min(4, chars.length - 2))}${chars[chars.length - 1]}`;
}

/** 將 Gemini / 生詩流程錯誤分流為白話提示＋告警層級 */
export function classifyGeminiError(err: any): ClassifiedGeminiError {
  const errCode = String(err?.code || '');
  const errStatus = typeof err?.status === 'number' ? err.status : 500;
  const errMsg = String(err?.message || err || '生成詩詞失敗');

  if (
    errCode === 'timeout' ||
    err?.name === 'TimeoutError' ||
    err?.name === 'AbortError' ||
    /aborted due to timeout|timed out/i.test(errMsg)
  ) {
    return {
      category: 'timeout',
      httpStatus: 504,
      userMessage: 'AI 構思時間較長，本次請求逾時，請再試一次。',
      alertStatus: 'warning',
      alertTitle: '生詩逾時（超過 45 秒）',
      footerNote: '已自動退還老師次數；若頻繁逾時請檢查 Gemini 服務延遲。',
    };
  }

  if (
    errCode === 'safety-blocked' ||
    /安全過濾|SAFETY|PROHIBITED_CONTENT/i.test(errMsg)
  ) {
    return {
      category: 'safety-blocked',
      httpStatus: 422,
      userMessage: '這張照片可能觸發 AI 安全審查機制，請換一張照片再試。',
      alertStatus: 'warning',
      alertTitle: '照片觸發 AI 安全過濾',
      footerNote: '已自動退還老師次數；僅通知 Google Chat，不佔 LINE 額度。',
    };
  }

  if (
    errStatus === 429 ||
    /quota|RESOURCE_EXHAUSTED|Too Many Requests|rate ?limit/i.test(errMsg)
  ) {
    return {
      category: 'quota-exhausted',
      httpStatus: 429,
      userMessage: 'AI 今日的免費額度暫時用完了，請稍後再試或改用「點亮詩意 Gemini 技能」。',
      alertStatus: 'failed',
      alertTitle: 'Gemini 免費額度用盡',
      alertHero: '今日 Gemini quota 已耗盡 ✦',
      footerNote: '已自動退還老師次數；請檢查 Google AI Studio 額度或帳務狀態。',
    };
  }

  if (errStatus === 503 || /overload|UNAVAILABLE|503/i.test(errMsg)) {
    return {
      category: 'overload',
      httpStatus: 503,
      userMessage: 'AI 模型目前較忙碌，請稍候幾秒再試一次。',
      alertStatus: 'warning',
      alertTitle: 'Gemini 暫時過載（503）',
      footerNote: '已自動退還老師次數；常見於尖峰時段，僅推 Google Chat。',
    };
  }

  if (errCode === 'empty-output' || /未能產生有效的輸出/.test(errMsg)) {
    return {
      category: 'empty-output',
      httpStatus: 502,
      userMessage: 'AI 這次沒有寫出完整詩句，已退還您的次數，請再試一次。',
      alertStatus: 'failed',
      alertTitle: 'AI 回傳空白或格式異常',
      footerNote: '已自動退還老師次數；若連續發生請檢查提示詞與模型輸出格式。',
    };
  }

  return {
    category: 'internal',
    httpStatus: errStatus >= 400 && errStatus < 600 ? errStatus : 500,
    userMessage: '生成詩詞時發生系統異常，已退還您的次數，請稍後再試。',
    alertStatus: 'failed',
    alertTitle: `生詩失敗（HTTP ${errStatus}）`,
    footerNote: '已自動退還老師次數；請查 Cloud Functions logs 排查原因。',
  };
}

const CLIENT_NOISE_PATTERNS: RegExp[] = [
  /今天.*(用完|上限)/,
  /quota\/daily-limit/i,
  /請先用\s*Google\s*帳號登入/,
  /auth\/popup-closed-by-user/i,
  /auth\/cancelled-popup-request/i,
  /AbortError/i,
  /failed to fetch|load failed|networkerror|network request failed/i,
  /ResizeObserver loop/i,
  /Script error\.?$/i,
];

const IMPORTANT_CLIENT_STAGES = new Set([
  'window-error',
  'unhandled-rejection',
  'download-image',
  'publish-poem',
  'turnstile-error',
]);

/** Cloudflare Turnstile 訪客環境／疑似機器人／網路逾時類代碼（200* / 300* / 600*），非網站設定故障 */
const TURNSTILE_TRANSIENT_CODE_RX = /^turnstile:(?:200|300|600)\d{3}$/i;
const TURNSTILE_TRANSIENT_MSG_RX = /[（(](?:200|300|600)\d{3}[）)]/;

/**
 * 判斷前端回報的錯誤事件是否應即時推送到小工具專屬聊天室。
 * 攔截使用者主動取消、一般網路瞬斷與每日額度上限噪音，保留真正要修的 bug。
 */
export function shouldNotifyClientError(input: {
  stage?: string;
  code?: string;
  message?: string;
}): boolean {
  const stage = String(input.stage || '').trim();
  const code = String(input.code || '').trim();
  const message = String(input.message || '').trim();
  const combined = `${code} ${message}`;

  if (!message && !code) return false;
  if (CLIENT_NOISE_PATTERNS.some((rx) => rx.test(combined))) return false;
  if (
    stage === 'turnstile-error' &&
    (TURNSTILE_TRANSIENT_CODE_RX.test(code) || TURNSTILE_TRANSIENT_MSG_RX.test(message))
  ) {
    return false;
  }
  if (IMPORTANT_CLIENT_STAGES.has(stage)) return true;
  if (stage === 'auth-signin' && /popup-blocked/i.test(combined)) return false;
  return true;
}
