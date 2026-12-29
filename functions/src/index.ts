/**
 * PhotoPoet Cloud Functions (gen2, region asia-east1)
 *
 *   POST /api/generate      → generatePoem      (Gemini API + Auth + Turnstile + Quota)
 *   POST /api/publish       → publishPoem       (作者事後將私人詩公開到詩牆，姓名自動去識別化)
 *   POST /api/client-error  → reportClientError (前端嚴重錯誤即時通報小工具專屬聊天室)
 *   GET  /api/proxy         → proxyImage        (CORS-bypass image fetcher with SSRF guards)
 *   Cron 03:00 Asia/Taipei  → dailyBackup       (Firestore 每日備份，失敗即告警)
 */

import {onRequest} from 'firebase-functions/v2/https';
import {onSchedule} from 'firebase-functions/v2/scheduler';
import {defineSecret} from 'firebase-functions/params';
import {setGlobalOptions} from 'firebase-functions/v2';
import * as functionsV1 from 'firebase-functions/v1';
import {generatePoemWithGemini, isValidPhotoDataUri} from './poem-gemini';
import {lookup} from 'node:dns/promises';
import {isIP} from 'node:net';
import {verifyTurnstile, getClientIp} from './turnstile';
import {
  verifyIdToken,
  consumeQuota,
  refundQuota,
  savePoem,
  publishPoemByOwner,
  deletePoemByOwner,
  recordDailyStat,
  DAILY_LIMIT,
  QUOTA_EXCEEDED_MESSAGE,
} from './auth-quota';
import {notifyAdmin, type AlertCard} from './notify-line';
import {notifyGoogleChat} from './notify-google-chat';
import {classifyGeminiError, shouldNotifyClientError} from './notify-policy';

setGlobalOptions({region: 'asia-east1', maxInstances: 10});

const GEMINI_KEY = defineSecret('GOOGLE_GENAI_API_KEY');
const TURNSTILE_SECRET = defineSecret('TURNSTILE_SECRET');
const LINE_TOKEN = defineSecret('PHOTOPOET_LINE_CHANNEL_ACCESS_TOKEN');
const LINE_ADMIN = defineSecret('PHOTOPOET_LINE_ADMIN_USER_ID');
const SMALL_TOOLS_CHAT_WEBHOOK_URL = defineSecret('SMALL_TOOLS_CHAT_WEBHOOK_URL');

const CLIENT_ERROR_ALLOWED_ORIGINS = new Set([
  'https://cagoooo.github.io',
  'https://photopoet-ha364.web.app',
  'https://photopoet-ha364.firebaseapp.com',
]);

/** 簡易記憶體速率限制（避免單一 IP 惡意灌爆前端錯誤通報端點） */
const clientErrHits = new Map<string, {count: number; start: number}>();
function allowClientErrorRate(ip: string): boolean {
  const now = Date.now();
  if (clientErrHits.size > 500) clientErrHits.clear();
  const entry = clientErrHits.get(ip);
  if (!entry || now - entry.start >= 60_000) {
    clientErrHits.set(ip, {count: 1, start: now});
    return true;
  }
  entry.count += 1;
  return entry.count <= 15;
}

/**
 * 站務錯誤即時告警：
 * - Google Chat（小工具專屬聊天室 SMALL_TOOLS_CHAT_WEBHOOK_URL）：
 *   真實錯誤與異常立即推送（10 分鐘同類節流防洗版），回應前最多等 2.5 秒，失敗不影響主功能。
 * - LINE：僅在嚴重 failed（非過載／逾時／安全攔截）時備援推送，沿用 24h 去重節省免費月額度。
 */
async function notifyOpsError(card: AlertCard, dedupeWindowMs = 10 * 60 * 1000): Promise<void> {
  if (card.status === 'failed') {
    notifyAdmin(card).catch(() => {});
  }
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    notifyGoogleChat(card, {dedupeWindowMs}).catch(() => {}),
    new Promise<void>(resolve => {
      timer = setTimeout(resolve, 2500);
    }),
  ]);
  if (timer) clearTimeout(timer);
}

function todayKeyTaipei(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export const onUserRegistered = functionsV1
  .region('asia-east1')
  .runWith({secrets: ['GOOGLE_CHAT_WEBHOOK_URL']})
  .auth.user()
  .onCreate(async user => {
    const isAnonymous = !user.email && (!user.providerData || user.providerData.length === 0);
    if (isAnonymous) return;

    await notifyGoogleChat({
      status: 'success',
      dedupeKey: `auth-user-created-${user.uid}`,
      title: '新使用者註冊成功',
      hero: user.displayName || user.email || user.uid,
      fields: [
        {icon: '👤', label: '使用者', value: user.displayName || '未提供名稱'},
        {icon: '✉️', label: 'Email', value: user.email || '未提供 Email'},
        {icon: '🆔', label: 'UID', value: user.uid},
      ],
      footerNote: 'Firebase Auth onCreate',
    });
  });

// ─────────────────────────────────────────────────────────────────
// generatePoem
// ─────────────────────────────────────────────────────────────────

const POEM_STYLES = [
  'modern',
  'seven-jueju',
  'five-jueju',
  'haiku',
  'taigi',
  'elder',
] as const;
type PoemStyle = (typeof POEM_STYLES)[number];

const STYLE_INSTRUCTIONS: Record<PoemStyle, string> = {
  'modern':
    '請寫一首自由形式的繁體中文現代詩，4-8 行，有意象、有情感，可長短句交錯。',
  'seven-jueju':
    '請寫一首四句、每句七字（共 28 字）的繁體中文絕句，講求對仗工整、意境深遠。',
  'five-jueju':
    '請寫一首四句、每句五字（共 20 字）的繁體中文絕句，言簡意賅、留白有韻。',
  'haiku':
    '請寫一首三行的繁體中文俳句（5-7-5 字節奏），抓取一個瞬間的感受或景物。',
  'taigi':
    '請用台語白話文寫一首親切自然的繁體中文短詩，4-6 行，可帶點俚語或日常感。',
  'elder':
    '請寫一段溫暖正向的繁體中文早安問候語（2-4 行），適合長輩使用，加上祝福或人生小哲理。',
};

const STYLE_DISPLAY: Record<PoemStyle, string> = {
  'modern': '🌸 現代詩',
  'seven-jueju': '🏯 七言絕句',
  'five-jueju': '🎋 五言絕句',
  'haiku': '🍃 俳句',
  'taigi': '🌾 台語白話',
  'elder': '🌅 早安問候語',
};

function isPoemStyle(s: unknown): s is PoemStyle {
  return typeof s === 'string' && (POEM_STYLES as readonly string[]).includes(s);
}

export const generatePoem = onRequest(
  {
    secrets: [GEMINI_KEY, TURNSTILE_SECRET, LINE_TOKEN, LINE_ADMIN, SMALL_TOOLS_CHAT_WEBHOOK_URL],
    cors: true,
    memory: '512MiB',
    timeoutSeconds: 60,
    concurrency: 20,
  },
  async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.status(204).send('');
      return;
    }
    if (req.method !== 'POST') {
      res.status(405).json({error: 'Method Not Allowed'});
      return;
    }

    const body = req.body || {};

    // 1️⃣ Auth — must be a real Google-signed-in user
    const user = await verifyIdToken(req.headers.authorization);
    if (!user) {
      res.status(401).json({error: '請先用 Google 帳號登入才能使用', code: 'auth/google-login-required'});
      return;
    }

    // 2️⃣ Turnstile
    const turnstile = await verifyTurnstile(
      body.turnstileToken,
      process.env.TURNSTILE_SECRET,
      getClientIp(req as any)
    );
    if (!turnstile.ok) {
      recordDailyStat('turnstileBlocked').catch(() => {});
      await notifyOpsError({
        status: 'warning',
        dedupeKey: `turnstile-blocked-${todayKeyTaipei()}`,
        title: 'Turnstile 人機驗證未通過',
        hero: turnstile.reason || '驗證未通過',
        fields: [
          {icon: '🛡️', label: '階段', value: 'Turnstile 驗證'},
          {icon: '📌', label: '原因', value: turnstile.reason || '驗證未通過'},
        ],
        footerNote: '已擋下請求、未消耗 Gemini 額度；若短時間大量出現請檢查 Cloudflare Turnstile 設定。',
      });
      res.status(403).json({
        error: turnstile.reason || '人機驗證失敗，請稍候重新驗證再試。',
        code: 'turnstile/failed',
      });
      return;
    }

    // 照片格式檢查放在扣次數之前，避免照片異常被白扣一次
    const photoDataUri: string | undefined = body.photoDataUri || body.photo;

    if (!photoDataUri || typeof photoDataUri !== 'string') {
      res.status(400).json({error: '照片為必填欄位'});
      return;
    }

    if (photoDataUri.length > 14 * 1024 * 1024) {
      res.status(413).json({error: '圖片過大，請壓縮後再試'});
      return;
    }

    const style: PoemStyle = isPoemStyle(body.style) ? body.style : 'modern';
    const styleInstruction = STYLE_INSTRUCTIONS[style];
    const isRegenerate = body.regenerate === true;
    const freshSeed = isRegenerate
      ? `（這是同一張照片的重新詮釋第 ${Math.floor(Math.random() * 9999)} 次嘗試，請以全新角度切入，避免重複先前可能的詩句。）`
      : '';

    if (!isValidPhotoDataUri(photoDataUri)) {
      res.status(400).json({error: '輸入格式不正確'});
      return;
    }

    // 3️⃣ Per-user daily quota (transactional inc, no race)
    const quota = await consumeQuota(user);
    if (!quota.ok) {
      // 每日 3 首用完屬正常限流設計，已寫入 stats/daily-*.blocked 與匿名日報，不即時洗版聊天室
      res.status(429).json({
        error: quota.reason || QUOTA_EXCEEDED_MESSAGE,
        code: 'quota/daily-limit',
        remaining: 0,
        dailyLimit: DAILY_LIMIT,
      });
      return;
    }

    try {
      const output = await generatePoemWithGemini(
        {photoDataUri, styleInstruction, freshSeed, isRegenerate},
        GEMINI_KEY.value()
      );

      // store history (best-effort — 寫入失敗立即通知小工具專屬聊天室，但不阻斷老師看到詩)
      const publishToWall = body.publishToWall === true;
      let poemId: string | null = null;
      try {
        poemId = await savePoem(user.uid, output.poem, {
          style,
          isPublic: publishToWall,
          displayName:
            user.name ||
            (user.email ? user.email.split('@')[0] : null) ||
            '匿名詩人',
        });
      } catch (e: any) {
        console.warn('[generatePoem] savePoem failed', e);
        recordDailyStat('saveErrors').catch(() => {});
        await notifyOpsError({
          status: 'warning',
          dedupeKey: `save-poem-failed-${todayKeyTaipei()}`,
          title: '詩作存進雲端失敗',
          fields: [
            {icon: '🎨', label: '風格', value: STYLE_DISPLAY[style]},
            {icon: '💬', label: '錯誤', value: String(e?.message || e).slice(0, 200)},
          ],
          footerNote: '老師前端仍可正常看到詩，但「我的詩」紀錄未成功存檔，請檢查 Firestore 狀態。',
        });
      }

      // 2026-12-29 降噪：一般成功寫詩不再逐筆推播洗版，統一由每日 07:30 小工具摘要與後台儀表板彙報
      res.status(200).json({
        poem: output.poem,
        style,
        remaining: quota.remaining,
        dailyLimit: DAILY_LIMIT,
        poemId,
      });
    } catch (err: any) {
      console.error('[generatePoem] error', err);
      recordDailyStat('geminiErrors').catch(() => {});
      // AI 沒寫出詩就立刻退回當次次數
      const refunded = await refundQuota(user.uid, quota.day);
      const remainingAfter = refunded ?? quota.remaining;

      const classified = classifyGeminiError(err);
      const rawErrMsg = String(err?.message || err || '生成詩詞失敗');
      const todayKeyForErr = todayKeyTaipei();

      await notifyOpsError({
        status: classified.alertStatus,
        dedupeKey: `gemini-${classified.category}-${todayKeyForErr}`,
        title: classified.alertTitle,
        hero: classified.alertHero,
        fields: [
          {icon: '🎨', label: '風格', value: `${STYLE_DISPLAY[style]}${isRegenerate ? '（再寫一首）' : ''}`},
          {icon: '🏷️', label: '錯誤分類', value: `${classified.category}（HTTP ${classified.httpStatus}）`},
          {icon: '🔢', label: '額度處理', value: refunded !== null ? `已退還（剩餘 ${remainingAfter} 次）` : `退還失敗（剩餘 ${remainingAfter} 次）`},
          {icon: '💬', label: '詳細訊息', value: rawErrMsg.slice(0, 240)},
        ],
        footerNote: classified.footerNote,
      });

      res.status(classified.httpStatus).json({
        error: classified.userMessage,
        code: classified.category,
        remaining: remainingAfter,
        dailyLimit: DAILY_LIMIT,
        refunded: refunded !== null,
      });
    }
  }
);

// ─────────────────────────────────────────────────────────────────
// publishPoem — 作者在結果頁事後一鍵分享私人詩到公開詩牆
// ─────────────────────────────────────────────────────────────────

export const publishPoem = onRequest(
  {
    secrets: [SMALL_TOOLS_CHAT_WEBHOOK_URL],
    cors: true,
    memory: '256MiB',
    timeoutSeconds: 15,
    maxInstances: 5,
  },
  async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.status(204).send('');
      return;
    }
    if (req.method !== 'POST') {
      res.status(405).json({error: 'Method Not Allowed'});
      return;
    }

    const user = await verifyIdToken(req.headers.authorization);
    if (!user) {
      res.status(401).json({error: '請先用 Google 帳號登入才能公開詩作'});
      return;
    }

    const poemId = typeof req.body?.poemId === 'string' ? req.body.poemId.trim() : '';
    try {
      const result = await publishPoemByOwner(
        user.uid,
        poemId,
        user.name || (user.email ? user.email.split('@')[0] : null)
      );
      if (!result.ok) {
        res.status(result.status).json({error: result.error});
        return;
      }
      res.status(200).json({
        ok: true,
        alreadyPublic: result.alreadyPublic,
        displayName: result.displayName,
      });
    } catch (err: any) {
      console.error('[publishPoem] error', err);
      recordDailyStat('saveErrors').catch(() => {});
      await notifyOpsError({
        status: 'failed',
        dedupeKey: `publish-poem-error-${todayKeyTaipei()}`,
        title: '公開詩作到詩牆失敗',
        fields: [
          {icon: '💬', label: '錯誤', value: String(err?.message || err).slice(0, 220)},
        ],
        footerNote: '請檢查 Firestore 權限與連線狀態。',
      });
      res.status(500).json({error: '公開詩作失敗，請稍後再試。'});
    }
  }
);

// ─────────────────────────────────────────────────────────────────
// deletePoem — 作者在「我的詩」刪除自己寫的詩作
// ─────────────────────────────────────────────────────────────────

export const deletePoem = onRequest(
  {
    secrets: [SMALL_TOOLS_CHAT_WEBHOOK_URL],
    cors: true,
    memory: '256MiB',
    timeoutSeconds: 15,
    maxInstances: 5,
  },
  async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.status(204).send('');
      return;
    }
    if (req.method !== 'POST') {
      res.status(405).json({error: 'Method Not Allowed'});
      return;
    }

    const user = await verifyIdToken(req.headers.authorization);
    if (!user) {
      res.status(401).json({error: '請先用 Google 帳號登入才能刪除詩作'});
      return;
    }

    const poemId = typeof req.body?.poemId === 'string' ? req.body.poemId.trim() : '';
    try {
      const result = await deletePoemByOwner(user.uid, poemId);
      if (!result.ok) {
        res.status(result.status).json({error: result.error});
        return;
      }
      res.status(200).json({ok: true});
    } catch (err: any) {
      console.error('[deletePoem] error', err);
      recordDailyStat('saveErrors').catch(() => {});
      await notifyOpsError({
        status: 'failed',
        dedupeKey: `delete-poem-error-${todayKeyTaipei()}`,
        title: '刪除詩作失敗',
        fields: [
          {icon: '💬', label: '錯誤', value: String(err?.message || err).slice(0, 220)},
        ],
        footerNote: '請檢查 Firestore 權限與連線狀態。',
      });
      res.status(500).json({error: '刪除詩作失敗，請稍後再試。'});
    }
  }
);

// ─────────────────────────────────────────────────────────────────
// reportClientError — 前端嚴重錯誤即時通知（小工具專屬聊天室）
// ─────────────────────────────────────────────────────────────────

export const reportClientError = onRequest(
  {
    secrets: [SMALL_TOOLS_CHAT_WEBHOOK_URL],
    cors: true,
    memory: '256MiB',
    timeoutSeconds: 15,
    maxInstances: 5,
  },
  async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.status(204).send('');
      return;
    }
    if (req.method !== 'POST') {
      res.status(405).json({error: 'Method Not Allowed'});
      return;
    }

    const origin = String(req.headers.origin || '').trim();
    if (!CLIENT_ERROR_ALLOWED_ORIGINS.has(origin)) {
      res.status(403).json({error: 'origin not allowed'});
      return;
    }

    const ip = getClientIp(req as any) || 'unknown';
    if (!allowClientErrorRate(ip)) {
      res.status(429).json({error: 'too many reports'});
      return;
    }

    let body: any = req.body;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch {
        res.status(400).json({error: 'invalid payload'});
        return;
      }
    }
    body = body || {};

    const stage = String(body.stage || 'unknown').slice(0, 60);
    const code = String(body.code || '').slice(0, 80);
    const message = String(body.message || '').slice(0, 300);
    const version = String(body.version || 'unknown').slice(0, 40);
    const device = String(body.device || 'unknown').slice(0, 30);
    const pagePath = String(body.path || '/').slice(0, 120);

    if (!shouldNotifyClientError({stage, code, message})) {
      res.status(200).json({ok: true, notified: false, reason: 'filtered-noise'});
      return;
    }

    recordDailyStat('clientErrors').catch(() => {});
    const dedupeTag = `${stage}:${code || message.slice(0, 40)}`.replace(/[^a-zA-Z0-9:_-]/g, '_');
    const result = await notifyGoogleChat(
      {
        status: 'failed',
        dedupeKey: `client-err-${dedupeTag}-${todayKeyTaipei()}`,
        title: `前端發生錯誤（${stage}）`,
        hero: message.slice(0, 120),
        fields: [
          {icon: '📍', label: '發生階段', value: `${stage}（${pagePath}）`},
          ...(code ? [{icon: '🏷️', label: '錯誤代碼', value: code}] : []),
          {icon: '📱', label: '裝置／版本', value: `${device} · ${version}`},
          {icon: '💬', label: '錯誤訊息', value: message || '（無詳細訊息）'},
        ],
        footerNote: '前端即時錯誤通報（不含使用者個資）；同類錯誤 10 分鐘內合併不重複洗版。',
      },
      {dedupeWindowMs: 10 * 60 * 1000}
    );

    res.status(200).json({ok: true, notified: result.ok, skipped: result.skipped});
  }
);

// ─────────────────────────────────────────────────────────────────
// proxyImage  (SSRF-hardened)
// ─────────────────────────────────────────────────────────────────

const MAX_BYTES = 10 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 8000;
const PRIVATE_HOSTNAMES = new Set([
  'localhost',
  'metadata',
  'metadata.google.internal',
]);

function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some(n => Number.isNaN(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  return (
    a === 10 ||
    a === 127 ||
    a === 0 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  );
}

function isPrivateIPv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower === '::' || lower === '::1') return true;
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true;
  if (lower.startsWith('fe80')) return true;
  if (lower.startsWith('::ffff:')) return isPrivateIPv4(lower.slice(7));
  return false;
}

async function assertSafeHostname(hostname: string): Promise<void> {
  const lower = hostname.toLowerCase();
  if (PRIVATE_HOSTNAMES.has(lower)) throw new Error('不允許的目標位址');

  const ipVer = isIP(lower);
  const ipsToCheck: string[] = ipVer
    ? [lower]
    : (await lookup(lower, {all: true})).map(r => r.address);

  for (const ip of ipsToCheck) {
    const v = isIP(ip);
    if (v === 4 && isPrivateIPv4(ip)) throw new Error('不允許的目標位址');
    if (v === 6 && isPrivateIPv6(ip)) throw new Error('不允許的目標位址');
  }
}

export const proxyImage = onRequest(
  {
    secrets: [SMALL_TOOLS_CHAT_WEBHOOK_URL],
    cors: true,
    memory: '256MiB',
    timeoutSeconds: 30,
    maxInstances: 5,
  },
  async (req, res) => {
    const url = String((req.query as any).url || '');
    if (!url) {
      res.status(400).json({error: 'URL parameter is required'});
      return;
    }

    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      res.status(400).json({error: '無效的 URL'});
      return;
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      res.status(400).json({error: '只接受 http/https 協定'});
      return;
    }

    try {
      await assertSafeHostname(parsed.hostname);
    } catch (e: any) {
      res.status(403).json({error: e.message || '不允許的目標位址'});
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    try {
      let current = parsed;
      let r: Response | null = null;
      const MAX_REDIRECTS = 5;
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        r = await fetch(current.toString(), {
          redirect: 'manual',
          signal: controller.signal,
        });
        if (r.status >= 300 && r.status < 400) {
          const loc = r.headers.get('location');
          if (!loc) {
            res.status(502).json({error: '重新導向缺少目的地'});
            return;
          }
          let next: URL;
          try {
            next = new URL(loc, current);
          } catch {
            res.status(502).json({error: '無效的重新導向'});
            return;
          }
          if (next.protocol !== 'http:' && next.protocol !== 'https:') {
            res.status(403).json({error: '不允許的重新導向協定'});
            return;
          }
          try {
            await assertSafeHostname(next.hostname);
          } catch (e: any) {
            res.status(403).json({error: e.message || '重新導向至不允許的位址'});
            return;
          }
          current = next;
          continue;
        }
        break;
      }
      if (!r) {
        res.status(502).json({error: 'fetch 失敗'});
        return;
      }
      if (r.status >= 300 && r.status < 400) {
        res.status(400).json({error: '重新導向次數過多'});
        return;
      }
      if (!r.ok) {
        res.status(r.status).json({error: 'Failed to fetch image'});
        return;
      }

      const ct = r.headers.get('content-type') || '';
      if (!ct.toLowerCase().startsWith('image/')) {
        res.status(415).json({error: '回應不是圖片'});
        return;
      }

      const len = r.headers.get('content-length');
      if (len && Number(len) > MAX_BYTES) {
        res.status(413).json({error: '圖片過大'});
        return;
      }

      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.byteLength > MAX_BYTES) {
        res.status(413).json({error: '圖片過大'});
        return;
      }

      res.setHeader('Content-Type', ct);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.status(200).send(buf);
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        res.status(504).json({error: '讀取圖片逾時'});
        return;
      }
      console.error('[proxyImage] error', err);
      recordDailyStat('proxyErrors').catch(() => {});
      await notifyOpsError({
        status: 'warning',
        dedupeKey: `proxy-image-error-${todayKeyTaipei()}`,
        title: '圖片代理服務發生例外',
        fields: [
          {icon: '🌐', label: '目標網域', value: parsed.hostname},
          {icon: '💬', label: '錯誤', value: String(err?.message || err).slice(0, 200)},
        ],
        footerNote: '請檢查目標圖片主機或 proxyImage 日誌。',
      });
      res.status(500).json({error: err?.message || 'proxy 失敗'});
    } finally {
      clearTimeout(timer);
    }
  }
);

// ─────────────────────────────────────────────────────────────────
// dailyBackup — 每天 03:00 Asia/Taipei export Firestore 到 GCS
//   • bucket: gs://photopoet-ha364-backups/<yyyy-mm-dd>/
//   • lifecycle 30 天自動刪
//   • 成功保持安靜；失敗立刻推送小工具專屬 Google Chat 聊天室 + LINE
// ─────────────────────────────────────────────────────────────────

export const dailyBackup = onSchedule(
  {
    schedule: '0 3 * * *',
    timeZone: 'Asia/Taipei',
    region: 'asia-east1',
    timeoutSeconds: 540,
    memory: '256MiB',
    retryCount: 0,
    secrets: [SMALL_TOOLS_CHAT_WEBHOOK_URL, LINE_TOKEN, LINE_ADMIN],
  },
  async () => {
    const dateKey = todayKeyTaipei();
    const outputUriPrefix = `gs://photopoet-ha364-backups/${dateKey}`;
    const databaseName = 'projects/photopoet-ha364/databases/(default)';

    let accessToken: string;
    try {
      const {GoogleAuth} = await import('google-auth-library');
      const auth = new GoogleAuth({
        scopes: ['https://www.googleapis.com/auth/datastore'],
      });
      const client = await auth.getClient();
      const tokenRes = await client.getAccessToken();
      if (!tokenRes.token) throw new Error('Could not obtain access token');
      accessToken = tokenRes.token;
    } catch (err: any) {
      const msg = String(err?.message || err);
      console.error('[dailyBackup] CRITICAL auth failed', {dateKey, error: msg});
      await notifyOpsError({
        status: 'failed',
        dedupeKey: `daily-backup-auth-failed-${dateKey}`,
        title: 'Firestore 每日備份授權失敗',
        fields: [
          {icon: '📅', label: '日期', value: dateKey},
          {icon: '💬', label: '錯誤', value: msg.slice(0, 240)},
        ],
        footerNote: '請檢查 runtime SA 的 datastore.importExportAdmin 權限。',
      });
      return;
    }

    try {
      const apiUrl = `https://firestore.googleapis.com/v1/${databaseName}:exportDocuments`;
      const res = await fetch(apiUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          outputUriPrefix,
          collectionIds: ['users', 'poems', 'stats'],
        }),
      });
      const body = (await res.json()) as any;

      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
      }

      console.log('[dailyBackup] export started', {
        operation: body.name,
        outputUriPrefix,
        dateKey,
      });
    } catch (err: any) {
      const msg = String(err?.message || err);
      console.error('[dailyBackup] CRITICAL export failed', {
        dateKey,
        error: msg.slice(0, 500),
      });
      await notifyOpsError({
        status: 'failed',
        dedupeKey: `daily-backup-export-failed-${dateKey}`,
        title: 'Firestore 每日備份失敗',
        fields: [
          {icon: '📅', label: '日期', value: dateKey},
          {icon: '🪣', label: '目標位置', value: outputUriPrefix},
          {icon: '💬', label: '錯誤', value: msg.slice(0, 240)},
        ],
        footerNote: '請檢查 GCS bucket 權限與 Firestore 匯出配額。',
      });
    }
  }
);
