/**
 * PhotoPoet Cloud Functions (gen2, region asia-east1)
 *
 *   POST /api/generate  → generatePoem  (Gemini via Genkit)
 *   GET  /api/proxy     → proxyImage    (CORS-bypass image fetcher with SSRF guards)
 *
 * Both endpoints are reached through Firebase Hosting rewrites configured in firebase.json.
 *
 * Stage 2 only — Turnstile / Auth / Firestore quota will be layered in Stage 3 & 4.
 */

import {onRequest} from 'firebase-functions/v2/https';
import {onSchedule} from 'firebase-functions/v2/scheduler';
import {defineSecret} from 'firebase-functions/params';
import {setGlobalOptions} from 'firebase-functions/v2';
import * as functionsV1 from 'firebase-functions/v1';
import {genkit, z} from 'genkit';
import {googleAI} from '@genkit-ai/googleai';
import {lookup} from 'node:dns/promises';
import {isIP} from 'node:net';
import {verifyTurnstile, getClientIp} from './turnstile';
import {verifyIdToken, consumeQuota, refundQuota, savePoem, DAILY_LIMIT, QUOTA_EXCEEDED_MESSAGE} from './auth-quota';
import {notifyAdmin, type AlertCard} from './notify-line';
import {notifyGoogleChat} from './notify-google-chat';

setGlobalOptions({region: 'asia-east1', maxInstances: 10});

const GEMINI_KEY = defineSecret('GOOGLE_GENAI_API_KEY');
const TURNSTILE_SECRET = defineSecret('TURNSTILE_SECRET');
const LINE_TOKEN = defineSecret('PHOTOPOET_LINE_CHANNEL_ACCESS_TOKEN');
const LINE_ADMIN = defineSecret('PHOTOPOET_LINE_ADMIN_USER_ID');
const GOOGLE_CHAT_WEBHOOK_URL = defineSecret('GOOGLE_CHAT_WEBHOOK_URL');

/**
 * 站務通知：
 * - LINE：只發「失敗／錯誤」（status 'failed'），沿用 card.dedupeKey（同類錯誤每天一次）。
 *   所有網站共用同一個 LINE 官方帳號，免費方案每月只有 200 則，
 *   「有人來寫詩了」這類每次使用的通知與 warning 一律只發 Google Chat。
 * - Google Chat：每次都通知（dedupeKey 加上時間戳＋亂數），回應前最多等 2.5 秒，失敗不影響主功能
 */
async function notifyOps(card: AlertCard): Promise<void> {
  if (card.status === 'failed') {
    notifyAdmin(card).catch(() => {});
  }
  const everyTimeKey = `${card.dedupeKey}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    notifyGoogleChat({...card, dedupeKey: everyTimeKey}).catch(() => {}),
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

/** 給 LINE 通知 / 詩文牆 等 UI 顯示用的中文標籤（含 emoji） */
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

const PoemInputSchema = z.object({
  photoDataUri: z
    .string()
    .regex(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '需要 image data URI'),
  styleInstruction: z.string(),
  freshSeed: z.string().optional(),
});

const PoemOutputSchema = z.object({
  poem: z.string(),
});

let aiSingleton: ReturnType<typeof genkit> | null = null;
function getAI() {
  if (!aiSingleton) {
    aiSingleton = genkit({
      plugins: [googleAI({apiKey: GEMINI_KEY.value()})],
      // 2026-11 改用 2.5-flash-lite：單價約 2.5-flash 的 1/3～1/6
      model: 'googleai/gemini-2.5-flash-lite',
    });
  }
  return aiSingleton;
}

export const generatePoem = onRequest(
  {
    secrets: [GEMINI_KEY, TURNSTILE_SECRET, LINE_TOKEN, LINE_ADMIN, GOOGLE_CHAT_WEBHOOK_URL],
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
      notifyGoogleChat({
        status: 'warning',
        dedupeKey: `turnstile-blocked-${user.uid}-${todayKeyTaipei()}`,
        title: 'Turnstile 驗證失敗',
        hero: user.name || user.email || user.uid,
        fields: [
          {icon: '👤', label: '使用者', value: user.name || user.email || user.uid},
          {icon: '🛡️', label: '階段', value: 'Turnstile'},
          {icon: '📌', label: '原因', value: turnstile.reason || '驗證未通過'},
        ],
        footerNote: '已擋下請求，尚未呼叫 Gemini。',
      }).catch(() => {});
      res.status(403).json({error: turnstile.reason || '人機驗證失敗'});
      return;
    }

    // 2026-12-03：照片格式檢查移到扣次數之前，避免「照片有問題也被扣一次」
    // Frontend currently sends `{ photo }` — accept both shapes.
    const photoDataUri: string | undefined = body.photoDataUri || body.photo;

    if (!photoDataUri || typeof photoDataUri !== 'string') {
      res.status(400).json({error: '照片為必填欄位'});
      return;
    }

    if (photoDataUri.length > 14 * 1024 * 1024) {
      // ~10 MB binary as base64 ≈ 13.4 MB — give a small margin.
      res.status(413).json({error: '圖片過大，請壓縮後再試'});
      return;
    }

    const style: PoemStyle = isPoemStyle(body.style) ? body.style : 'modern';
    const styleInstruction = STYLE_INSTRUCTIONS[style];
    const isRegenerate = body.regenerate === true;
    const freshSeed = isRegenerate
      ? `（這是同一張照片的重新詮釋第 ${Math.floor(Math.random() * 9999)} 次嘗試，請以全新角度切入，避免重複先前可能的詩句。）`
      : '';

    const parsed = PoemInputSchema.safeParse({photoDataUri, styleInstruction, freshSeed});
    if (!parsed.success) {
      res.status(400).json({error: '輸入格式不正確'});
      return;
    }

    // 3️⃣ Per-user daily quota (transactional inc, no race)
    const quota = await consumeQuota(user);
    if (!quota.ok) {
      notifyGoogleChat({
        status: 'warning',
        dedupeKey: `quota-blocked-${user.uid}-${todayKeyTaipei()}`,
        title: '使用者已達產生限制',
        hero: user.name || user.email || user.uid,
        fields: [
          {icon: '👤', label: '使用者', value: user.name || user.email || user.uid},
          {icon: '⏱️', label: '限制', value: `每人每天 ${DAILY_LIMIT} 首（台北時間午夜重置）`},
          {icon: '🔢', label: '今日剩餘', value: `${quota.remaining} 次`},
          {icon: '📌', label: '原因', value: quota.reason || QUOTA_EXCEEDED_MESSAGE},
        ],
        progress: {current: DAILY_LIMIT, total: DAILY_LIMIT, label: '今日用量'},
        footerNote: '已在 Gemini 呼叫前擋下，未消耗 API 額度。',
      }).catch(() => {});
      res.status(429).json({
        error: quota.reason || QUOTA_EXCEEDED_MESSAGE,
        code: 'quota/daily-limit',
        remaining: 0,
        dailyLimit: DAILY_LIMIT,
      });
      return;
    }


    try {
      const ai = getAI();
      const prompt = ai.definePrompt({
        name: 'generatePoemPrompt',
        input: {schema: PoemInputSchema},
        output: {schema: PoemOutputSchema},
        config: {
          temperature: isRegenerate ? 0.95 : 0.8,
          topP: 0.95,
          // 明確關閉思考，避免多付思考字詞費用（日後預設改變也不受影響）
          thinkingConfig: {thinkingBudget: 0},
        },
        prompt:
          '你是一位細膩的詩人。仔細觀察下面的照片：注意主體、光線、色調、氛圍與可能的情緒。\n\n{{styleInstruction}}\n\n{{#if freshSeed}}{{freshSeed}}\n\n{{/if}}只輸出詩本身，不要加任何解釋或前言。\n\nPhoto: {{media url=photoDataUri}}',
      });

      const {output} = await prompt({photoDataUri, styleInstruction, freshSeed});
      if (!output) {
        throw new Error('AI 模型未能產生有效的輸出。');
      }

      // store history (best-effort — don't fail the request if write fails)
      const publishToWall = body.publishToWall === true;
      let poemId: string | null = null;
      try {
        poemId = await savePoem(user.uid, output.poem, {
          style,
          isPublic: publishToWall,
          // 用使用者顯示名稱（無則 fallback 到 email 前段，再無則匿名）
          displayName:
            user.name ||
            (user.email ? user.email.split('@')[0] : null) ||
            '匿名詩人',
        });
      } catch (e) {
        console.warn('[generatePoem] savePoem failed', e);
      }

      // 「使用者活躍」告警：Google Chat 每一首都通知（方便即時發現有沒有人亂刷額度）；
      // LINE 不推（成功類只發 Chat，LINE 月額度留給錯誤告警）
      const todayKey = todayKeyTaipei();
      const usedToday = DAILY_LIMIT - quota.remaining; // 含本次
      const heroName = user.name || user.email?.split('@')[0] || '匿名詩人';
      await notifyOps({
        status: 'success',
        dedupeKey: `user-active-${user.uid}-${todayKey}`,
        title: '有人來寫詩了',
        hero: `${heroName}，第 ${usedToday} 首詩誕生 ✨`,
        fields: [
          {icon: '👤', label: '使用者', value: user.email || heroName},
          {icon: '🎨', label: '風格', value: STYLE_DISPLAY[style]},
          {icon: '🔢', label: '今日剩餘', value: `${quota.remaining} 次`},
          {icon: '🌐', label: '版本', value: 'PhotoPoet Pro'},
        ],
        progress: {current: usedToday, total: DAILY_LIMIT, label: '今日進度'},
        footerNote: 'Google Chat 每次寫詩都通知；LINE 只在發生錯誤時通知 🌸',
      });

      res.status(200).json({
        poem: output.poem,
        style,
        remaining: quota.remaining,
        dailyLimit: DAILY_LIMIT,
        poemId,
      });
    } catch (err: any) {
      console.error('[generatePoem] error', err);
      // 2026-12-03：AI 沒寫出詩就把這次退回，不讓老師白白被扣
      const refunded = await refundQuota(user.uid, quota.day);
      const remainingAfter = refunded ?? quota.remaining;
      const errStatus = err?.status === 429 ? 429 : err?.status === 503 ? 503 : 500;
      const errMsg = String(err?.message || err || '生成詩詞失敗');

      // ─────────────────────────────────────────────────────────────
      // LINE 失敗告警 (best-effort，絕不擋 response)
      //
      // 三類錯誤分流，dedupe key 也分開避免互相蓋掉：
      //   • Gemini quota 用盡 (429 / RESOURCE_EXHAUSTED) — 同日只通知 1 次
      //   • Gemini 暫時過載 (503) — warning 主題；10 min backoff 自動處理
      //   • 其他 5xx — failed 主題；同錯誤碼同日 1 次
      //
      // 不通知：401 (Auth) / 403 (Turnstile) / 後端 quota 已達 (429 from
      //   consumeQuota) — 那些是使用者端問題或正常設計，站長無需救火
      // ─────────────────────────────────────────────────────────────
      const looksLikeQuota =
        errStatus === 429 ||
        /quota|RESOURCE_EXHAUSTED|Too Many Requests|rate ?limit/i.test(errMsg);
      const looksLikeOverload =
        errStatus === 503 || /overload|503/i.test(errMsg);

      const todayKeyForErr = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Taipei',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date());
      const heroNameForErr =
        user.name || user.email?.split('@')[0] || '匿名詩人';

      // Google Chat 每次失敗都通知；LINE 只發 status failed（過載 warning 不發），依 dedupeKey 每天一次
      await notifyOps({
        status: looksLikeOverload ? 'warning' : 'failed',
        dedupeKey: looksLikeQuota
          ? `gemini-quota-exhausted-${todayKeyForErr}`
          : `gemini-error-${errStatus}-${todayKeyForErr}`,
        title: looksLikeQuota
          ? 'Gemini 免費額度用盡 ⸺'
          : looksLikeOverload
          ? 'Gemini 暫時過載 ⸺'
          : '生詩失敗 ⸺',
        hero: looksLikeQuota ? '今日 quota 已耗盡 ✦' : undefined,
        fields: [
          {icon: '👤', label: '使用者', value: heroNameForErr},
          {icon: '🎨', label: '風格', value: STYLE_DISPLAY[style]},
          {icon: '🔢', label: '今日剩餘', value: `${remainingAfter} 次${refunded !== null ? '（已退還本次）' : ''}`},
          {icon: '⚠️', label: '錯誤碼', value: String(errStatus)},
          {icon: '💬', label: '原因', value: errMsg.slice(0, 200)},
        ],
        footerNote: looksLikeQuota
          ? '免費 tier 通常隔日 reset；考慮升 paid 或加 cap'
          : looksLikeOverload
          ? '常見現象，AI 服務側問題；頻繁出現可加重試'
          : '請查 Cloud Functions logs 排查',
      });

      res.status(errStatus).json({error: errMsg, remaining: remainingAfter, dailyLimit: DAILY_LIMIT, refunded: refunded !== null});
    }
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
  {cors: true, memory: '256MiB', timeoutSeconds: 30, maxInstances: 5},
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
      res.status(500).json({error: err?.message || 'proxy 失敗'});
    } finally {
      clearTimeout(timer);
    }
  }
);

// ─────────────────────────────────────────────────────────────────
// dailyBackup — P1：每天 03:00 Asia/Taipei export Firestore 到 GCS
//   • bucket: gs://photopoet-ha364-backups/<yyyy-mm-dd>/
//   • lifecycle 30 天自動刪
//   • 失敗推 LINE 告警
// ─────────────────────────────────────────────────────────────────

export const dailyBackup = onSchedule(
  {
    schedule: '0 3 * * *',
    timeZone: 'Asia/Taipei',
    region: 'asia-east1',
    timeoutSeconds: 540,
    memory: '256MiB',
    retryCount: 0,
  },
  async () => {
    // 不推 LINE 通知（節省月額度 200 條）。狀態靠 Cloud Logging：
    //   gcloud functions logs read dailyBackup --region=asia-east1 --gen2
    // 失敗會被 console.error 寫進 Logging，可日後在 GCP Console 設 alert
    // policy 改用 email / Pub/Sub 推播（成本極低）。
    const dateKey = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Taipei',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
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
      console.error('[dailyBackup] CRITICAL auth failed', {dateKey, error: String(err?.message || err)});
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
          collectionIds: ['users', 'poems'],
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
      console.error('[dailyBackup] CRITICAL export failed', {
        dateKey,
        error: String(err?.message || err).slice(0, 500),
      });
    }
  }
);
