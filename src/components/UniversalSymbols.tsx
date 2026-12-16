import type { LangCode } from "../utils/languagePairs";

interface SymbolProps {
  className?: string;
}

/**
 * Crisp circular geometric flag emblems that render identically on Windows,
 * iOS, Android, and macOS (avoiding broken OS country-code emoji fallbacks).
 */
export function LanguageFlagSymbol({
  lang,
  className = "h-5 w-5",
}: {
  lang: LangCode;
  className?: string;
}) {
  if (lang === "km") {
    // Cambodia: royal blue bands, crimson center, stylized Angkor Wat silhouette
    return (
      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
        className={`shrink-0 rounded-full overflow-hidden ring-1 ring-black/15 ${className}`}
      >
        <rect width="24" height="24" fill="#032EA1" />
        <rect y="6" width="24" height="12" fill="#E00025" />
        <path
          d="M6.5 15.5h11v-1.2h-1v-1.6h-1.2v-1.3l-.9-1.4-.9 1.4v1.3h-.7v-2.1l-.8-1.6-.8 1.6v2.1h-.7v-1.3l-.9-1.4-.9 1.4v1.3H7.5v1.6h-1v1.2z"
          fill="#FFFFFF"
        />
      </svg>
    );
  }

  if (lang === "vi") {
    // Vietnam: crimson field with centered golden 5-point star
    return (
      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
        className={`shrink-0 rounded-full overflow-hidden ring-1 ring-black/15 ${className}`}
      >
        <rect width="24" height="24" fill="#DA251D" />
        <path
          d="M12 5.4l1.72 5.05 5.33.08-4.27 3.19 1.58 5.09L12 15.72l-4.36 3.09 1.58-5.09-4.27-3.19 5.33-.08L12 5.4z"
          fill="#FFCD00"
        />
      </svg>
    );
  }

  if (lang === "zh") {
    // China: crimson field with golden primary star and subtle arc stars
    return (
      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
        className={`shrink-0 rounded-full overflow-hidden ring-1 ring-black/15 ${className}`}
      >
        <rect width="24" height="24" fill="#DE2910" />
        <path
          d="M8.5 7.2l.95 2.75 2.9.05-2.32 1.72.85 2.78-2.38-1.68-2.38 1.68.85-2.78-2.32-1.72 2.9-.05L8.5 7.2z"
          fill="#FFDE00"
        />
        <circle cx="14.6" cy="7.1" r="0.95" fill="#FFDE00" />
        <circle cx="16.4" cy="9.4" r="0.95" fill="#FFDE00" />
        <circle cx="16.4" cy="12.4" r="0.95" fill="#FFDE00" />
        <circle cx="14.6" cy="14.7" r="0.95" fill="#FFDE00" />
      </svg>
    );
  }

  // English: refined Union Jack emblem (universally recognized for English)
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      className={`shrink-0 rounded-full overflow-hidden ring-1 ring-black/15 ${className}`}
    >
      <rect width="24" height="24" fill="#012169" />
      <path d="M0 0L24 24M24 0L0 24" stroke="#FFFFFF" strokeWidth="4.2" />
      <path d="M0 0L24 24M24 0L0 24" stroke="#C8102E" strokeWidth="1.8" />
      <path d="M12 0V24M0 12H24" stroke="#FFFFFF" strokeWidth="6" />
      <path d="M12 0V24M0 12H24" stroke="#C8102E" strokeWidth="3.4" />
    </svg>
  );
}

/** Universal "Speaking" signifier: calm human profile emitting voice waves. */
export function SpeakingMouthSymbol({ className = "h-4 w-4" }: SymbolProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
    >
      <circle cx="8.5" cy="8.5" r="3.5" />
      <path d="M3.5 19.5c0-3 2.2-5 5-5s5 2 5 5" />
      <path d="M15.8 8.2a3.5 3.5 0 0 1 0 4.6" />
      <path d="M18.6 6a6.7 6.7 0 0 1 0 9" />
    </svg>
  );
}

/** Universal "Listening / Hearing" signifier: clean ear with incoming waves. */
export function ListeningEarSymbol({ className = "h-4 w-4" }: SymbolProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
    >
      <path d="M6.5 10.5a5.5 5.5 0 1 1 10.4 2.5c-.7 1.4-1.8 2.2-2.4 3.4-.5 1-.7 2.6-2.3 2.6-1.5 0-2.2-1.1-2.2-2.2" />
      <path d="M9.8 10.5a2.3 2.3 0 0 1 4.4.9c0 1.2-1.2 1.8-1.6 2.8" />
      <path d="M3.5 7.5a7.5 7.5 0 0 0 0 6.5" />
    </svg>
  );
}

/** Universal "Speak & Listen" symbol: microphone with warm radiating waves. */
export function SpeakWavesSymbol({ className = "h-5 w-5" }: SymbolProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
    >
      <rect x="9" y="3.5" width="6" height="10" rx="3" />
      <path d="M6 10.5a6 6 0 0 0 12 0" />
      <path d="M12 16.5v4" />
      <path d="M9 20.5h6" />
      <path d="M3.2 8.5a4.8 4.8 0 0 0 0 4" />
      <path d="M20.8 8.5a4.8 4.8 0 0 1 0 4" />
    </svg>
  );
}

/** Universal "Group Room" symbol: speaker broadcasting to listeners. */
export function GroupListenSymbol({ className = "h-5 w-5" }: SymbolProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
    >
      <circle cx="9" cy="8" r="3" />
      <path d="M3.5 19c0-2.8 2.4-4.8 5.5-4.8s5.5 2 5.5 4.8" />
      <circle cx="17" cy="9.5" r="2.2" />
      <path d="M15.8 14.4c2.4.3 4.5 1.9 4.7 4.6" />
      <path d="M14.5 5.2a4.5 4.5 0 0 1 4 0" />
    </svg>
  );
}

/** Universal "Write & Read" symbol: pen writing crisp lines on paper. */
export function WriteReadSymbol({ className = "h-5 w-5" }: SymbolProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
    >
      <path d="M12 20h8" />
      <path d="M16.5 3.8a2.1 2.1 0 0 1 3 3L8.8 17.5 4.5 18.8l1.3-4.3L16.5 3.8z" />
      <path d="M4.5 7h5.5" />
      <path d="M4.5 11h3.5" />
    </svg>
  );
}

/** Universal "Saved Notes" symbol: notebook with ribbon bookmark. */
export function SavedNotebookSymbol({ className = "h-5 w-5" }: SymbolProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
    >
      <path d="M5 4.5A2.5 2.5 0 0 1 7.5 2H19v18.5H7.5A2.5 2.5 0 0 0 5 23V4.5z" />
      <path d="M5 18.5h14" />
      <path d="M11 2v7l2.2-1.5L15.4 9V2" />
    </svg>
  );
}

/** Universal "Replay Voice / Hear Again" symbol: speaker + circular replay arc. */
export function ReplayVoiceSymbol({ className = "h-4 w-4" }: SymbolProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
    >
      <path d="M4 10v4h3.5l4 3.5V6.5l-4 3.5H4z" />
      <path d="M15.2 9.2a4 4 0 0 1 0 5.6" />
      <path d="M17.8 6.8a7.4 7.4 0 0 1 0 10.4" />
    </svg>
  );
}

/** Universal "Voice Speed" gauge symbol: sleek speedometer dial. */
export function VoiceSpeedSymbol({ className = "h-4 w-4" }: SymbolProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
    >
      <path d="M4.5 16.5a8.5 8.5 0 1 1 15 0" />
      <path d="M12 14l4.2-4.2" />
      <circle cx="12" cy="14" r="1.4" fill="currentColor" />
    </svg>
  );
}

