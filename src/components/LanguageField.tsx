import { useEffect, useRef } from "react";
import { registerEnergyTarget } from "../utils/voiceEnergy";

/**
 * Two-sided OKLCH atmospheric light field that sits behind the entire app.
 *
 * Left mass carries the speaking language colour (`--lang-a`); right mass
 * carries the hearing language colour (`--lang-b`); a faint bottom-centre
 * mass adds subtle depth. Opacity and gentle scale respond to `--energy`
 * (0..1) without React re-renders. At idle (`--energy: 0`) it is completely
 * static with zero animations or timers.
 */
export function LanguageField() {
  const fieldRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = fieldRef.current;
    if (!el) return;
    return registerEnergyTarget(el);
  }, []);

  return (
    <div ref={fieldRef} aria-hidden="true" className="language-field">
      <div className="language-field__glow" />
    </div>
  );
}
