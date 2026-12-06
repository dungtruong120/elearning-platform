"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";

/**
 * ============================================================================
 * CẤU HÌNH TRUNG TÂM CHỦ ĐỀ THEO MÙA (SWITCH 1 DÒNG DUY NHẤT)
 * Đổi giá trị `ACTIVE_SEASON` sang:
 *  - "christmas"   : Giáng sinh (Hộp quà bí ẩn mỗi ngày, đèn nháy + chuông/kẹo gậy,
 *                    đoàn 3 tuần lộc, tuyết đa tầng, cây thông + người tuyết chân Sidebar)
 *  - "tet"         : Tết Nguyên Đán
 *  - "exam_season" : Mùa thi THPT / HSA
 *  - "none"        : Tắt hoàn toàn toàn bộ hiệu ứng & huy hiệu mùa
 * ============================================================================
 */
export type SeasonKey = "christmas" | "tet" | "exam_season" | "none";
export const ACTIVE_SEASON: SeasonKey = "christmas";

const STORAGE_FX_KEY = "tct_seasonal_fx_enabled";
const STORAGE_BANNER_DISMISSED_KEY = "tct_seasonal_banner_dismissed";
const FX_CHANGE_EVENT = "tct-seasonal-fx-changed";

interface SeasonConfig {
  toggleOnLabel: string;
  toggleOffLabel: string;
  greeting: string;
  bannerBorderClass: string;
  particleColors: string[];
  burstColors: string[];
}

const SEASON_CONFIGS: Record<Exclude<SeasonKey, "none">, SeasonConfig> = {
  christmas: {
    toggleOnLabel: "Hiệu ứng Noel: Bật",
    toggleOffLabel: "Hiệu ứng Noel: Tắt",
    greeting:
      "Giáng sinh an lành — Chúc sĩ tử TCT giữ vững phong độ và bứt phá mục tiêu điểm số.",
    bannerBorderClass: "border-sky-200/90",
    particleColors: ["#93C5FD", "#BAE6FD", "#CBD5E1", "#7DD3FC"],
    burstColors: ["#38BDF8", "#1D4ED8", "#F59E0B", "#7DD3FC", "#60A5FA"]
  },
  tet: {
    toggleOnLabel: "Hiệu ứng Tết: Bật",
    toggleOffLabel: "Hiệu ứng Tết: Tắt",
    greeting:
      "Chúc mừng năm mới — Chúc sĩ tử TCT vạn sự hanh thông, thi đâu đỗ đó.",
    bannerBorderClass: "border-amber-200/90",
    particleColors: ["#FBBF24", "#FDA4AF", "#FDE68A", "#FB7185"],
    burstColors: ["#F59E0B", "#FB7185", "#FBBF24", "#F43F5E", "#FDE047"]
  },
  exam_season: {
    toggleOnLabel: "Hiệu ứng Mùa thi: Bật",
    toggleOffLabel: "Hiệu ứng Mùa thi: Tắt",
    greeting:
      "Chặng nước rút THPT và ĐGNL HSA — Bình tĩnh, tự tin, làm chủ từng câu hỏi.",
    bannerBorderClass: "border-blue-200/90",
    particleColors: ["#93C5FD", "#FCD34D", "#BFDBFE", "#CBD5E1"],
    burstColors: ["#1D4ED8", "#3B82F6", "#F59E0B", "#60A5FA", "#FBBF24"]
  }
};

// Kho lời chúc & mẹo ôn thi Toán 12 / ĐGNL HSA cho Hộp quà bí ẩn mỗi ngày (0 byte Egress)
const DAILY_MYSTERY_GIFTS: string[] = [
  "Quà hôm nay: Công thức tính nhanh thể tích tứ diện đều cạnh a là V = a³√2 / 12. Chúc bạn bứt phá điểm số!",
  "Quà hôm nay: Bán kính mặt cầu ngoại tiếp hình chóp đều cạnh bên b, chiều cao h là R = b² / (2h). Giữ vững phong độ nhé!",
  "Quà hôm nay: Tích phân từng phần ưu tiên đặt u theo thứ tự Nhất log, Nhì đa, Tam lượng, Tứ mũ. Làm bài thật chắc tay!",
  "Quà hôm nay: Trong Oxyz, khoảng cách từ điểm M(x₀;y₀;z₀) đến mặt phẳng (P): Ax+By+Cz+D=0 là |Ax₀+By₀+Cz₀+D| / √(A²+B²+C²).",
  "Quà hôm nay: Diện tích hình phẳng giới hạn bởi y = f(x), y = g(x) trên [a;b] là tích phân của |f(x) - g(x)| từ a đến b.",
  "Quà hôm nay: Đề ĐGNL HSA luôn ưu tiên đọc kỹ điều kiện xác định và đơn vị trước khi điền đáp số ngắn. Cố lên sĩ tử TCT!",
  "Quà hôm nay: Hàm bậc ba y = ax³ + bx² + cx + d có hai điểm cực trị khi và chỉ khi b² - 3ac > 0. Chúc bạn ôn tập hiệu quả!",
  "Quà hôm nay: Phương trình mặt cầu tâm I(a;b;c) bán kính R là (x-a)² + (y-b)² + (z-c)² = R². Đừng quên đổi dấu tọa độ tâm!",
  "Quà hôm nay: Với cấp số cộng, uₙ = u₁ + (n - 1)d và tổng Sₙ = n(u₁ + uₙ)/2. Ôn chắc nền tảng để ăn trọn điểm dễ!",
  "Quà hôm nay: Xác suất có điều kiện P(A|B) = P(A ∩ B) / P(B). Kẻ sơ đồ cây giúp giải cực nhanh câu xác suất thực tế!",
  "Quà hôm nay: Đường tiệm cận xiên y = ax + b của phân thức bậc 2 trên bậc 1 tìm cực nhanh bằng phép chia đa thức. Chúc bạn học tốt!",
  "Quà hôm nay: Mẹo thi Trắc nghiệm Đúng/Sai: kiểm tra kỹ từng mệnh đề độc lập, vì 4/4 ý đúng mới trọn 1.0 điểm tối đa!"
];

function getTodayDateKey(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function getGiftIndexForDate(dateKey: string): number {
  let hash = 0;
  for (let i = 0; i < dateKey.length; i++) {
    hash = (hash * 31 + dateKey.charCodeAt(i)) % DAILY_MYSTERY_GIFTS.length;
  }
  return Math.abs(hash) % DAILY_MYSTERY_GIFTS.length;
}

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
}

interface ClickBurstItem {
  id: number;
  x: number;
  y: number;
}

// 20 hạt tuyết tròn lớp nền (3px - 5px)
const ROUND_SNOW_PARTICLES: RoundSnowSpec[] = [
  { id: 1, leftPercent: 2, sizePx: 4, durationSec: 15, delaySec: -2, driftPx: 16, opacity: 0.56, colorIndex: 0 },
  { id: 2, leftPercent: 7, sizePx: 3, durationSec: 18, delaySec: -6, driftPx: -14, opacity: 0.48, colorIndex: 1 },
  { id: 3, leftPercent: 12, sizePx: 5, durationSec: 21, delaySec: -11, driftPx: 18, opacity: 0.6, colorIndex: 2 },
  { id: 4, leftPercent: 17, sizePx: 3, durationSec: 14, delaySec: -4, driftPx: -12, opacity: 0.5, colorIndex: 3 },
  { id: 5, leftPercent: 22, sizePx: 4, durationSec: 19, delaySec: -9, driftPx: 14, opacity: 0.58, colorIndex: 0 },
  { id: 6, leftPercent: 27, sizePx: 5, durationSec: 22, delaySec: -14, driftPx: -16, opacity: 0.54, colorIndex: 1 },
  { id: 7, leftPercent: 32, sizePx: 3, durationSec: 13, delaySec: -3, driftPx: 12, opacity: 0.46, colorIndex: 2 },
  { id: 8, leftPercent: 37, sizePx: 4, durationSec: 17, delaySec: -8, driftPx: -18, opacity: 0.62, colorIndex: 3 },
  { id: 9, leftPercent: 42, sizePx: 5, durationSec: 20, delaySec: -12, driftPx: 15, opacity: 0.52, colorIndex: 0 },
  { id: 10, leftPercent: 47, sizePx: 3, durationSec: 15, delaySec: -1, driftPx: -10, opacity: 0.64, colorIndex: 1 },
  { id: 11, leftPercent: 52, sizePx: 4, durationSec: 18, delaySec: -7, driftPx: 18, opacity: 0.5, colorIndex: 2 },
  { id: 12, leftPercent: 57, sizePx: 5, durationSec: 23, delaySec: -15, driftPx: -14, opacity: 0.56, colorIndex: 3 },
  { id: 13, leftPercent: 62, sizePx: 3, durationSec: 14, delaySec: -5, driftPx: 12, opacity: 0.46, colorIndex: 0 },
  { id: 14, leftPercent: 67, sizePx: 4, durationSec: 16, delaySec: -10, driftPx: -16, opacity: 0.6, colorIndex: 1 },
  { id: 15, leftPercent: 72, sizePx: 5, durationSec: 21, delaySec: -13, driftPx: 14, opacity: 0.54, colorIndex: 2 },
  { id: 16, leftPercent: 77, sizePx: 3, durationSec: 13, delaySec: -2, driftPx: -12, opacity: 0.58, colorIndex: 3 },
  { id: 17, leftPercent: 82, sizePx: 4, durationSec: 19, delaySec: -8, driftPx: 16, opacity: 0.5, colorIndex: 0 },
  { id: 18, leftPercent: 87, sizePx: 5, durationSec: 17, delaySec: -11, driftPx: -14, opacity: 0.55, colorIndex: 1 },
  { id: 19, leftPercent: 92, sizePx: 3, durationSec: 15, delaySec: -4, driftPx: 12, opacity: 0.6, colorIndex: 2 },
  { id: 20, leftPercent: 97, sizePx: 4, durationSec: 20, delaySec: -9, driftPx: -15, opacity: 0.52, colorIndex: 3 }
];

// 10 bông tuyết 6 cánh SVG xanh băng dịu (#7DD3FC) xoay nhẹ khi rơi (opacity 0.60)
const SVG_SNOWFLAKES: SnowflakeSvgSpec[] = [
  { id: 101, leftPercent: 5, sizePx: 11, durationSec: 20, delaySec: -3, driftPx: 22, opacity: 0.6 },
  { id: 102, leftPercent: 15, sizePx: 13, durationSec: 24, delaySec: -11, driftPx: -20, opacity: 0.6 },
  { id: 103, leftPercent: 25, sizePx: 10, durationSec: 18, delaySec: -6, driftPx: 18, opacity: 0.6 },
  { id: 104, leftPercent: 36, sizePx: 14, durationSec: 26, delaySec: -15, driftPx: -24, opacity: 0.6 },
  { id: 105, leftPercent: 46, sizePx: 12, durationSec: 21, delaySec: -8, driftPx: 20, opacity: 0.6 },
  { id: 106, leftPercent: 56, sizePx: 11, durationSec: 19, delaySec: -2, driftPx: -18, opacity: 0.6 },
  { id: 107, leftPercent: 66, sizePx: 13, durationSec: 25, delaySec: -13, driftPx: 22, opacity: 0.6 },
  { id: 108, leftPercent: 76, sizePx: 10, durationSec: 22, delaySec: -9, driftPx: -16, opacity: 0.6 },
  { id: 109, leftPercent: 86, sizePx: 12, durationSec: 23, delaySec: -5, driftPx: 19, opacity: 0.6 },
  { id: 110, leftPercent: 95, sizePx: 11, durationSec: 20, delaySec: -12, driftPx: -18, opacity: 0.6 }
];

// 5 hướng bay tỏa quanh điểm click chuột (7px)
const BURST_VECTORS = [
  { dx: -19, dy: -16, rot: -45 },
  { dx: 19, dy: -15, rot: 45 },
  { dx: 0, dy: -24, rot: 0 },
  { dx: -20, dy: 11, rot: -90 },
  { dx: 20, dy: 11, rot: 90 }
];

// 20 bóng đèn nháy dọc dây Fairy Lights trên viewBox 1200
const FAIRY_BULBS = Array.from({ length: 20 }, (_, i) => {
  const x = 30 + i * 60;
  const y = i % 2 === 0 ? 9 : 13;
  const palette = ["#F59E0B", "#EF4444", "#10B981", "#38BDF8"];
  return {
    id: i,
    x,
    y,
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
    transform: translate3d(-310px, 0, 0);
    opacity: 0;
  }
  6% {
    opacity: 0.9;
  }
  50% {
    transform: translate3d(50vw, 4px, 0);
    opacity: 0.9;
  }
  94% {
    opacity: 0.9;
  }
  100% {
    transform: translate3d(calc(100vw + 310px), -2px, 0);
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

@keyframes tctGiftWiggle {
  0%, 82%, 100% {
    transform: translate3d(0, 0, 0) rotate(0deg);
  }
  86% {
    transform: translate3d(0, -1px, 0) rotate(-7deg);
  }
  90% {
    transform: translate3d(0, -1px, 0) rotate(7deg);
  }
  94% {
    transform: translate3d(0, 0, 0) rotate(-4deg);
  }
  97% {
    transform: translate3d(0, 0, 0) rotate(3deg);
  }
}

@keyframes tctSnowmanWave {
  0%, 100% {
    transform: rotate(0deg);
  }
  50% {
    transform: rotate(-16deg);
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
 * 1. SLOT LOGO: Mũ Noel đỏ trầm viền bông trắng & quả chuông nhỏ ở chóp mũ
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
        <path
          d="M5 18.2C6.3 10.2 12 6 19.2 6.8C21.2 7 22.8 8.4 23.6 10.3C20.8 10.2 18.4 11.4 17.5 13.8C16.8 15.6 16.5 17 16.3 18.2H5Z"
          fill="#DC2626"
          stroke="#991B1B"
          strokeWidth="1.15"
          strokeLinejoin="round"
        />
        <path
          d="M8.5 15.5C9.4 11.8 12.2 9.4 15.8 9"
          stroke="#FCA5A5"
          strokeWidth="0.9"
          strokeLinecap="round"
          opacity="0.7"
        />
        <circle cx="23.4" cy="10.6" r="2.7" fill="#FFFFFF" stroke="#CBD5E1" strokeWidth="0.95" />
        <circle cx="23.4" cy="10.6" r="1.05" fill="#F59E0B" />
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
 * 3. SLOT BANNER TỔNG QUAN: Tích hợp Hộp quà bí ẩn hàng ngày (Daily Christmas Mystery Box)
 */
export function SeasonalGreetingBanner() {
  const [dismissed, setDismissed] = useState<boolean>(true);
  const [giftOpened, setGiftOpened] = useState<boolean>(false);
  const [giftMessage, setGiftMessage] = useState<string>("");
  const [showGiftBurst, setShowGiftBurst] = useState<boolean>(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const isHidden =
        window.sessionStorage.getItem(STORAGE_BANNER_DISMISSED_KEY) === "true";
      setDismissed(isHidden);

      const todayKey = getTodayDateKey();
      const storageGiftKey = `tct_xmas_gift_opened_${todayKey}`;
      const savedGift = window.localStorage.getItem(storageGiftKey);
      if (savedGift) {
        setGiftOpened(true);
        setGiftMessage(
          savedGift === "1"
            ? DAILY_MYSTERY_GIFTS[getGiftIndexForDate(todayKey)]
            : savedGift
        );
      }
    } catch {
      setDismissed(false);
    }
  }, []);

  if (ACTIVE_SEASON === "none" || dismissed) return null;

  const config = SEASON_CONFIGS[ACTIVE_SEASON];

  const handleOpenMysteryGift = () => {
    if (giftOpened) return;
    const todayKey = getTodayDateKey();
    const storageGiftKey = `tct_xmas_gift_opened_${todayKey}`;
    const chosenMsg = DAILY_MYSTERY_GIFTS[getGiftIndexForDate(todayKey)];

    setGiftOpened(true);
    setGiftMessage(chosenMsg);
    setShowGiftBurst(true);

    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(storageGiftKey, chosenMsg);
      } catch {}
    }

    setTimeout(() => {
      setShowGiftBurst(false);
    }, 620);
  };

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
      className={`relative overflow-visible rounded-xl bg-white border ${config.bannerBorderClass} px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-700`}
    >
      {/* Dải tuyết trắng gợn sóng mỏng (6px) phủ dọc mép trên cùng của thẻ */}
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

      {/* BÊN TRÁI: MINH HỌA VECTOR CÂY THÔNG + NGƯỜI TUYẾT MINI & LỜI CHÚC */}
      <div className="flex items-center gap-3 min-w-0 flex-1">
        {ACTIVE_SEASON === "christmas" && (
          <svg
            viewBox="0 0 44 26"
            fill="none"
            aria-hidden="true"
            className="w-11 h-6 shrink-0 select-none"
          >
            {/* Cây thông Noel mini */}
            <path
              d="M12 2.5L17 9.5H14.2L18.4 15.5H15L19.5 21H4.5L9 15.5H5.6L9.8 9.5H7L12 2.5Z"
              fill="#15803D"
              fillOpacity="0.18"
              stroke="#15803D"
              strokeWidth="1.2"
              strokeLinejoin="round"
            />
            <path d="M12 21V24" stroke="#92400E" strokeWidth="1.5" strokeLinecap="round" />
            <circle cx="12" cy="2.2" r="1.2" fill="#F59E0B" />
            <circle cx="10.2" cy="13.5" r="0.9" fill="#DC2626" />
            <circle cx="13.8" cy="17.5" r="0.9" fill="#1D4ED8" />

            {/* Người tuyết mini đứng cạnh */}
            <circle cx="31.5" cy="18.2" r="5" fill="#F8FAFC" stroke="#94A3B8" strokeWidth="1.1" />
            <circle cx="31.5" cy="10.6" r="3.4" fill="#FFFFFF" stroke="#94A3B8" strokeWidth="1.1" />
            {/* Mũ len xanh */}
            <path
              d="M28.6 8.2C29.2 5.8 33.8 5.8 34.4 8.2H28.6Z"
              fill="#1D4ED8"
            />
            <circle cx="31.5" cy="5.5" r="1" fill="#FFFFFF" stroke="#94A3B8" strokeWidth="0.6" />
            {/* Mắt & Mũi cà rốt & Khăn choàng đỏ */}
            <circle cx="30.4" cy="10.2" r="0.55" fill="#1E293B" />
            <circle cx="32.6" cy="10.2" r="0.55" fill="#1E293B" />
            <path d="M31.5 11.1L33.8 11.5" stroke="#F97316" strokeWidth="1.1" strokeLinecap="round" />
            <path d="M28.8 13.6H34.2" stroke="#DC2626" strokeWidth="1.5" strokeLinecap="round" />
            <path d="M33.2 13.6L34.4 16.2" stroke="#DC2626" strokeWidth="1.2" strokeLinecap="round" />
          </svg>
        )}

        <div className="min-w-0 space-y-0.5">
          <p className="font-medium leading-snug text-slate-700">{config.greeting}</p>
          {ACTIVE_SEASON === "christmas" && giftOpened && giftMessage && (
            <p className="text-[11px] font-semibold text-[#1D4ED8] leading-snug">
              {giftMessage}
            </p>
          )}
        </div>
      </div>

      {/* BÊN PHẢI: HỘP QUÀ BÍ ẨN MỖI NGÀY + NÚT ĐÓNG */}
      <div className="flex items-center gap-2.5 shrink-0">
        {ACTIVE_SEASON === "christmas" && (
          <button
            type="button"
            onClick={handleOpenMysteryGift}
            disabled={giftOpened}
            title={
              giftOpened
                ? "Bạn đã mở hộp quà hôm nay"
                : "Bấm để mở hộp quà bí ẩn hôm nay"
            }
            className={`relative inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition cursor-pointer ${
              giftOpened
                ? "bg-[#F8FAFC] border-slate-200/90 text-slate-500 cursor-default"
                : "bg-blue-50/70 hover:bg-blue-50 border-blue-200/90 text-[#1D4ED8]"
            }`}
          >
            {/* Pháo hoa tuyết bung quanh hộp quà khi vừa mở */}
            {showGiftBurst && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute left-4 top-3 z-20"
              >
                {BURST_VECTORS.map((vec, idx) => (
                  <span
                    key={idx}
                    className="absolute -left-[3px] -top-[3px] block"
                    style={
                      {
                        animationName: "tctBurstOut",
                        animationDuration: "580ms",
                        animationTimingFunction: "cubic-bezier(0.16, 1, 0.3, 1)",
                        animationFillMode: "forwards",
                        ["--tct-bx" as string]: `${vec.dx}px`,
                        ["--tct-by" as string]: `${vec.dy}px`,
                        ["--tct-brot" as string]: `${vec.rot}deg`
                      } as React.CSSProperties
                    }
                  >
                    <svg viewBox="0 0 8 8" fill="none" className="w-[7px] h-[7px]">
                      <path
                        d="M4 0.5L4.9 3.1L7.5 4L4.9 4.9L4 7.5L3.1 4.9L0.5 4L3.1 3.1L4 0.5Z"
                        fill={config.burstColors[idx % config.burstColors.length]}
                      />
                    </svg>
                  </span>
                ))}
              </span>
            )}

            {/* Vector SVG Hộp quà Giáng sinh (w-7 h-7) */}
            <svg
              viewBox="0 0 28 28"
              fill="none"
              aria-hidden="true"
              className="w-7 h-7 shrink-0"
              style={
                !giftOpened
                  ? {
                      animation: "tctGiftWiggle 3.2s ease-in-out infinite",
                      transformOrigin: "14px 20px"
                    }
                  : undefined
              }
            >
              {/* Thân hộp quà */}
              <rect
                x="5"
                y="12"
                width="18"
                height="12"
                rx="2"
                fill={giftOpened ? "#F1F5F9" : "#FEE2E2"}
                stroke={giftOpened ? "#94A3B8" : "#DC2626"}
                strokeWidth="1.3"
              />
              {/* Ruy băng đứng */}
              <path
                d="M14 12V24"
                stroke={giftOpened ? "#64748B" : "#1D4ED8"}
                strokeWidth="2"
              />
              {/* Nắp hộp (nghiêng mở nếu đã bấm) */}
              <g
                transform={giftOpened ? "translate(2, -4) rotate(-14 14 10)" : undefined}
              >
                <rect
                  x="3.8"
                  y="8.5"
                  width="20.4"
                  height="4"
                  rx="1.2"
                  fill={giftOpened ? "#E2E8F0" : "#FECACA"}
                  stroke={giftOpened ? "#94A3B8" : "#DC2626"}
                  strokeWidth="1.2"
                />
                <path
                  d="M14 8.5C11.8 5.2 8.2 6.2 9.4 8.3C10.3 9.7 12.8 9.4 14 8.5ZM14 8.5C16.2 5.2 19.8 6.2 18.6 8.3C17.7 9.7 15.2 9.4 14 8.5Z"
                  stroke={giftOpened ? "#64748B" : "#1D4ED8"}
                  strokeWidth="1.25"
                  strokeLinejoin="round"
                />
              </g>
            </svg>

            <span className="whitespace-nowrap">
              {giftOpened ? "Đã mở quà hôm nay" : "Mở quà hôm nay"}
            </span>
          </button>
        )}

        <button
          type="button"
          onClick={handleDismiss}
          className="px-2 py-1 rounded-md text-[11px] font-medium text-slate-400 hover:text-slate-700 hover:bg-[#F8FAFC] transition-colors cursor-pointer"
        >
          Đóng
        </button>
      </div>
    </div>
  );
}

/**
 * Lớp 1: Dải đèn nháy Giáng sinh & 2 cụm Chuông vàng / Kẹo gậy treo sát mép dưới Header (top-[54px])
 */
function FairyLightsStrip() {
  return (
    <div className="fixed top-[54px] left-0 md:left-60 right-0 h-7 overflow-hidden pointer-events-none select-none">
      <svg
        viewBox="0 0 1200 28"
        preserveAspectRatio="none"
        aria-hidden="true"
        className="w-full h-full"
      >
        {/* Sợi dây đèn uốn lượn mảnh */}
        <path
          d="M0 3 Q 30 10, 60 4 T 120 4 T 180 4 T 240 4 T 300 4 T 360 4 T 420 4 T 480 4 T 540 4 T 600 4 T 660 4 T 720 4 T 780 4 T 840 4 T 900 4 T 960 4 T 1020 4 T 1080 4 T 1140 4 T 1200 4"
          fill="none"
          stroke="#94A3B8"
          strokeWidth="1.1"
          opacity="0.7"
        />

        {/* 20 bóng đèn mini chớp sáng dịu luân phiên */}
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
              r="3"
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
              r="5.2"
              fill={bulb.color}
              opacity="0.18"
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

        {/* Cụm 1 (x = 300): Chuông vàng & Kẹo gậy (Candy Cane) treo rủ nhẹ */}
        <g transform="translate(292, 5)">
          <line x1="8" y1="0" x2="8" y2="5" stroke="#94A3B8" strokeWidth="0.9" />
          {/* Chuông vàng */}
          <path
            d="M8 5C5.5 5 4 7.2 4 10.5L2.8 13.5H13.2L12 10.5C12 7.2 10.5 5 8 5Z"
            fill="#F59E0B"
            fillOpacity="0.85"
            stroke="#B45309"
            strokeWidth="0.8"
          />
          <circle cx="8" cy="14.5" r="1.2" fill="#B45309" />
          {/* Kẹo gậy Candy Cane mảnh bên cạnh */}
          <path
            d="M17 17V9.5C17 7.4 19.6 7.4 19.6 9.2"
            fill="none"
            stroke="#EF4444"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          <path
            d="M17 15.5V10.5"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="1.2"
            strokeDasharray="1.8 1.8"
          />
        </g>

        {/* Cụm 2 (x = 900): Chuông vàng & Kẹo gậy (Candy Cane) treo rủ nhẹ */}
        <g transform="translate(892, 5)">
          <line x1="8" y1="0" x2="8" y2="5" stroke="#94A3B8" strokeWidth="0.9" />
          <path
            d="M8 5C5.5 5 4 7.2 4 10.5L2.8 13.5H13.2L12 10.5C12 7.2 10.5 5 8 5Z"
            fill="#F59E0B"
            fillOpacity="0.85"
            stroke="#B45309"
            strokeWidth="0.8"
          />
          <circle cx="8" cy="14.5" r="1.2" fill="#B45309" />
          <path
            d="M17 17V9.5C17 7.4 19.6 7.4 19.6 9.2"
            fill="none"
            stroke="#EF4444"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          <path
            d="M17 15.5V10.5"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="1.2"
            strokeDasharray="1.8 1.8"
          />
        </g>
      </svg>
    </div>
  );
}

/**
 * Lớp 2: Vector SVG đoàn 3 chú Tuần lộc kéo xe Ông già Noel vẫy tay + dải sao tuyết lấp lánh
 */
function ReindeerSleighSvg() {
  return (
    <svg
      viewBox="0 0 304 44"
      fill="none"
      aria-hidden="true"
      className="h-[34px] w-auto select-none"
    >
      {/* Dải sao tuyết lấp lánh bay theo đuôi xe */}
      <g>
        <path
          d="M8 23L9.2 25.4L11.8 25.8L9.9 27.5L10.4 30L8 28.7L5.6 30L6.1 27.5L4.2 25.8L6.8 25.4L8 23Z"
          fill="#F59E0B"
          style={{
            transformOrigin: "8px 26.5px",
            animation: "tctTwinkle 1.8s ease-in-out infinite"
          }}
        />
        <path
          d="M19 14L19.9 15.8L21.9 16.1L20.4 17.4L20.8 19.3L19 18.3L17.2 19.3L17.6 17.4L16.1 16.1L18.1 15.8L19 14Z"
          fill="#7DD3FC"
          style={{
            transformOrigin: "19px 16.6px",
            animation: "tctTwinkle 2.1s ease-in-out 0.4s infinite"
          }}
        />
        <path
          d="M24 29L24.8 30.5L26.4 30.8L25.2 31.8L25.5 33.4L24 32.6L22.5 33.4L22.8 31.8L21.6 30.8L23.2 30.5L24 29Z"
          fill="#FBBF24"
          style={{
            transformOrigin: "24px 31.2px",
            animation: "tctTwinkle 1.6s ease-in-out 0.8s infinite"
          }}
        />
      </g>

      {/* Dây cương mảnh nối 3 chú tuần lộc với xe trượt */}
      <path
        d="M98 25C116 28 132 26 146 23M152 23C168 24 182 23 198 21M204 21C222 22 236 21 254 19"
        stroke="#94A3B8"
        strokeWidth="0.95"
        strokeDasharray="2 2"
      />

      {/* Xe trượt tuyết & Ông già Noel vẫy tay */}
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
        {/* Túi quà đầy ắp phía sau */}
        <path
          d="M20 23C18 17.5 21.5 12 27 12C32.5 12 36 17 34 23"
          fill="#15803D"
          fillOpacity="0.18"
          stroke="#15803D"
          strokeWidth="1.2"
        />
        <rect x="23" y="9.5" width="5" height="4.5" rx="0.8" fill="#F59E0B" fillOpacity="0.7" />
        {/* Ông già Noel đội mũ đỏ & vẫy tay */}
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
        {/* Cánh tay vẫy chào */}
        <path
          d="M52.5 18.5L58.5 13.5"
          stroke="#DC2626"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </g>

      {/* Tuần lộc 1 (sau) */}
      <g transform="translate(132, 8)">
        <path
          d="M8 20C14 19 20 18 25 15L29 9C30 7.5 32 7.2 34 8L37 9.5C35.5 11.5 33.5 12 31.5 12L28 19C24 22 16 23 9 23Z"
          fill="#1D4ED8"
          fillOpacity="0.09"
          stroke="#475569"
          strokeWidth="1.2"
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
          strokeWidth="1.15"
          strokeLinecap="round"
        />
      </g>

      {/* Tuần lộc 2 (giữa) */}
      <g transform="translate(188, 6)">
        <path
          d="M8 20C14 19 20 18 25 15L29 9C30 7.5 32 7.2 34 8L37 9.5C35.5 11.5 33.5 12 31.5 12L28 19C24 22 16 23 9 23Z"
          fill="#1D4ED8"
          fillOpacity="0.1"
          stroke="#475569"
          strokeWidth="1.2"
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
          strokeWidth="1.15"
          strokeLinecap="round"
        />
      </g>

      {/* Tuần lộc 3 (dẫn đầu — mũi đỏ Rudolph phát sáng nhẹ) */}
      <g transform="translate(244, 4)">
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
        {/* Mũi đỏ Rudolph phát sáng nhẹ */}
        <circle cx="37.6" cy="9.6" r="3" fill="#EF4444" opacity="0.26" />
        <circle cx="37.6" cy="9.6" r="1.5" fill="#DC2626" />
      </g>
    </svg>
  );
}

/**
 * Lớp 4: Cụm cảnh quan Noel mini ở nửa phải chân Sidebar Desktop (~76px x 38px)
 * Đặt tại left-[146px] bottom-[44px] để tuyệt đối không đè lên tên học sinh hay lớp bên trái
 */
function SidebarMiniLandscape() {
  return (
    <div className="hidden md:block fixed left-[146px] bottom-[44px] pointer-events-none select-none">
      <svg
        viewBox="0 0 76 38"
        fill="none"
        aria-hidden="true"
        className="w-[76px] h-[38px]"
      >
        {/* Nền tuyết trắng mềm mại */}
        <path
          d="M2 35C12 31 25 30 39 32C52 34 64 31 74 34.5V37.5H2V35Z"
          fill="#FFFFFF"
          fillOpacity="0.9"
        />

        {/* Cây thông Noel 3 tầng */}
        <g>
          <rect x="19" y="28.5" width="4" height="5" rx="0.8" fill="#92400E" />
          <path
            d="M21 17.5L31 29H11L21 17.5Z"
            fill="#15803D"
            stroke="#166534"
            strokeWidth="0.85"
            strokeLinejoin="round"
          />
          <path
            d="M21 12L29 21.5H13L21 12Z"
            fill="#16A34A"
            stroke="#166534"
            strokeWidth="0.85"
            strokeLinejoin="round"
          />
          <path
            d="M21 7L26.5 14.8H15.5L21 7Z"
            fill="#22C55E"
            stroke="#166534"
            strokeWidth="0.85"
            strokeLinejoin="round"
          />
          {/* Ngôi sao vàng lấp lánh trên đỉnh */}
          <path
            d="M21 2L22 4.3L24.5 4.6L22.7 6.3L23.1 8.8L21 7.6L18.9 8.8L19.3 6.3L17.5 4.6L20 4.3L21 2Z"
            fill="#F59E0B"
            style={{
              transformOrigin: "21px 5.5px",
              animation: "tctTwinkle 2.2s ease-in-out infinite"
            }}
          />
          <circle cx="18.8" cy="19.5" r="1" fill="#EF4444" />
          <circle cx="23.5" cy="24.5" r="1" fill="#FBBF24" />
          <circle cx="17.8" cy="26" r="0.95" fill="#38BDF8" />
        </g>

        {/* Chú Người tuyết mini đội mũ len vẫy tay nhẹ */}
        <g transform="translate(36, 13)">
          <circle cx="8" cy="16.5" r="5" fill="#FFFFFF" stroke="#94A3B8" strokeWidth="0.9" />
          <circle cx="8" cy="8.8" r="3.4" fill="#FFFFFF" stroke="#94A3B8" strokeWidth="0.9" />
          {/* Mũ len đỏ trầm */}
          <path d="M5.2 6.5C5.8 4 10.2 4 10.8 6.5H5.2Z" fill="#DC2626" />
          <circle cx="8" cy="3.8" r="1" fill="#FFFFFF" stroke="#CBD5E1" strokeWidth="0.6" />
          {/* Khăn quàng cổ xanh */}
          <path d="M5.4 11.8H10.6" stroke="#1D4ED8" strokeWidth="1.5" strokeLinecap="round" />
          {/* Mắt & mũi */}
          <circle cx="7" cy="8.4" r="0.55" fill="#1E293B" />
          <circle cx="9" cy="8.4" r="0.55" fill="#1E293B" />
          <path d="M8 9.2L10.2 9.6" stroke="#F97316" strokeWidth="1" strokeLinecap="round" />
          {/* Cánh tay phải vẫy nhẹ */}
          <path
            d="M12.4 14.5L16.2 11.2"
            stroke="#92400E"
            strokeWidth="1.1"
            strokeLinecap="round"
            style={{
              transformOrigin: "12.4px 14.5px",
              animation: "tctSnowmanWave 2.4s ease-in-out infinite"
            }}
          />
          {/* Cánh tay trái */}
          <path d="M3.6 14.8L1 13" stroke="#92400E" strokeWidth="1" strokeLinecap="round" />
        </g>

        {/* 2 hộp quà nhỏ */}
        <g>
          <rect
            x="55"
            y="26"
            width="9.5"
            height="8"
            rx="1.2"
            fill="#EF4444"
            stroke="#B91C1C"
            strokeWidth="0.75"
          />
          <path d="M59.75 26V34M55 30H64.5" stroke="#FDE047" strokeWidth="1.1" />
        </g>
        <g>
          <rect
            x="65.5"
            y="28"
            width="7.5"
            height="6.2"
            rx="1"
            fill="#38BDF8"
            stroke="#0284C7"
            strokeWidth="0.75"
          />
          <path d="M69.25 28V34.2M65.5 31.1H73" stroke="#FFFFFF" strokeWidth="1" />
        </g>
      </svg>
    </div>
  );
}

/**
 * 4. SLOT DASHBOARD OVERLAY:
 * - Lớp hiệu ứng nền (z-[45], tự động ẩn dưới Modal / Phòng học / Phòng thi z-[100])
 * - 5 lớp Noel: Đèn nháy + Chuông/Kẹo gậy, Đoàn 3 tuần lộc lướt nhẹ, Tuyết đa tầng
 *   (20 tròn + 10 bông tuyết SVG #7DD3FC), Cây thông + Người tuyết ở nửa phải chân Sidebar,
 *   và Hiệu ứng bung 5 bông tuyết 7px khi click chuột.
 * - Nút công tắc Bật/Tắt 1 chạm chỉ dùng chữ thuần sạch sẽ (không icon/emoji).
 */
export function SeasonalDashboardOverlay() {
  const { fxEnabled, toggleFx, mounted } = useSeasonalFxEnabled();
  const [bursts, setBursts] = useState<ClickBurstItem[]>([]);
  const burstIdRef = useRef<number>(1);
  const timersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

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

      {fxEnabled && (
        <div
          aria-hidden="true"
          className="fixed inset-0 pointer-events-none z-[45] overflow-hidden select-none"
        >
          {/* LỚP 1: Dải đèn nháy & Chuông/Kẹo gậy sát mép dưới Header */}
          {ACTIVE_SEASON === "christmas" && <FairyLightsStrip />}

          {/* LỚP 2: Đoàn 3 tuần lộc kéo xe Ông già Noel lướt dọc mép Header (26s) */}
          {ACTIVE_SEASON === "christmas" && (
            <div
              className="fixed top-[28px] left-0 pointer-events-none"
              style={{
                animationName: "tctSleighGlide",
                animationDuration: "26s",
                animationTimingFunction: "linear",
                animationIterationCount: "infinite",
                willChange: "transform"
              }}
            >
              <ReindeerSleighSvg />
            </div>
          )}

          {/* LỚP 3A: 20 hạt tuyết tròn lớp nền */}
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
              <span key={p.id} className="absolute block rounded-full" style={styleVars} />
            );
          })}

          {/* LỚP 3B: 10 bông tuyết 6 cánh SVG xanh băng dịu (#7DD3FC) */}
          {SVG_SNOWFLAKES.map((sf) => {
            const flakeColor =
              ACTIVE_SEASON === "christmas" ? "#7DD3FC" : config.particleColors[0];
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
                  <path
                    d="M8 1V15M1.94 4.5L14.06 11.5M14.06 4.5L1.94 11.5"
                    stroke={flakeColor}
                    strokeWidth="1.2"
                    strokeLinecap="round"
                  />
                  <path
                    d="M6.5 2.8L8 4.2L9.5 2.8M6.5 13.2L8 11.8L9.5 13.2M2.8 6.8L4.7 6.1L4.2 4.2M13.2 9.2L11.3 9.9L11.8 11.8M11.8 4.2L11.3 6.1L13.2 6.8M4.2 11.8L4.7 9.9L2.8 9.2"
                    stroke={flakeColor}
                    strokeWidth="0.95"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </span>
            );
          })}

          {/* LỚP 4: Cảnh quan Noel mini nửa phải chân Sidebar Desktop (không đè tên học sinh) */}
          {ACTIVE_SEASON === "christmas" && <SidebarMiniLandscape />}

          {/* LỚP 5: Hiệu ứng bung 5 bông tuyết/ngôi sao 7px khi click chuột (550ms) */}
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
                    className="absolute -left-[3.5px] -top-[3.5px] block"
                    style={burstStyle}
                  >
                    <svg viewBox="0 0 8 8" fill="none" className="w-[7px] h-[7px]">
                      {idx % 2 === 0 ? (
                        <path
                          d="M4 0.5V7.5M0.5 4H7.5M1.6 1.6L6.4 6.4M6.4 1.6L1.6 6.4"
                          stroke={color}
                          strokeWidth="1.15"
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

      {/* NÚT CÔNG TẮC BẬT / TẮT 1 CHẠM (CHỮ THUẦN, KHÔNG ICON / EMOJI) */}
      <button
        type="button"
        onClick={toggleFx}
        aria-pressed={fxEnabled}
        title={fxEnabled ? "Tắt hiệu ứng mùa lễ hội" : "Bật lại hiệu ứng mùa lễ hội"}
        className="fixed bottom-16 md:bottom-4 right-4 z-[60] pointer-events-auto px-3 py-1.5 rounded-full bg-white/95 border border-slate-200/90 text-[11px] font-semibold text-slate-600 hover:text-[#1D4ED8] cursor-pointer transition"
      >
        {fxEnabled ? config.toggleOnLabel : config.toggleOffLabel}
      </button>
    </>
  );
}
