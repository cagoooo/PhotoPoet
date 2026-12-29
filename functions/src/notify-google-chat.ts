/**
 * Google Chat 管理員即時告警（小工具專屬聊天室優先）。
 *
 * Webhook 讀取順序：
 *   1. SMALL_TOOLS_CHAT_WEBHOOK_URL（小工具專屬聊天室，與 Akai COUNSELING_CHAT_WEBHOOK_URL 同步）
 *   2. GOOGLE_CHAT_WEBHOOK_URL（備援）
 *
 * 設計守則：
 * - 摘要 text 與卡片標題皆標明【點亮詩意 Pro】，避免多工具共用聊天室時看不出來源。
 * - 附帶「開啟點亮詩意 Pro」與「查看後台統計」絕對網址按鈕，防止 400 Bad Request。
 * - cardsV2 失敗自動降級純文字推播，並記錄 chatMessage（spaces/<id>/messages/...）利於查證。
 * - 預設同類錯誤 10 分鐘節流（dedupeWindowMs 可覆寫），首次立即推送，絕不阻塞主流程。
 */

import * as logger from 'firebase-functions/logger';
import type {AlertCard} from './notify-line';

const APP_NAME = '點亮詩意 Pro';
const PUBLIC_SITE_URL = 'https://cagoooo.github.io/PhotoPoet/';
const ADMIN_STATS_URL = 'https://cagoooo.github.io/Akai/admin';

const STATUS_META = {
  started: {emoji: '🔵', label: '開始', color: '#3B82F6'},
  success: {emoji: '✅', label: '成功', color: '#16A34A'},
  failed: {emoji: '🚨', label: '錯誤', color: '#DC2626'},
  warning: {emoji: '⚠️', label: '注意', color: '#D97706'},
} as const;

const DEFAULT_DEDUPE_WINDOW_MS = 10 * 60 * 1000; // 10 分鐘同類節流
const FAIL_BACKOFF_MS = 2 * 60 * 1000;
const lastSentByKey = new Map<string, number>();

export interface NotifyGoogleChatOptions {
  /** 同類錯誤節流時間（毫秒），預設 10 分鐘；設 0 表示不節流 */
  dedupeWindowMs?: number;
}

function shouldSend(dedupeKey: string, windowMs: number): boolean {
  if (windowMs <= 0) return true;
  const last = lastSentByKey.get(dedupeKey);
  if (last && Date.now() - last < windowMs) return false;
  if (lastSentByKey.size > 200) {
    const cutoff = Date.now() - Math.max(windowMs * 2, 30 * 60 * 1000);
    for (const [key, time] of lastSentByKey.entries()) {
      if (time < cutoff) lastSentByKey.delete(key);
    }
  }
  return true;
}

function markSent(dedupeKey: string, windowMs: number, success: boolean) {
  if (windowMs <= 0) return;
  lastSentByKey.set(
    dedupeKey,
    success ? Date.now() : Date.now() - Math.max(0, windowMs - FAIL_BACKOFF_MS)
  );
}

function taipeiTime(): string {
  return new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date());
}

function progressText(progress: AlertCard['progress']): string {
  if (!progress) return '';
  const pct = Math.round((progress.current / progress.total) * 100);
  return `${progress.label || '進度'}：${progress.current} / ${progress.total}（${pct}%）`;
}

export function cardToPreviewText(card: AlertCard): string {
  const meta = STATUS_META[card.status];
  const head = `${meta.emoji} 【${APP_NAME}】${card.title}`;
  const detail = card.hero || card.fields.slice(0, 2).map(f => `${f.label}：${f.value}`).join('｜');
  return detail ? `${head} — ${detail}`.slice(0, 600) : head;
}

function cardToPlainText(card: AlertCard): string {
  const meta = STATUS_META[card.status];
  const lines = [
    `${meta.emoji} 【${APP_NAME}】${card.title}`,
    `狀態：${meta.label}`,
    `時間：${taipeiTime()}`,
  ];
  if (card.hero) lines.push(`摘要：${card.hero}`);
  for (const field of card.fields) {
    lines.push(`${field.icon || ''} ${field.label}：${field.value || '—'}`);
  }
  if (card.progress) lines.push(progressText(card.progress));
  if (card.footerNote) lines.push(`備註：${card.footerNote}`);
  lines.push(`網址：${PUBLIC_SITE_URL}`);
  return lines.join('\n').slice(0, 3900);
}

export function buildCardsV2(card: AlertCard) {
  const meta = STATUS_META[card.status];
  const widgets: any[] = [
    {
      decoratedText: {
        topLabel: '狀態與時間',
        text: `<font color="${meta.color}"><b>${meta.label}</b></font>　·　${taipeiTime()}`,
      },
    },
  ];

  if (card.hero) {
    widgets.push({
      textParagraph: {
        text: `<b>${escapeCardText(card.hero)}</b>`,
      },
    });
  }

  for (const field of card.fields) {
    widgets.push({
      decoratedText: {
        topLabel: `${field.icon ? `${field.icon} ` : ''}${escapeCardText(field.label)}`,
        text: escapeCardText(field.value || '—'),
        wrapText: true,
      },
    });
  }

  if (card.progress) {
    widgets.push({
      decoratedText: {
        topLabel: card.progress.label || '進度',
        text: progressText(card.progress),
        wrapText: true,
      },
    });
  }

  if (card.footerNote) {
    widgets.push({
      decoratedText: {
        topLabel: '建議與備註',
        text: escapeCardText(card.footerNote),
        wrapText: true,
      },
    });
  }

  widgets.push({
    buttonList: {
      buttons: [
        {text: '🌙 開啟點亮詩意 Pro', onClick: {openLink: {url: PUBLIC_SITE_URL}}},
        {text: '📊 看小工具後台', onClick: {openLink: {url: ADMIN_STATS_URL}}},
      ],
    },
  });

  return [
    {
      cardId: `photopoet-${card.status}-${Date.now()}`,
      card: {
        header: {
          title: `${meta.emoji} 【${APP_NAME}】${card.title}`,
          subtitle: '小工具即時錯誤監控',
        },
        sections: [{widgets}],
      },
    },
  ];
}

function escapeCardText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export async function notifyGoogleChat(
  card: AlertCard,
  options?: NotifyGoogleChatOptions
): Promise<{ok: boolean; chatMessage?: string; skipped?: string}> {
  const webhookUrl = (
    process.env.SMALL_TOOLS_CHAT_WEBHOOK_URL ||
    process.env.GOOGLE_CHAT_WEBHOOK_URL ||
    ''
  )
    .replace(/^\uFEFF/, '')
    .trim();

  if (!webhookUrl) {
    logger.warn('[notify-google-chat] webhook secret not configured, skip');
    return {ok: false, skipped: 'no-webhook'};
  }

  const windowMs = options?.dedupeWindowMs ?? DEFAULT_DEDUPE_WINDOW_MS;
  if (!shouldSend(card.dedupeKey, windowMs)) {
    logger.debug('[notify-google-chat] deduped', {dedupeKey: card.dedupeKey});
    return {ok: false, skipped: 'deduped'};
  }

  let pushSucceeded = false;
  let chatMessage: string | undefined;
  try {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: {'Content-Type': 'application/json; charset=utf-8'},
      body: JSON.stringify({
        text: cardToPreviewText(card),
        cardsV2: buildCardsV2(card),
      }),
    });

    if (res.ok) {
      pushSucceeded = true;
      const body = (await res.json().catch(() => null)) as {name?: string} | null;
      chatMessage = typeof body?.name === 'string' ? body.name : undefined;
      logger.info('[notify-google-chat] Google Chat Notification sent successfully.', {
        title: card.title,
        chatMessage,
      });
    } else {
      const errBody = (await res.text().catch(() => '')).slice(0, 300);
      logger.warn('[notify-google-chat] cardsV2 failed, falling back to plain text', {
        status: res.status,
        body: errBody,
      });
      const fb = await fetch(webhookUrl, {
        method: 'POST',
        headers: {'Content-Type': 'application/json; charset=utf-8'},
        body: JSON.stringify({text: cardToPlainText(card)}),
      });
      if (fb.ok) {
        pushSucceeded = true;
        const fbData = (await fb.json().catch(() => null)) as {name?: string} | null;
        chatMessage = typeof fbData?.name === 'string' ? fbData.name : undefined;
        logger.info('[notify-google-chat] Google Chat Notification sent successfully (fallback).', {
          title: card.title,
          chatMessage,
        });
      }
    }
  } catch (err: any) {
    logger.warn('[notify-google-chat] push failed', {msg: err?.message});
  } finally {
    markSent(card.dedupeKey, windowMs, pushSucceeded);
  }
  return {ok: pushSucceeded, chatMessage};
}
