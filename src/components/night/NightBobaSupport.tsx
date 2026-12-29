'use client';

/**
 * 點亮詩意 Pro 專屬「星夜奉茶／請喝珍奶」贊助系統（BobaMe）
 *
 * 設計規範（對齊 teacher-donation-bobame）：
 * - 平台唯一入口：https://cagoo.bobaboba.me
 * - 風格完全融入「夜讀影詩」星夜暗金與月白宣紙雙主題
 * - 同屏唯一原則：透過 IntersectionObserver 監測頁內入口（結果頁心意卡／頁尾入口），
 *   只要任一頁內入口進入視窗，右下角浮動鈕即平滑淡出並移除焦點，任一視窗高度最多只見 1 個珍奶入口
 * - 先開說明窗再由使用者決定是否前往，絕不自動彈窗；說明窗不含學校名稱與校徽
 * - Radix Dialog 使用 <DialogDescription asChild> 並覆寫 className，避免 Missing Description 警告與灰字覆蓋
 * - 全元件加 print:hidden，A4 列印絕不含贊助字樣
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import {nightTokens as t, fz} from '@/components/night/atoms';

export const BOBA_URL = 'https://cagoo.bobaboba.me';

interface BobaSupportContextValue {
  openDialog: () => void;
  registerInlineTarget: (el: HTMLElement | null) => () => void;
}

const BobaSupportContext = createContext<BobaSupportContextValue | null>(null);

export function useBobaSupport() {
  const ctx = useContext(BobaSupportContext);
  if (!ctx) {
    return {
      openDialog: () => {},
      registerInlineTarget: () => () => {},
    };
  }
  return ctx;
}

/** 讓頁內珍奶入口向 Provider 註冊自身節點，進入視窗時自動淡出右下浮動鈕 */
function useRegisterInlineBoba(ref: React.RefObject<HTMLElement | null>) {
  const {registerInlineTarget} = useBobaSupport();
  useEffect(() => {
    return registerInlineTarget(ref.current);
  }, [registerInlineTarget, ref]);
}

/**
 * 專屬「星夜月光珍奶杯」手繪 SVG：
 * 細膩金線杯身＋微彎吸管＋溫潤奶蓋＋一彎月牙印記＋杯底圓潤珍珠，
 * 透過主題 CSS 變數自動在夜空金與月白墨褐／朱印紅間流暢切換。
 */
export function NightBobaCupIcon({
  size = 22,
  className,
}: {
  size?: number;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className={className}
      style={{flexShrink: 0, display: 'inline-block'}}
    >
      {/* 微斜吸管 */}
      <path
        d="M19.5 3.5L17.4 10.2"
        stroke="var(--theme-gold-bright)"
        strokeWidth="2.1"
        strokeLinecap="round"
      />
      {/* 杯蓋弧頂 */}
      <path
        d="M8.5 10.8C9.8 7.6 12.6 6.4 16 6.4C19.4 6.4 22.2 7.6 23.5 10.8"
        stroke="var(--theme-gold)"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      {/* 杯緣 */}
      <rect
        x="7.5"
        y="10.4"
        width="17"
        height="2.6"
        rx="1.3"
        fill="var(--theme-badge-bg)"
        stroke="var(--theme-gold)"
        strokeWidth="1.4"
      />
      {/* 杯身 */}
      <path
        d="M9.2 13L11.1 26.2C11.3 27.6 12.5 28.6 13.9 28.6H18.1C19.5 28.6 20.7 27.6 20.9 26.2L22.8 13"
        fill="var(--theme-badge-bg)"
        stroke="var(--theme-gold)"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      {/* 奶蓋波紋 */}
      <path
        d="M10.1 16.3C11.6 17.4 13.2 15.6 14.9 16.5C16.5 17.3 18.2 15.6 21.9 16.5"
        stroke="var(--theme-gold-bright)"
        strokeWidth="1.2"
        strokeLinecap="round"
        opacity="0.85"
      />
      {/* 杯身彎月點綴 */}
      <path
        d="M17.2 18.5C16 18.7 15.1 19.7 15.3 20.9C15.5 22 16.5 22.7 17.6 22.5C16.7 22.2 16.2 21.3 16.4 20.4C16.5 19.6 16.8 19 17.2 18.5Z"
        fill="var(--theme-gold-bright)"
      />
      {/* 杯底三顆圓潤珍珠 */}
      <circle cx="13.4" cy="25.3" r="1.45" fill="var(--theme-gold-bright)" />
      <circle cx="16.2" cy="26.1" r="1.45" fill="var(--theme-gold)" />
      <circle cx="18.9" cy="25.1" r="1.45" fill="var(--theme-gold-bright)" />
      {/* 星芒微點 */}
      <circle cx="6.2" cy="7.5" r="0.9" fill="var(--theme-gold-bright)" opacity="0.8" />
      <circle cx="25.8" cy="8.8" r="0.75" fill="var(--theme-gold-bright)" opacity="0.7" />
    </svg>
  );
}

export function BobaSupportProvider({children}: {children: ReactNode}) {
  const [open, setOpen] = useState(false);
  const [inlineVisible, setInlineVisible] = useState(false);
  const targetsRef = useRef<Set<HTMLElement>>(new Set());
  const visibleRef = useRef<Set<Element>>(new Set());
  const observerRef = useRef<IntersectionObserver | null>(null);

  const ensureObserver = useCallback(() => {
    if (observerRef.current || typeof window === 'undefined' || !('IntersectionObserver' in window)) {
      return observerRef.current;
    }
    observerRef.current = new IntersectionObserver(
      entries => {
        for (const entry of entries) {
          if (entry.isIntersecting) visibleRef.current.add(entry.target);
          else visibleRef.current.delete(entry.target);
        }
        setInlineVisible(visibleRef.current.size > 0);
      },
      {threshold: 0.05},
    );
    return observerRef.current;
  }, []);

  useEffect(() => {
    return () => {
      observerRef.current?.disconnect();
      observerRef.current = null;
      targetsRef.current.clear();
      visibleRef.current.clear();
    };
  }, []);

  const registerInlineTarget = useCallback(
    (el: HTMLElement | null) => {
      if (!el) return () => {};
      targetsRef.current.add(el);
      const io = ensureObserver();
      io?.observe(el);
      return () => {
        io?.unobserve(el);
        targetsRef.current.delete(el);
        visibleRef.current.delete(el);
        setInlineVisible(visibleRef.current.size > 0);
      };
    },
    [ensureObserver],
  );

  const openDialog = useCallback(() => setOpen(true), []);

  const value = useMemo<BobaSupportContextValue>(
    () => ({openDialog, registerInlineTarget}),
    [openDialog, registerInlineTarget],
  );

  return (
    <BobaSupportContext.Provider value={value}>
      {children}
      <NightBobaFloatButton hidden={inlineVisible} onClick={openDialog} />
      <NightBobaDialog open={open} onOpenChange={setOpen} />
    </BobaSupportContext.Provider>
  );
}

/**
 * 右下角星夜微光珍奶浮動鈕：
 * - 桌機呈現細線暗金微光膠囊，手機優雅收斂為星夜圓徽章
 * - 只要頁內（結果頁或頁尾）珍奶入口進入畫面，即自動平滑淡出，嚴守同屏唯一原則
 */
function NightBobaFloatButton({
  hidden,
  onClick,
}: {
  hidden: boolean;
  onClick: () => void;
}) {
  return (
    <div
      className="print:hidden"
      aria-hidden={hidden || undefined}
      style={{
        position: 'fixed',
        right: 'clamp(14px, 2vw, 24px)',
        bottom: 'clamp(16px, 2.4vw, 26px)',
        zIndex: 30,
        opacity: hidden ? 0 : 1,
        transform: hidden ? 'translateY(8px)' : 'translateY(0)',
        pointerEvents: hidden ? 'none' : 'auto',
        transition: 'opacity 0.28s ease, transform 0.28s ease',
      }}
    >
      <button
        type="button"
        onClick={onClick}
        tabIndex={hidden ? -1 : 0}
        aria-label="請阿凱老師喝珍奶"
        title="支持每天免費 3 首共用 AI 額度 · 請阿凱老師喝杯珍奶"
        className="group inline-flex items-center gap-2 rounded-full transition-all duration-200 hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2"
        style={{
          padding: '9px 14px',
          background: 'var(--theme-bg-soft)',
          border: `1px solid ${t.gold}`,
          color: t.goldBright,
          fontFamily: t.serif,
          fontSize: '13px',
          letterSpacing: '0.12em',
          boxShadow: '0 10px 28px rgba(0, 0, 0, 0.42), 0 0 18px var(--theme-glow)',
          backdropFilter: 'blur(10px)',
          cursor: 'pointer',
        }}
      >
        <NightBobaCupIcon size={20} className="transition-transform duration-200 group-hover:-rotate-6 group-hover:scale-110" />
        <span className="hidden sm:inline">請喝珍奶</span>
      </button>
    </div>
  );
}

/**
 * 結果頁（ResultView）輕量詩意心意卡：
 * 在老師剛獲得滿意詩作的溫馨時刻自然呈現，掛載進入畫面時右下角浮動鈕會自動退讓
 */
export function ResultBobaCard() {
  const ref = useRef<HTMLDivElement | null>(null);
  const {openDialog} = useBobaSupport();
  useRegisterInlineBoba(ref);

  return (
    <div ref={ref} className="print:hidden">
      <button
        type="button"
        onClick={openDialog}
        style={{
          width: '100%',
          padding: '12px 14px',
          border: `1px dashed ${t.panelBorder}`,
          background: 'var(--theme-badge-bg)',
          display: 'flex',
          alignItems: 'center',
          gap: 12,
          textAlign: 'left',
          cursor: 'pointer',
          transition: 'border-color 0.2s ease, background 0.2s ease',
        }}
        onMouseEnter={e => {
          e.currentTarget.style.borderColor = 'var(--theme-gold)';
          e.currentTarget.style.background = 'var(--theme-btn-bg-hover)';
        }}
        onMouseLeave={e => {
          e.currentTarget.style.borderColor = 'var(--theme-panel-border)';
          e.currentTarget.style.background = 'var(--theme-badge-bg)';
        }}
      >
        <NightBobaCupIcon size={24} />
        <div style={{flex: 1, minWidth: 0, lineHeight: 1.6}}>
          <div style={{fontFamily: t.serif, fontSize: fz(12), color: t.goldBright, letterSpacing: 1.2}}>
            喜歡這首月光寫的詩嗎？
          </div>
          <div style={{fontSize: fz(10.5), color: t.inkSoft, marginTop: 2}}>
            每日免費 3 首由阿凱老師自費支撐 · 歡迎請喝杯珍奶 ↗
          </div>
        </div>
      </button>
    </div>
  );
}

/**
 * 頁尾精緻「月光奉茶／請喝珍奶」小牌：
 * 放在 NightSiteFooter 上方，進場時自動讓右下浮動鈕退讓
 */
export function FooterBobaNote() {
  const ref = useRef<HTMLDivElement | null>(null);
  const {openDialog} = useBobaSupport();
  useRegisterInlineBoba(ref);

  return (
    <div
      ref={ref}
      className="print:hidden"
      style={{
        display: 'flex',
        justifyContent: 'center',
        marginBottom: 14,
      }}
    >
      <button
        type="button"
        onClick={openDialog}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 8,
          padding: '8px 16px',
          background: 'var(--theme-btn-bg)',
          border: `1px solid ${t.panelBorder}`,
          color: t.ink,
          fontFamily: t.serif,
          fontSize: fz(11.5),
          letterSpacing: 1.4,
          cursor: 'pointer',
          transition: 'border-color 0.2s ease, background 0.2s ease, transform 0.2s ease',
        }}
        onMouseEnter={e => {
          e.currentTarget.style.borderColor = 'var(--theme-gold)';
          e.currentTarget.style.background = 'var(--theme-btn-bg-hover)';
        }}
        onMouseLeave={e => {
          e.currentTarget.style.borderColor = 'var(--theme-panel-border)';
          e.currentTarget.style.background = 'var(--theme-btn-bg)';
        }}
      >
        <NightBobaCupIcon size={18} />
        <span style={{color: t.goldBright}}>請阿凱老師喝杯珍奶</span>
        <span style={{color: t.inkMute, fontSize: fz(10.5)}}>· 支持每日 3 首免費額度 ↗</span>
      </button>
    </div>
  );
}

/**
 * 星夜／宣紙雙主題贊助說明彈窗：
 * - 先說明再讓使用者自行決定是否前往 BobaMe
 * - 絕不放校名與校徽
 */
function NightBobaDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="!max-w-md !p-0 !gap-0 !border-0 !bg-transparent !shadow-none print:hidden">
        <DialogTitle className="sr-only">請阿凱老師喝杯珍奶</DialogTitle>

        <div
          style={{
            position: 'relative',
            background: 'var(--theme-modal-gradient)',
            border: `1px solid ${t.panelBorder}`,
            boxShadow:
              '0 30px 80px -20px rgba(0,0,0,0.55), 0 0 1px var(--theme-glow), inset 0 1px 0 rgba(255,240,200,0.08)',
            color: t.ink,
            padding: '28px 26px 24px',
            overflow: 'hidden',
          }}
        >
          {/* 角落月光微暈 */}
          <div
            aria-hidden="true"
            style={{
              position: 'absolute',
              top: -40,
              right: -40,
              width: 148,
              height: 148,
              borderRadius: '50%',
              background: 'var(--theme-modal-corner-glow)',
              pointerEvents: 'none',
            }}
          />

          {/* 標題區 */}
          <div
            style={{
              position: 'relative',
              zIndex: 1,
              display: 'flex',
              alignItems: 'center',
              gap: 14,
              marginBottom: 16,
            }}
          >
            <div
              style={{
                width: 48,
                height: 48,
                borderRadius: '50%',
                border: `1px solid ${t.gold}`,
                background: 'var(--theme-badge-bg)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                boxShadow: '0 0 20px var(--theme-glow)',
                flexShrink: 0,
              }}
            >
              <NightBobaCupIcon size={28} />
            </div>
            <div>
              <div
                style={{
                  fontFamily: t.italic,
                  fontStyle: 'italic',
                  fontSize: 13,
                  color: t.gold,
                  letterSpacing: 1.8,
                  marginBottom: 2,
                }}
              >
                a cup of boba ⸺
              </div>
              <h2
                style={{
                  fontFamily: t.serif,
                  fontSize: 23,
                  fontWeight: 400,
                  letterSpacing: 4,
                  color: 'var(--theme-hero-ink)',
                  margin: 0,
                  lineHeight: 1.25,
                }}
              >
                請喝一杯<span style={{color: 'var(--theme-hero-accent)'}}>珍奶</span>
              </h2>
            </div>
          </div>

          {/* 金色漸層分隔線 */}
          <div
            style={{
              height: 1,
              background:
                'linear-gradient(90deg, transparent, var(--theme-gold) 30%, var(--theme-gold) 70%, transparent)',
              opacity: 0.45,
              marginBottom: 18,
            }}
          />

          {/* Radix DialogDescription 覆寫預設 muted-foreground 樣式 */}
          <DialogDescription
            asChild
            className="!text-[13.5px] !leading-[1.85] !text-[var(--theme-ink)]"
          >
            <div
              style={{
                position: 'relative',
                zIndex: 1,
                fontFamily: t.serif,
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
              }}
            >
              <p style={{margin: 0, color: t.ink}}>
                謝謝你喜歡《點亮詩意 Pro》✦ 這個網站免費開放給大家使用，未來也會一直保持免費。
              </p>

              <ul
                style={{
                  listStyle: 'none',
                  padding: 0,
                  margin: 0,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <li style={{display: 'flex', gap: 10, alignItems: 'flex-start'}}>
                  <span style={{color: t.gold, flexShrink: 0}}>✦</span>
                  <span>
                    <strong style={{color: 'var(--theme-hero-ink)', fontWeight: 600}}>
                      這份心意會用在哪裡：
                    </strong>
                    支撐大家每天免費 3 首的共用 AI 生成額度、雲端主機與資料庫維運，以及繼續開發新的教學小工具。
                  </span>
                </li>
                <li style={{display: 'flex', gap: 10, alignItems: 'flex-start'}}>
                  <span style={{color: t.gold, flexShrink: 0}}>✦</span>
                  <span>
                    <strong style={{color: 'var(--theme-hero-ink)', fontWeight: 600}}>
                      純屬心意，沒有交換條件：
                    </strong>
                    不贊助也能使用全部功能，不會有任何限制或差別待遇。
                  </span>
                </li>
              </ul>

              <div
                style={{
                  marginTop: 4,
                  padding: '10px 12px',
                  border: `1px dashed ${t.panelBorder}`,
                  background: 'var(--theme-badge-bg)',
                  fontSize: 12.5,
                  color: t.inkSoft,
                  lineHeight: 1.7,
                }}
              >
                🌙 給同學的小提醒：同學們不用贊助喔，把零用錢留給自己就好！
              </div>
            </div>
          </DialogDescription>

          {/* 行動按鈕 */}
          <div
            style={{
              position: 'relative',
              zIndex: 1,
              marginTop: 22,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <a
              href={BOBA_URL}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => onOpenChange(false)}
              style={{
                display: 'block',
                width: '100%',
                textAlign: 'center',
                textDecoration: 'none',
                background:
                  'linear-gradient(180deg, var(--theme-gold) 0%, color-mix(in srgb, var(--theme-gold) 70%, #000) 100%)',
                color: 'var(--theme-bg-soft)',
                padding: '14px 18px',
                fontFamily: t.serif,
                fontSize: '15px',
                letterSpacing: 4,
                fontWeight: 600,
                boxShadow:
                  '0 0 36px var(--theme-glow), inset 0 1px 0 rgba(255,240,200,0.5)',
                transition: 'opacity 0.2s ease, transform 0.2s ease',
              }}
            >
              前往 BobaMe 請喝珍奶 ↗
            </a>
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              style={{
                background: 'transparent',
                border: 0,
                padding: '6px 0',
                color: t.inkMute,
                fontFamily: t.serif,
                fontSize: 12,
                letterSpacing: 1.5,
                cursor: 'pointer',
              }}
            >
              先繼續寫詩，下次再說
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
