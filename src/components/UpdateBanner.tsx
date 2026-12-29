"use client";

import {RefreshCcw, X, Sparkles} from 'lucide-react';

interface UpdateBannerProps {
  show: boolean;
  buildSha?: string | null;
  onUpdate: () => void;
  onDismiss: () => void;
}

/**
 * 頂部固定星夜暗金更新通知橫幅 — 偵測到新版 SW 時顯示。
 * 自動跟隨夜空深色 / 月白宣紙雙主題配色。
 */
export function UpdateBanner({show, buildSha, onUpdate, onDismiss}: UpdateBannerProps) {
  if (!show) return null;
  return (
    <div
      role="alert"
      className="fixed top-0 left-0 right-0 z-[70] shadow-xl animate-slide-down print:hidden"
      style={{
        background: 'var(--theme-modal-gradient)',
        borderBottom: '1px solid var(--theme-gold)',
        color: 'var(--theme-ink)',
        boxShadow: '0 10px 30px rgba(0, 0, 0, 0.45), 0 0 18px var(--theme-glow)',
      }}
    >
      <div className="max-w-2xl mx-auto px-3.5 py-2.5 sm:py-3 flex items-center gap-2.5 sm:gap-3">
        <Sparkles
          className="h-5 w-5 shrink-0"
          style={{color: 'var(--theme-gold-bright)'}}
        />
        <div className="flex-1 min-w-0">
          <div
            className="text-sm sm:text-base leading-tight"
            style={{
              fontFamily: 'var(--theme-serif)',
              color: 'var(--theme-hero-ink)',
              letterSpacing: '0.08em',
            }}
          >
            點亮詩意 Pro 有新版本了 ✦
          </div>
          <div
            className="text-xs leading-tight mt-0.5"
            style={{color: 'var(--theme-ink-soft)'}}
          >
            更新內容已就緒{buildSha ? ` · build ${buildSha}` : ''}，點一下立即套用
          </div>
        </div>
        <button
          type="button"
          onClick={onUpdate}
          className="shrink-0 active:scale-95 transition font-semibold px-3.5 py-1.5 text-xs sm:text-sm inline-flex items-center gap-1.5 cursor-pointer"
          style={{
            background:
              'linear-gradient(180deg, var(--theme-gold) 0%, color-mix(in srgb, var(--theme-gold) 72%, #000) 100%)',
            color: 'var(--theme-bg-soft)',
            fontFamily: 'var(--theme-serif)',
            letterSpacing: '0.1em',
            boxShadow: '0 0 18px var(--theme-glow)',
          }}
        >
          <RefreshCcw className="h-3.5 w-3.5" />
          立即更新
        </button>
        <button
          type="button"
          onClick={onDismiss}
          className="shrink-0 p-1 rounded-full transition opacity-75 hover:opacity-100 cursor-pointer"
          style={{color: 'var(--theme-ink-mute)'}}
          aria-label="稍後再說"
          title="稍後再說"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
