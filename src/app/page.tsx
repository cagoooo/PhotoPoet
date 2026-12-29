'use client';

import {useState, useCallback, useRef, useEffect, type CSSProperties} from 'react';
import Link from 'next/link';
import {useRouter} from 'next/navigation';
import {Copy, Pencil, Printer, RotateCcw, Share2, Sparkles} from 'lucide-react';

import {toast} from '@/hooks/use-toast';
import {useIsMobile, useDesktopLayout} from '@/hooks/use-mobile';
import {useAuth} from '@/hooks/useAuth';
import {useUsage, todayKeyTaipei} from '@/hooks/useUsage';

import {TurnstileGate} from '@/components/TurnstileGate';
import {UseGuideDialog} from '@/components/UseGuideDialog';
import {PoemTTSButton} from '@/components/PoemTTSButton';
import {ShareLinkButton} from '@/components/ShareLinkButton';

import {compressImage, ImageCompressError} from '@/lib/compress-image';
import {
  renderPoemImage,
  triggerDownload,
  FORMAT_LABELS,
  FORMAT_FILENAMES,
  type PoemFormat,
} from '@/lib/poem-image';
import {reportClientErrorToBackend, trackStat, trackStatFail} from '@/lib/usage-stats';

import {
  nightTokens as t,
  fz,
  NightShell,
  TopBar,
  GoldButton,
  OutlineButton,
  Panel,
  GlowRule,
} from '@/components/night/atoms';
import {NightAuthBar, GEMINI_SKILL_URL} from '@/components/night/NightAuthBar';
import {ResultBobaCard} from '@/components/night/NightBobaSupport';
import {NightSiteFooter} from '@/components/night/NightSiteFooter';
import {ThemeToggle} from '@/components/night/ThemeToggle';
import {useTheme} from '@/components/night/ThemeProvider';

const DAILY_LIMIT_FALLBACK = 3;
/** 與後端 auth-quota.ts 的 QUOTA_EXCEEDED_MESSAGE 一致 */
const QUOTA_EXCEEDED_MSG = '今天的 3 次已用完，明天（台北時間午夜後）再來';
/** 寫詩功能必須先用 Google 帳號登入（與後端 401 訊息一致） */
const LOGIN_REQUIRED_MSG = '請先用 Google 帳號登入才能使用';

interface PoemStyleOption {
  value: string;
  zh: string;
  en: string;
  vertical: boolean;
}

const POEM_STYLE_OPTIONS = [
  {value: 'modern', zh: '現代詩', en: 'Free Verse', vertical: false},
  {value: 'seven-jueju', zh: '七言絕句', en: 'Quatrain · 7', vertical: true},
  {value: 'five-jueju', zh: '五言絕句', en: 'Quatrain · 5', vertical: true},
  {value: 'haiku', zh: '俳句', en: 'Haiku 5-7-5', vertical: false},
  {value: 'taigi', zh: '台語白話', en: 'Taigi Verse', vertical: false},
  {value: 'elder', zh: '早安問候', en: 'Morning Greeting', vertical: false},
] as const satisfies readonly PoemStyleOption[];
type PoemStyleValue = (typeof POEM_STYLE_OPTIONS)[number]['value'];

function findStyle(v: string): PoemStyleOption {
  return POEM_STYLE_OPTIONS.find(o => o.value === v) ?? POEM_STYLE_OPTIONS[0];
}

function decodePoemText(poem: string): string {
  return poem.replace(/\\r\\n|\\n|\\r/g, '\n');
}

function poemLinesForDisplay(poem: string, classical = false): string[] {
  const rawLines = decodePoemText(poem)
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);

  if (!classical) return rawLines;

  const lines = rawLines.flatMap(line => {
    if (line.length <= 12) return [line];
    const segments = line.match(/[^，。！？；,.!?;]+[，。！？；,.!?;]?/g);
    return segments?.map(segment => segment.trim()).filter(Boolean) ?? [line];
  });

  return lines.length ? lines : rawLines;
}

function normalizePoemTextForStyle(poem: string, style: PoemStyleOption): string {
  return poemLinesForDisplay(poem, style.vertical).join('\n');
}

export default function Home() {
  // ─── 後端 / 業務狀態（保留原邏輯）─────────────────────────────────
  const [photo, setPhoto] = useState<string | null>(null);
  const [poem, setPoem] = useState<string>('');
  const [originalPoem, setOriginalPoem] = useState<string>('');
  const [customAuthor, setCustomAuthor] = useState<string>('');
  const [formatPreviewUrl, setFormatPreviewUrl] = useState<string | null>(null);
  const [canNativeShare, setCanNativeShare] = useState(false);
  const [url, setUrl] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [isCopied, setIsCopied] = useState(false);
  const [isDownloadGenerating, setIsDownloadGenerating] = useState(false);
  const [isEmbedGenerating, setIsEmbedGenerating] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState<string>('');
  const [turnstileResetSignal, setTurnstileResetSignal] = useState<number>(0);
  const turnstileEnabled = !!process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
  const API_BASE = process.env.NEXT_PUBLIC_API_BASE || '';
  const [remaining, setRemaining] = useState<number | null>(null);
  const [dailyLimit, setDailyLimit] = useState<number | null>(null);
  const [poemStyle, setPoemStyle] = useState<PoemStyleValue>('modern');
  const [publishToWall, setPublishToWall] = useState(false);
  const [poemId, setPoemId] = useState<string | null>(null);
  const [isPublished, setIsPublished] = useState(false);
  const [isPublishing, setIsPublishing] = useState(false);
  const [downloadFormat, setDownloadFormat] = useState<PoemFormat>('embed');
  const [isRegenerating, setIsRegenerating] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [welcomedUid, setWelcomedUid] = useState<string | null>(null);
  /** 上一次 submit 失敗的訊息（顯示在 CTA 上方 banner，比 toast 持久） */
  const [lastError, setLastError] = useState<string | null>(null);
  const [isQuotaError, setIsQuotaError] = useState(false);
  const abortCtrlRef = useRef<AbortController | null>(null);
  const {user, getIdToken, signIn} = useAuth();

  /** 觸發 Google 登入（需在使用者點擊的同步流程中呼叫，彈出視窗才不會被擋） */
  const startGoogleSignIn = () => {
    trackStat('loginClick');
    signIn()
      .then(() => {
        trackStat('loginOk');
        setLastError(null);
        setIsQuotaError(false);
      })
      .catch(e => {
        console.error('signIn failed', e);
        const code = String(e?.code || '');
        if (code === 'auth/popup-blocked') {
          trackStatFail('loginFail', 'popup-blocked', false);
        } else if (code !== 'auth/popup-closed-by-user' && code !== 'auth/cancelled-popup-request') {
          trackStatFail('loginFail', 'auth-fail', false);
          reportClientErrorToBackend({
            stage: 'auth-signin',
            code: code || 'auth-fail',
            message: String(e?.message || e || 'Google 登入失敗'),
          });
        }
        toast({
          title: '登入失敗',
          description:
            code === 'auth/popup-blocked'
              ? '瀏覽器封鎖了 Google 登入視窗，請允許彈出視窗或改用 Chrome / Safari 開啟。'
              : e?.message || '請稍後再試。',
        });
      });
  };

  /** 未登入時的提示：畫面上顯示「請先用 Google 帳號登入才能使用」，並直接跳出 Google 登入視窗 */
  const promptGoogleLogin = () => {
    setLastError(LOGIN_REQUIRED_MSG);
    startGoogleSignIn();
  };
  const {usage} = useUsage(user?.uid);

  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const isMobile = useIsMobile();
  const {theme} = useTheme();

  // 登入後一次性把 Firestore 上的今日用量同步到 UI，並 toast 一次
  useEffect(() => {
    if (!user || !usage) return;
    if (welcomedUid === user.uid) return;
    const today = todayKeyTaipei();
    const usedToday = usage.date === today ? usage.count : 0;
    const remainingToday = Math.max(0, DAILY_LIMIT_FALLBACK - usedToday);
    setRemaining(prev => (prev === null ? remainingToday : prev));
    setDailyLimit(prev => (prev === null ? DAILY_LIMIT_FALLBACK : prev));
    if (usedToday > 0) {
      toast({
        title: `歡迎回來，${user.displayName?.split(' ')[0] ?? '詩人'} ✨`,
        description: `今日已生成 ${usedToday} 首，還剩 ${remainingToday} 首。`,
      });
    }
    setWelcomedUid(user.uid);
  }, [user, usage, welcomedUid]);

  // 強制 viewport + 偵測原生分享支援（避免 SSR hydration mismatch）
  useEffect(() => {
    const viewportMeta = document.querySelector('meta[name="viewport"]');
    if (viewportMeta) {
      viewportMeta.setAttribute('content', 'width=device-width, initial-scale=1.0');
    }
    setCanNativeShare(typeof navigator !== 'undefined' && typeof navigator.share === 'function');
  }, []);

  // 電腦版 Ctrl+V 直接貼上剪貼簿截圖（僅在首頁且未聚焦輸入框時處理圖片）
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPaste = async (e: ClipboardEvent) => {
      if (isGenerating || isRegenerating || poem) return;
      const target = e.target as HTMLElement | null;
      const isTyping =
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      const items = e.clipboardData?.items;
      if (!items) return;
      let imageFile: File | null = null;
      for (let i = 0; i < items.length; i++) {
        if (items[i].type.startsWith('image/')) {
          imageFile = items[i].getAsFile();
          break;
        }
      }
      if (!imageFile) return;
      if (isTyping) e.preventDefault();
      try {
        const dataUrl = await compressImage(imageFile);
        setPhoto(dataUrl);
        setPoem('');
        setOriginalPoem('');
        setPoemId(null);
        setIsPublished(false);
        setLastError(null);
        setIsQuotaError(false);
        trackStat('photoAdd');
        toast({title: '已貼上剪貼簿照片 ✦', description: '選好詩體就能直接提筆賦詩'});
      } catch (err: any) {
        const code = err instanceof ImageCompressError ? err.code : 'image-compress-fail';
        trackStatFail('photoReject', code, false);
        toast({title: '無法處理貼上的圖片', description: err?.message || '請換一張 JPG / PNG 照片再試'});
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [isGenerating, isRegenerating, poem]);

  // 結果頁：切換 7 種版型 / 主題 / 微調詩句署名時，debounce 產出真實縮圖預覽
  useEffect(() => {
    if (!photo || !poem || isGenerating || isRegenerating) {
      setFormatPreviewUrl(null);
      return;
    }
    let cancelled = false;
    const tid = setTimeout(() => {
      renderPoemImage(photo, poem, downloadFormat, {
        isMobile,
        theme,
        author: customAuthor,
      })
        .then(dataUrl => {
          if (!cancelled) setFormatPreviewUrl(dataUrl);
        })
        .catch(() => {
          if (!cancelled) setFormatPreviewUrl(null);
        });
    }, 220);
    return () => {
      cancelled = true;
      clearTimeout(tid);
    };
  }, [photo, poem, downloadFormat, isMobile, theme, customAuthor, isGenerating, isRegenerating]);

  // ─── 圖片載入 ─────────────────────────────────────────────────────
  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await compressImage(file);
      setPhoto(dataUrl);
      setPoem('');
      setPoemId(null);
      setIsPublished(false);
      setLastError(null);
      setIsQuotaError(false);
      trackStat('photoAdd');
    } catch (err: any) {
      console.error('compress failed', err);
      const code = err instanceof ImageCompressError ? err.code : 'image-compress-fail';
      trackStatFail('photoReject', code, false);
      toast({title: '無法處理圖片', description: err?.message || '請換一張 JPG / PNG 圖片再試。'});
    }
  };

  const handleUploadClick = () => {
    fileInputRef.current?.click();
  };

  const handleURLSubmission = useCallback(async () => {
    if (!url) {
      toast({title: '錯誤！', description: '請輸入照片網址。'});
      return;
    }
    setIsGenerating(true);
    try {
      const response = await fetch(`${API_BASE}/api/proxy?url=${encodeURIComponent(url)}`);
      if (!response.ok) {
        let errorMessage = `HTTP 錯誤！狀態碼: ${response.status}`;
        if (response.status === 404) {
          errorMessage = '讀取圖片失敗！找不到該圖片網址。';
        } else {
          try {
            const errorBody = await response.json();
            errorMessage = errorBody?.error
              ? `讀取圖片失敗！${errorBody.error}`
              : '讀取圖片失敗！未知錯誤。';
          } catch {
            errorMessage = '讀取圖片失敗！無法解析錯誤訊息。';
          }
        }
        throw new Error(errorMessage);
      }
      const blob = await response.blob();
      try {
        const dataUrl = await compressImage(blob);
        setPhoto(dataUrl);
        setPoem('');
        setPoemId(null);
        setIsPublished(false);
        setLastError(null);
        setIsQuotaError(false);
        trackStat('urlFetchOk');
      } catch (err: any) {
        const code = err instanceof ImageCompressError ? err.code : 'image-compress-fail';
        trackStatFail('photoReject', code, false);
        toast({title: '無法處理圖片', description: err?.message || '請換一張圖再試。'});
      }
    } catch (error: any) {
      console.error('Error fetching image:', error);
      trackStatFail('urlFetchFail', 'url-fetch-fail', false);
      toast({title: '圖片讀取失敗！', description: error.message || '無法從提供的網址讀取圖片。'});
    } finally {
      setIsGenerating(false);
    }
  }, [url, API_BASE]);

  // ─── 主流程：生詩 ─────────────────────────────────────────────────
  const handleSubmit = async (
    arg?: {regenerate?: boolean; style?: PoemStyleValue} | number,
    delay = 1000,
  ) => {
    const isRegen = typeof arg === 'object' && !!arg?.regenerate;
    const targetStyle: PoemStyleValue =
      typeof arg === 'object' && arg?.style ? arg.style : poemStyle;
    let retries = typeof arg === 'number' ? arg : 3;
    if (!photo) {
      toast({title: '錯誤！', description: '請先上傳一張照片。'});
      return;
    }
    // 寫詩功能必須用 Google 帳號登入：沒登入（或匿名登入）就不送出請求，直接引導登入
    if (!user || user.isAnonymous) {
      promptGoogleLogin();
      return;
    }
    if (turnstileEnabled && !turnstileToken) {
      toast({title: '尚未通過人機驗證', description: '請等待人機驗證框出現綠色勾勾後再試。'});
      return;
    }
    abortCtrlRef.current?.abort();
    const controller = new AbortController();
    abortCtrlRef.current = controller;

    if (isRegen) setIsRegenerating(true);
    else setIsGenerating(true);
    setLastError(null);
    setIsQuotaError(false);
    const idToken = await getIdToken().catch(() => null);
    if (!idToken) {
      if (isRegen) setIsRegenerating(false);
      else setIsGenerating(false);
      promptGoogleLogin();
      return;
    }
    const buildBody = () =>
      JSON.stringify({photo, turnstileToken, style: targetStyle, regenerate: isRegen, publishToWall});
    const buildHeaders = () => {
      const h: Record<string, string> = {'Content-Type': 'application/json', Accept: 'application/json'};
      h.Authorization = `Bearer ${idToken}`;
      return h;
    };
    try {
      let response = await fetch(`${API_BASE}/api/generate`, {
        method: 'POST',
        headers: buildHeaders(),
        body: buildBody(),
        signal: controller.signal,
      });
      while (!response.ok && response.status === 503 && retries > 0) {
        console.warn(`AI模型目前過載，重試中... 剩餘 ${retries} 次`);
        await new Promise(resolve => setTimeout(resolve, delay));
        if (controller.signal.aborted) {
          throw new DOMException('已取消請求', 'AbortError');
        }
        response = await fetch(`${API_BASE}/api/generate`, {
          method: 'POST',
          headers: buildHeaders(),
          body: buildBody(),
          signal: controller.signal,
        });
        retries--;
        delay *= 3;
      }
      if (!response.ok) {
        let errorMessage = `生成失敗（HTTP ${response.status}），請稍後再試。`;
        let bodyError: string | undefined;
        let bodyCode = '';
        let isDailyLimit = false;
        let wasRefunded = false;
        // 嘗試解析後端 JSON error，拿 message + 用量資訊
        try {
          const errBody = await response.json();
          if (errBody?.error) bodyError = String(errBody.error);
          if (errBody?.code) bodyCode = String(errBody.code);
          isDailyLimit = bodyCode === 'quota/daily-limit';
          wasRefunded = errBody?.refunded === true;
          if (typeof errBody?.dailyLimit === 'number') setDailyLimit(errBody.dailyLimit);
          if (typeof errBody?.remaining === 'number') setRemaining(errBody.remaining);
        } catch {}

        // 偵測 Gemini quota 訊息（優先級最高，無論 status code）
        const looksLikeQuota =
          response.status === 429 ||
          bodyCode === 'quota-exhausted' ||
          /quota|RESOURCE_EXHAUSTED|Too Many Requests|rate ?limit/i.test(
            bodyError || '',
          );

        let statCode = 'internal';
        if (isDailyLimit) {
          errorMessage = bodyError || QUOTA_EXCEEDED_MSG;
          statCode = 'quota-daily';
          setIsQuotaError(true);
          trackStat('quotaOut');
        } else if (looksLikeQuota) {
          errorMessage =
            'AI 今日的免費額度暫時用完了 ⸺ 請稍後再試（通常隔日重置），或改用「點亮詩意 Gemini 技能」。';
          statCode = '429:RESOURCE_EXHAUSTED';
          setIsQuotaError(true);
        } else if (response.status === 504 || bodyCode === 'timeout') {
          errorMessage = bodyError || 'AI 構思時間較長，本次請求逾時，請再試一次。';
          statCode = 'timeout';
        } else if (response.status === 422 || bodyCode === 'safety-blocked') {
          errorMessage = bodyError || '這張照片可能觸發 AI 安全審查機制，請換一張照片再試。';
          statCode = 'safety-blocked';
        } else if (response.status === 502 || bodyCode === 'empty-output') {
          errorMessage = bodyError || 'AI 這次沒有寫出完整詩句，請再試一次。';
          statCode = 'empty-output';
        } else if (response.status === 404) {
          errorMessage = '找不到生詩 API（可能後端尚未部署），請稍後再試。';
          statCode = '404:NOT_FOUND';
        } else if (response.status === 503) {
          errorMessage = 'AI 模型目前過載，已重試數次仍失敗。請稍後再試。';
          statCode = '503:UNAVAILABLE';
        } else if (response.status === 401) {
          errorMessage = bodyError || LOGIN_REQUIRED_MSG;
          statCode = 'unauthenticated';
        } else if (response.status === 403) {
          errorMessage =
            bodyError ||
            '人機驗證或登入狀態失效，請重新驗證或重新登入後再試。';
          statCode = bodyCode === 'turnstile/failed' ? 'turnstile' : '403:FORBIDDEN';
        } else if (bodyError) {
          errorMessage = bodyError;
        }
        if (wasRefunded) errorMessage += '（這次沒有扣你的次數）';
        trackStatFail('poemFail', statCode, !isDailyLimit);
        throw new Error(errorMessage);
      }
      const data = await response.json();
      const normalized = normalizePoemTextForStyle(data.poem, findStyle(targetStyle));
      setPoem(normalized);
      setOriginalPoem(normalized);
      setPoemId(typeof data.poemId === 'string' ? data.poemId : null);
      setIsPublished(publishToWall);
      if (typeof data.remaining === 'number') setRemaining(data.remaining);
      if (typeof data.dailyLimit === 'number') setDailyLimit(data.dailyLimit);
      setLastError(null);
      setIsQuotaError(false);
      trackStat('poemOk');
      if (isRegen) trackStat('poemRegen');
      if (publishToWall) trackStat('publishWall');
      toast({title: '詩成 ✦', description: '靈感之詩翩然降臨。'});
    } catch (error: any) {
      if (error?.name === 'AbortError' || controller.signal.aborted) {
        toast({title: '已取消', description: '已中止本次寫詩請求。'});
        return;
      }
      console.error('Error:', error);
      const message = error?.message || '無法生成詩詞，請稍後再試。';
      if (/failed to fetch|load failed|networkerror/i.test(message)) {
        trackStatFail('poemFail', 'network', true);
      }
      setLastError(message);
      toast({title: '生成失敗 ⸺', description: message});
    } finally {
      if (abortCtrlRef.current === controller) {
        abortCtrlRef.current = null;
      }
      setIsGenerating(false);
      setIsRegenerating(false);
      setTurnstileToken('');
      setTurnstileResetSignal(s => s + 1);
    }
  };

  const handleRegenerate = (nextStyle?: PoemStyleValue) => {
    const targetStyle = nextStyle ?? poemStyle;
    if (nextStyle && nextStyle !== poemStyle) {
      setPoemStyle(nextStyle);
    }
    handleSubmit({regenerate: true, style: targetStyle});
  };

  const handlePublishToWall = useCallback(async () => {
    if (!poemId || isPublished || isPublishing) return;
    if (!user || user.isAnonymous) {
      promptGoogleLogin();
      return;
    }
    setIsPublishing(true);
    try {
      const idToken = await getIdToken();
      if (!idToken) throw new Error('請先重新登入後再試');
      const res = await fetch(`${API_BASE}/api/publish`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({poemId}),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || `公開失敗（HTTP ${res.status}）`);
      }
      setIsPublished(true);
      trackStat('publishWall');
      toast({
        title: '已分享至詩牆 ✦',
        description: `作者名稱已自動去識別化為「${data?.displayName || '匿名詩人'}」。`,
      });
    } catch (err: any) {
      console.error('[publish] error', err);
      const msg = err?.message || '公開詩作失敗，請稍後再試。';
      trackStatFail('poemFail', 'save-fail', false);
      reportClientErrorToBackend({stage: 'publish-poem', code: 'save-fail', message: msg});
      toast({title: '公開失敗', description: msg});
    } finally {
      setIsPublishing(false);
    }
  }, [poemId, isPublished, isPublishing, user, getIdToken, API_BASE]);

  // ─── 下載 / 列印 / 分享或複製圖卡 ──────────────────────────────────
  const handleFormatDownload = useCallback(async () => {
    if (!photo || !poem) {
      toast({title: '錯誤！', description: '請先上傳照片並生成詩詞'});
      return;
    }
    setIsDownloadGenerating(true);
    try {
      const dataUrl = await renderPoemImage(photo, poem, downloadFormat, {
        isMobile,
        theme,
        author: customAuthor,
      });
      triggerDownload(dataUrl, FORMAT_FILENAMES[downloadFormat]);
      trackStat('downloadImg');
      toast({
        title: '下載成功 ✦',
        description: `已產出${FORMAT_LABELS[downloadFormat].replace(/^[\p{Emoji}\s]+/u, '')}版型`,
      });
    } catch (err: any) {
      console.error(err);
      const msg = err?.message || '產出圖片失敗';
      trackStatFail('poemFail', 'download-fail', false);
      reportClientErrorToBackend({stage: 'download-image', code: 'download-fail', message: msg});
      toast({title: '下載失敗', description: msg});
    } finally {
      setIsDownloadGenerating(false);
    }
  }, [photo, poem, downloadFormat, isMobile, theme, customAuthor]);

  const handlePrint = () => {
    if (!photo || !poem) {
      toast({title: '錯誤！', description: '請先上傳照片並生成詩詞'});
      return;
    }
    trackStat('printPoem');
    window.print();
  };

  /** 把指定版型的 dataURL 轉為 PNG Blob，供手機原生分享與桌機剪貼簿貼進 LINE 使用 */
  const renderCurrentCardPngBlob = useCallback(async () => {
    if (!photo || !poem) return null;
    const dataUrl = await renderPoemImage(photo, poem, downloadFormat, {
      isMobile,
      theme,
      author: customAuthor,
    });
    const rawBlob = await (await fetch(dataUrl)).blob();
    if (rawBlob.type === 'image/png') return rawBlob;
    // embed 版型輸出為 JPEG，轉成 PNG 以符合 ClipboardItem('image/png') 規範
    const img = new window.Image();
    img.src = dataUrl;
    await new Promise((resolve, reject) => {
      img.onload = () => resolve(null);
      img.onerror = () => reject(new Error('圖片轉換失敗'));
    });
    const canvas = document.createElement('canvas');
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return rawBlob;
    ctx.drawImage(img, 0, 0);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(b => (b ? resolve(b) : reject(new Error('轉存 PNG 失敗'))), 'image/png');
    });
  }, [photo, poem, downloadFormat, isMobile, theme, customAuthor]);

  const handleShare = useCallback(async () => {
    if (!photo || !poem) {
      toast({title: '錯誤！', description: '請先上傳照片並生成詩詞'});
      return;
    }
    setIsEmbedGenerating(true);
    try {
      const pngBlob = await renderCurrentCardPngBlob();
      if (!pngBlob) return;
      const filename = FORMAT_FILENAMES[downloadFormat].replace(/\.jpg$/, '.png');
      const file = new File([pngBlob], filename, {type: 'image/png'});

      if (
        typeof navigator !== 'undefined' &&
        typeof navigator.share === 'function' &&
        (!navigator.canShare || navigator.canShare({files: [file]}))
      ) {
        await navigator.share({files: [file], title: '點亮詩意 Pro · 我的詩詞圖卡'});
        trackStat('sharePoem');
        toast({title: '分享成功 ✦', description: '已分享目前所選的詩詞版型'});
        return;
      }

      // 桌機瀏覽器：直接把圖卡複製到剪貼簿，老師可到 LINE 電腦版按 Ctrl+V 貼出
      if (
        typeof navigator !== 'undefined' &&
        navigator.clipboard &&
        'write' in navigator.clipboard &&
        typeof ClipboardItem !== 'undefined'
      ) {
        await navigator.clipboard.write([new ClipboardItem({'image/png': pngBlob})]);
        trackStat('sharePoem');
        toast({
          title: '已複製圖卡到剪貼簿 ✦',
          description: '可直接到 LINE 或簡報按 Ctrl+V 貼上這張詩詞長輩圖',
        });
        return;
      }

      // 備援：自動下載
      const fallbackUrl = URL.createObjectURL(pngBlob);
      triggerDownload(fallbackUrl, filename);
      setTimeout(() => URL.revokeObjectURL(fallbackUrl), 2000);
      trackStat('downloadImg');
      toast({title: '已改為下載圖卡', description: '此瀏覽器不支援直接分享，已為您下載檔案'});
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        trackStatFail('poemFail', 'share-fail', false);
        toast({title: '分享失敗', description: err?.message || '分享或複製圖片時發生錯誤'});
      }
    } finally {
      setIsEmbedGenerating(false);
    }
  }, [photo, poem, downloadFormat, renderCurrentCardPngBlob]);

  const handleCopy = () => {
    if (!poem) return;
    const trimmedAuthor = customAuthor.trim();
    const textToCopy = trimmedAuthor ? `${poem}\n\n— ${trimmedAuthor}` : poem;
    navigator.clipboard
      .writeText(textToCopy)
      .then(() => {
        setIsCopied(true);
        trackStat('copyPoem');
        toast({title: '已複製 ✦', description: '完整詩句已複製到剪貼簿'});
        setTimeout(() => setIsCopied(false), 2000);
      })
      .catch(err => {
        console.error('clipboard fail', err);
        toast({title: '複製失敗', description: '請手動選取複製'});
      });
  };

  const handleClearPhoto = () => {
    setPhoto(null);
    setPoem('');
    setOriginalPoem('');
    setPoemId(null);
    setIsPublished(false);
    setLastError(null);
    setIsQuotaError(false);
  };

  const handleBackFromResult = () => {
    setPoem('');
    setOriginalPoem('');
    setLastError(null);
    setIsQuotaError(false);
  };

  // ─── 派生狀態 ─────────────────────────────────────────────────────
  const styleMeta = findStyle(poemStyle);
  const showResult = !!poem && !isGenerating && !isRegenerating;
  const showOverlay = isGenerating || isRegenerating;
  const isBusy = isGenerating || isRegenerating;
  // 沒設定 Firebase 時也視為需要登入（後端一律要求 Google 登入）
  const needsLogin = !user || user.isAnonymous;
  const canSubmit =
    !!photo &&
    !isBusy &&
    (!turnstileEnabled || !!turnstileToken) &&
    !needsLogin;

  // 主 CTA：未登入時點下去觸發 Google 登入；登入後才走生詩流程
  const handleCtaClick = () => {
    if (needsLogin) {
      startGoogleSignIn();
      return;
    }
    handleSubmit();
  };
  // 「請先登入」狀態下按鈕仍可按（按下去登入），其餘 disabled 條件照舊
  const ctaDisabled = isBusy || (!needsLogin && !canSubmit);

  // ─── 渲染 ────────────────────────────────────────────────────────
  return (
    <>
      <UseGuideDialog open={showGuide} onOpenChange={setShowGuide} />

      <div className="photopoet-page-wrap" style={{minHeight: '100vh'}}>
        <NightShell wide>
          {showResult ? (
            <ResultView
              photo={photo!}
              poem={poem}
              onPoemChange={setPoem}
              originalPoem={originalPoem}
              customAuthor={customAuthor}
              onCustomAuthorChange={setCustomAuthor}
              formatPreviewUrl={formatPreviewUrl}
              canNativeShare={canNativeShare}
              poemId={poemId}
              poemStyle={poemStyle}
              setPoemStyle={setPoemStyle}
              styleMeta={styleMeta}
              publish={isPublished}
              isPublishing={isPublishing}
              onPublishToWall={handlePublishToWall}
              onBack={handleBackFromResult}
              onCopy={handleCopy}
              isCopied={isCopied}
              onRegenerate={handleRegenerate}
              isRegenerating={isRegenerating}
              remaining={remaining}
              dailyLimit={dailyLimit}
              turnstileEnabled={turnstileEnabled}
              turnstileReady={!turnstileEnabled || !!turnstileToken}
              setTurnstileToken={setTurnstileToken}
              turnstileResetSignal={turnstileResetSignal}
              lastError={lastError}
              isQuotaError={isQuotaError}
              onDismissError={() => {
                setLastError(null);
                setIsQuotaError(false);
              }}
              onPrint={handlePrint}
              onFormatDownload={handleFormatDownload}
              isDownloadGenerating={isDownloadGenerating}
              downloadFormat={downloadFormat}
              setDownloadFormat={setDownloadFormat}
              onShare={handleShare}
              isEmbedGenerating={isEmbedGenerating}
              poemTTS={<PoemTTSButton poem={poem} />}
            />
          ) : (
            <HomeView
              photo={photo}
              onUploadClick={handleUploadClick}
              onClearPhoto={handleClearPhoto}
              onFileChange={handleFileChange}
              fileInputRef={fileInputRef}
              url={url}
              setUrl={setUrl}
              onUrlSubmit={handleURLSubmission}
              isGenerating={isGenerating}
              poemStyle={poemStyle}
              setPoemStyle={setPoemStyle}
              publishToWall={publishToWall}
              setPublishToWall={setPublishToWall}
              remaining={remaining}
              dailyLimit={dailyLimit}
              turnstileEnabled={turnstileEnabled}
              setTurnstileToken={setTurnstileToken}
              turnstileResetSignal={turnstileResetSignal}
              needsLogin={needsLogin}
              hasPhoto={!!photo}
              ctaDisabled={ctaDisabled}
              onCta={handleCtaClick}
              onShowGuide={() => setShowGuide(true)}
              lastError={lastError}
              isQuotaError={isQuotaError}
              onDismissError={() => {
                setLastError(null);
                setIsQuotaError(false);
              }}
            />
          )}
        </NightShell>
      </div>

      {showOverlay && (
        <GeneratingOverlay
          photo={photo}
          formZh={styleMeta.zh}
          onCancel={() => {
            abortCtrlRef.current?.abort();
            setIsGenerating(false);
            setIsRegenerating(false);
          }}
        />
      )}

      {/* 列印 A4 專用版型（保留原 print CSS 對應的 DOM） */}
      {photo && poem && (
        <div id="poem-print-area" aria-hidden="true">
          <div className="poem-print-frame">
            <div className="poem-print-header">
              <span className="poem-print-deco">❀</span>
              <h1 className="poem-print-title">點亮詩意 Pro</h1>
              <span className="poem-print-deco">❀</span>
            </div>
            <div className="poem-print-subtitle">{styleMeta.zh}</div>
            <div className="poem-print-photo-wrap">
              <img src={photo} alt="" className="poem-print-photo" />
            </div>
            <div className="poem-print-divider" data-deco="✦" />
            <div className="poem-print-poem">
              {poemLinesForDisplay(poem, styleMeta.vertical).map((line, i) => (
                <p key={i}>{line}</p>
              ))}
            </div>
            <div className="poem-print-divider" data-deco="✦" />
            {(customAuthor.trim() || user?.displayName) && (
              <div className="poem-print-author">— {customAuthor.trim() || user?.displayName} —</div>
            )}
            <div className="poem-print-footer">
              <div className="poem-print-footer-brand">PhotoPoet Pro · 點亮詩意</div>
              <div className="poem-print-footer-meta">
                <span>
                  {new Date().toLocaleDateString('zh-TW', {
                    year: 'numeric',
                    month: 'long',
                    day: 'numeric',
                  })}
                </span>
                <span className="poem-print-footer-sep">·</span>
                <span>cagoooo.github.io/PhotoPoet</span>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

// ────────────────────────────────────────────────────────────────────
// HomeView — 上傳 / 選詩體 / 公開 toggle / CTA
// ────────────────────────────────────────────────────────────────────
interface HomeViewProps {
  photo: string | null;
  onUploadClick: () => void;
  onClearPhoto: () => void;
  onFileChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  fileInputRef: React.RefObject<HTMLInputElement>;
  url: string;
  setUrl: (v: string) => void;
  onUrlSubmit: () => void;
  isGenerating: boolean;
  poemStyle: PoemStyleValue;
  setPoemStyle: (v: PoemStyleValue) => void;
  publishToWall: boolean;
  setPublishToWall: (v: boolean) => void;
  remaining: number | null;
  dailyLimit: number | null;
  turnstileEnabled: boolean;
  setTurnstileToken: (v: string) => void;
  turnstileResetSignal: number;
  viewportReady?: boolean;
  needsLogin: boolean;
  hasPhoto: boolean;
  ctaDisabled: boolean;
  onCta: () => void;
  onShowGuide: () => void;
  lastError: string | null;
  isQuotaError: boolean;
  onDismissError: () => void;
}

function HomeView(p: HomeViewProps) {
  const {isDesktop, ready: viewportReady} = useDesktopLayout();
  return isDesktop ? (
    <HomeViewDesktop {...p} viewportReady={viewportReady} />
  ) : (
    <HomeViewMobile {...p} viewportReady={viewportReady} />
  );
}

// ── 共用子區塊：FormGrid / PublishToggle / ErrorBanner / CtaLabel ────
function FormGrid({
  value,
  onChange,
  columns,
}: {
  value: PoemStyleValue;
  onChange: (v: PoemStyleValue) => void;
  columns: 2 | 3;
}) {
  return (
    <div style={{display: 'grid', gridTemplateColumns: `repeat(${columns}, 1fr)`, gap: columns === 3 ? 10 : 8}}>
      {POEM_STYLE_OPTIONS.map(s => {
        const active = s.value === value;
        return (
          <div
            key={s.value}
            onClick={() => onChange(s.value)}
            style={{
              padding: columns === 3 ? '12px 14px' : '10px 12px',
              border: `1px solid ${active ? t.gold : 'rgba(141,138,120,0.25)'}`,
              background: active ? 'rgba(184,154,74,0.10)' : 'transparent',
              cursor: 'pointer',
              display: 'flex',
              flexDirection: 'column',
              transition: 'all .2s',
              boxShadow: active ? '0 0 18px rgba(184,154,74,0.18) inset' : 'none',
            }}
          >
            <span style={{fontFamily: t.serif, fontSize: fz(columns === 3 ? 14 : 13), color: t.ink, letterSpacing: 2}}>
              {s.zh}
            </span>
            <span style={{fontFamily: t.italic, fontStyle: 'italic', fontSize: fz(10), color: t.inkMute, marginTop: 2}}>
              {s.en}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function PublishToggle({value, onChange}: {value: boolean; onChange: (v: boolean) => void}) {
  return (
    <div
      onClick={() => onChange(!value)}
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '12px 14px',
        border: `1px solid ${t.divider}`,
        cursor: 'pointer',
      }}
    >
      <div>
        <div style={{fontSize: fz(11.5), color: t.ink}}>分享至詩牆</div>
        <div style={{fontSize: fz(10), color: t.inkMute, marginTop: 2}}>以暱稱公開展示，其他人看得到</div>
      </div>
      <div
        style={{
          width: 38,
          height: 20,
          borderRadius: 999,
          background: value ? t.gold : 'rgba(141,138,120,0.3)',
          position: 'relative',
          flexShrink: 0,
          boxShadow: value ? '0 0 14px rgba(184,154,74,0.5)' : 'none',
          transition: 'all .25s',
        }}
      >
        <div
          style={{
            position: 'absolute',
            top: 2,
            left: value ? 20 : 2,
            width: 16,
            height: 16,
            background: '#0a0c14',
            borderRadius: '50%',
            transition: 'left .25s',
          }}
        />
      </div>
    </div>
  );
}

function ErrorBanner({
  message,
  isQuotaError,
  onDismiss,
}: {
  message: string;
  isQuotaError?: boolean;
  onDismiss: () => void;
}) {
  return (
    <div
      role="alert"
      style={{
        padding: '12px 14px',
        border: `1px solid var(--theme-gold-bright)`,
        background: 'var(--theme-badge-bg)',
        display: 'flex',
        alignItems: 'flex-start',
        gap: 10,
        fontSize: fz(12),
        color: t.ink,
        lineHeight: 1.7,
      }}
    >
      <span style={{fontFamily: t.serif, fontSize: fz(18), color: 'var(--theme-gold-bright)', lineHeight: 1, flexShrink: 0}}>
        ✦
      </span>
      <div style={{flex: 1}}>
        <div
          style={{
            fontFamily: t.serif,
            fontSize: fz(12),
            color: 'var(--theme-gold-bright)',
            letterSpacing: 2,
            marginBottom: 4,
          }}
        >
          {isQuotaError ? '今日額度已用完 ⸺' : '生成失敗 ⸺'}
        </div>
        <div style={{color: t.ink}}>{message}</div>
        {isQuotaError && (
          <a
            href={GEMINI_SKILL_URL}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => trackStat('skillClick')}
            style={{
              display: 'inline-block',
              marginTop: 10,
              padding: '7px 12px',
              border: `1px solid ${t.gold}`,
              background: 'var(--theme-btn-bg)',
              color: 'var(--theme-gold-bright)',
              fontFamily: t.serif,
              fontSize: fz(12),
              letterSpacing: 1,
              textDecoration: 'none',
            }}
          >
            ✨ 改用點亮詩意 Gemini 技能（不受每日 3 首限制）↗
          </a>
        )}
      </div>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="關閉錯誤訊息"
        title="關閉"
        style={{
          background: 'transparent',
          border: 0,
          color: t.inkMute,
          fontSize: fz(14),
          cursor: 'pointer',
          padding: '0 4px',
          lineHeight: 1,
          flexShrink: 0,
        }}
      >
        ✕
      </button>
    </div>
  );
}

function LoginRequiredHint() {
  return (
    <div
      role="note"
      style={{
        marginTop: 10,
        fontSize: fz(12),
        lineHeight: 1.6,
        color: t.inkSoft,
        textAlign: 'center',
      }}
    >
      🔒 {LOGIN_REQUIRED_MSG}，按上方按鈕即可登入。
    </div>
  );
}

function ctaLabel(p: HomeViewProps): string {
  if (p.needsLogin) return '以 Google 登 入';
  if (!p.hasPhoto) return '先 選 一 張 照 片';
  return '提 筆 賦 詩';
}

// ────────────────────────────────────────────────────────────────────
// HomeViewMobile — 原本的單欄 (mobile / tablet) 排版，保留不動
// ────────────────────────────────────────────────────────────────────
function HomeViewMobile(p: HomeViewProps) {
  return (
    <div style={{position: 'relative', zIndex: 1, padding: '0 22px 24px'}}>
      <TopBar
        rightSlot={
          <>
            <Link href="/wall" prefetch={false} style={{color: t.inkSoft, textDecoration: 'none', cursor: 'pointer'}}>
              詩牆
            </Link>
            <ShareLinkButton variant="topbar" />
            <span onClick={p.onShowGuide} style={{cursor: 'pointer'}}>
              說明
            </span>
            <ThemeToggle />
          </>
        }
      />

      {/* Hero */}
      <div style={{marginTop: 36, position: 'relative', zIndex: 2}}>
        <div style={{fontFamily: t.italic, fontStyle: 'italic', fontSize: fz(14), color: t.gold, letterSpacing: 1, marginBottom: 4}}>
          by night, a verse
        </div>
        <h1
          style={{
            fontFamily: t.serif,
            fontSize: fz(46),
            fontWeight: 300,
            lineHeight: 1.05,
            letterSpacing: 6,
            color: 'var(--theme-hero-ink)',
            margin: 0,
            textShadow: '0 0 30px var(--theme-glow)',
          }}
        >
          夜<span style={{color: 'var(--theme-hero-accent)'}}>讀</span>
          <br />
          影<span style={{color: 'var(--theme-hero-accent)'}}>詩</span>
        </h1>
        <div
          style={{
            fontFamily: t.serif,
            fontSize: fz(12.5),
            fontWeight: 300,
            color: t.inkSoft,
            lineHeight: 1.9,
            marginTop: 18,
            maxWidth: '90%',
          }}
        >
          上傳一張照片，月光替你謄寫詩句。
          <br />
          一張影像，一首屬於你的繁體中文詩。
        </div>
      </div>

      <GlowRule style={{margin: '24px 0 18px'}} />

      <NightAuthBar remaining={p.remaining} dailyLimit={p.dailyLimit} />

      <Panel label="i. photograph" style={{marginBottom: 16}}>
        {p.photo ? (
          <PhotoPreview photo={p.photo} onClear={p.onClearPhoto} />
        ) : (
          <UploadEmpty
            onUploadClick={p.onUploadClick}
            onFileChange={p.onFileChange}
            fileInputRef={p.fileInputRef}
            url={p.url}
            setUrl={p.setUrl}
            onUrlSubmit={p.onUrlSubmit}
            isGenerating={p.isGenerating}
          />
        )}
      </Panel>

      <Panel label="ii. form">
        <FormGrid value={p.poemStyle} onChange={p.setPoemStyle} columns={2} />
      </Panel>

      <div style={{marginTop: 18}}>
        <PublishToggle value={p.publishToWall} onChange={p.setPublishToWall} />
      </div>

      <div style={{marginTop: 14}}>
        <TurnstileGate
          onToken={p.setTurnstileToken}
          resetSignal={p.turnstileResetSignal}
          ready={p.viewportReady}
        />
      </div>

      {p.lastError && (
        <div style={{marginTop: 14}}>
          <ErrorBanner message={p.lastError} isQuotaError={p.isQuotaError} onDismiss={p.onDismissError} />
        </div>
      )}

      <GoldButton onClick={p.onCta} disabled={p.ctaDisabled} style={{marginTop: 22}}>
        {ctaLabel(p)}
      </GoldButton>
      {p.needsLogin && <LoginRequiredHint />}

      <NightSiteFooter />
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────
// HomeViewDesktop — >=1024px 編輯雜誌式兩欄排版
// 左欄：Hero（巨型標題）+ 照片面板；右欄：詩體選擇 + 公開 toggle + Turnstile + CTA
// ────────────────────────────────────────────────────────────────────
function HomeViewDesktop(p: HomeViewProps) {
  return (
    <div style={{position: 'relative', zIndex: 1, padding: '0 var(--gut, 56px) 32px'}}>
      <TopBar
        rightSlot={
          <>
            <Link href="/wall" prefetch={false} style={{color: t.inkSoft, textDecoration: 'none', cursor: 'pointer'}}>
              詩牆
            </Link>
            <ShareLinkButton variant="topbar" />
            <span onClick={p.onShowGuide} style={{cursor: 'pointer'}}>
              說明
            </span>
            <ThemeToggle />
          </>
        }
      />

      {/* Hero — 巨型標題 + 描述，水平兩欄 */}
      <div
        style={{
          marginTop: 48,
          position: 'relative',
          zIndex: 2,
          display: 'grid',
          gridTemplateColumns: 'minmax(280px, 0.95fr) 1fr',
          gap: 64,
          alignItems: 'center',
          paddingBottom: 12,
        }}
      >
        <div>
          <div
            style={{
              fontFamily: t.italic,
              fontStyle: 'italic',
              fontSize: fz(18),
              color: t.gold,
              letterSpacing: 5,
              marginBottom: 14,
            }}
          >
            by night, a verse
          </div>
          <h1
            style={{
              fontFamily: t.serif,
              fontSize: fz(116),
              fontWeight: 300,
              lineHeight: 1,
              letterSpacing: 22,
              color: 'var(--theme-hero-ink)',
              margin: 0,
              textShadow: '0 0 60px var(--theme-glow)',
            }}
          >
            夜<span style={{color: 'var(--theme-hero-accent)'}}>讀</span>
            <br />
            影<span style={{color: 'var(--theme-hero-accent)'}}>詩</span>
          </h1>
        </div>
        <div style={{paddingLeft: 8, borderLeft: `1px solid ${t.divider}`, paddingTop: 8, paddingBottom: 8}}>
          <div
            style={{
              fontFamily: t.italic,
              fontStyle: 'italic',
              fontSize: fz(13),
              color: t.gold,
              letterSpacing: 3,
              marginBottom: 16,
              opacity: 0.8,
            }}
          >
            ⸺ prologue
          </div>
          <div
            style={{
              fontFamily: t.serif,
              fontSize: fz(18),
              fontWeight: 300,
              color: t.ink,
              lineHeight: 2.0,
              letterSpacing: 1.5,
              marginBottom: 14,
            }}
          >
            上傳一張照片，
            <br />
            月光替你謄寫詩句。
          </div>
          <div
            style={{
              fontFamily: t.serif,
              fontSize: fz(14),
              fontWeight: 300,
              color: t.inkSoft,
              lineHeight: 2.0,
              letterSpacing: 1.2,
            }}
          >
            一張影像，一首屬於你的繁體中文詩。
            <br />
            六種詩體任選，再寫一首皆不同。
          </div>
        </div>
      </div>

      <GlowRule style={{margin: '36px 0 24px'}} />

      <NightAuthBar remaining={p.remaining} dailyLimit={p.dailyLimit} />

      {/* 兩欄工作區：左 = 照片，右 = 詩體 / 設定 / CTA */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '1.18fr 1fr',
          gap: 44,
          marginTop: 28,
          alignItems: 'start',
        }}
      >
        {/* Left col: photograph */}
        <Panel label="i. photograph" style={{padding: 18}}>
          {p.photo ? (
            <PhotoPreview photo={p.photo} onClear={p.onClearPhoto} />
          ) : (
            <UploadEmpty
              onUploadClick={p.onUploadClick}
              onFileChange={p.onFileChange}
              fileInputRef={p.fileInputRef}
              url={p.url}
              setUrl={p.setUrl}
              onUrlSubmit={p.onUrlSubmit}
              isGenerating={p.isGenerating}
              large
            />
          )}
        </Panel>

        {/* Right col: form + toggle + turnstile + error + CTA */}
        <div style={{display: 'flex', flexDirection: 'column', gap: 18}}>
          <Panel label="ii. form" style={{padding: 18}}>
            <FormGrid value={p.poemStyle} onChange={p.setPoemStyle} columns={3} />
          </Panel>

          <PublishToggle value={p.publishToWall} onChange={p.setPublishToWall} />

          <div>
            <TurnstileGate
              onToken={p.setTurnstileToken}
              resetSignal={p.turnstileResetSignal}
              ready={p.viewportReady}
            />
          </div>

          {p.lastError && (
            <ErrorBanner message={p.lastError} isQuotaError={p.isQuotaError} onDismiss={p.onDismissError} />
          )}

          <GoldButton onClick={p.onCta} disabled={p.ctaDisabled} style={{marginTop: 6}}>
            {ctaLabel(p)}
          </GoldButton>
          {p.needsLogin && <LoginRequiredHint />}
        </div>
      </div>

      <NightSiteFooter />
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────
// UploadEmpty / PhotoPreview — 對應 prototype upload 區塊
// ────────────────────────────────────────────────────────────────────
function UploadEmpty(props: {
  onUploadClick: () => void;
  onFileChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  fileInputRef: React.RefObject<HTMLInputElement>;
  url: string;
  setUrl: (v: string) => void;
  onUrlSubmit: () => void;
  isGenerating: boolean;
  /** 桌機版：改成大型拖放區（可直接把照片拖進來） */
  large?: boolean;
}) {
  const [dragOver, setDragOver] = useState(false);
  const large = !!props.large;
  return (
    <>
      <div
        style={{
          fontSize: fz(10),
          letterSpacing: 5,
          textTransform: 'uppercase',
          color: t.inkMute,
          marginBottom: 10,
          fontWeight: 500,
        }}
      >
        upload
      </div>
      {large ? (
        <button
          type="button"
          onClick={props.onUploadClick}
          onDragOver={e => {
            e.preventDefault();
            if (!dragOver) setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={e => {
            e.preventDefault();
            setDragOver(false);
            const files = e.dataTransfer?.files;
            if (files && files.length) {
              props.onFileChange({target: {files}} as unknown as React.ChangeEvent<HTMLInputElement>);
            }
          }}
          className="photopoet-dropzone"
          data-drag={dragOver ? 'on' : 'off'}
          style={{
            width: '100%',
            minHeight: 'clamp(200px, 22vw, 320px)',
            background: dragOver ? 'rgba(184,154,74,0.10)' : 'transparent',
            border: `1.5px dashed ${dragOver ? t.gold : t.panelBorder}`,
            color: t.ink,
            padding: '28px 20px',
            fontFamily: t.serif,
            cursor: 'pointer',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'center',
            alignItems: 'center',
            gap: 14,
            transition: 'all .2s',
          }}
        >
          <span style={{fontSize: fz(34), color: t.gold, lineHeight: 1}} aria-hidden="true">
            ☾
          </span>
          <span style={{fontSize: fz(17), letterSpacing: 4}}>從相簿選擇照片</span>
          <span style={{fontSize: fz(12), color: t.inkMute, letterSpacing: 1.5}}>
            拖曳照片至此 · 或直接按 Ctrl+V 貼上截圖 · JPG / PNG
          </span>
        </button>
      ) : (
        <button
          type="button"
          onClick={props.onUploadClick}
          style={{
            width: '100%',
            background: 'transparent',
            border: `1px solid ${t.panelBorder}`,
            color: t.ink,
            padding: '14px 16px',
            fontFamily: t.serif,
            fontSize: fz(13),
            letterSpacing: 4,
            cursor: 'pointer',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            transition: 'all .2s',
          }}
          onMouseEnter={e => {
            e.currentTarget.style.borderColor = t.gold;
          }}
          onMouseLeave={e => {
            e.currentTarget.style.borderColor = t.panelBorder;
          }}
        >
          <span>從相簿選擇照片</span>
          <span style={{color: t.gold}}>↗</span>
        </button>
      )}
      <input
        ref={props.fileInputRef}
        type="file"
        accept="image/*"
        onChange={props.onFileChange}
        style={{display: 'none'}}
      />

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          margin: '12px 0',
          fontSize: fz(10),
          color: t.inkFaint,
          letterSpacing: 3,
        }}
      >
        <div style={{flex: 1, height: 1, background: 'rgba(141,138,120,0.25)'}} />
        <span>OR</span>
        <div style={{flex: 1, height: 1, background: 'rgba(141,138,120,0.25)'}} />
      </div>

      <div style={{display: 'flex', borderBottom: `1px solid ${t.panelBorder}`}}>
        <input
          value={props.url}
          onChange={e => props.setUrl(e.target.value)}
          // 瀏覽器擴充（password manager / form-filler）常會偷偷在 input 上加
          // data-* attribute，造成 React hydration mismatch warning。input 本來就
          // 會被外部動，跳過 hydration 比對是業界標準做法。
          suppressHydrationWarning
          style={{
            flex: 1,
            background: 'transparent',
            border: 0,
            padding: '8px 0',
            color: t.ink,
            fontFamily: t.serif,
            fontSize: fz(12),
            outline: 'none',
          }}
          placeholder="貼上圖片網址"
        />
        <button
          type="button"
          onClick={props.onUrlSubmit}
          disabled={props.isGenerating}
          style={{
            background: 'transparent',
            border: 0,
            color: t.gold,
            fontSize: fz(11.5),
            padding: '8px 4px',
            cursor: props.isGenerating ? 'wait' : 'pointer',
            fontFamily: t.italic,
            fontStyle: 'italic',
          }}
        >
          fetch ↗
        </button>
      </div>
    </>
  );
}

function PhotoPreview({photo, onClear}: {photo: string; onClear: () => void}) {
  return (
    <div style={{position: 'relative'}}>
      <div
        style={{
          fontSize: fz(10),
          letterSpacing: 5,
          textTransform: 'uppercase',
          color: t.inkMute,
          marginBottom: 10,
          fontWeight: 500,
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
        }}
      >
        <span>photograph · selected</span>
        <span
          onClick={onClear}
          style={{
            cursor: 'pointer',
            color: t.gold,
            letterSpacing: 1,
            textTransform: 'none',
            fontFamily: t.italic,
            fontStyle: 'italic',
            fontSize: fz(11),
          }}
        >
          再換一張 ↻
        </span>
      </div>
      <div
        style={{
          position: 'relative',
          aspectRatio: '4/3',
          border: `1px solid ${t.panelBorder}`,
          overflow: 'hidden',
          animation: 'scaleFadeIn .4s ease forwards',
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={photo}
          alt="你的照片"
          style={{width: '100%', height: '100%', objectFit: 'cover'}}
        />
        <div
          style={{
            position: 'absolute',
            inset: 0,
            background:
              'linear-gradient(180deg, transparent 60%, rgba(10,12,20,0.55) 100%)',
          }}
        />
      </div>
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────
// ResultView — 照片 + 詩疊在底部 + 行動列（支援事後公開詩牆與同頁換詩體重寫）
// ────────────────────────────────────────────────────────────────────
interface ResultViewProps {
  photo: string;
  poem: string;
  onPoemChange: (v: string) => void;
  originalPoem: string;
  customAuthor: string;
  onCustomAuthorChange: (v: string) => void;
  formatPreviewUrl: string | null;
  canNativeShare: boolean;
  poemId: string | null;
  poemStyle: PoemStyleValue;
  setPoemStyle: (v: PoemStyleValue) => void;
  styleMeta: PoemStyleOption;
  publish: boolean;
  isPublishing: boolean;
  onPublishToWall: () => void;
  onBack: () => void;
  onCopy: () => void;
  isCopied: boolean;
  onRegenerate: (nextStyle?: PoemStyleValue) => void;
  isRegenerating: boolean;
  remaining: number | null;
  dailyLimit: number | null;
  turnstileEnabled: boolean;
  turnstileReady: boolean;
  setTurnstileToken: (v: string) => void;
  turnstileResetSignal: number;
  viewportReady?: boolean;
  lastError: string | null;
  isQuotaError: boolean;
  onDismissError: () => void;
  onPrint: () => void;
  onFormatDownload: () => void;
  isDownloadGenerating: boolean;
  downloadFormat: PoemFormat;
  setDownloadFormat: (v: PoemFormat) => void;
  onShare: () => void;
  isEmbedGenerating: boolean;
  poemTTS: React.ReactNode;
}

function ResultView(p: ResultViewProps) {
  const {isDesktop, ready: viewportReady} = useDesktopLayout();
  return isDesktop ? (
    <ResultViewDesktop {...p} viewportReady={viewportReady} />
  ) : (
    <ResultViewMobile {...p} viewportReady={viewportReady} />
  );
}

/** 結果頁「事後公開到詩牆」按鈕（讓老師看到滿意的詩再分享，暱稱自動去識別化） */
function PublishAfterCard({
  poemId,
  published,
  isPublishing,
  onPublish,
}: {
  poemId: string | null;
  published: boolean;
  isPublishing: boolean;
  onPublish: () => void;
}) {
  if (!poemId && !published) return null;
  if (published) {
    return (
      <div
        style={{
          padding: '10px 14px',
          border: `1px solid ${t.gold}`,
          background: 'var(--theme-badge-bg)',
          fontSize: fz(11.5),
          color: t.goldBright,
          textAlign: 'center',
          letterSpacing: 1.5,
        }}
      >
        ✦ 已公開分享至詩牆（作者姓名已自動去識別化）
      </div>
    );
  }
  return (
    <OutlineButton onClick={onPublish} disabled={isPublishing} style={{width: '100%'}}>
      <Sparkles size={15} strokeWidth={1.8} />
      <span>{isPublishing ? '公開中…' : '喜歡這首？公開分享至詩牆'}</span>
    </OutlineButton>
  );
}

/** 結果頁「換個詩體再寫一首」＋ 內嵌 Turnstile 驗證框（修補結果頁按再寫一首卡死問題） */
function RegenPanel(p: ResultViewProps) {
  const limitNum = p.dailyLimit ?? DAILY_LIMIT_FALLBACK;
  const outOfQuota = p.remaining === 0;
  const regenDisabled = p.isRegenerating || outOfQuota || !p.turnstileReady;

  return (
    <div style={{padding: 12, border: `1px solid ${t.panelBorder}`, background: t.panel}}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'baseline',
          marginBottom: 8,
        }}
      >
        <span
          style={{
            fontFamily: t.italic,
            fontStyle: 'italic',
            fontSize: fz(11),
            color: t.gold,
            letterSpacing: 1.5,
          }}
        >
          rewrite ⸺ 換個詩體再寫一首
        </span>
        {typeof p.remaining === 'number' && (
          <span style={{fontSize: fz(10.5), color: t.inkMute}}>
            今日剩餘 {p.remaining} / {limitNum} 首
          </span>
        )}
      </div>

      {/* 精簡詩體快速切換 */}
      <div style={{display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6, marginBottom: 10}}>
        {POEM_STYLE_OPTIONS.map(s => {
          const active = s.value === p.poemStyle;
          return (
            <button
              key={s.value}
              type="button"
              onClick={() => p.setPoemStyle(s.value)}
              style={{
                padding: '7px 6px',
                border: `1px solid ${active ? t.gold : 'rgba(141,138,120,0.28)'}`,
                background: active ? 'rgba(184,154,74,0.14)' : 'transparent',
                color: active ? t.goldBright : t.inkSoft,
                fontFamily: t.serif,
                fontSize: fz(11.5),
                letterSpacing: 1,
                cursor: 'pointer',
                transition: 'all .15s',
              }}
            >
              {s.zh}
            </button>
          );
        })}
      </div>

      {!outOfQuota && p.turnstileEnabled && (
        <div style={{marginBottom: 8}}>
          <TurnstileGate
            onToken={p.setTurnstileToken}
            resetSignal={p.turnstileResetSignal}
            ready={p.viewportReady}
          />
        </div>
      )}

      {p.lastError && (
        <div style={{marginBottom: 10}}>
          <ErrorBanner message={p.lastError} isQuotaError={p.isQuotaError} onDismiss={p.onDismissError} />
        </div>
      )}

      {outOfQuota ? (
        <a
          href={GEMINI_SKILL_URL}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => trackStat('skillClick')}
          style={{
            display: 'block',
            padding: '11px 14px',
            border: `1px solid ${t.gold}`,
            background: 'rgba(184,154,74,0.12)',
            color: t.goldBright,
            textDecoration: 'none',
            textAlign: 'center',
            fontFamily: t.serif,
            fontSize: fz(12.5),
            letterSpacing: 1.5,
            lineHeight: 1.6,
          }}
        >
          今日 {limitNum} 首已用完 · 改用「點亮詩意 Gemini 技能」繼續寫 ↗
        </a>
      ) : (
        <GoldButton onClick={() => p.onRegenerate(p.poemStyle)} disabled={regenDisabled}>
          {p.isRegenerating
            ? '重 詠 中 …'
            : !p.turnstileReady
            ? '人 機 驗 證 中 …'
            : `以「${findStyle(p.poemStyle).zh}」再 寫 一 首`}
        </GoldButton>
      )}
    </div>
  );
}

/** 結果頁「微調詩句與落款署名」折疊卡片（修改即時反映於預覽、下載、分享與列印） */
function EditPoemCard({
  poem,
  onPoemChange,
  originalPoem,
  customAuthor,
  onCustomAuthorChange,
}: {
  poem: string;
  onPoemChange: (v: string) => void;
  originalPoem: string;
  customAuthor: string;
  onCustomAuthorChange: (v: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const modified = originalPoem && poem !== originalPoem;
  return (
    <div style={{border: `1px solid ${t.panelBorder}`, background: t.panel}}>
      <button
        type="button"
        onClick={() => setOpen(v => !v)}
        style={{
          width: '100%',
          padding: '10px 12px',
          background: 'transparent',
          border: 0,
          color: t.ink,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          cursor: 'pointer',
          fontFamily: t.serif,
          fontSize: fz(12),
          letterSpacing: 1.5,
        }}
      >
        <span style={{display: 'inline-flex', alignItems: 'center', gap: 7, color: t.goldBright}}>
          <Pencil size={14} strokeWidth={1.8} />
          <span>微調詩句與落款署名</span>
        </span>
        <span style={{fontSize: fz(11), color: t.inkMute}}>
          {open ? '收合 ▴' : customAuthor.trim() || modified ? '已調整 ▾' : '展開 ▾'}
        </span>
      </button>

      {open && (
        <div
          style={{
            padding: '0 12px 12px',
            borderTop: `1px solid ${t.divider}`,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            paddingTop: 10,
          }}
        >
          <div>
            <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4}}>
              <label style={{fontSize: fz(11), color: t.inkSoft}}>詩句內容（改完立即同步圖卡）</label>
              {modified && (
                <button
                  type="button"
                  onClick={() => onPoemChange(originalPoem)}
                  style={{
                    background: 'transparent',
                    border: 0,
                    padding: 0,
                    color: t.gold,
                    fontSize: fz(11),
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    cursor: 'pointer',
                  }}
                >
                  <RotateCcw size={12} />
                  <span>還原 AI 原詩</span>
                </button>
              )}
            </div>
            <textarea
              value={poem}
              onChange={e => onPoemChange(e.target.value)}
              rows={4}
              style={{
                width: '100%',
                background: t.bgSoft,
                color: t.ink,
                border: `1px solid ${t.panelBorder}`,
                padding: '8px 10px',
                fontFamily: t.serif,
                fontSize: fz(13),
                lineHeight: 1.7,
                outline: 'none',
                resize: 'vertical',
              }}
            />
          </div>
          <div>
            <label style={{display: 'block', fontSize: fz(11), color: t.inkSoft, marginBottom: 4}}>
              落款署名（選填，例：阿凱老師、五年甲班 敬賀）
            </label>
            <input
              type="text"
              value={customAuthor}
              onChange={e => onCustomAuthorChange(e.target.value.slice(0, 32))}
              placeholder="空白則不加署名"
              style={{
                width: '100%',
                background: t.bgSoft,
                color: t.ink,
                border: `1px solid ${t.panelBorder}`,
                padding: '8px 10px',
                fontFamily: t.serif,
                fontSize: fz(12.5),
                outline: 'none',
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}

// ── 共用子區塊：照片+詩 / 動作群組 / 下載卡 ───────────────────────────
function PoemPhotoFrame({
  photo,
  lines,
  vertical,
  formZh,
  aspectRatio,
  author,
}: {
  photo: string;
  lines: string[];
  vertical: boolean;
  formZh: string;
  aspectRatio: string;
  author?: string;
}) {
  return (
    <div
      style={{
        position: 'relative',
        width: '100%',
        aspectRatio,
        overflow: 'hidden',
        border: `1px solid ${t.panelBorder}`,
        animation: 'scaleFadeIn .5s ease forwards',
        boxShadow: '0 30px 60px -20px rgba(0,0,0,0.6)',
      }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={photo}
        alt=""
        style={{width: '100%', height: '100%', objectFit: 'cover', filter: 'brightness(0.85) contrast(1.05)'}}
      />
      <div
        style={{
          position: 'absolute',
          inset: 0,
          background: 'linear-gradient(180deg, transparent 30%, rgba(10,12,20,0.95) 100%)',
        }}
      />
      <div
        style={{
          position: 'absolute',
          top: 14,
          right: 14,
          padding: '6px 14px',
          background: 'rgba(92, 59, 29, 0.92)',
          border: '1px solid rgba(255, 248, 220, 0.42)',
          boxShadow: '0 8px 22px rgba(0,0,0,0.28)',
          fontFamily: t.italic,
          fontStyle: 'italic',
          fontSize: fz(12),
          color: '#fff8dc',
          letterSpacing: 1.5,
          minWidth: 68,
          textAlign: 'center',
        }}
      >
        {formZh}
      </div>
      <PoemReveal lines={lines} vertical={vertical} author={author} />
    </div>
  );
}

function DownloadCard({
  format,
  setFormat,
  previewUrl,
  onDownload,
  isGenerating,
}: {
  format: PoemFormat;
  setFormat: (v: PoemFormat) => void;
  previewUrl: string | null;
  onDownload: () => void;
  isGenerating: boolean;
}) {
  return (
    <div style={{padding: 12, border: `1px solid ${t.panelBorder}`, background: t.panel}}>
      <div
        style={{
          fontFamily: t.italic,
          fontStyle: 'italic',
          fontSize: fz(11),
          color: t.gold,
          letterSpacing: 1.5,
          marginBottom: 8,
        }}
      >
        download as ⸺ 選擇版型與即時預覽
      </div>
      <select
        value={format}
        onChange={e => setFormat(e.target.value as PoemFormat)}
        style={{
          width: '100%',
          background: t.bgSoft,
          color: t.ink,
          border: `1px solid ${t.panelBorder}`,
          padding: '10px 12px',
          fontFamily: t.serif,
          fontSize: fz(13),
          letterSpacing: 1,
          cursor: 'pointer',
          outline: 'none',
        }}
      >
        {(Object.keys(FORMAT_LABELS) as PoemFormat[]).map(k => (
          <option key={k} value={k}>
            {FORMAT_LABELS[k]}
          </option>
        ))}
      </select>
      {previewUrl && (
        <div
          style={{
            marginTop: 10,
            padding: 8,
            border: `1px solid ${t.divider}`,
            background: 'rgba(0,0,0,0.22)',
            display: 'flex',
            justifyContent: 'center',
            alignItems: 'center',
          }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={previewUrl}
            alt="所選版型即時預覽"
            style={{
              maxWidth: '100%',
              maxHeight: 220,
              width: 'auto',
              height: 'auto',
              objectFit: 'contain',
              display: 'block',
            }}
          />
        </div>
      )}
      <OutlineButton onClick={onDownload} disabled={isGenerating} style={{width: '100%', marginTop: 10}}>
        {isGenerating ? '產出中…' : '下載這個版型 ↓'}
      </OutlineButton>
    </div>
  );
}

function TipBox() {
  return (
    <div
      style={{
        padding: '12px 14px',
        border: `1px dashed ${t.panelBorder}`,
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        fontSize: fz(11),
        color: t.inkSoft,
      }}
    >
      <span style={{fontSize: fz(18), fontFamily: t.serif}}>✦</span>
      <div style={{flex: 1, lineHeight: 1.6}}>
        <div style={{color: t.ink, marginBottom: 2}}>喜歡這首詩？</div>
        <div style={{fontSize: fz(10), color: t.inkMute}}>更換詩體、再寫一首，會有不同感覺的版本。</div>
      </div>
    </div>
  );
}

function ResultMetaRow({dateStr, publish}: {dateStr: string; publish: boolean}) {
  return (
    <div
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        fontSize: fz(10),
        color: t.inkMute,
        letterSpacing: 2,
        paddingBottom: 10,
        borderBottom: `1px solid ${t.divider}`,
      }}
    >
      <span>{dateStr}</span>
      <span>{publish ? '已分享至詩牆 ✦' : '私人收藏'}</span>
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────
// ResultViewMobile — 單欄垂直流（原本的設計，保留）
// ────────────────────────────────────────────────────────────────────
function ResultViewMobile(p: ResultViewProps) {
  const lines = poemLinesForDisplay(p.poem, p.styleMeta.vertical);
  const dt = new Date();
  const dateStr = `${dt.getFullYear()}.${String(dt.getMonth() + 1).padStart(2, '0')}.${String(
    dt.getDate(),
  ).padStart(2, '0')} · ${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;

  return (
    <div style={{position: 'relative', zIndex: 1, padding: '0 22px 24px'}}>
      <TopBar onBack={p.onBack} backLabel="另作" rightSlot={<ThemeToggle />} />

      <div style={{padding: '8px 0 24px'}}>
        <div style={{marginTop: 14}}>
          <PoemPhotoFrame
            photo={p.photo}
            lines={lines}
            vertical={p.styleMeta.vertical}
            formZh={p.styleMeta.zh}
            aspectRatio="4/5"
            author={p.customAuthor}
          />
        </div>

        <div style={{marginTop: 14}}>
          <ResultMetaRow dateStr={dateStr} publish={p.publish} />
        </div>

        <div style={{marginTop: 12}}>
          <EditPoemCard
            poem={p.poem}
            onPoemChange={p.onPoemChange}
            originalPoem={p.originalPoem}
            customAuthor={p.customAuthor}
            onCustomAuthorChange={p.onCustomAuthorChange}
          />
        </div>

        <div style={{display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 12}}>
          <OutlineButton onClick={p.onCopy}>
            <Copy size={16} strokeWidth={1.8} />
            <span>{p.isCopied ? '已複製' : '複製詩句'}</span>
          </OutlineButton>
          <OutlineButton onClick={p.onPrint}>
            <Printer size={16} strokeWidth={1.8} />
            <span>列印 A4</span>
          </OutlineButton>
        </div>

        <div style={{marginTop: 8}}>{p.poemTTS}</div>

        <div style={{marginTop: 14}}>
          <DownloadCard
            format={p.downloadFormat}
            setFormat={p.setDownloadFormat}
            previewUrl={p.formatPreviewUrl}
            onDownload={p.onFormatDownload}
            isGenerating={p.isDownloadGenerating}
          />
        </div>

        <OutlineButton onClick={p.onShare} disabled={p.isEmbedGenerating} style={{width: '100%', marginTop: 10}}>
          <Share2 size={16} strokeWidth={1.8} />
          <span>
            {p.isEmbedGenerating
              ? '產出中…'
              : p.canNativeShare
              ? '分享這個版型圖卡'
              : '複製圖卡貼進 LINE'}
          </span>
        </OutlineButton>

        <div style={{marginTop: 10}}>
          <PublishAfterCard
            poemId={p.poemId}
            published={p.publish}
            isPublishing={p.isPublishing}
            onPublish={p.onPublishToWall}
          />
        </div>

        <div style={{marginTop: 16}}>
          <RegenPanel {...p} />
        </div>

        <div style={{marginTop: 14}}>
          <ResultBobaCard />
        </div>

        <NightSiteFooter hideBoba />
      </div>
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────
// ResultViewDesktop — 兩欄式：左側大照片+詩，右側動作面板
// ────────────────────────────────────────────────────────────────────
function ResultViewDesktop(p: ResultViewProps) {
  const lines = poemLinesForDisplay(p.poem, p.styleMeta.vertical);
  const dt = new Date();
  const dateStr = `${dt.getFullYear()}.${String(dt.getMonth() + 1).padStart(2, '0')}.${String(
    dt.getDate(),
  ).padStart(2, '0')} · ${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;

  return (
    <div style={{position: 'relative', zIndex: 1, padding: '0 var(--gut, 56px) 32px'}}>
      <TopBar onBack={p.onBack} backLabel="另作" rightSlot={<ThemeToggle />} />

      {/* Editorial header — 詩體標 + 詩牆狀態 */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-end',
          marginTop: 36,
          paddingBottom: 16,
          borderBottom: `1px solid ${t.divider}`,
        }}
      >
        <div>
          <div
            style={{
              fontFamily: t.italic,
              fontStyle: 'italic',
              fontSize: fz(14),
              color: t.gold,
              letterSpacing: 4,
              marginBottom: 6,
            }}
          >
            tonight&apos;s verse ⸺ {p.styleMeta.en}
          </div>
          <h2
            style={{
              fontFamily: t.serif,
              fontSize: fz(38),
              fontWeight: 300,
              letterSpacing: 8,
              color: 'var(--theme-hero-ink)',
              margin: 0,
              lineHeight: 1.1,
            }}
          >
            {p.styleMeta.zh} ·{' '}
            <span style={{fontFamily: t.italic, fontStyle: 'italic', fontSize: fz(26), color: t.gold, letterSpacing: 2}}>
              一帖月光
            </span>
          </h2>
        </div>
        <div style={{textAlign: 'right', fontSize: fz(11), color: t.inkMute, letterSpacing: 2, lineHeight: 1.8}}>
          <div>{dateStr}</div>
          <div style={{marginTop: 2, color: p.publish ? t.gold : t.inkMute}}>
            {p.publish ? '已分享至詩牆 ✦' : '私人收藏'}
          </div>
        </div>
      </div>

      {/* 兩欄主區：左 = 大照片+詩；右 = 動作面板 */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(0, 1.35fr) minmax(280px, 1fr)',
          gap: 48,
          marginTop: 32,
          alignItems: 'start',
        }}
      >
        {/* 左欄：照片 + 詩（aspect 4/5，大尺寸） */}
        <div style={{maxWidth: 'calc(620px * var(--ui, 1))'}}>
          <PoemPhotoFrame
            photo={p.photo}
            lines={lines}
            vertical={p.styleMeta.vertical}
            formZh={p.styleMeta.zh}
            aspectRatio="4/5"
            author={p.customAuthor}
          />
        </div>

        {/* 右欄：動作群組 */}
        <div style={{display: 'flex', flexDirection: 'column', gap: 16, position: 'sticky', top: 24}}>
          <div
            style={{
              fontFamily: t.italic,
              fontStyle: 'italic',
              fontSize: fz(12),
              color: t.gold,
              letterSpacing: 3,
            }}
          >
            ⸺ actions
          </div>

          {/* 微調詩句與署名 */}
          <EditPoemCard
            poem={p.poem}
            onPoemChange={p.onPoemChange}
            originalPoem={p.originalPoem}
            customAuthor={p.customAuthor}
            onCustomAuthorChange={p.onCustomAuthorChange}
          />

          {/* 複製 / 列印 */}
          <div style={{display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8}}>
            <OutlineButton onClick={p.onCopy}>
              <Copy size={16} strokeWidth={1.8} />
              <span>{p.isCopied ? '已複製' : '複製詩句'}</span>
            </OutlineButton>
            <OutlineButton onClick={p.onPrint}>
              <Printer size={16} strokeWidth={1.8} />
              <span>列印 A4</span>
            </OutlineButton>
          </div>

          {/* TTS */}
          <div>{p.poemTTS}</div>

          {/* 下載卡（含即時版型縮圖預覽） */}
          <DownloadCard
            format={p.downloadFormat}
            setFormat={p.setDownloadFormat}
            previewUrl={p.formatPreviewUrl}
            onDownload={p.onFormatDownload}
            isGenerating={p.isDownloadGenerating}
          />

          {/* 同步目前版型：手機原生分享／桌機一鍵複製圖卡貼進 LINE */}
          <OutlineButton onClick={p.onShare} disabled={p.isEmbedGenerating} style={{width: '100%'}}>
            <Share2 size={16} strokeWidth={1.8} />
            <span>
              {p.isEmbedGenerating
                ? '產出中…'
                : p.canNativeShare
                ? '分享這個版型圖卡'
                : '複製圖卡貼進 LINE'}
            </span>
          </OutlineButton>

          {/* 事後公開至詩牆 */}
          <PublishAfterCard
            poemId={p.poemId}
            published={p.publish}
            isPublishing={p.isPublishing}
            onPublish={p.onPublishToWall}
          />

          {/* 換個詩體再寫一首（內含 Turnstile 驗證框） */}
          <RegenPanel {...p} />

          {/* 結果頁專屬星夜珍奶心意卡（頁尾同步隱藏重複鈕，嚴守同屏唯一） */}
          <ResultBobaCard />
        </div>
      </div>

      <NightSiteFooter hideBoba />
    </div>
  );
}

/** 詩句逐字 inkRise reveal；vertical=true 用直書（從右到左） */
function PoemReveal({lines, vertical, author}: {lines: string[]; vertical: boolean; author?: string}) {
  let totalDelay = 0;
  const trimmedAuthor = (author || '').trim();
  return (
    <div
      style={{
        position: 'absolute',
        bottom: 0,
        left: 0,
        right: 0,
        padding: '18px 24px 24px',
        display: 'flex',
        flexDirection: vertical ? 'row-reverse' : 'column',
        gap: vertical ? 14 : 6,
        alignItems: vertical ? 'flex-start' : 'flex-start',
        justifyContent: vertical ? 'center' : 'flex-end',
        minHeight: '55%',
      }}
    >
      {lines.map((line, li) => {
        const chars = Array.from(line);
        const lineDelay = totalDelay;
        totalDelay += chars.length * 0.08 + 0.25;
        const lineStyle: CSSProperties = {
          writingMode: vertical ? 'vertical-rl' : 'horizontal-tb',
          fontFamily: t.serif,
          fontSize: fz(vertical ? 21 : 17),
          fontWeight: 400,
          color: '#f0e8c8',
          letterSpacing: vertical ? 8 : 3,
          lineHeight: vertical ? 1.4 : 1.7,
          textShadow: '0 1px 6px rgba(0,0,0,0.7), 0 0 24px rgba(232,210,140,0.2)',
        };
        return (
          <div key={li} style={lineStyle}>
            {chars.map((c, ci) => (
              <span
                key={ci}
                style={{
                  display: 'inline-block',
                  opacity: 0,
                  animation: 'inkRise 0.7s ease both',
                  animationDelay: `${lineDelay + ci * 0.08}s`,
                }}
              >
                {c === ' ' ? ' ' : c}
              </span>
            ))}
          </div>
        );
      })}
      {trimmedAuthor && (
        <div
          style={{
            writingMode: vertical ? 'vertical-rl' : 'horizontal-tb',
            fontFamily: t.serif,
            fontSize: fz(13),
            color: '#f0e4b8',
            letterSpacing: vertical ? 4 : 2,
            marginTop: vertical ? 0 : 6,
            opacity: 0.9,
            textShadow: '0 1px 6px rgba(0,0,0,0.7)',
          }}
        >
          — {trimmedAuthor}
        </div>
      )}
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────
// GeneratingOverlay — 全屏覆蓋，月亮 + shimmer 文字
// ────────────────────────────────────────────────────────────────────
function GeneratingOverlay({
  photo,
  formZh,
  onCancel,
}: {
  photo: string | null;
  formZh: string;
  onCancel: () => void;
}) {
  const messages = ['凝視這張照片 ⸺', '收集光與影 ⸺', '為你譜下詩句 ⸺'];
  const [phase, setPhase] = useState(0);
  const [slowWait, setSlowWait] = useState(false);
  const {theme} = useTheme();
  const isLight = theme === 'light';
  useEffect(() => {
    const id = setInterval(() => setPhase(p => (p + 1) % messages.length), 1200);
    const slowId = setTimeout(() => setSlowWait(true), 10000);
    return () => {
      clearInterval(id);
      clearTimeout(slowId);
    };
  }, [messages.length]);

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 60,
        display: 'flex',
        flexDirection: 'column',
        background: isLight ? '#efe6d2' : t.bg,
      }}
    >
      {photo && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            backgroundImage: `url(${photo})`,
            backgroundSize: 'cover',
            backgroundPosition: 'center',
            filter: isLight ? 'blur(22px) brightness(1.08) saturate(0.85)' : 'blur(20px) brightness(0.35)',
            opacity: isLight ? 0.34 : 0.6,
          }}
        />
      )}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          background: isLight
            ? 'radial-gradient(ellipse at 50% 38%, rgba(255,248,220,0.92) 0%, rgba(239,230,210,0.88) 46%, rgba(198,174,142,0.62) 100%)'
            : 'radial-gradient(ellipse at 50% 40%, rgba(10,12,20,0.4) 0%, rgba(10,12,20,0.95) 100%)',
        }}
      />

      <TopBar onBack={onCancel} backLabel="取消" rightSlot={<ThemeToggle />} />

      <div
        style={{
          position: 'relative',
          zIndex: 3,
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '0 32px',
        }}
      >
        {/* Big moon */}
        <div
          style={{
            width: 120,
            height: 120,
            borderRadius: '50%',
            background:
              isLight
                ? 'radial-gradient(circle at 35% 30%, #fff8dc 0%, #efd680 48%, #9b6a36 100%)'
                : 'radial-gradient(circle at 35% 30%, #fff5d8 0%, #f0e4b8 40%, #b89a4a 100%)',
            boxShadow: isLight
              ? '0 0 44px rgba(155,106,54,0.28), 0 18px 50px rgba(62,43,24,0.18)'
              : '0 0 80px rgba(232,210,140,0.5), 0 0 140px rgba(232,210,140,0.3)',
            marginBottom: 36,
            position: 'relative',
          }}
        >
          <div
            style={{
              position: 'absolute',
              top: '24%',
              left: '30%',
              width: 14,
              height: 14,
              borderRadius: '50%',
              background: 'rgba(120,90,40,0.25)',
            }}
          />
          <div
            style={{
              position: 'absolute',
              top: '55%',
              left: '58%',
              width: 8,
              height: 8,
              borderRadius: '50%',
              background: 'rgba(120,90,40,0.2)',
            }}
          />
          <div
            style={{
              position: 'absolute',
              top: '40%',
              left: '18%',
              width: 6,
              height: 6,
              borderRadius: '50%',
              background: 'rgba(120,90,40,0.18)',
            }}
          />
          <div
            style={{
              position: 'absolute',
              inset: -20,
              borderRadius: '50%',
              border: isLight ? '1px solid rgba(111,74,38,0.34)' : '1px solid rgba(232,210,140,0.3)',
              animation: 'moonPulse 3s ease-in-out infinite',
            }}
          />
        </div>

        <div
          style={{
            fontFamily: t.italic,
            fontStyle: 'italic',
            fontSize: fz(14),
            color: isLight ? '#7a4c24' : t.gold,
            letterSpacing: 2,
            marginBottom: 14,
            textShadow: isLight ? '0 1px 0 rgba(255,248,220,0.82)' : 'none',
          }}
        >
          composing ⸺ {formZh}
        </div>

        <div
          className="shimmer-text"
          style={{
            fontFamily: t.serif,
            fontSize: fz(24),
            letterSpacing: 4,
            fontWeight: 500,
            textAlign: 'center',
            minHeight: 32,
            background: isLight
              ? 'linear-gradient(90deg, #4a2d18 0%, #b8362c 48%, #4a2d18 100%)'
              : undefined,
            textShadow: isLight
              ? '0 1px 0 rgba(255,248,220,0.9), 0 10px 26px rgba(92,59,29,0.18)'
              : '0 0 20px rgba(232,210,140,0.18)',
          }}
        >
          {messages[phase]}
        </div>

        <div
          style={{
            fontFamily: t.serif,
            fontSize: fz(13),
            color: isLight ? '#5a3a20' : t.inkMute,
            letterSpacing: 1.2,
            marginTop: 34,
            lineHeight: 1.9,
            textAlign: 'center',
            fontWeight: 500,
            textShadow: isLight ? '0 1px 0 rgba(255,248,220,0.8)' : 'none',
          }}
        >
          {slowWait ? (
            <>
              AI 正在細細斟酌字句，
              <br />
              請再稍候片刻（點左上角可隨時取消）。
            </>
          ) : (
            <>
              月光緩緩落入字裡行間，
              <br />
              請稍候片刻。
            </>
          )}
        </div>

        <div style={{display: 'flex', gap: 8, marginTop: 32}}>
          {[0, 1, 2].map(i => (
            <span
              key={i}
              style={{
                width: 6,
                height: 6,
                borderRadius: '50%',
                background: t.gold,
                opacity: phase === i ? 1 : 0.3,
                transition: 'opacity .4s',
                boxShadow: phase === i ? '0 0 10px rgba(184,154,74,0.8)' : 'none',
              }}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
