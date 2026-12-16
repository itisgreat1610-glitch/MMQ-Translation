import { useEffect } from "react";

export interface WakeLockSentinelLike {
  released?: boolean;
  release: () => Promise<void>;
  addEventListener?: (event: "release", listener: () => void) => void;
  removeEventListener?: (event: "release", listener: () => void) => void;
}

export interface WakeLockNavigatorLike {
  wakeLock?: {
    request: (type: "screen") => Promise<WakeLockSentinelLike>;
  };
}

export interface WakeLockDocumentLike {
  visibilityState?: string;
  addEventListener?: (event: "visibilitychange", listener: () => void) => void;
  removeEventListener?: (event: "visibilitychange", listener: () => void) => void;
}

/**
 * Manages the Screen Wake Lock API safely where supported,
 * re-acquiring when the tab returns to the foreground and
 * silently no-oping when unsupported or rejected.
 */
export class ScreenWakeLockController {
  private readonly nav: WakeLockNavigatorLike | undefined;
  private readonly doc: WakeLockDocumentLike | undefined;
  private sentinel: WakeLockSentinelLike | null = null;
  private active = false;
  private requestPending = false;
  private readonly onVisibilityChange: () => void;
  private readonly onSentinelRelease: () => void;

  constructor(deps?: {
    nav?: WakeLockNavigatorLike;
    doc?: WakeLockDocumentLike;
  }) {
    this.nav =
      deps?.nav ??
      (typeof navigator !== "undefined"
        ? (navigator as unknown as WakeLockNavigatorLike)
        : undefined);
    this.doc =
      deps?.doc ??
      (typeof document !== "undefined"
        ? (document as unknown as WakeLockDocumentLike)
        : undefined);

    this.onSentinelRelease = () => {
      this.sentinel = null;
    };

    this.onVisibilityChange = () => {
      if (
        this.active &&
        this.doc?.visibilityState === "visible" &&
        !this.sentinel
      ) {
        void this.acquire();
      }
    };
  }

  isSupported(): boolean {
    return typeof this.nav?.wakeLock?.request === "function";
  }

  isHeld(): boolean {
    return Boolean(this.sentinel && !this.sentinel.released);
  }

  async acquire(): Promise<boolean> {
    if (!this.active || !this.isSupported() || this.requestPending) {
      return this.isHeld();
    }
    if (this.doc?.visibilityState === "hidden") {
      return false;
    }
    if (this.isHeld()) {
      return true;
    }

    this.requestPending = true;
    try {
      const sentinel = await this.nav!.wakeLock!.request("screen");
      if (!this.active) {
        await sentinel.release().catch(() => {});
        return false;
      }
      this.sentinel = sentinel;
      sentinel.addEventListener?.("release", this.onSentinelRelease);
      return true;
    } catch {
      return false;
    } finally {
      this.requestPending = false;
    }
  }

  start(): Promise<boolean> {
    if (this.active) {
      return this.acquire();
    }
    this.active = true;
    this.doc?.addEventListener?.("visibilitychange", this.onVisibilityChange);
    return this.acquire();
  }

  async stop(): Promise<void> {
    this.active = false;
    this.doc?.removeEventListener?.("visibilitychange", this.onVisibilityChange);
    const current = this.sentinel;
    this.sentinel = null;
    if (current) {
      current.removeEventListener?.("release", this.onSentinelRelease);
      try {
        await current.release();
      } catch {
        // Ignore release errors
      }
    }
  }
}

export function useScreenWakeLock(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const controller = new ScreenWakeLockController();
    void controller.start();
    return () => {
      void controller.stop();
    };
  }, [active]);
}
