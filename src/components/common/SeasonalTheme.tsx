"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";

/**
 * ============================================================================
 * CẤU HÌNH TRUNG TÂM CHỦ ĐỀ THEO MÙA (SWITCH 1 DÒNG DUY NHẤT)
 * Đổi giá trị `ACTIVE_SEASON` sang:
 *  - "christmas"   : Giáng sinh (Đèn nháy viền Header, tuần lộc, tuyết đa tầng,
 *                    cây thông góc Sidebar, hiệu ứng sao/tuyết khi click)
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
  particleColors: string[];
  burstColors: string[];
}

const SEASON_CONFIGS: Record<Exclude<SeasonKey, "none">, SeasonConfig> = {
  christmas: {
    label: "Giáng sinh",
    emoji: "❄️",
    greeting:
      "Giáng sinh an lành! Chúc sĩ tử TCT giữ vững phong độ, chinh phục mọi mục tiêu điểm số 🎄",
    bannerClass:
      "bg-gradient-to-r from-sky-50/90 via-white to-blue-50/80 border-sky-200/90 text-slate-700",
    particleColors: ["#93C5FD", "#BAE6FD", "#CBD5E1", "#60A5FA"],
    burstColors: ["#38BDF8", "#1D4ED8", "#F59E0B", "#93C5FD", "#60A5FA"]
  },
  tet: {
    label: "Tết",
    emoji: "🌸",
    greeting:
      "Chúc mừng năm mới! Chúc sĩ tử TCT vạn sự hanh thông, thi đâu đỗ đó 🌸",
    bannerClass:
      "bg-gradient-to-r from-amber-50/90 via-white to-rose-50/70 border-amber-200/90 text-slate-700",
    particleColors: ["#FBBF24", "#FDA4AF", "#FDE68A", "#FB7185"],
    burstColors: ["#F59E0B", "#FB7185", "#FBBF24", "#F43F5E", "#FDE047"]
  },
  exam_season: {
    label: "Mùa thi",
    emoji: "✨",
    greeting:
      "Chặng nước rút THPT & HSA — Bình tĩnh, tự tin, làm chủ từng câu hỏi! ✨",
    bannerClass:
      "bg-gradient-to-r from-blue-50/90 via-white to-sky-50/80 border-blue-200/90 text-slate-700",
    particleColors: ["#93C5FD", "#FCD34D", "#BFDBFE", "#CBD5E1"],
    burstColors: ["#1D4ED8", "#3B82F6", "#F59E0B", "#60A5FA", "#FBBF24"]
  }
};

interface RoundSnowSpec {
  id: number;
  leftPercent: number;
  sizePx: number;
  durationSec: number;
  delaySec: number;
  driftPx: number;
  opacity: number;
  colorIndex: number;
}

interface SnowflakeSvgSpec {
  id: number;
  leftPercent: number;
  sizePx: number;
  durationSec: number;
  delaySec: number;
  driftPx: number;
  opacity: number;
  colorIndex: number;
}

interface ClickBurstItem {
  id: number;
  x: number;
  y: number;
}

// 18 hạt tuyết tròn lớp nền (3px - 5px, opacity 0.45 - 0.65)
const ROUND_SNOW_PARTICLES: RoundSnowSpec[] = [
  { id: 1, leftPercent: 3, sizePx: 4, durationSec: 15, delaySec: -2, driftPx: 16, opacity: 0.58, colorIndex: 0 },
  { id: 2, leftPercent: 9, sizePx: 3, durationSec: 18, delaySec: -6, driftPx: -14, opacity: 0.48, colorIndex: 1 },
  { id: 3, leftPercent: 14, sizePx: 5, durationSec: 21, delaySec: -11, driftPx: 18, opacity: 0.62, colorIndex: 2 },
  { id: 4, leftPercent: 20, sizePx: 3, durationSec: 14, delaySec: -4, driftPx: -12, opacity: 0.5, colorIndex: 3 },
  { id: 5, leftPercent: 26, sizePx: 4, durationSec: 19, delaySec: -9, driftPx: 14, opacity: 0.6, colorIndex: 0 },
  { id: 6, leftPercent: 31, sizePx: 5, durationSec: 22, delaySec: -14, driftPx: -16, opacity: 0.55, colorIndex: 1 },
  { id: 7, leftPercent: 37, sizePx: 3, durationSec: 13, delaySec: -3, driftPx: 12, opacity: 0.46, colorIndex: 2 },
  { id: 8, leftPercent: 43, sizePx: 4, durationSec: 17, delaySec: -8, driftPx: -18, opacity: 0.64, colorIndex: 3 },
  { id: 9, leftPercent: 49, sizePx: 5, durationSec: 20, delaySec: -12, driftPx: 15, opacity: 0.52, colorIndex: 0 },
  { id: 10, leftPercent: 54, sizePx: 3, durationSec: 15, delaySec: -1, driftPx: -10, opacity: 0.65, colorIndex: 1 },
  { id: 11, leftPercent: 60, sizePx: 4, durationSec: 18, delaySec: -7, driftPx: 18, opacity: 0.5, colorIndex: 2 },
  { id: 12, leftPercent: 66, sizePx: 5, durationSec: 23, delaySec: -15, driftPx: -14, opacity: 0.58, colorIndex: 3 },
  { id: 13, leftPercent: 72, sizePx: 3, durationSec: 14, delaySec: -5, driftPx: 12, opacity: 0.45, colorIndex: 0 },
  { id: 14, leftPercent: 77, sizePx: 4, durationSec: 16, delaySec: -10, driftPx: -16, opacity: 0.62, colorIndex: 1 },
  { id: 15, leftPercent: 83, sizePx: 5, durationSec: 21, delaySec: -13, driftPx: 14, opacity: 0.54, colorIndex: 2 },
  { id: 16, leftPercent: 88, sizePx: 3, durationSec: 13, delaySec: -2, driftPx: -12, opacity: 0.6, colorIndex: 3 },
  { id: 17, leftPercent: 93, sizePx: 4, durationSec: 19, delaySec: -8, driftPx: 16, opacity: 0.5, colorIndex: 0 },
  { id: 18, leftPercent: 97, sizePx: 4, durationSec: 17, delaySec: -11, driftPx: -14, opacity: 0.56, colorIndex: 1 }
];

// 8 bông tuyết 6 cánh SVG xoay nhẹ khi rơi (10px - 14px, opacity 0.60)
const SVG_SNOWFLAKES: SnowflakeSvgSpec[] = [
  { id: 101, leftPercent: 7, sizePx: 11, durationSec: 20, delaySec: -3, driftPx: 22, opacity: 0.6, colorIndex: 0 },
  { id: 102, leftPercent: 19, sizePx: 13, durationSec: 24, delaySec: -11, driftPx: -20, opacity: 0.6, colorIndex: 3 },
  { id: 103, leftPercent: 33, sizePx: 10, durationSec: 18, delaySec: -6, driftPx: 18, opacity: 0.6, colorIndex: 1 },
  { id: 104, leftPercent: 46, sizePx: 14, durationSec: 26, delaySec: -15, driftPx: -24, opacity: 0.6, colorIndex: 0 },
  { id: 105, leftPercent: 59, sizePx: 12, durationSec: 21, delaySec: -8, driftPx: 20, opacity: 0.6, colorIndex: 3 },
  { id: 106, leftPercent: 71, sizePx: 10, durationSec: 19, delaySec: -2, driftPx: -18, opacity: 0.6, colorIndex: 1 },
  { id: 107, leftPercent: 84, sizePx: 13, durationSec: 25, delaySec: -13, driftPx: 22, opacity: 0.6, colorIndex: 0 },
  { id: 108, leftPercent: 94, sizePx: 11, durationSec: 22, delaySec: -9, driftPx: -16, opacity: 0.6, colorIndex: 3 }
];

// 5 hướng bay tỏa cố định quanh con trỏ chuột khi click
const BURST_VECTORS = [
  { dx: -18, dy: -16, rot: -45 },
  { dx: 18, dy: -15, rot: 45 },
  { dx: 0, dy: -24, rot: 0 },
  { dx: -20, dy: 10, rot: -90 },
  { dx: 20, dy: 10, rot: 90 }
];

// Danh sách bóng đèn nháy dọc sợi dây Fairy Lights (20 bóng cách đều trên viewBox 1200)
const FAIRY_BULBS = Array.from({ length: 20 }, (_, i) => {
  const x = 30 + i * 60;
  // Tính độ võng nhẹ theo đường dây uốn lượn
  const waveOffset = i % 2 === 0 ? 9 : 13;
  const palette = ["#F59E0B", "#EF4444", "#10B981", "#38BDF8"];
  return {
    id: i,
    x,
    y: waveOffset,
    color: palette[i % palette.length],
    delaySec: (i % 4) * 0.55
  };
});

const SEASONAL_KEYFRAMES_CSS = `
@keyframes tctSnowFall {
  0% {
    transform: translate3d(0, -10vh, 0) rotate(0deg);
  }
  50% {
    transform: translate3d(var(--tct-drift, 16px), 50vh, 0) rotate(180deg);
  }
  100% {
    transform: translate3d(0, 108vh, 0) rotate(360deg);
  }
}

@keyframes tctSleighGlide {
  0% {
    transform: translate3d(-260px, 0, 0);
    opacity: 0;
  }
  6% {
    opacity: 0.88;
  }
  50% {
    transform: translate3d(50vw, 4px, 0);
    opacity: 0.88;
  }
  94% {
    opacity: 0.88;
  }
  100% {
    transform: translate3d(calc(100vw + 260px), -2px, 0);
    opacity: 0;
  }
}

@keyframes tctTwinkle {
  0%, 100% {
    opacity: 0.35;
    transform: scale(0.88);
  }
  50% {
    opacity: 1;
    transform: scale(1.12);
  }
}

@keyframes tctBurstOut {
  0% {
    opacity: 0.95;
    transform: translate3d(0, 0, 0) scale(0.6) rotate(0deg);
  }
  65% {
    opacity: 0.8;
  }
  100% {
    opacity: 0;
    transform: translate3d(var(--tct-bx, 0px), var(--tct-by, -16px), 0) scale(1.1) rotate(var(--tct-brot, 45deg));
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
 * 1. SLOT LOGO: Mũ Noel đỏ trầm viền bông trắng & quả chuông/bông tuyết nhỏ ở chóp mũ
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
        {/* Thân mũ Noel đỏ trầm */}
        <path
          d="M5 18.2C6.3 10.2 12 6 19.2 6.8C21.2 7 22.8 8.4 23.6 10.3C20.8 10.2 18.4 11.4 17.5 13.8C16.8 15.6 16.5 17 16.3 18.2H5Z"
          fill="#DC2626"
          stroke="#991B1B"
          strokeWidth="1.15"
          strokeLinejoin="round"
        />
        {/* Đường nhấn ánh sáng mềm trên thân mũ */}
        <path
          d="M8.5 15.5C9.4 11.8 12.2 9.4 15.8 9"
          stroke="#FCA5A5"
          strokeWidth="0.9"
          strokeLinecap="round"
          opacity="0.7"
        />
        {/* Quả chuông / bông tuyết trắng ở chóp mũ */}
        <circle cx="23.4" cy="10.6" r="2.7" fill="#FFFFFF" stroke="#CBD5E1" strokeWidth="0.95" />
        <circle cx="23.4" cy="10.6" r="1" fill="#F59E0B" />
        {/* Viền bông trắng mềm mại ở đáy mũ */}
        <path
          d="M3.5 19.2C3.5 17.8 4.6 17 5.8 17.2C6.6 16.4 8.2 16.4 9 17.2C9.9 16.4 11.5 16.4 12.4 17.2C13.3 16.5 14.8 16.6 15.6 17.3C16.9 17.1 18 18 18 19.3C18 20.6 16.9 21.5 15.6 21.5H5.8C4.5 21.5 3.5 20.5 3.5 19.2Z"
          fill="#FFFFFF"
          stroke="#CBD5E1"
          strokeWidth="0.95"
          strokeLinejoin="round"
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
 * 2. SLOT HEADER WORKSPACE: Huy hiệu vector tĩnh siêu gọn (cao 18px)
 * Đặt cạnh tiêu đề trong LessonWorkspaceView.tsx và PracticeExamWorkspace.tsx
 */
export function SeasonalHeaderAccent() {
  if (ACTIVE_SEASON === "none") return null;

  if (ACTIVE_SEASON === "christmas") {
    return (
      <span
        className="inline-flex items-center gap-1 shrink-0 select-none px-1.5 py-0.5 rounded-md bg-[#F8FAFC] border border-slate-200/90"
        title="Chúc mừng Giáng sinh"
      >
        {/* Cây thông Noel mini cao 18px */}
        <svg viewBox="0 0 20 20" fill="none" aria-hidden="true" className="w-[18px] h-[18px]">
          <path
            d="M10 2.5L14 8H11.8L15.2 12.8H12.4L16 16.8H4L7.6 12.8H4.8L8.2 8H6L10 2.5Z"
            fill="#15803D"
            fillOpacity="0.16"
            stroke="#15803D"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          <path d="M10 16.8V18.8" stroke="#92400E" strokeWidth="1.5" strokeLinecap="round" />
          <circle cx="10" cy="2.3" r="1.15" fill="#F59E0B" />
          <circle cx="8.6" cy="11.2" r="0.9" fill="#DC2626" />
          <circle cx="11.6" cy="14.2" r="0.9" fill="#1D4ED8" />
        </svg>
        {/* Hộp quà nhỏ */}
        <svg viewBox="0 0 18 18" fill="none" aria-hidden="true" className="w-[16px] h-[16px]">
          <rect
            x="3"
            y="7.5"
            width="12"
            height="8"
            rx="1.5"
            fill="#DC2626"
            fillOpacity="0.12"
            stroke="#DC2626"
            strokeWidth="1.2"
          />
          <path d="M2.5 7.5H15.5" stroke="#DC2626" strokeWidth="1.2" strokeLinecap="round" />
          <path d="M9 5.5V15.5" stroke="#1D4ED8" strokeWidth="1.2" />
          <path
            d="M9 5.5C7.6 3.5 5.4 4.2 6.2 5.7C6.8 6.8 8.3 6.5 9 5.5ZM9 5.5C10.4 3.5 12.6 4.2 11.8 5.7C11.2 6.8 9.7 6.5 9 5.5Z"
            stroke="#1D4ED8"
            strokeWidth="1.1"
            strokeLinejoin="round"
          />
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
 * 3. SLOT BANNER TỔNG QUAN: Thẻ chúc mừng Giáng sinh có dải tuyết trắng gợn sóng mỏng (6px)
 */
export function SeasonalGreetingBanner() {
  const [dismissed, setDismissed] = useState<boolean>(true);

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const isHidden =
        window.sessionStorage.getItem(STORAGE_BANNER_DISMISSED_KEY) === "true";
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
      className={`relative overflow-visible rounded-xl border px-4 py-2.5 flex items-center justify-between gap-3 text-xs ${config.bannerClass}`}
    >
      {/* Dải tuyết trắng gợn sóng mỏng (6px) phủ dọc mép trên thẻ (chỉ hiện mùa Giáng sinh) */}
      {ACTIVE_SEASON === "christmas" && (
        <svg
          viewBox="0 0 400 6"
          preserveAspectRatio="none"
          aria-hidden="true"
          className="absolute -top-[1px] left-3 right-3 w-[calc(100%-24px)] h-[6px] pointer-events-none select-none"
        >
          <path
            d="M0 0H400V2.2C388 5.2 374 5.2 362 2.4C350 0.4 338 5.4 324 3.2C310 1 296 5.5 282 2.6C268 0.5 254 5.2 240 2.8C226 0.8 212 5.4 198 2.6C184 0.4 170 5.4 156 3C142 0.8 128 5.2 114 2.6C100 0.4 86 5.5 72 2.8C58 0.6 44 5.2 30 2.5C18 0.5 8 4.4 0 2.2V0Z"
            fill="#FFFFFF"
            stroke="#E0F2FE"
            strokeWidth="0.6"
          />
        </svg>
      )}

      <div className="flex items-center gap-2.5 min-w-0">
        {ACTIVE_SEASON === "christmas" ? (
          <span className="inline-flex items-center gap-1 shrink-0 select-none">
            {/* Cây thông Noel & Hộp quà xinh xắn */}
            <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className="w-5 h-5">
              <path
                d="M11 3L15.5 9H13L16.8 14.2H13.8L17.5 18.8H4.5L8.2 14.2H5.2L9 9H6.5L11 3Z"
                fill="#15803D"
                fillOpacity="0.18"
                stroke="#15803D"
                strokeWidth="1.35"
                strokeLinejoin="round"
              />
              <path d="M11 18.8V21" stroke="#92400E" strokeWidth="1.6" strokeLinecap="round" />
              <circle cx="11" cy="2.6" r="1.3" fill="#F59E0B" />
              <circle cx="9.2" cy="12" r="1" fill="#EF4444" />
              <circle cx="12.6" cy="15.5" r="1" fill="#1D4ED8" />
              {/* Hộp quà mini cạnh gốc cây */}
              <rect
                x="15.5"
                y="15.5"
                width="6.5"
                height="5.5"
                rx="1"
                fill="#FEE2E2"
                stroke="#DC2626"
                strokeWidth="1.1"
              />
              <path d="M18.75 15.5V21M15.5 18.2H22" stroke="#1D4ED8" strokeWidth="1" />
            </svg>
          </span>
        ) : (
          <span className="shrink-0 text-sm leading-none" aria-hidden="true">
            {config.emoji}
          </span>
        )}
        <p className="font-medium leading-snug text-slate-700">{config.greeting}</p>
      </div>

      <button
        type="button"
        onClick={handleDismiss}
        aria-label="Ẩn thông báo mùa lễ hội"
        title="Ẩn thông báo này"
        className="p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-white/90 transition-colors shrink-0 cursor-pointer"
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
 * Lớp 1: Dải đèn nháy Giáng sinh (Fairy Lights) sát mép dưới Header
 */
function FairyLightsStrip() {
  return (
    <div className="fixed top-[54px] left-0 md:left-60 right-0 h-5 overflow-hidden pointer-events-none select-none">
      <svg
        viewBox="0 0 1200 20"
        preserveAspectRatio="none"
        aria-hidden="true"
        className="w-full h-full"
      >
        {/* Sợi dây đèn uốn lượn mảnh màu xám xanh */}
        <path
          d="M0 3 Q 30 10, 60 4 T 120 4 T 180 4 T 240 4 T 300 4 T 360 4 T 420 4 T 480 4 T 540 4 T 600 4 T 660 4 T 720 4 T 780 4 T 840 4 T 900 4 T 960 4 T 1020 4 T 1080 4 T 1140 4 T 1200 4"
          fill="none"
          stroke="#94A3B8"
          strokeWidth="1.1"
          opacity="0.7"
        />

        {/* Các bóng đèn mini chớp sáng dịu nhẹ luân phiên */}
        {FAIRY_BULBS.map((bulb) => (
          <g key={bulb.id}>
            <line
              x1={bulb.x}
              y1={5}
              x2={bulb.x}
              y2={bulb.y - 2}
              stroke="#94A3B8"
              strokeWidth="0.9"
              opacity="0.75"
            />
            <circle
              cx={bulb.x}
              cy={bulb.y}
              r="3.2"
              fill={bulb.color}
              style={{
                transformOrigin: `${bulb.x}px ${bulb.y}px`,
                animationName: "tctTwinkle",
                animationDuration: "2.4s",
                animationDelay: `${bulb.delaySec}s`,
                animationTimingFunction: "ease-in-out",
                animationIterationCount: "infinite"
              }}
            />
            <circle
              cx={bulb.x}
              cy={bulb.y}
              r="5.5"
              fill={bulb.color}
              opacity="0.2"
              style={{
                transformOrigin: `${bulb.x}px ${bulb.y}px`,
                animationName: "tctTwinkle",
                animationDuration: "2.4s",
                animationDelay: `${bulb.delaySec}s`,
                animationTimingFunction: "ease-in-out",
                animationIterationCount: "infinite"
              }}
            />
          </g>
        ))}
      </svg>
    </div>
  );
}

/**
 * Lớp 2: Vector SVG đoàn xe Tuần lộc & Ông già Noel + 3 ngôi sao vàng nhấp nháy phía đuôi
 */
function ReindeerSleighSvg() {
  return (
    <svg
      viewBox="0 0 248 44"
      fill="none"
      aria-hidden="true"
      className="h-[34px] w-auto select-none"
    >
      {/* 3 ngôi sao vàng nhỏ nhấp nháy phía đuôi xe */}
      <g>
        <path
          d="M8 22L9.2 24.4L11.8 24.8L9.9 26.5L10.4 29L8 27.7L5.6 29L6.1 26.5L4.2 24.8L6.8 24.4L8 22Z"
          fill="#F59E0B"
          style={{
            transformOrigin: "8px 25.5px",
            animation: "tctTwinkle 1.8s ease-in-out infinite"
          }}
        />
        <path
          d="M19 15L19.9 16.8L21.9 17.1L20.4 18.4L20.8 20.3L19 19.3L17.2 20.3L17.6 18.4L16.1 17.1L18.1 16.8L19 15Z"
          fill="#FBBF24"
          style={{
            transformOrigin: "19px 17.6px",
            animation: "tctTwinkle 2.1s ease-in-out 0.4s infinite"
          }}
        />
        <path
          d="M23 28L23.8 29.5L25.4 29.8L24.2 30.8L24.5 32.4L23 31.6L21.5 32.4L21.8 30.8L20.6 29.8L22.2 29.5L23 28Z"
          fill="#F59E0B"
          style={{
            transformOrigin: "23px 30.2px",
            animation: "tctTwinkle 1.6s ease-in-out 0.8s infinite"
          }}
        />
      </g>

      {/* Dây cương mảnh nối 2 chú tuần lộc với xe trượt */}
      <path
        d="M98 25C121 29 142 26 164 23M168 23C184 24 196 23 211 21"
        stroke="#94A3B8"
        strokeWidth="0.95"
        strokeDasharray="2 2"
      />

      {/* Xe trượt tuyết & Ông già Noel */}
      <g transform="translate(26, 0)">
        <path
          d="M12 36H64C69 36 73 33.5 74 29.5"
          stroke="#1D4ED8"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
        <path d="M22 36V31M52 36V31" stroke="#1D4ED8" strokeWidth="1.3" strokeLinecap="round" />
        <path
          d="M16 20C16 27 20 31 28 31H56C63 31 67 27 68 22H44C39 22 36 25 30 25C23 25 20 22 16 20Z"
          fill="#DC2626"
          fillOpacity="0.16"
          stroke="#DC2626"
          strokeWidth="1.4"
          strokeLinejoin="round"
        />
        {/* Túi quà phía sau */}
        <path
          d="M21 23C19 18 22 13 27 13C32 13 35 17.5 33 23"
          fill="#15803D"
          fillOpacity="0.18"
          stroke="#15803D"
          strokeWidth="1.2"
        />
        {/* Ông già Noel đội mũ đỏ */}
        <circle cx="48" cy="14" r="3.4" fill="#FFFFFF" stroke="#64748B" strokeWidth="1.1" />
        <path
          d="M44.5 12.2C45.5 8.8 49.5 8 52.5 9.8"
          stroke="#DC2626"
          strokeWidth="1.65"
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
      <g transform="translate(138, 7)">
        <path
          d="M8 20C14 19 20 18 25 15L29 9C30 7.5 32 7.2 34 8L37 9.5C35.5 11.5 33.5 12 31.5 12L28 19C24 22 16 23 9 23Z"
          fill="#1D4ED8"
          fillOpacity="0.1"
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
      </g>

      {/* Tuần lộc 2 (dẫn đầu, mũi đỏ Rudolph) */}
      <g transform="translate(190, 5)">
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
        <circle cx="37.6" cy="9.6" r="1.45" fill="#DC2626" />
      </g>
    </svg>
  );
}

/**
 * Lớp 4: Cụm cảnh quan Giáng sinh thu nhỏ ở chân Sidebar Desktop (~90px x 42px)
 */
function SidebarMiniLandscape() {
  return (
    <div className="hidden md:block fixed left-3 bottom-[54px] pointer-events-none select-none">
      <svg
        viewBox="0 0 90 42"
        fill="none"
        aria-hidden="true"
        className="w-[90px] h-[42px]"
      >
        {/* Dải tuyết trắng mềm mại làm nền */}
        <path
          d="M4 39C14 34 28 33 44 35C60 37 74 34 86 38V41H4V39Z"
          fill="#FFFFFF"
          fillOpacity="0.88"
        />

        {/* Cây thông Noel 3 tầng */}
        <g>
          {/* Thân cây */}
          <rect x="26.5" y="31" width="5" height="6" rx="1" fill="#92400E" />
          {/* Tầng 3 (đáy) */}
          <path
            d="M29 19L41 32H17L29 19Z"
            fill="#15803D"
            stroke="#166534"
            strokeWidth="0.9"
            strokeLinejoin="round"
          />
          {/* Tầng 2 (giữa) */}
          <path
            d="M29 13L38.5 24H19.5L29 13Z"
            fill="#16A34A"
            stroke="#166534"
            strokeWidth="0.9"
            strokeLinejoin="round"
          />
          {/* Tầng 1 (đỉnh) */}
          <path
            d="M29 7.5L35.5 16.5H22.5L29 7.5Z"
            fill="#22C55E"
            stroke="#166534"
            strokeWidth="0.9"
            strokeLinejoin="round"
          />
          {/* Ngôi sao vàng trên đỉnh */}
          <path
            d="M29 2.5L30.2 5.1L33 5.5L31 7.4L31.5 10.2L29 8.8L26.5 10.2L27 7.4L25 5.5L27.8 5.1L29 2.5Z"
            fill="#F59E0B"
            stroke="#D97706"
            strokeWidth="0.6"
            strokeLinejoin="round"
          />
          {/* Quả châu nhỏ trang trí trên cây */}
          <circle cx="26.5" cy="21" r="1.2" fill="#EF4444" />
          <circle cx="32" cy="26.5" r="1.2" fill="#FBBF24" />
          <circle cx="25" cy="28.5" r="1.1" fill="#38BDF8" />
        </g>

        {/* Hộp quà 1 (đỏ - ruy băng vàng) */}
        <g>
          <rect
            x="45"
            y="27"
            width="12"
            height="10"
            rx="1.5"
            fill="#EF4444"
            stroke="#B91C1C"
            strokeWidth="0.8"
          />
          <path d="M51 27V37M45 31.8H57" stroke="#FDE047" strokeWidth="1.2" />
          <path
            d="M51 27C49.5 24.8 47.6 25.4 48.3 26.8M51 27C52.5 24.8 54.4 25.4 53.7 26.8"
            stroke="#FDE047"
            strokeWidth="1"
            strokeLinecap="round"
          />
        </g>

        {/* Hộp quà 2 (xanh dương - ruy băng trắng) */}
        <g>
          <rect
            x="60"
            y="29.5"
            width="10"
            height="8"
            rx="1.2"
            fill="#38BDF8"
            stroke="#0284C7"
            strokeWidth="0.8"
          />
          <path d="M65 29.5V37.5M60 33.5H70" stroke="#FFFFFF" strokeWidth="1.1" />
        </g>
      </svg>
    </div>
  );
}

/**
 * 4. SLOT DASHBOARD OVERLAY:
 * - Lớp hiệu ứng nền (z-[45], tự động nằm dưới các Modal/Workspace z-[100])
 * - 5 lớp Giáng sinh tinh tế: Đèn nháy viền Header, Tuần lộc lướt nhẹ,
 *   Tuyết đa tầng (18 tròn + 8 bông tuyết SVG), Cảnh quan chân Sidebar,
 *   và Hiệu ứng sao/tuyết tỏa nhẹ khi click chuột.
 * - Nút công tắc Bật/Tắt 1 chạm ở góc dưới phải (z-[60])
 */
export function SeasonalDashboardOverlay() {
  const { fxEnabled, toggleFx, mounted } = useSeasonalFxEnabled();
  const [bursts, setBursts] = useState<ClickBurstItem[]>([]);
  const burstIdRef = useRef<number>(1);
  const timersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  // Lớp 5: Lắng nghe sự kiện pointerdown để tạo 5 hạt tuyết/ngôi sao bay tỏa 550ms
  useEffect(() => {
    if (ACTIVE_SEASON === "none" || !mounted || !fxEnabled) return;

    const handlePointerDown = (e: PointerEvent) => {
      const id = burstIdRef.current++;
      const x = e.clientX;
      const y = e.clientY;

      setBursts((prev) => {
        const trimmed = prev.length >= 6 ? prev.slice(prev.length - 5) : prev;
        return [...trimmed, { id, x, y }];
      });

      const timer = setTimeout(() => {
        setBursts((prev) => prev.filter((item) => item.id !== id));
        timersRef.current.delete(timer);
      }, 560);

      timersRef.current.add(timer);
    };

    window.addEventListener("pointerdown", handlePointerDown, { passive: true });
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      timersRef.current.forEach((t) => clearTimeout(t));
      timersRef.current.clear();
    };
  }, [fxEnabled, mounted]);

  if (ACTIVE_SEASON === "none" || !mounted) return null;

  const config = SEASON_CONFIGS[ACTIVE_SEASON];

  return (
    <>
      <style>{SEASONAL_KEYFRAMES_CSS}</style>

      {/* LỚP HIỆU ỨNG NỀN DASHBOARD (Z-[45], TỰ ẨN DƯỚI PHÒNG HỌC / PHÒNG THI Z-[100]) */}
      {fxEnabled && (
        <div
          aria-hidden="true"
          className="fixed inset-0 pointer-events-none z-[45] overflow-hidden select-none"
        >
          {/* LỚP 1: Dải đèn nháy Giáng sinh (Fairy Lights) sát mép dưới Header */}
          {ACTIVE_SEASON === "christmas" && <FairyLightsStrip />}

          {/* LỚP 2: Đoàn xe Tuần lộc & Ông già Noel lướt dọc viền Header (top-[28px], chu kỳ 24s) */}
          {ACTIVE_SEASON === "christmas" && (
            <div
              className="fixed top-[28px] left-0 pointer-events-none"
              style={{
                animationName: "tctSleighGlide",
                animationDuration: "24s",
                animationTimingFunction: "linear",
                animationIterationCount: "infinite",
                willChange: "transform"
              }}
            >
              <ReindeerSleighSvg />
            </div>
          )}

          {/* LỚP 3A: 18 hạt tuyết tròn rơi chậm ở lớp nền (3px - 5px) */}
          {ROUND_SNOW_PARTICLES.map((p) => {
            const color = config.particleColors[p.colorIndex % config.particleColors.length];
            const styleVars = {
              left: `${p.leftPercent}%`,
              top: "-16px",
              width: p.sizePx,
              height: p.sizePx,
              backgroundColor: color,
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
              <span
                key={p.id}
                className="absolute block rounded-full"
                style={styleVars}
              />
            );
          })}

          {/* LỚP 3B: 8 bông tuyết 6 cánh SVG xoay nhẹ khi rơi (10px - 14px) */}
          {SVG_SNOWFLAKES.map((sf) => {
            const color = config.particleColors[sf.colorIndex % config.particleColors.length];
            const styleVars = {
              left: `${sf.leftPercent}%`,
              top: "-20px",
              opacity: sf.opacity,
              animationName: "tctSnowFall",
              animationDuration: `${sf.durationSec}s`,
              animationDelay: `${sf.delaySec}s`,
              animationTimingFunction: "linear",
              animationIterationCount: "infinite",
              willChange: "transform",
              ["--tct-drift" as string]: `${sf.driftPx}px`
            } as React.CSSProperties;

            return (
              <span key={sf.id} className="absolute block" style={styleVars}>
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  style={{ width: sf.sizePx, height: sf.sizePx }}
                >
                  {/* Bông tuyết 6 cánh nét mảnh */}
                  <path
                    d="M8 1V15M1.94 4.5L14.06 11.5M14.06 4.5L1.94 11.5"
                    stroke={color}
                    strokeWidth="1.15"
                    strokeLinecap="round"
                  />
                  <path
                    d="M6.5 2.8L8 4.2L9.5 2.8M6.5 13.2L8 11.8L9.5 13.2M2.8 6.8L4.7 6.1L4.2 4.2M13.2 9.2L11.3 9.9L11.8 11.8M11.8 4.2L11.3 6.1L13.2 6.8M4.2 11.8L4.7 9.9L2.8 9.2"
                    stroke={color}
                    strokeWidth="0.9"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </span>
            );
          })}

          {/* LỚP 4: Góc cảnh quan Giáng sinh thu nhỏ ở chân Sidebar Desktop */}
          {ACTIVE_SEASON === "christmas" && <SidebarMiniLandscape />}

          {/* LỚP 5: Hiệu ứng 5 hạt tuyết / ngôi sao bay tỏa khi click chuột (550ms) */}
          {bursts.map((burst) => (
            <div
              key={burst.id}
              className="fixed pointer-events-none"
              style={{ left: burst.x, top: burst.y }}
            >
              {BURST_VECTORS.map((vec, idx) => {
                const color = config.burstColors[idx % config.burstColors.length];
                const burstStyle = {
                  animationName: "tctBurstOut",
                  animationDuration: "550ms",
                  animationTimingFunction: "cubic-bezier(0.16, 1, 0.3, 1)",
                  animationFillMode: "forwards",
                  willChange: "transform, opacity",
                  ["--tct-bx" as string]: `${vec.dx}px`,
                  ["--tct-by" as string]: `${vec.dy}px`,
                  ["--tct-brot" as string]: `${vec.rot}deg`
                } as React.CSSProperties;

                return (
                  <span
                    key={idx}
                    className="absolute -left-[3px] -top-[3px] block"
                    style={burstStyle}
                  >
                    <svg viewBox="0 0 8 8" fill="none" className="w-[6px] h-[6px]">
                      {idx % 2 === 0 ? (
                        <path
                          d="M4 0.5V7.5M0.5 4H7.5M1.6 1.6L6.4 6.4M6.4 1.6L1.6 6.4"
                          stroke={color}
                          strokeWidth="1.1"
                          strokeLinecap="round"
                        />
                      ) : (
                        <path
                          d="M4 0.5L4.9 3.1L7.5 4L4.9 4.9L4 7.5L3.1 4.9L0.5 4L3.1 3.1L4 0.5Z"
                          fill={color}
                        />
                      )}
                    </svg>
                  </span>
                );
              })}
            </div>
          ))}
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
