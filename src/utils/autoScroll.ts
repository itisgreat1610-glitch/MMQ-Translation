import { useCallback, useEffect, useRef, useState } from "react";

export interface ScrollMetrics {
  scrollTop: number;
  clientHeight: number;
  scrollHeight: number;
}

export const AUTO_SCROLL_BOTTOM_THRESHOLD_PX = 72;

export function distanceFromScrollBottom(metrics: ScrollMetrics): number {
  const { scrollTop, clientHeight, scrollHeight } = metrics;
  if (
    !Number.isFinite(scrollTop) ||
    !Number.isFinite(clientHeight) ||
    !Number.isFinite(scrollHeight)
  ) {
    return 0;
  }
  return Math.max(0, scrollHeight - (scrollTop + clientHeight));
}

export function isNearScrollBottom(
  metrics: ScrollMetrics,
  thresholdPx = AUTO_SCROLL_BOTTOM_THRESHOLD_PX
): boolean {
  return distanceFromScrollBottom(metrics) <= Math.max(0, thresholdPx);
}

export interface UseAutoScrollOptions {
  /** Changes whenever new items or streaming draft text arrive. */
  contentKey: string;
  /** Number of rendered items; resetting to 0 re-pins to bottom. */
  itemCount: number;
}

export function useAutoScroll({ contentKey, itemCount }: UseAutoScrollOptions) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const isPinnedRef = useRef(true);
  const programmaticUntilRef = useRef(0);
  const rafIdRef = useRef<number | null>(null);
  const prevContentKeyRef = useRef(contentKey);

  const [isPinned, setIsPinned] = useState(true);
  const [hasUnseenUpdate, setHasUnseenUpdate] = useState(false);

  const performScrollToBottom = useCallback((smooth: boolean) => {
    const el = containerRef.current;
    if (!el) return;
    const prefersReducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const useSmooth = smooth && !prefersReducedMotion;
    programmaticUntilRef.current = Date.now() + (useSmooth ? 450 : 120);
    if (typeof el.scrollTo === "function") {
      el.scrollTo({
        top: el.scrollHeight,
        behavior: useSmooth ? "smooth" : "auto",
      });
    } else {
      el.scrollTop = el.scrollHeight;
    }
  }, []);

  const schedulePinScroll = useCallback(() => {
    if (!isPinnedRef.current) return;
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
    }
    rafIdRef.current = requestAnimationFrame(() => {
      rafIdRef.current = null;
      if (isPinnedRef.current) {
        performScrollToBottom(false);
      }
    });
  }, [performScrollToBottom]);

  // Reset to pinned when transcript is cleared
  useEffect(() => {
    if (itemCount === 0) {
      isPinnedRef.current = true;
      setIsPinned(true);
      setHasUnseenUpdate(false);
    }
  }, [itemCount]);

  // Auto-scroll when content updates (or flag unseen updates if user scrolled up)
  useEffect(() => {
    const changed = prevContentKeyRef.current !== contentKey;
    prevContentKeyRef.current = contentKey;
    if (!changed) return;

    if (isPinnedRef.current) {
      schedulePinScroll();
    } else if (itemCount > 0) {
      setHasUnseenUpdate(true);
    }
  }, [contentKey, itemCount, schedulePinScroll]);

  const hasContent = itemCount > 0;

  // Keep pinned when inner content wraps or grows (e.g., streaming multi-line Khmer captions)
  useEffect(() => {
    if (!hasContent) return;
    const contentEl = contentRef.current;
    if (!contentEl || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (isPinnedRef.current) {
        schedulePinScroll();
      }
    });
    observer.observe(contentEl);
    return () => {
      observer.disconnect();
    };
  }, [hasContent, schedulePinScroll]);

  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, []);

  const handleScroll = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    if (Date.now() < programmaticUntilRef.current) {
      return;
    }
    const nearBottom = isNearScrollBottom({
      scrollTop: el.scrollTop,
      clientHeight: el.clientHeight,
      scrollHeight: el.scrollHeight,
    });
    if (nearBottom !== isPinnedRef.current) {
      isPinnedRef.current = nearBottom;
      setIsPinned(nearBottom);
    }
    if (nearBottom) {
      setHasUnseenUpdate(false);
    }
  }, []);

  const scrollToBottom = useCallback(() => {
    isPinnedRef.current = true;
    setIsPinned(true);
    setHasUnseenUpdate(false);
    performScrollToBottom(true);
  }, [performScrollToBottom]);

  return {
    containerRef,
    contentRef,
    isPinned,
    hasUnseenUpdate,
    handleScroll,
    scrollToBottom,
  };
}
