'use client';

import {useEffect} from 'react';
import {startUsageStats} from '@/lib/usage-stats';

/** 掛載全站匿名漏斗統計與全域未捕獲錯誤監聽（純副作用，不渲染 DOM） */
export function TelemetryInit() {
  useEffect(() => startUsageStats(), []);
  return null;
}
