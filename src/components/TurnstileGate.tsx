"use client";

import {useEffect, useRef, useState} from 'react';
import {useTheme} from '@/components/night/ThemeProvider';
import {decideTurnstileErrorAction, isAutomatedBrowser} from '@/lib/turnstile-policy';
import {reportClientErrorToBackend, trackStat, trackStatFail} from '@/lib/usage-stats';

declare global {
  interface Window {
    turnstile?: {
      render: (el: string | HTMLElement, opts: TurnstileRenderOpts) => string;
      reset: (widgetId?: string) => void;
      remove: (widgetId?: string) => void;
    };
  }
}

interface TurnstileRenderOpts {
  sitekey: string;
  theme?: 'light' | 'dark' | 'auto';
  size?: 'normal' | 'flexible' | 'compact';
  retry?: 'auto' | 'never';
  'refresh-expired'?: 'auto' | 'manual' | 'never';
  callback?: (token: string) => void;
  'expired-callback'?: () => void;
  'error-callback'?: (code?: string) => boolean | void;
}

interface TurnstileGateProps {
  onToken: (token: string) => void;
  resetSignal?: number;
  /** 等待響應式版面穩定後再掛載，避免桌機首次載入時秒建秒拆 */
  ready?: boolean;
}

const SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? '';
const AUTO_RETRY_DELAY_MS = 1500;
const LOAD_TIMEOUT_MS = 12000;

export function TurnstileGate({onToken, resetSignal, ready = true}: TurnstileGateProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const widgetIdRef = useRef<string | null>(null);
  const onTokenRef = useRef(onToken);
  const autoRetryCountRef = useRef(0);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const {theme} = useTheme();
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [canManualRetry, setCanManualRetry] = useState(false);
  const [remountKey, setRemountKey] = useState(0);

  useEffect(() => {
    onTokenRef.current = onToken;
  }, [onToken]);

  useEffect(() => {
    if (!SITE_KEY) {
      // Turnstile 未啟用 → 直接回空 token；後端 fail-open 會放行。
      onTokenRef.current('');
      return;
    }
    if (!ready) return;

    let cancelled = false;
    let pollId: ReturnType<typeof setInterval> | null = null;
    const mountTime = Date.now();
    autoRetryCountRef.current = 0;
    setStatusMsg(null);
    setCanManualRetry(false);

    const clearRetryTimer = () => {
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
    };

    const tryRender = () => {
      if (cancelled || !containerRef.current || !window.turnstile) return false;
      if (widgetIdRef.current) return true;
      try {
        widgetIdRef.current = window.turnstile.render(containerRef.current, {
          sitekey: SITE_KEY,
          theme: theme === 'light' ? 'light' : 'dark',
          size: 'flexible',
          retry: 'never',
          'refresh-expired': 'auto',
          callback: (token: string) => {
            if (cancelled) return;
            clearRetryTimer();
            autoRetryCountRef.current = 0;
            setStatusMsg(null);
            setCanManualRetry(false);
            onTokenRef.current(token);
          },
          'expired-callback': () => {
            if (cancelled) return;
            onTokenRef.current('');
          },
          'error-callback': (code?: string) => {
            if (cancelled) return true;
            onTokenRef.current('');
            const decision = decideTurnstileErrorAction({
              code,
              retryCount: autoRetryCountRef.current,
              automated: isAutomatedBrowser(),
            });
            setStatusMsg(decision.userMessage);

            if (decision.shouldAutoRetry) {
              autoRetryCountRef.current += 1;
              setCanManualRetry(false);
              clearRetryTimer();
              retryTimerRef.current = setTimeout(() => {
                retryTimerRef.current = null;
                if (cancelled || !widgetIdRef.current || !window.turnstile) return;
                try {
                  window.turnstile.reset(widgetIdRef.current);
                } catch {
                  setCanManualRetry(true);
                }
              }, AUTO_RETRY_DELAY_MS);
              return true;
            }

            setCanManualRetry(true);
            if (decision.shouldTrackStatFailCode) {
              trackStatFail('turnstileFail', 'turnstile', false);
            } else if (decision.shouldTrackStatCountOnly) {
              trackStat('turnstileFail', 1);
            }
            if (decision.shouldReportBackend) {
              reportClientErrorToBackend({
                stage: 'turnstile-error',
                code: code ? `turnstile:${code}` : 'turnstile',
                message: `Cloudflare Turnstile 驗證錯誤（${code || 'unknown'}）`,
              });
            }
            return true;
          },
        });
        return true;
      } catch (e: any) {
        console.warn('[TurnstileGate] render failed:', e);
        setStatusMsg('人機驗證元件載入失敗，請點「重新驗證」再試。');
        setCanManualRetry(true);
        if (!isAutomatedBrowser()) {
          trackStatFail('turnstileFail', 'turnstile', false);
          reportClientErrorToBackend({
            stage: 'turnstile-error',
            code: 'turnstile-render',
            message: String(e?.message || e || 'Turnstile render failed'),
          });
        }
        // 回傳 true 停止輪詢，避免每 150ms 重複拋錯與重複上報
        return true;
      }
    };

    if (!tryRender()) {
      pollId = setInterval(() => {
        if (tryRender() && pollId) {
          clearInterval(pollId);
          pollId = null;
        } else if (Date.now() - mountTime > LOAD_TIMEOUT_MS) {
          if (pollId) {
            clearInterval(pollId);
            pollId = null;
          }
          setStatusMsg('人機驗證載入逾時，請檢查網路或暫時關閉廣告攔截器後點「重新驗證」。');
          setCanManualRetry(true);
          if (!isAutomatedBrowser()) {
            trackStatFail('turnstileFail', 'turnstile', false);
            reportClientErrorToBackend({
              stage: 'turnstile-error',
              code: 'turnstile-timeout',
              message: 'Cloudflare Turnstile 腳本載入逾時（超過 12 秒）',
            });
          }
        }
      }, 150);
    }

    return () => {
      cancelled = true;
      clearRetryTimer();
      if (pollId) clearInterval(pollId);
      const id = widgetIdRef.current;
      widgetIdRef.current = null;
      if (id) {
        onTokenRef.current('');
        if (window.turnstile) {
          // 延後一個 tick 移除，避免觸發 Turnstile 內部的 Nothing to reset 例外
          setTimeout(() => {
            try {
              window.turnstile?.remove(id);
            } catch {}
          }, 0);
        }
      }
    };
  }, [ready, theme, remountKey]);

  useEffect(() => {
    if (resetSignal === undefined || resetSignal === 0) return;
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    autoRetryCountRef.current = 0;
    setStatusMsg(null);
    setCanManualRetry(false);
    if (widgetIdRef.current && window.turnstile) {
      try {
        window.turnstile.reset(widgetIdRef.current);
      } catch {}
    }
  }, [resetSignal]);

  const handleManualRetry = () => {
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    autoRetryCountRef.current = 0;
    setStatusMsg(null);
    setCanManualRetry(false);
    onTokenRef.current('');
    if (widgetIdRef.current && window.turnstile) {
      try {
        window.turnstile.reset(widgetIdRef.current);
        return;
      } catch {}
    }
    setRemountKey(k => k + 1);
  };

  if (!SITE_KEY) return null;
  return (
    <div className="my-2 flex flex-col items-center gap-2">
      <div ref={containerRef} className="flex w-full justify-center" />
      {statusMsg && (
        <div
          role="status"
          style={{
            width: '100%',
            padding: '8px 12px',
            border: '1px solid var(--theme-panel-border)',
            background: 'var(--theme-panel)',
            color: 'var(--theme-ink-soft)',
            fontSize: 12,
            lineHeight: 1.6,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            flexWrap: 'wrap',
          }}
        >
          <span style={{flex: '1 1 180px'}}>{statusMsg}</span>
          {canManualRetry && (
            <button
              type="button"
              onClick={handleManualRetry}
              style={{
                padding: '4px 10px',
                border: '1px solid var(--theme-gold)',
                background: 'var(--theme-btn-bg)',
                color: 'var(--theme-gold-bright)',
                fontSize: 12,
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              重新驗證
            </button>
          )}
        </div>
      )}
    </div>
  );
}
