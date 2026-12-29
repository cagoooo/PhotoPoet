/**
 * Auth + per-user daily quota helper.
 *
 * Verifies the Firebase ID token from the Authorization: Bearer <token> header
 * (must be a Google sign-in; anonymous / other providers are rejected),
 * then atomically checks/increments a per-day counter in Firestore.
 *
 * The counter lives at users/{uid}.usage = { date: "YYYY-MM-DD", count: N }.
 * If the stored date != today, the counter is reset.
 *
 * All writes are inside a transaction so two concurrent requests can't both
 * sneak past the limit.
 */

import {getApps, initializeApp} from 'firebase-admin/app';
import {getAuth, type DecodedIdToken} from 'firebase-admin/auth';
import {getFirestore, FieldValue, type Transaction} from 'firebase-admin/firestore';
import {maskDisplayName} from './notify-policy';

if (getApps().length === 0) initializeApp();

// 2026-11-15：改成每位 Google 登入使用者每天 5 首（台北時間午夜重置），拿掉每小時限制
// 2026-11-19：每天 5 首下修為 3 首
export const DAILY_LIMIT = 3;
export const QUOTA_EXCEEDED_MESSAGE = `今天的 ${DAILY_LIMIT} 次已用完，明天（台北時間午夜後）再來`;

export interface QuotaResult {
  ok: boolean;
  remaining: number;
  reason?: string;
  /** 扣次數時的台北日期，退還時用 */
  day: string;
}

export interface AuthedUser {
  uid: string;
  email?: string;
  name?: string;
  picture?: string;
}

const TZ_OFFSET_MIN = 8 * 60; // Asia/Taipei
export function todayKey(): string {
  const now = new Date(Date.now() + TZ_OFFSET_MIN * 60_000);
  return now.toISOString().slice(0, 10);
}

export async function verifyIdToken(authHeader: string | undefined): Promise<AuthedUser | null> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  if (!token) return null;
  try {
    const decoded: DecodedIdToken = await getAuth().verifyIdToken(token);
    // 只接受「用 Google 帳號登入」的使用者：匿名登入或其他登入方式一律拒絕
    const provider = decoded.firebase?.sign_in_provider;
    if (provider !== 'google.com') {
      console.warn('[auth] rejected sign_in_provider:', provider);
      return null;
    }
    return {
      uid: decoded.uid,
      email: decoded.email,
      name: (decoded as any).name,
      picture: (decoded as any).picture,
    };
  } catch (err) {
    console.warn('[auth] verifyIdToken failed:', (err as any)?.code || err);
    return null;
  }
}

/**
 * Check + increment in one transaction. Also keeps the user profile in sync
 * (displayName / email / photoURL refresh on every call so we don't need a
 * separate "ensure user doc" path).
 */
export async function consumeQuota(user: AuthedUser): Promise<QuotaResult> {
  const db = getFirestore();
  const userRef = db.collection('users').doc(user.uid);
  const today = todayKey();

  return db.runTransaction(async (tx: Transaction) => {
    const snap = await tx.get(userRef);
    const data = snap.exists ? snap.data() : null;
    const usage: {date: string; count: number} = data?.usage ?? {date: today, count: 0};
    const currentCount = usage.date === today ? usage.count : 0;

    if (currentCount >= DAILY_LIMIT) {
      // 2026-12-03：記錄「用完後又來按」的次數，用來評估每日上限是否太低
      const blocked: {date: string; count: number} = data?.blocked ?? {date: today, count: 0};
      tx.set(
        userRef,
        {
          blocked: {date: today, count: (blocked.date === today ? blocked.count : 0) + 1},
          blockedTotal: FieldValue.increment(1),
        },
        {merge: true}
      );
      tx.set(dailyStatsRef(today), {date: today, blocked: FieldValue.increment(1)}, {merge: true});
      return {ok: false, remaining: 0, reason: QUOTA_EXCEEDED_MESSAGE, day: today};
    }

    const newCount = currentCount + 1;
    const profile = {
      displayName: user.name ?? null,
      email: user.email ?? null,
      photoURL: user.picture ?? null,
      updatedAt: FieldValue.serverTimestamp(),
      ...(snap.exists ? {} : {createdAt: FieldValue.serverTimestamp()}),
    };

    tx.set(
      userRef,
      {
        ...profile,
        usage: {date: today, count: newCount},
      },
      {merge: true}
    );

    tx.set(dailyStatsRef(today), {date: today, consumed: FieldValue.increment(1)}, {merge: true});

    return {ok: true, remaining: DAILY_LIMIT - newCount, day: today};
  });
}

/** 每日統計：stats/daily-YYYY-MM-DD = { consumed, blocked, refunded, ... }（只有後端寫） */
function dailyStatsRef(day: string) {
  return getFirestore().collection('stats').doc(`daily-${day}`);
}

export type DailyStatCounter =
  | 'turnstileBlocked'
  | 'geminiErrors'
  | 'saveErrors'
  | 'clientErrors'
  | 'proxyErrors'
  | 'publishedAfter';

/** Best-effort 累加每日營運指標，供事後排查流程健康度 */
export async function recordDailyStat(field: DailyStatCounter): Promise<void> {
  try {
    const today = todayKey();
    await dailyStatsRef(today).set(
      {date: today, [field]: FieldValue.increment(1)},
      {merge: true}
    );
  } catch (err) {
    console.warn('[stats] recordDailyStat failed', field, err);
  }
}

/**
 * AI 產生失敗時退還本次扣掉的次數（2026-12-03）。
 * 只退「今天」的次數：若失敗剛好跨過午夜，新的一天本來就從 0 開始，不用退。
 * 回傳退還後的今日剩餘次數；失敗時回傳 null（不影響主流程）。
 */
export async function refundQuota(uid: string, chargedDay: string): Promise<number | null> {
  const db = getFirestore();
  const userRef = db.collection('users').doc(uid);
  try {
    return await db.runTransaction(async (tx: Transaction) => {
      const snap = await tx.get(userRef);
      const usage = snap.data()?.usage as {date: string; count: number} | undefined;
      if (!usage || usage.date !== chargedDay || chargedDay !== todayKey() || usage.count <= 0) {
        return null;
      }
      const newCount = usage.count - 1;
      tx.set(
        userRef,
        {usage: {date: chargedDay, count: newCount}, refundedTotal: FieldValue.increment(1)},
        {merge: true}
      );
      tx.set(dailyStatsRef(chargedDay), {date: chargedDay, refunded: FieldValue.increment(1)}, {merge: true});
      return DAILY_LIMIT - newCount;
    });
  } catch (err) {
    console.warn('[quota] refund failed', err);
    return null;
  }
}

export async function savePoem(
  uid: string,
  poem: string,
  meta?: {style?: string; isPublic?: boolean; displayName?: string | null}
): Promise<string> {
  const db = getFirestore();
  const isPublic = meta?.isPublic === true;
  const ref = await db.collection('poems').add({
    uid,
    poem,
    style: meta?.style ?? null,
    isPublic,
    // 公開時才寫去識別化後的 displayName，避免公開詩牆露出真實全名
    displayName: isPublic ? maskDisplayName(meta?.displayName) : null,
    createdAt: FieldValue.serverTimestamp(),
  });
  return ref.id;
}

const POEM_ID_RX = /^[A-Za-z0-9_-]{8,64}$/;

/** 允許作者在結果頁將自己剛完成的私人詩事後一鍵公開到詩牆（姓名自動去識別化） */
export async function publishPoemByOwner(
  uid: string,
  poemId: string,
  displayName?: string | null
): Promise<{ok: true; alreadyPublic: boolean; displayName: string} | {ok: false; status: number; error: string}> {
  if (!POEM_ID_RX.test(poemId)) {
    return {ok: false, status: 400, error: '無效的詩作編號'};
  }
  const db = getFirestore();
  const ref = db.collection('poems').doc(poemId);
  const snap = await ref.get();
  if (!snap.exists) {
    return {ok: false, status: 404, error: '找不到這首詩'};
  }
  const data = snap.data();
  if (data?.uid !== uid) {
    return {ok: false, status: 403, error: '只能公開自己的詩作'};
  }
  const masked = maskDisplayName(displayName || data?.displayName);
  if (data?.isPublic === true) {
    return {ok: true, alreadyPublic: true, displayName: masked};
  }
  await ref.set(
    {
      isPublic: true,
      displayName: masked,
      publishedAt: FieldValue.serverTimestamp(),
    },
    {merge: true}
  );
  recordDailyStat('publishedAfter').catch(() => {});
  return {ok: true, alreadyPublic: false, displayName: masked};
}

/** 允許作者在「我的詩」刪除自己的詩作（不可刪除他人的詩） */
export async function deletePoemByOwner(
  uid: string,
  poemId: string
): Promise<{ok: true} | {ok: false; status: number; error: string}> {
  if (!POEM_ID_RX.test(poemId)) {
    return {ok: false, status: 400, error: '無效的詩作編號'};
  }
  const db = getFirestore();
  const ref = db.collection('poems').doc(poemId);
  const snap = await ref.get();
  if (!snap.exists) {
    return {ok: false, status: 404, error: '找不到這首詩'};
  }
  if (snap.data()?.uid !== uid) {
    return {ok: false, status: 403, error: '只能刪除自己的詩作'};
  }
  await ref.delete();
  return {ok: true};
}
