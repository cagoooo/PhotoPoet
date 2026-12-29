"use client";

/**
 * 夜空風 site footer — 取代 SiteFooter 在三個夜空風頁面的視覺
 * Made with ❤️ by 阿凱老師（觸發 skill: akai-author-footer）
 */
import {useEffect, useState} from 'react';
import Link from 'next/link';
import {nightTokens as t, fz} from './atoms';
import {FooterBobaNote} from './NightBobaSupport';
import {ShareLinkButton} from '@/components/ShareLinkButton';
import {isStatsEnabled, setStatsEnabled} from '@/lib/usage-stats';

const TEACHER_PAGE = 'https://cagoooo.github.io/Akai/'; // 阿凱老師教育科技創新專區
const GITHUB_URL = 'https://github.com/cagoooo/PhotoPoet';

export function NightSiteFooter({hideBoba = false}: {hideBoba?: boolean}) {
  const year = new Date().getFullYear();
  const sha = process.env.NEXT_PUBLIC_BUILD_SHA;
  const [statsOn, setStatsOn] = useState(true);

  useEffect(() => {
    setStatsOn(isStatsEnabled());
  }, []);

  const toggleStats = () => {
    const next = !statsOn;
    setStatsEnabled(next);
    setStatsOn(next);
  };
  return (
    <footer
      style={{
        textAlign: 'center',
        fontSize: fz(10),
        color: t.inkFaint,
        marginTop: 28,
        padding: '0 12px 24px',
        letterSpacing: 1.5,
        lineHeight: 1.9,
      }}
    >
      {!hideBoba && <FooterBobaNote />}
      <div>
        <span style={{color: t.inkMute}}>made with </span>
        <span style={{color: '#d97a8a'}}>♡</span>
        <span style={{color: t.inkMute}}> by </span>
        <a
          href={TEACHER_PAGE}
          target="_blank"
          rel="noopener noreferrer"
          title="阿凱老師教育科技創新專區"
          style={{
            color: t.gold,
            fontFamily: t.serif,
            textDecoration: 'none',
          }}
        >
          阿凱老師
        </a>
        <span style={{color: t.inkFaint}}> · 桃園市石門國小 · </span>
        <Link
          href="/wall"
          prefetch={false}
          style={{
            color: t.inkSoft,
            textDecoration: 'none',
          }}
        >
          詩牆
        </Link>
        <span style={{color: t.inkFaint}}> · </span>
        <ShareLinkButton variant="footer" />
        <span style={{color: t.inkFaint}}> · </span>
        <a
          href={GITHUB_URL}
          target="_blank"
          rel="noopener noreferrer"
          style={{
            color: t.inkSoft,
            textDecoration: 'none',
          }}
        >
          GitHub
        </a>
      </div>
      <div style={{marginTop: 4}}>
        © {year} 點亮詩意 Pro
        {sha && (
          <span style={{marginLeft: 6, color: t.inkFaint}} title={`Build commit: ${sha}`}>
            · build {sha.slice(0, 7)}
          </span>
        )}
        <span style={{color: t.inkFaint}}> · </span>
        <button
          type="button"
          onClick={toggleStats}
          title="只回報匿名使用次數與錯誤代碼，不含姓名、照片或詩句；點此可切換"
          style={{
            background: 'transparent',
            border: 0,
            padding: 0,
            color: t.inkMute,
            fontSize: 'inherit',
            letterSpacing: 'inherit',
            cursor: 'pointer',
            textDecoration: 'underline',
            textUnderlineOffset: 3,
          }}
        >
          匿名統計：{statsOn ? '開啟' : '已關閉'}
        </button>
      </div>
    </footer>
  );
}
