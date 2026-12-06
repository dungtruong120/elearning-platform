"use client";

import React, { useCallback, useEffect, useState } from "react";

/**
 * ============================================================================
 * CẤU HÌNH TRUNG TÂM CHỦ ĐỀ THEO MÙA (SWITCH 1 DÒNG DUY NHẤT)
 * Đổi giá trị `ACTIVE_SEASON` sang:
 *  - "christmas"   : Giáng sinh (Mũ Noel, tuyết rơi nhẹ, tuần lộc lướt nhẹ)
 *  - "tet"         : Tết Nguyên Đán (Hoa mai/đào, cánh hoa rơi nhẹ)
 *  - "exam_season" : Mùa thi THPT / HSA (Ngôi sao học thuật, ánh sao nhẹ)
 *  - "none"        : Tắt hoàn toàn toàn bộ hiệu ứng & huy hiệu mùa
 * ============================================================================
 */
export type SeasonKey = "christmas" | "tet" | "exam_season" | "none";
export const ACTIVE_SEASON: SeasonKey = "christmas";

const STORAGE_FX_KEY = "tct_seasonal_fx_enabled";
const STORAGE_BANNER_DISMISSED_KEY = "tct_seasonal_banner_dismissed";
const FX_CHANGE_EVENT = "tct-seasonal-fx-changed";

interface SeasonConfig {
  label: string;
  emoji: string;
  greeting: string;
  bannerClass: string;
  accentTextClass: string;
  particleColors: string[];
}

const SEASON_CONFIGS: Record<Exclude<SeasonKey, "none">, SeasonConfig> = {
  christmas: {
    label: "Giáng sinh",
    emoji: "❄️",
    greeting:
      "Giáng sinh an lành — Chúc sĩ tử TCT giữ vững phong độ và bứt phá mục tiêu!",
    bannerClass: "bg-sky-50/70 border-sky-200/80 text-slate-700",
    accentTextClass: "text-[#1D4ED8]",
    particleColors: ["#93C5FD", "#BAE6FD", "#CBD5E1", "#60A5FA"]
  },
  tet: {
    label: "Tết",
    emoji: "🌸",
    greeting:
      "Chúc mừng năm mới — Chúc sĩ tử TCT vạn sự hanh thông, thi đâu đỗ đó!",
    bannerClass: "bg-amber-50/70 border-amber-200/80 text-slate-700",
    accentTextClass: "text-amber-700",
    particleColors: ["#FBBF24", "#FDA4AF", "#FDE68A", "#FB7185"]
  },
  exam_season: {
    label: "Mùa thi",
    emoji: "✨",
    greeting:
      "Chặng nước rút THPT & HSA — Bình tĩnh, tự tin, làm chủ từng câu hỏi!",
    bannerClass: "bg-blue-50/70 border-blue-200/80 text-slate-700",
    accentTextClass: "text-[#1D4ED8]",
    particleColors: ["#93C5FD", "#FCD34D", "#BFDBFE", "#CBD5E1"]
  }
};

interface ParticleSpec {
  id: number;
  leftPercent: number;
  sizePx: number;
  durationSec: number;
  delaySec: number;
  driftPx: number;
  opacity: number;
  isStarShape: boolean;
  colorIndex: number;
}

// 18 hạt cố định (deterministic) để tránh Hydration Mismatch và giữ GPU nhẹ 60fps
const PARTICLES: ParticleSpec[] = [
  { id: 1, leftPercent: 4, sizePx: 4, durationSec: 15, delaySec: -2, driftPx: 18, opacity: 0.65, isStarShape: false, colorIndex: 0 },
  { id: 2, leftPercent: 10, sizePx: 5, durationSec: 19, delaySec: -7, driftPx: -16, opacity: 0.55, isStarShape: true, colorIndex: 1 },
  { id: 3, leftPercent: 16, sizePx: 3, durationSec: 13, delaySec: -4, driftPx: 12, opacity: 0.7, isStarShape: false, colorIndex: 2 },
  { id: 4, leftPercent: 22, sizePx: 6, durationSec: 21, delaySec: -11, driftPx: -20, opacity: 0.55, isStarShape: true, colorIndex: 3 },
  { id: 5, leftPercent: 28, sizePx: 4, durationSec: 16, delaySec: -1, driftPx: 14, opacity: 0.6, isStarShape: false, colorIndex: 0 },
  { id: 6, leftPercent: 34, sizePx: 5, durationSec: 18, delaySec: -9, driftPx: -12, opacity: 0.65, isStarShape: false, colorIndex: 1 },
  { id: 7, leftPercent: 40, sizePx: 3, durationSec: 14, delaySec: -5, driftPx: 16, opacity: 0.5, isStarShape: true, colorIndex: 2 },
  { id: 8, leftPercent: 46, sizePx: 6, durationSec: 22, delaySec: -14, driftPx: -18, opacity: 0.6, isStarShape: false, colorIndex: 0 },
  { id: 9, leftPercent: 52, sizePx: 4, durationSec: 15, delaySec: -3, driftPx: 20, opacity: 0.72, isStarShape: true, colorIndex: 3 },
  { id: 10, leftPercent: 58, sizePx: 5, durationSec: 20, delaySec: -8, driftPx: -14, opacity: 0.55, isStarShape: false, colorIndex: 1 },
  { id: 11, leftPercent: 64, sizePx: 3, durationSec: 12, delaySec: -6, driftPx: 10, opacity: 0.65, isStarShape: false, colorIndex: 2 },
  { id: 12, leftPercent: 70, sizePx: 6, durationSec: 19, delaySec: -12, driftPx: -22, opacity: 0.58, isStarShape: true, colorIndex: 0 },
  { id: 13, leftPercent: 76, sizePx: 4, durationSec: 16, delaySec: -2, driftPx: 15, opacity: 0.7, isStarShape: false, colorIndex: 3 },
  { id: 14, leftPercent: 82, sizePx: 5, durationSec: 21, delaySec: -10, driftPx: -16, opacity: 0.52, isStarShape: true, colorIndex: 1 },
  { id: 15, leftPercent: 87, sizePx: 4, durationSec: 14, delaySec: -4, driftPx: 12, opacity: 0.68, isStarShape: false, colorIndex: 2 },
  { id: 16, leftPercent: 92, sizePx: 5, durationSec: 18, delaySec: -15, driftPx: -14, opacity: 0.6, isStarShape: false, colorIndex: 0 },
  { id: 17, leftPercent: 96, sizePx: 3, durationSec: 13, delaySec: -7, driftPx: 10, opacity: 0.75, isStarShape: true, colorIndex: 3 },
  { id: 18, leftPercent: 49, sizePx: 4, durationSec: 17, delaySec: -13, driftPx: 16, opacity: 0.55, isStarShape: false, colorIndex: 1 }
];

const SEASONAL_KEYFRAMES_CSS = `
@keyframes tctSnowFall {
  0% {
    transform: translate3d(0, -10vh, 0) rotate(0deg);
  }
  50% {
    transform: translate3d(var(--tct-drift, 14px), 50vh, 0) rotate(180deg);
  }
  100% {
    transform: translate3d(0, 108vh, 0) rotate(360deg);
  }
}

@keyframes tctSleighGlide {
  0% {
    transform: translate3d(-240px, 0, 0);
    opacity: 0;
  }
  6% {
    opacity: 0.82;
  }
  50% {
    transform: translate3d(50vw, 5px, 0);
    opacity: 0.82;
  }
  94% {
    opacity: 0.82;
  }
  100% {
    transform: translate3d(calc(100vw + 240px), -2px, 0);
    opacity: 0;
  }
}
`;

/**
 * Custom hook quản lý trạng thái Bật/Tắt hiệu ứng theo mùa
 * Đồng bộ localStorage ("tct_seasonal_fx_enabled"), prefers-reduced-motion,
 * và custom event "tct-seasonal-fx-changed".
 */
export function useSeasonalFxEnabled() {
  const [fxEnabled, setFxEnabledState] = useState<boolean>(false);
  const [mounted, setMounted] = useState<boolean>(false);

  const readEffectiveState = useCallback((): boolean => {
    if (typeof window === "undefined") return false;
    try {
      const saved = window.localStorage.getItem(STORAGE_FX_KEY);
      if (saved === "true") return true;
      if (saved === "false") return false;
      const prefersReduced =
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      return !prefersReduced;
    } catch {
      return true;
    }
  }, []);

  useEffect(() => {
    setMounted(true);
    setFxEnabledState(readEffectiveState());

    const handleSync = () => {
      setFxEnabledState(readEffectiveState());
    };

    window.addEventListener(FX_CHANGE_EVENT, handleSync);
    window.addEventListener("storage", handleSync);

    let mediaQuery: MediaQueryList | null = null;
    if (typeof window.matchMedia === "function") {
      mediaQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
      if (typeof mediaQuery.addEventListener === "function") {
        mediaQuery.addEventListener("change", handleSync);
      }
    }

    return () => {
      window.removeEventListener(FX_CHANGE_EVENT, handleSync);
      window.removeEventListener("storage", handleSync);
      if (mediaQuery && typeof mediaQuery.removeEventListener === "function") {
        mediaQuery.removeEventListener("change", handleSync);
      }
    };
  }, [readEffectiveState]);

  const setFxEnabled = useCallback((nextValue: boolean) => {
    setFxEnabledState(nextValue);
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(STORAGE_FX_KEY, String(nextValue));
        window.dispatchEvent(
          new CustomEvent(FX_CHANGE_EVENT, { detail: { enabled: nextValue } })
        );
      } catch {}
    }
  }, []);

  const toggleFx = useCallback(() => {
    setFxEnabled(!fxEnabled);
  }, [fxEnabled, setFxEnabled]);

  return { fxEnabled, setFxEnabled, toggleFx, mounted };
}

/**
 * 1. SLOT LOGO: Mũ Noel / Cành hoa mai / Mũ tốt nghiệp gắn góc trái logo TCT trong Sidebar
 */
export function SeasonalLogoHat() {
  if (ACTIVE_SEASON === "none") return null;

  if (ACTIVE_SEASON === "christmas") {
    return (
      <svg
        viewBox="0 0 28 28"
        fill="none"
        aria-hidden="true"
        className="w-6 h-6 absolute -top-2.5 -left-2 -rotate-12 pointer-events-none select-none z-10 drop-shadow-[0_1px_1px_rgba(15,23,42,0.18)]"
      >
        {/* Thân mũ Noel đỏ trầm tinh tế */}
        <path
          d="M5 18.5C6.2 10.5 11.8 6.2 19.2 6.8C21.2 7 22.8 8.3 23.6 10.2C20.8 10.2 18.4 11.4 17.5 13.8C16.8 15.6 16.5 17 16.3 18.5H5Z"
          fill="#DC2626"
          stroke="#991B1B"
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
        {/* Quả bông trắng đầu mũ */}
        <circle cx="23.4" cy="10.4" r="2.6" fill="#FFFFFF" stroke="#CBD5E1" strokeWidth="1" />
        {/* Viền lông trắng đáy mũ */}
        <rect
          x="3.6"
          y="17.2"
          width="14.2"
          height="4.4"
          rx="2.2"
          fill="#FFFFFF"
          stroke="#CBD5E1"
          strokeWidth="1"
        />
      </svg>
    );
  }

  if (ACTIVE_SEASON === "tet") {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className="w-5 h-5 absolute -top-2 -left-1.5 -rotate-12 pointer-events-none select-none z-10"
      >
        <path
          d="M4 18C7 14 11 11 19 8"
          stroke="#92400E"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
        <circle cx="11" cy="11" r="2.1" fill="#FBBF24" />
        <circle cx="13.5" cy="9.2" r="2.1" fill="#F59E0B" />
        <circle cx="14.5" cy="12" r="2.1" fill="#FBBF24" />
        <circle cx="12" cy="13.2" r="2.1" fill="#FDE68A" />
        <circle cx="12.6" cy="11.4" r="1.2" fill="#DC2626" />
      </svg>
    );
  }

  // exam_season
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className="w-5 h-5 absolute -top-2 -left-1.5 -rotate-12 pointer-events-none select-none z-10"
    >
      <path
        d="M12 3L21 7.8L12 12.6L3 7.8L12 3Z"
        fill="#1E3A8A"
        stroke="#FFFFFF"
        strokeWidth="1"
        strokeLinejoin="round"
      />
      <path
        d="M6.5 10.2V14.8C6.5 16.2 9 17.4 12 17.4C15 17.4 17.5 16.2 17.5 14.8V10.2"
        fill="#1D4ED8"
      />
      <path d="M19.5 8.8V14.5" stroke="#F59E0B" strokeWidth="1.4" strokeLinecap="round" />
      <circle cx="19.5" cy="15.2" r="1.2" fill="#F59E0B" />
    </svg>
  );
}

/**
 * 2. SLOT HEADER WORKSPACE: Huy hiệu vector tĩnh siêu gọn (~18px-20px)
 * Dùng cho LessonWorkspaceView.tsx và PracticeExamWorkspace.tsx (tuyệt đối không chuyển động)
 */
export function SeasonalHeaderAccent() {
  if (ACTIVE_SEASON === "none") return null;

  if (ACTIVE_SEASON === "christmas") {
    return (
      <span
        className="inline-flex items-center gap-1 shrink-0 select-none px-1.5 py-0.5 rounded-md bg-[#F8FAFC] border border-slate-200/90"
        title="Chúc mừng Giáng sinh"
      >
        {/* Cây thông Noel nét mảnh */}
        <svg viewBox="0 0 20 20" fill="none" aria-hidden="true" className="w-[18px] h-[18px]">
          <path d="M10 2.5L14 8H11.8L15.2 12.8H12.4L16 16.8H4L7.6 12.8H4.8L8.2 8H6L10 2.5Z" fill="#15803D" fillOpacity="0.14" stroke="#15803D" strokeWidth="1.25" strokeLinejoin="round" />
          <path d="M10 16.8V18.8" stroke="#92400E" strokeWidth="1.5" strokeLinecap="round" />
          <circle cx="10" cy="2.3" r="1.1" fill="#D97706" />
          <circle cx="8.6" cy="11.2" r="0.9" fill="#DC2626" />
          <circle cx="11.6" cy="14.2" r="0.9" fill="#1D4ED8" />
        </svg>
        {/* Hộp quà mini nét mảnh */}
        <svg viewBox="0 0 18 18" fill="none" aria-hidden="true" className="w-[16px] h-[16px]">
          <rect x="3" y="7.5" width="12" height="8" rx="1.5" fill="#DC2626" fillOpacity="0.1" stroke="#DC2626" strokeWidth="1.2" />
          <path d="M2.5 7.5H15.5" stroke="#DC2626" strokeWidth="1.2" strokeLinecap="round" />
          <path d="M9 5.5V15.5" stroke="#1D4ED8" strokeWidth="1.2" />
          <path d="M9 5.5C7.6 3.5 5.4 4.2 6.2 5.7C6.8 6.8 8.3 6.5 9 5.5ZM9 5.5C10.4 3.5 12.6 4.2 11.8 5.7C11.2 6.8 9.7 6.5 9 5.5Z" stroke="#1D4ED8" strokeWidth="1.1" strokeLinejoin="round" />
        </svg>
      </span>
    );
  }

  if (ACTIVE_SEASON === "tet") {
    return (
      <span
        className="inline-flex items-center gap-1 shrink-0 select-none px-1.5 py-0.5 rounded-md bg-amber-50/70 border border-amber-200/80"
        title="Chúc mừng năm mới"
      >
        <svg viewBox="0 0 20 20" fill="none" aria-hidden="true" className="w-[18px] h-[18px]">
          <circle cx="10" cy="6.2" r="2.3" fill="#FBBF24" />
          <circle cx="13.5" cy="8.8" r="2.3" fill="#F59E0B" />
          <circle cx="12.2" cy="12.8" r="2.3" fill="#FBBF24" />
          <circle cx="7.8" cy="12.8" r="2.3" fill="#F59E0B" />
          <circle cx="6.5" cy="8.8" r="2.3" fill="#FBBF24" />
          <circle cx="10" cy="10" r="1.4" fill="#DC2626" />
        </svg>
      </span>
    );
  }

  // exam_season
  return (
    <span
      className="inline-flex items-center gap-1 shrink-0 select-none px-1.5 py-0.5 rounded-md bg-blue-50/80 border border-blue-200/80"
      title="Chinh phục kỳ thi"
    >
      <svg viewBox="0 0 20 20" fill="none" aria-hidden="true" className="w-[18px] h-[18px]">
        <path
          d="M10 2.5L12.1 7L17 7.6L13.4 11L14.3 15.8L10 13.4L5.7 15.8L6.6 11L3 7.6L7.9 7L10 2.5Z"
          fill="#1D4ED8"
          fillOpacity="0.14"
          stroke="#1D4ED8"
          strokeWidth="1.25"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}

/**
 * 3. SLOT BANNER TỔNG QUAN: Dải lời chúc mùa lễ hội nhỏ gọn, có nút X ẩn tạm trong phiên
 */
export function SeasonalGreetingBanner() {
  const [dismissed, setDismissed] = useState<boolean>(true);

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const isHidden = window.sessionStorage.getItem(STORAGE_BANNER_DISMISSED_KEY) === "true";
      setDismissed(isHidden);
    } catch {
      setDismissed(false);
    }
  }, []);

  if (ACTIVE_SEASON === "none" || dismissed) return null;

  const config = SEASON_CONFIGS[ACTIVE_SEASON];

  const handleDismiss = () => {
    setDismissed(true);
    if (typeof window !== "undefined") {
      try {
        window.sessionStorage.setItem(STORAGE_BANNER_DISMISSED_KEY, "true");
      } catch {}
    }
  };

  return (
    <div
      className={`px-3.5 py-2 rounded-xl border flex items-center justify-between gap-2 text-xs ${config.bannerClass}`}
    >
      <div className="flex items-center gap-2 min-w-0">
        {ACTIVE_SEASON === "christmas" ? (
          <svg
            viewBox="0 0 20 20"
            fill="none"
            aria-hidden="true"
            className="w-4 h-4 shrink-0 text-[#1D4ED8]"
          >
            <path
              d="M10 2V18M2 10H18M4.3 4.3L15.7 15.7M15.7 4.3L4.3 15.7"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
            />
            <circle cx="10" cy="10" r="2" fill="#FFFFFF" stroke="currentColor" strokeWidth="1.2" />
          </svg>
        ) : (
          <span className="shrink-0 text-sm leading-none" aria-hidden="true">
            {config.emoji}
          </span>
        )}
        <p className="font-medium leading-snug truncate sm:whitespace-normal">
          {config.greeting}
        </p>
      </div>

      <button
        type="button"
        onClick={handleDismiss}
        aria-label="Ẩn thông báo mùa lễ hội"
        title="Ẩn thông báo này"
        className="p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-white/80 transition-colors shrink-0 cursor-pointer"
      >
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className="w-3.5 h-3.5">
          <path
            d="M4 4L12 12M12 4L4 12"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
      </button>
    </div>
  );
}

/**
 * Vector SVG xe tuần lộc kéo ông già Noel nét mảnh (chiều cao ~34px)
 */
function ReindeerSleighSvg() {
  return (
    <svg
      viewBox="0 0 220 44"
      fill="none"
      aria-hidden="true"
      className="h-[34px] w-auto select-none"
    >
      {/* Dây cương mảnh nối 2 chú tuần lộc với xe trượt */}
      <path
        d="M72 25C95 29 116 26 138 23M142 23C158 24 170 23 185 21"
        stroke="#94A3B8"
        strokeWidth="0.9"
        strokeDasharray="2 2"
      />

      {/* Xe trượt tuyết & Ông già Noel (bên trái) */}
      <g>
        {/* Thanh trượt dưới */}
        <path
          d="M12 36H64C69 36 73 33.5 74 29.5"
          stroke="#1D4ED8"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
        <path d="M22 36V31M52 36V31" stroke="#1D4ED8" strokeWidth="1.3" strokeLinecap="round" />
        {/* Thân xe */}
        <path
          d="M16 20C16 27 20 31 28 31H56C63 31 67 27 68 22H44C39 22 36 25 30 25C23 25 20 22 16 20Z"
          fill="#DC2626"
          fillOpacity="0.14"
          stroke="#DC2626"
          strokeWidth="1.4"
          strokeLinejoin="round"
        />
        {/* Túi quà sau xe */}
        <path
          d="M21 23C19 18 22 13 27 13C32 13 35 17.5 33 23"
          fill="#15803D"
          fillOpacity="0.16"
          stroke="#15803D"
          strokeWidth="1.2"
        />
        {/* Ông già Noel */}
        <circle cx="48" cy="14" r="3.4" fill="#FFFFFF" stroke="#64748B" strokeWidth="1.1" />
        <path
          d="M44.5 12.2C45.5 8.8 49.5 8 52.5 9.8"
          stroke="#DC2626"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
        <circle cx="53.2" cy="10.2" r="1.2" fill="#FFFFFF" stroke="#94A3B8" strokeWidth="0.8" />
        <path
          d="M43 22C43.5 18 46 17 49 17C52 17 54 18.5 54.5 22"
          fill="#DC2626"
          fillOpacity="0.22"
          stroke="#DC2626"
          strokeWidth="1.2"
        />
      </g>

      {/* Tuần lộc 1 (giữa) */}
      <g transform="translate(112, 7)">
        {/* Thân & cổ */}
        <path
          d="M8 20C14 19 20 18 25 15L29 9C30 7.5 32 7.2 34 8L37 9.5C35.5 11.5 33.5 12 31.5 12L28 19C24 22 16 23 9 23Z"
          fill="#1D4ED8"
          fillOpacity="0.1"
          stroke="#475569"
          strokeWidth="1.25"
          strokeLinejoin="round"
        />
        {/* Gạc tuần lộc */}
        <path
          d="M31 7.5L32.5 3M31.8 5.2L34.5 4.2M29.8 7.8L28.5 4"
          stroke="#64748B"
          strokeWidth="1"
          strokeLinecap="round"
        />
        {/* Chân phi nước đại */}
        <path
          d="M12 22.5L6 28M16 22.5L13 29M24 20.5L29 27M27 19.5L34 23.5"
          stroke="#475569"
          strokeWidth="1.2"
          strokeLinecap="round"
        />
      </g>

      {/* Tuần lộc 2 (dẫn đầu, mũi đỏ Rudolph) */}
      <g transform="translate(164, 5)">
        <path
          d="M8 20C14 19 20 18 25 15L29 9C30 7.5 32 7.2 34 8L37 9.5C35.5 11.5 33.5 12 31.5 12L28 19C24 22 16 23 9 23Z"
          fill="#1D4ED8"
          fillOpacity="0.12"
          stroke="#475569"
          strokeWidth="1.25"
          strokeLinejoin="round"
        />
        <path
          d="M31 7.5L32.5 3M31.8 5.2L34.5 4.2M29.8 7.8L28.5 4"
          stroke="#64748B"
          strokeWidth="1"
          strokeLinecap="round"
        />
        <path
          d="M12 22.5L6 28M16 22.5L13 29M24 20.5L29 27M27 19.5L34 23.5"
          stroke="#475569"
          strokeWidth="1.2"
          strokeLinecap="round"
        />
        {/* Mũi đỏ Rudolph */}
        <circle cx="37.6" cy="9.6" r="1.4" fill="#DC2626" />
      </g>
    </svg>
  );
}

/**
 * 4. SLOT DASHBOARD OVERLAY:
 * - Lớp hiệu ứng nền (z-[45], nằm dưới các Modal/Workspace z-[100])
 * - Tuyết rơi CSS thuần + Xe tuần lộc lướt nhẹ trên cùng (GPU translate3d)
 * - Nút công tắc Bật/Tắt 1 chạm ở góc dưới phải (z-[60])
 */
export function SeasonalDashboardOverlay() {
  const { fxEnabled, toggleFx, mounted } = useSeasonalFxEnabled();

  if (ACTIVE_SEASON === "none" || !mounted) return null;

  const config = SEASON_CONFIGS[ACTIVE_SEASON];

  return (
    <>
      <style>{SEASONAL_KEYFRAMES_CSS}</style>

      {/* LỚP HIỆU ỨNG NỀN DASHBOARD (TỰ ĐỘNG NẰM DƯỚI PHÒNG HỌC / PHÒNG THI Z-[100]) */}
      {fxEnabled && (
        <div
          aria-hidden="true"
          className="fixed inset-0 pointer-events-none z-[45] overflow-hidden select-none"
        >
          {/* 18 hạt tuyết / hoa / sao rơi chậm GPU translate3d */}
          {PARTICLES.map((p) => {
            const color = config.particleColors[p.colorIndex % config.particleColors.length];
            const styleVars = {
              left: `${p.leftPercent}%`,
              top: "-16px",
              opacity: p.opacity,
              animationName: "tctSnowFall",
              animationDuration: `${p.durationSec}s`,
              animationDelay: `${p.delaySec}s`,
              animationTimingFunction: "linear",
              animationIterationCount: "infinite",
              willChange: "transform",
              ["--tct-drift" as string]: `${p.driftPx}px`
            } as React.CSSProperties;

            return (
              <span key={p.id} className="absolute block" style={styleVars}>
                {p.isStarShape ? (
                  <svg
                    viewBox="0 0 12 12"
                    fill="none"
                    style={{ width: p.sizePx + 3, height: p.sizePx + 3 }}
                  >
                    <path
                      d="M6 1V11M1 6H11M2.5 2.5L9.5 9.5M9.5 2.5L2.5 9.5"
                      stroke={color}
                      strokeWidth="1.2"
                      strokeLinecap="round"
                    />
                  </svg>
                ) : (
                  <span
                    className="block rounded-full"
                    style={{
                      width: p.sizePx,
                      height: p.sizePx,
                      backgroundColor: color
                    }}
                  />
                )}
              </span>
            );
          })}

          {/* Tuần lộc kéo xe ông già Noel lướt nhẹ dải trên cùng (chu kỳ 32s) */}
          {ACTIVE_SEASON === "christmas" && (
            <div
              className="absolute top-2.5 left-0"
              style={{
                animationName: "tctSleighGlide",
                animationDuration: "32s",
                animationTimingFunction: "linear",
                animationIterationCount: "infinite",
                willChange: "transform"
              }}
            >
              <ReindeerSleighSvg />
            </div>
          )}
        </div>
      )}

      {/* NÚT CÔNG TẮC BẬT / TẮT 1 CHẠM CHO HỌC SINH */}
      <button
        type="button"
        onClick={toggleFx}
        aria-pressed={fxEnabled}
        title={fxEnabled ? "Tắt hiệu ứng mùa lễ hội" : "Bật lại hiệu ứng mùa lễ hội"}
        className="fixed bottom-16 md:bottom-4 right-4 z-[60] pointer-events-auto px-3 py-1.5 rounded-full bg-white/95 backdrop-blur-xs border border-slate-200/90 shadow-xs text-[11px] font-semibold text-slate-600 hover:text-[#1D4ED8] flex items-center gap-1.5 cursor-pointer transition"
      >
        <span aria-hidden="true">{config.emoji}</span>
        <span>{fxEnabled ? `${config.label}: Bật` : "Hiệu ứng: Tắt"}</span>
      </button>
    </>
  );
}
