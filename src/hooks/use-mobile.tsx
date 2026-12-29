import * as React from "react"

const MOBILE_BREAKPOINT = 768
const DESKTOP_BREAKPOINT = 1024

export function useIsMobile() {
  const [isMobile, setIsMobile] = React.useState<boolean | undefined>(undefined)

  React.useEffect(() => {
    const mql = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`)
    const onChange = () => {
      setIsMobile(window.innerWidth < MOBILE_BREAKPOINT)
    }
    mql.addEventListener("change", onChange)
    setIsMobile(window.innerWidth < MOBILE_BREAKPOINT)
    return () => mql.removeEventListener("change", onChange)
  }, [])

  return !!isMobile
}

/**
 * 真正的桌機尺寸 (>=1024px) 與初始化完成旗標。
 * SSR / hydration 首幀回傳 { isDesktop: false, ready: false }，待 client mount
 * 讀取實際 matchMedia 後才切到 ready: true，避免 Turnstile 等外部 widget
 * 在桌機首次載入時被先掛手機版、立刻拆掉再重掛桌機版。
 */
export function useDesktopLayout() {
  const [state, setState] = React.useState<{isDesktop: boolean; ready: boolean}>({
    isDesktop: false,
    ready: false,
  })

  React.useEffect(() => {
    const mql = window.matchMedia(`(min-width: ${DESKTOP_BREAKPOINT}px)`)
    const onChange = () => setState({isDesktop: mql.matches, ready: true})
    onChange()
    mql.addEventListener("change", onChange)
    return () => mql.removeEventListener("change", onChange)
  }, [])

  return state
}

/** 真正的桌機尺寸 (>=1024px)。手機 / 平板（含 iPad portrait）一律 false。 */
export function useIsDesktop() {
  return useDesktopLayout().isDesktop
}
