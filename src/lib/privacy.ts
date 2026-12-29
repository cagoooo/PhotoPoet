/**
 * 公開詩牆作者名稱去識別化（與後端 functions/src/notify-policy.ts 同步）：
 * - 中文 2 字 → 首字 + O（例：王明 → 王O）
 * - 中文 3 字以上 → 首字 + O... + 尾字（例：戴思恩 → 戴O恩）
 * - 英文 / 混合名稱 → 保留首尾，中間以 * 遮蔽
 */
const CJK_RX = /[\u4e00-\u9fff]/;

export function maskPublicName(raw: string | null | undefined): string {
  const cleaned = String(raw || '').trim();
  if (!cleaned || cleaned === '匿名' || cleaned === '匿名詩人') return '匿名詩人';
  if (/^[\u4e00-\u9fff][O○＊*]+[\u4e00-\u9fff]?$/.test(cleaned)) return cleaned;

  const base = cleaned.includes('@') ? cleaned.split('@')[0].trim() : cleaned;
  const chars = Array.from(base);
  if (chars.length <= 1) return `${chars[0]}O`;

  if (CJK_RX.test(base)) {
    const compact = Array.from(base.replace(/\s+/g, ''));
    if (compact.length === 2) return `${compact[0]}O`;
    return `${compact[0]}${'O'.repeat(compact.length - 2)}${compact[compact.length - 1]}`;
  }

  if (chars.length === 2) return `${chars[0]}*`;
  return `${chars[0]}${'*'.repeat(Math.min(4, chars.length - 2))}${chars[chars.length - 1]}`;
}
