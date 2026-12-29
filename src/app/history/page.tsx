"use client";

/**
 * 我的詩 — 夜空／月白雙主題
 * 支援完整檢視（長詩一鍵展開全文）、補公開至詩牆（自動去識別化）、刪除自己的詩作
 */
import {useEffect, useState} from 'react';
import Link from 'next/link';
import {useRouter} from 'next/navigation';
import {
  collection,
  query,
  where,
  orderBy,
  limit,
  startAfter,
  getDocs,
  type DocumentData,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';

import {firebaseDb, isFirebaseConfigured} from '@/lib/firebase';
import {reportClientErrorToBackend, trackStat} from '@/lib/usage-stats';
import {useAuth} from '@/hooks/useAuth';
import {toast} from '@/hooks/use-toast';
import {PoemTTSButton} from '@/components/PoemTTSButton';

import {
  nightTokens as t,
  fz,
  NightShell,
  TopBar,
  OutlineButton,
} from '@/components/night/atoms';
import {NightSiteFooter} from '@/components/night/NightSiteFooter';
import {ThemeToggle} from '@/components/night/ThemeToggle';

const PAGE_SIZE = 20;
const STYLE_LABEL: Record<string, string> = {
  modern: '現代詩',
  'seven-jueju': '七言絕句',
  'five-jueju': '五言絕句',
  haiku: '俳句',
  taigi: '台語白話',
  elder: '早安語',
};

interface Poem {
  id: string;
  poem: string;
  style: string | null;
  isPublic: boolean;
  createdAt: Date | null;
}

function formatDate(d: Date | null) {
  if (!d) return '';
  return d.toLocaleString('zh-TW', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function HistoryPage() {
  const {user, loading: authLoading, configured, getIdToken} = useAuth();
  const router = useRouter();
  const API_BASE = process.env.NEXT_PUBLIC_API_BASE || '';
  const [poems, setPoems] = useState<Poem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cursor, setCursor] = useState<QueryDocumentSnapshot<DocumentData> | null>(null);
  const [hasMore, setHasMore] = useState(true);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  async function handleCopy(id: string, poem: string) {
    try {
      await navigator.clipboard.writeText(poem);
      setCopiedId(id);
      trackStat('copyPoem');
      toast({title: '已複製', description: '完整詩文已複製到剪貼簿'});
      setTimeout(() => setCopiedId(prev => (prev === id ? null : prev)), 2000);
    } catch (err) {
      console.error('clipboard write failed', err);
      toast({title: '複製失敗', description: '請手動選取複製'});
    }
  }

  async function handlePublish(id: string) {
    if (busyId) return;
    setBusyId(id);
    try {
      const idToken = await getIdToken();
      if (!idToken) throw new Error('請先重新登入後再試');
      const res = await fetch(`${API_BASE}/api/publish`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json', Authorization: `Bearer ${idToken}`},
        body: JSON.stringify({poemId: id}),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || `公開失敗（HTTP ${res.status}）`);
      setPoems(prev => prev.map(p => (p.id === id ? {...p, isPublic: true} : p)));
      trackStat('publishWall');
      toast({
        title: '已分享至詩牆 ✦',
        description: `作者名稱已去識別化為「${data?.displayName || '匿名詩人'}」`,
      });
    } catch (err: any) {
      const msg = err?.message || '公開詩作失敗，請稍後再試';
      reportClientErrorToBackend({stage: 'publish-poem', code: 'save-fail', message: msg});
      toast({title: '公開失敗', description: msg});
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(id: string) {
    if (busyId) return;
    setBusyId(id);
    try {
      const idToken = await getIdToken();
      if (!idToken) throw new Error('請先重新登入後再試');
      const res = await fetch(`${API_BASE}/api/delete-poem`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json', Authorization: `Bearer ${idToken}`},
        body: JSON.stringify({poemId: id}),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || `刪除失敗（HTTP ${res.status}）`);
      setPoems(prev => prev.filter(p => p.id !== id));
      toast({title: '已刪除詩作', description: '已從你的雲端紀錄中移除'});
    } catch (err: any) {
      const msg = err?.message || '刪除失敗，請稍後再試';
      reportClientErrorToBackend({stage: 'delete-poem', code: 'save-fail', message: msg});
      toast({title: '刪除失敗', description: msg});
    } finally {
      setBusyId(null);
    }
  }

  async function loadPage(startCursor?: QueryDocumentSnapshot<DocumentData> | null) {
    if (!configured || !user) return;
    setLoading(true);
    setError(null);
    try {
      const baseQuery = [
        where('uid', '==', user.uid),
        orderBy('createdAt', 'desc'),
        limit(PAGE_SIZE),
      ];
      const q = startCursor
        ? query(collection(firebaseDb(), 'poems'), ...baseQuery, startAfter(startCursor))
        : query(collection(firebaseDb(), 'poems'), ...baseQuery);
      const snap = await getDocs(q);
      const next: Poem[] = snap.docs.map(d => {
        const data = d.data();
        const ts = data.createdAt;
        return {
          id: d.id,
          poem: data.poem || '',
          style: data.style ?? null,
          isPublic: data.isPublic === true,
          createdAt: ts?.toDate ? ts.toDate() : null,
        };
      });
      setPoems(prev => (startCursor ? [...prev, ...next] : next));
      setCursor(snap.docs[snap.docs.length - 1] ?? null);
      setHasMore(snap.docs.length === PAGE_SIZE);
    } catch (e: any) {
      console.error('[history] load error', e);
      const msg = e?.message || '無法載入歷史紀錄';
      setError(msg);
      reportClientErrorToBackend({stage: 'history-load', code: e?.code || 'firestore', message: msg});
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!authLoading && configured && user) {
      loadPage(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, configured, user?.uid]);

  useEffect(() => {
    if (!authLoading && configured && !user) {
      router.replace('/');
    }
  }, [authLoading, configured, user, router]);

  return (
    <div className="photopoet-page-wrap" style={{minHeight: '100vh'}}>
      <NightShell wide>
        <div style={{position: 'relative', zIndex: 1, padding: '0 var(--gut, 22px) 24px'}}>
          <TopBar
            onBack={() => router.push('/')}
            backLabel="回首頁"
            rightSlot={<ThemeToggle />}
          />

          {/* Header */}
          <div style={{marginTop: 32, marginBottom: 6}}>
            <div
              style={{
                fontFamily: t.italic,
                fontStyle: 'italic',
                fontSize: fz(13),
                color: t.gold,
                letterSpacing: 1,
              }}
            >
              my poems
            </div>
            <h1
              style={{
                fontFamily: t.serif,
                fontWeight: 300,
                fontSize: fz(38),
                letterSpacing: 8,
                margin: '4px 0 0',
                color: 'var(--theme-hero-ink)',
              }}
            >
              我的詩
            </h1>
          </div>

          <div
            style={{
              fontSize: fz(11),
              color: t.inkMute,
              letterSpacing: 1,
              marginBottom: 18,
            }}
          >
            {configured && user ? (
              <>
                共 <span style={{color: t.gold}}>{poems.length}</span> 首詩，依時間排序
              </>
            ) : (
              <>登入後可在此查看你的歷史詩篇</>
            )}
          </div>

          {!configured && <EmptyState>Firebase 尚未設定</EmptyState>}
          {configured && authLoading && <EmptyState>登入狀態檢查中…</EmptyState>}
          {configured && !authLoading && !user && <EmptyState>未登入，即將返回主頁…</EmptyState>}

          {configured && user && error && (
            <div
              style={{
                textAlign: 'center',
                color: '#ef9b8a',
                fontSize: fz(12),
                padding: '24px 0',
              }}
            >
              {error}
            </div>
          )}

          {configured && user && !error && poems.length === 0 && !loading && (
            <EmptyState>
              還沒有任何詩
              <br />
              <Link
                href="/"
                prefetch={false}
                style={{
                  color: t.gold,
                  textDecoration: 'none',
                  fontFamily: t.italic,
                  fontStyle: 'italic',
                }}
              >
                回主頁上傳第一張照片 ↗
              </Link>
            </EmptyState>
          )}

          {configured && user && poems.length > 0 && (
            <div className="photopoet-card-grid photopoet-card-grid--list">
              {poems.map(p => (
                <PoemRow
                  key={p.id}
                  poem={p}
                  copied={copiedId === p.id}
                  busy={busyId === p.id}
                  onCopy={() => handleCopy(p.id, p.poem)}
                  onPublish={() => handlePublish(p.id)}
                  onDelete={() => handleDelete(p.id)}
                />
              ))}
            </div>
          )}

          {configured && user && hasMore && poems.length > 0 && (
            <div style={{display: 'flex', justifyContent: 'center', marginTop: 18}}>
              <OutlineButton onClick={() => loadPage(cursor)} disabled={loading}>
                {loading ? '載入中…' : '載入更多 ↓'}
              </OutlineButton>
            </div>
          )}

          {configured && user && !hasMore && poems.length > 0 && (
            <div
              style={{
                textAlign: 'center',
                marginTop: 18,
                padding: 12,
                color: t.inkMute,
                fontSize: fz(10),
                letterSpacing: 2,
              }}
            >
              ⸺ 已是最早的一首 ⸺
            </div>
          )}

          <NightSiteFooter />
        </div>
      </NightShell>
    </div>
  );
}

function EmptyState({children}: {children: React.ReactNode}) {
  return (
    <div
      style={{
        textAlign: 'center',
        color: t.inkMute,
        fontSize: fz(12),
        padding: '40px 0',
        lineHeight: 1.9,
      }}
    >
      <div style={{fontSize: fz(32), color: t.gold, marginBottom: 10}}>✦</div>
      {children}
    </div>
  );
}

function PoemRow({
  poem,
  copied,
  busy,
  onCopy,
  onPublish,
  onDelete,
}: {
  poem: Poem;
  copied: boolean;
  busy: boolean;
  onCopy: () => void;
  onPublish: () => void;
  onDelete: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const styleLabel = poem.style ? STYLE_LABEL[poem.style] || poem.style : '詩';
  const allLines = poem.poem
    .replace(/\\r\\n|\\n|\\r/g, '\n')
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean);
  const isLong = allLines.length > 4;
  const visibleLines = isLong && !expanded ? allLines.slice(0, 4) : allLines;

  return (
    <div
      style={{
        background: t.panel,
        border: `1px solid ${t.panelBorder}`,
        padding: '14px 16px',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        transition: 'border-color .2s',
      }}
      onMouseEnter={e => {
        e.currentTarget.style.borderColor = t.gold;
      }}
      onMouseLeave={e => {
        e.currentTarget.style.borderColor = t.panelBorder;
      }}
    >
      <div>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 8,
            marginBottom: 8,
          }}
        >
          <div style={{display: 'flex', alignItems: 'center', gap: 8}}>
            <span
              style={{
                fontFamily: t.serif,
                fontSize: fz(11.5),
                color: t.gold,
                letterSpacing: 1.5,
              }}
            >
              {styleLabel}
            </span>
            <span
              style={{
                fontSize: fz(9.5),
                color: poem.isPublic ? t.goldBright : t.inkMute,
                border: `1px solid ${poem.isPublic ? t.gold : t.divider}`,
                padding: '1px 6px',
                letterSpacing: 1,
              }}
            >
              {poem.isPublic ? '✦ 詩牆公開' : '私人收藏'}
            </span>
          </div>
          <span style={{fontSize: fz(10), color: t.inkMute, letterSpacing: 1}}>
            {formatDate(poem.createdAt)}
          </span>
        </div>
        <div
          style={{
            fontFamily: t.serif,
            fontSize: fz(13.5),
            color: t.ink,
            lineHeight: 1.85,
            letterSpacing: 1.5,
            whiteSpace: 'pre-wrap',
          }}
        >
          {visibleLines.join('\n')}
        </div>
        {isLong && (
          <button
            type="button"
            onClick={() => setExpanded(v => !v)}
            style={{
              marginTop: 6,
              background: 'transparent',
              border: 0,
              padding: 0,
              color: t.gold,
              fontFamily: t.serif,
              fontSize: fz(11),
              letterSpacing: 1,
              cursor: 'pointer',
            }}
          >
            {expanded ? '收合 ▴' : `展開全文（共 ${allLines.length} 行）▾`}
          </button>
        )}
      </div>

      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          marginTop: 12,
          paddingTop: 10,
          borderTop: `1px solid ${t.divider}`,
        }}
      >
        <div style={{display: 'flex', gap: 8}}>
          <button
            type="button"
            onClick={onCopy}
            style={{
              flex: 1,
              background: 'var(--theme-btn-bg)',
              border: `1px solid ${t.panelBorder}`,
              color: copied ? t.goldBright : t.ink,
              padding: '7px 10px',
              fontFamily: t.serif,
              fontSize: fz(11.5),
              letterSpacing: 1.5,
              cursor: 'pointer',
              transition: 'all .2s',
            }}
          >
            {copied ? '已複製 ✓' : '複製全文'}
          </button>
          <div style={{flex: 1}}>
            <PoemTTSButton poem={poem.poem} className="!h-9 !text-xs !w-full" />
          </div>
        </div>

        <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8}}>
          {!poem.isPublic ? (
            <button
              type="button"
              disabled={busy}
              onClick={onPublish}
              style={{
                background: 'transparent',
                border: 0,
                padding: '2px 0',
                color: t.gold,
                fontFamily: t.serif,
                fontSize: fz(11),
                letterSpacing: 1,
                cursor: busy ? 'wait' : 'pointer',
              }}
            >
              {busy ? '處理中…' : '✦ 公開分享至詩牆'}
            </button>
          ) : (
            <span style={{fontSize: fz(10.5), color: t.inkMute}}>已於公開詩牆展示</span>
          )}

          {confirmDelete ? (
            <div style={{display: 'flex', alignItems: 'center', gap: 8}}>
              <button
                type="button"
                disabled={busy}
                onClick={onDelete}
                style={{
                  background: 'transparent',
                  border: '1px solid #dc2626',
                  color: '#f87171',
                  padding: '2px 8px',
                  fontSize: fz(10.5),
                  cursor: busy ? 'wait' : 'pointer',
                }}
              >
                {busy ? '刪除中…' : '確定刪除'}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmDelete(false)}
                style={{
                  background: 'transparent',
                  border: 0,
                  color: t.inkMute,
                  fontSize: fz(10.5),
                  cursor: 'pointer',
                }}
              >
                取消
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirmDelete(true)}
              style={{
                background: 'transparent',
                border: 0,
                padding: '2px 0',
                color: t.inkMute,
                fontSize: fz(10.5),
                letterSpacing: 1,
                cursor: 'pointer',
              }}
            >
              刪除
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
