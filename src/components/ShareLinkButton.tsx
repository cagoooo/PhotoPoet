"use client";

import {useEffect, useState} from 'react';
import {QrCode, Copy, Check} from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import {toast} from '@/hooks/use-toast';
import {nightTokens as t, fz, GoldButton} from '@/components/night/atoms';

/**
 * 星夜／月白雙主題 QR 邀請彈窗（課堂／研習投影掃碼即開）。
 * QR 套件僅在打開彈窗時動態載入，零首屏負擔；白底邊框確保深色模式下 100% 好掃。
 */
export function ShareLinkButton({variant = 'topbar'}: {variant?: 'topbar' | 'footer'}) {
  const [open, setOpen] = useState(false);
  const [qrSrc, setQrSrc] = useState<string>('');
  const [copied, setCopied] = useState(false);
  const [shareUrl, setShareUrl] = useState('');

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const basePath = process.env.NEXT_PUBLIC_BASE_PATH || '';
    setShareUrl(`${window.location.origin}${basePath}/`);
  }, []);

  useEffect(() => {
    if (!open || !shareUrl) return;
    let cancelled = false;
    import('qrcode')
      .then(mod =>
        mod.toDataURL(shareUrl, {
          width: 300,
          margin: 2,
          color: {dark: '#0a0c14', light: '#ffffff'},
        })
      )
      .then(url => {
        if (!cancelled) setQrSrc(url);
      })
      .catch(err => {
        console.warn('[qrcode] generate failed', err);
      });
    return () => {
      cancelled = true;
    };
  }, [open, shareUrl]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      toast({title: '已複製網站連結 ✦', description: shareUrl});
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast({title: '複製失敗', description: '請手動選取連結複製'});
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title="產生課堂投影 QR Code 邀請大家一起寫詩"
        style={
          variant === 'footer'
            ? {
                background: 'transparent',
                border: 0,
                padding: 0,
                color: t.inkSoft,
                fontSize: 'inherit',
                letterSpacing: 'inherit',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                verticalAlign: 'middle',
              }
            : {
                background: 'transparent',
                border: 0,
                padding: 0,
                color: t.inkSoft,
                fontSize: 'inherit',
                letterSpacing: 'inherit',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
              }
        }
      >
        <QrCode size={13} strokeWidth={1.8} />
        <span>QR</span>
      </button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="!max-w-sm !p-0 !gap-0 !border-0 !bg-transparent !shadow-none print:hidden">
          <DialogTitle className="sr-only">QR 邀請大家一起點亮詩意</DialogTitle>

          <div
            style={{
              position: 'relative',
              background: 'var(--theme-modal-gradient)',
              border: `1px solid ${t.panelBorder}`,
              boxShadow:
                '0 30px 80px -20px rgba(0,0,0,0.55), 0 0 1px var(--theme-glow)',
              color: t.ink,
              padding: '26px 24px 22px',
              overflow: 'hidden',
            }}
          >
            <div
              aria-hidden="true"
              style={{
                position: 'absolute',
                top: -36,
                right: -36,
                width: 130,
                height: 130,
                borderRadius: '50%',
                background: 'var(--theme-modal-corner-glow)',
                pointerEvents: 'none',
              }}
            />

            <div style={{position: 'relative', zIndex: 1, textAlign: 'center', marginBottom: 14}}>
              <div
                style={{
                  fontFamily: t.italic,
                  fontStyle: 'italic',
                  fontSize: 12.5,
                  color: t.gold,
                  letterSpacing: 1.8,
                }}
              >
                share &amp; invite ⸺
              </div>
              <h2
                style={{
                  fontFamily: t.serif,
                  fontSize: 22,
                  fontWeight: 400,
                  letterSpacing: 4,
                  color: 'var(--theme-hero-ink)',
                  margin: '4px 0 6px',
                }}
              >
                掃碼<span style={{color: 'var(--theme-hero-accent)'}}>寫詩</span>
              </h2>
              <DialogDescription
                asChild
                className="!text-[12.5px] !leading-relaxed !text-[var(--theme-ink-soft)]"
              >
                <p style={{margin: 0, fontFamily: t.serif}}>
                  投影到黑板或螢幕，掃描 QR Code 就能馬上開始創作 ✦
                </p>
              </DialogDescription>
            </div>

            <div
              style={{
                position: 'relative',
                zIndex: 1,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 14,
              }}
            >
              {/* 固定白底外框，確保深色夜空背景下手機掃描 100% 順暢 */}
              <div
                style={{
                  padding: 12,
                  background: '#ffffff',
                  border: `1.5px solid ${t.gold}`,
                  boxShadow: '0 0 28px var(--theme-glow)',
                }}
              >
                {qrSrc ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={qrSrc}
                    alt="點亮詩意 Pro 邀請 QR Code"
                    width={240}
                    height={240}
                    style={{display: 'block', width: 240, height: 240}}
                  />
                ) : (
                  <div
                    style={{
                      width: 240,
                      height: 240,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      color: '#555',
                      fontSize: 13,
                    }}
                  >
                    產生 QR 中…
                  </div>
                )}
              </div>

              <div
                style={{
                  width: '100%',
                  textAlign: 'center',
                  fontSize: fz(11.5),
                  color: t.goldBright,
                  background: 'var(--theme-badge-bg)',
                  border: `1px solid ${t.divider}`,
                  padding: '7px 10px',
                  wordBreak: 'break-all',
                  letterSpacing: 0.5,
                }}
              >
                {shareUrl}
              </div>

              <GoldButton
                onClick={handleCopy}
                style={{
                  letterSpacing: 3,
                  fontSize: '14px',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 8,
                }}
              >
                {copied ? <Check size={16} /> : <Copy size={16} />}
                <span>{copied ? '已複製連結' : '複製網站連結'}</span>
              </GoldButton>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
