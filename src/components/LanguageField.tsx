import { memo, useEffect, useRef } from "react";
import { registerEnergyTarget } from "../utils/voiceEnergy";

/**
 * Two-sided OKLCH atmospheric light field that sits behind the entire app.
 *
 * Left mass carries the speaking language colour (`--lang-a`); right mass
 * carries the hearing language colour (`--lang-b`); a faint bottom-centre
 * mass adds subtle depth. Opacity and gentle scale respond to `--energy`
 * (0..1) without React re-renders. At idle (`--energy: 0`) it is completely
 * static with zero animations, timers, or idle GPU layer promotion.
 */
export const LanguageField = memo(function LanguageField() {
  const fieldRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = fieldRef.current;
    if (!el) return;

    let active = false;
    const syncActiveState = () => {
      const raw = el.style.getPropertyValue("--energy").trim();
      const nextActive = raw !== "" && raw !== "0" && Number(raw) > 0;
      if (nextActive !== active) {
        active = nextActive;
        el.dataset.active = active ? "true" : "false";
      }
    };

    const unregister = registerEnergyTarget(el);
    syncActiveState();

    const observer = new MutationObserver(syncActiveState);
    observer.observe(el, { attributes: true, attributeFilter: ["style"] });

    return () => {
      observer.disconnect();
      unregister();
      el.dataset.active = "false";
    };
  }, []);

  return (
    <div
      ref={fieldRef}
      aria-hidden="true"
      data-active="false"
      className="language-field"
    >
      <div className="language-field__glow" />
    </div>
  );
});
