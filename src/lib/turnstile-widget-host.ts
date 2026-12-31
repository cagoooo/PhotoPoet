/**
 * Turnstile 不允許在同一個容器內用不同參數（例如 theme）重複 render：
 * 舊元件還在時會丟出「parameters ... not allowed be changed」例外。
 *
 * 每次掛載都建立專屬的子容器，新舊元件就不會共用容器；舊元件仍可延後移除。
 */
interface TurnstileRemover {
  remove: (widgetId?: string) => void;
}

export function createWidgetHost(container: HTMLElement): HTMLElement {
  const host = container.ownerDocument.createElement('div');
  host.style.width = '100%';
  host.style.display = 'flex';
  host.style.justifyContent = 'center';
  container.appendChild(host);
  return host;
}

export function disposeWidgetHost(
  host: HTMLElement,
  widgetId: string | null,
  getTurnstile: () => TurnstileRemover | undefined,
): void {
  // 立刻隱藏，避免切換瞬間同時看到兩個元件
  host.style.display = 'none';
  // 延後一個 tick 移除，避免觸發 Turnstile 內部的 Nothing to reset 例外
  setTimeout(() => {
    try {
      if (widgetId) getTurnstile()?.remove(widgetId);
    } catch {
      /* 元件已不存在時忽略 */
    } finally {
      host.remove();
    }
  }, 0);
}
