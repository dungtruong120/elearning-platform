"use client";

import React, {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { motion } from "framer-motion";
import katex from "katex";
import "katex/dist/katex.min.css";
import {
  Play,
  Pause,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX,
  Maximize2,
  Minimize2,
  Subtitles,
  Check,
  ChevronRight,
  PenTool
} from "lucide-react";
import type {
  AiDiagramElement,
  AiLessonStep,
  AiPenAction,
  AiQuestionLesson,
  VirtualTimelineSegment
} from "@/types/ai-lesson";

/* ------------------------------------------------------------------ */
/* Props                                                               */
/* ------------------------------------------------------------------ */

export interface HomeworkVideoPlayerProps {
  examTitle: string;
  /** Nếu không truyền hoặc rỗng, dùng bộ DEMO_AI_LESSONS. */
  lessons?: AiQuestionLesson[];
  /** Số thứ tự các câu học sinh làm sai (để lọc "Chỉ phát câu làm sai"). */
  wrongQuestionNumbers?: number[];
  mediaMap?: Record<string, string>;
  /** Tự động nhảy tới câu này. */
  initialQuestionNumber?: number;
  /** Dòng phụ đề chương / chuyên đề trên bìa. Mặc định lấy từ các topicTag. */
  introSubtitle?: string;
}

/* ------------------------------------------------------------------ */
/* Hằng số & tiện ích                                                  */
/* ------------------------------------------------------------------ */

const INTRO_MS = 3500;
const TRANSITION_MS = 1500;
const OUTRO_MS = 3000;
const SPEEDS = [1, 1.25, 1.5, 2];
const PEN_RED = "#DC2626";
const INK = "#1E293B";
const DEFAULT_VIEWBOX = "0 0 360 280";
/** Chiều cao dải "đuôi trang" còn lộ ra ở mép trên khi cuộn sang trang kế. */
const PAGE_PEEK = 28;
const SCROLL_TRANSITION = { duration: 0.7, ease: [0.22, 1, 0.36, 1] as [number, number, number, number] };

const cn = (...parts: Array<string | false | null | undefined>) =>
  parts.filter(Boolean).join(" ");

const clamp = (v: number, min: number, max: number) =>
  Math.min(max, Math.max(min, v));

function formatTime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0");
}

function formatSpeed(s: number): string {
  return s === 1 ? "1.0x" : s + "x";
}

/* ------------------------------------------------------------------ */
/* MathTextRenderer: KaTeX + token ảnh + dạ quang từ khóa              */
/* ------------------------------------------------------------------ */

interface MarkSpec {
  phrase: string;
  style: "underline" | "circle" | "box";
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function markClass(style: MarkSpec["style"]): string {
  const base = "bg-amber-100/80 border-b-2 border-amber-500 px-0.5 rounded-sm";
  if (style === "circle") {
    return base + " outline outline-2 outline-offset-2 outline-[#DC2626] rounded-md";
  }
  if (style === "box") {
    return base + " outline outline-1 outline-offset-2 outline-[#DC2626]";
  }
  return base;
}

function renderPlain(s: string, mark?: MarkSpec): string {
  const toHtml = (t: string) => escapeHtml(t).replace(/\n/g, "<br/>");
  if (mark && mark.phrase && s.includes(mark.phrase)) {
    return s
      .split(mark.phrase)
      .map(toHtml)
      .join('<span class="' + markClass(mark.style) + '">' + escapeHtml(mark.phrase) + "</span>");
  }
  return toHtml(s);
}

function renderMath(src: string, displayMode: boolean): string {
  try {
    return katex.renderToString(src, {
      displayMode,
      throwOnError: false,
      strict: "ignore",
      output: "html"
    });
  } catch {
    return escapeHtml(src);
  }
}

const SAFE_URL = /^(https?:|data:image\/|blob:|\/)/i;

/**
 * Hỗ trợ: $...$, $$...$$, \begin{cases|aligned|array|matrix|pmatrix|bmatrix}...\end{...},
 * và token ảnh [img:$key$] / [img:key] kết hợp mediaMap.
 */
function renderRichText(
  text: string,
  mediaMap?: Record<string, string>,
  mark?: MarkSpec
): string {
  const re =
    /\[img:\$?([^\]$]+)\$?\]|\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$|(\\begin\{(cases|aligned|array|matrix|pmatrix|bmatrix)\}[\s\S]+?\\end\{\5\})/g;
  let out = "";
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out += renderPlain(text.slice(last, m.index), mark);
    if (m[1] !== undefined) {
      const url = mediaMap?.[m[1].trim()];
      if (url && SAFE_URL.test(url)) {
        out +=
          '<img src="' +
          escapeHtml(url) +
          '" alt="" loading="lazy" style="display:inline-block;vertical-align:middle;max-height:10rem;max-width:100%;margin:4px 0;border-radius:6px" />';
      }
    } else if (m[2] !== undefined) {
      out += renderMath(m[2], true);
    } else if (m[3] !== undefined) {
      out += renderMath(m[3], false);
    } else if (m[4] !== undefined) {
      out += renderMath(m[4], true);
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) out += renderPlain(text.slice(last), mark);
  return out;
}

const MathTextRenderer = memo(function MathTextRenderer({
  text,
  mediaMap,
  className,
  markPhrase,
  markStyle
}: {
  text: string;
  mediaMap?: Record<string, string>;
  className?: string;
  markPhrase?: string;
  markStyle?: MarkSpec["style"];
}) {
  const html = useMemo(
    () =>
      renderRichText(
        text || "",
        mediaMap,
        markPhrase ? { phrase: markPhrase, style: markStyle ?? "underline" } : undefined
      ),
    [text, mediaMap, markPhrase, markStyle]
  );
  return <span className={className} dangerouslySetInnerHTML={{ __html: html }} />;
});

/* ------------------------------------------------------------------ */
/* Chuẩn hóa bài giảng: ưu tiên lời giải của giáo viên                 */
/* ------------------------------------------------------------------ */

function htmlToLines(html: string): string[] {
  return html
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function speechFromLine(line: string): string {
  return line
    .replace(/\$\$[\s\S]+?\$\$|\$[^$]+\$/g, " biểu thức trên bảng ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Nếu giáo viên nhập teacherCustomNotes (hoặc có sourceSolutionHtml từ đề gốc),
 * mỗi dòng được chuyển thẳng thành một bước viết tay, không đổi sang cách giải khác của AI.
 */
function normalizeLesson(l: AiQuestionLesson): AiQuestionLesson {
  const teacher = (l.teacherCustomNotes ?? "").trim();
  const source = (l.sourceSolutionHtml ?? "").trim();
  const pref = l.solutionSource;
  const hasAiSteps = Array.isArray(l.steps) && l.steps.length > 0;

  let lines: string[] | null = null;
  if (teacher && (pref === "teacher" || !pref)) {
    lines = teacher.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  } else if (source && (pref === "source" || (!pref && !hasAiSteps))) {
    lines = htmlToLines(source);
  }

  if (!lines || lines.length === 0) {
    return { ...l, steps: l.steps ?? [] };
  }

  let cursor = 0;
  const steps: AiLessonStep[] = lines.map((raw, i) => {
    const titleMatch = raw.match(/^(Bước\s*\d+[^:]{0,60}):\s*(.+)$/i);
    const title = titleMatch ? titleMatch[1].trim() : "Bước " + (i + 1);
    const body = titleMatch ? titleMatch[2].trim() : raw;
    const dur = clamp(2500 + body.length * 45, 3000, 9000);
    const step: AiLessonStep = {
      stepIndex: i,
      startMs: cursor,
      endMs: cursor + dur,
      boardTitle: title,
      boardLatex: body,
      speech: speechFromLine(body),
      penAction: i === lines!.length - 1 ? { type: "underline", color: PEN_RED } : undefined
    };
    cursor += dur;
    return step;
  });

  return {
    ...l,
    steps,
    totalDurationMs: Math.max(cursor + 1000, 3000)
  };
}

/* ------------------------------------------------------------------ */
/* Bộ dữ liệu mẫu: 3 câu Toán 12 (đồ thị chuẩn sách giáo khoa)         */
/* ------------------------------------------------------------------ */

const ln = (
  id: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  o: Partial<AiDiagramElement> = {}
): AiDiagramElement => ({ id, kind: "line", x1, y1, x2, y2, ...o });

const tx = (
  id: string,
  x: number,
  y: number,
  text: string,
  o: Partial<AiDiagramElement> = {}
): AiDiagramElement => ({ id, kind: "label", x, y, text, ...o });

const pt = (
  id: string,
  cx: number,
  cy: number,
  o: Partial<AiDiagramElement> = {}
): AiDiagramElement => ({ id, kind: "point", cx, cy, r: 3, ...o });

const arrowHead = (id: string, d: string): AiDiagramElement => ({
  id,
  kind: "path",
  d,
  fill: "#334155",
  stroke: "none",
  strokeWidth: 0
});

/** Hệ trục: O(110;140), 48px / đơn vị trục Ox, 22px / đơn vị trục Oy. */
const gx = (x: number) => 110 + 48 * x;
const gy = (y: number) => 140 - 22 * y;
const f3 = (x: number) => x * x * x - 3 * x * x + 2;
const df3 = (x: number) => 3 * x * x - 6 * x;

/**
 * Đường cong y = x^3 - 3x^2 + 2 trên [a; b] biểu diễn CHÍNH XÁC bằng một cung Cubic Bezier
 * (đa thức bậc ba theo x chính là Bezier bậc ba), nên đi đúng qua cực đại (0;2) và cực tiểu (2;-2).
 */
function cubicCurvePath(a: number, b: number): string {
  const p0x = gx(a);
  const p0y = gy(f3(a));
  const p3x = gx(b);
  const p3y = gy(f3(b));
  const hx = (p3x - p0x) / 3;
  const k = -22 / 48;
  const p1x = p0x + hx;
  const p1y = p0y + hx * k * df3(a);
  const p2x = p3x - hx;
  const p2y = p3y - hx * k * df3(b);
  const n = (v: number) => v.toFixed(2);
  return (
    "M" + n(p0x) + " " + n(p0y) +
    " C" + n(p1x) + " " + n(p1y) +
    " " + n(p2x) + " " + n(p2y) +
    " " + n(p3x) + " " + n(p3y)
  );
}

export const DEMO_AI_LESSONS: AiQuestionLesson[] = [
  /* ------------------------------ CÂU 1 ------------------------------ */
  {
    questionId: "demo-q1",
    questionNumber: 1,
    questionLabel: "Câu 1",
    topicTag: "Cực trị hàm số",
    promptHtml: String.raw`Giá trị cực tiểu của hàm số $y = x^3 - 3x^2 + 2$ là`,
    options: [
      { key: "A", textHtml: String.raw`$2$` },
      { key: "B", textHtml: String.raw`$0$` },
      { key: "C", textHtml: String.raw`$-2$` },
      { key: "D", textHtml: String.raw`$-6$` }
    ],
    correctAnswer: "C",
    totalDurationMs: 39000,
    diagram: {
      type: "svg_vector",
      viewBox: DEFAULT_VIEWBOX,
      elements: [
        ln("axis-x", 20, 140, 336, 140, { stroke: "#334155", strokeWidth: 1.2 }),
        arrowHead("axis-x-arrow", "M344 140 L335 136.5 L335 143.5 Z"),
        ln("axis-y", 110, 272, 110, 20, { stroke: "#334155", strokeWidth: 1.2 }),
        arrowHead("axis-y-arrow", "M110 12 L106.5 21 L113.5 21 Z"),
        tx("lbl-x", 338, 158, "x"),
        tx("lbl-y", 119, 20, "y"),
        tx("lbl-o", 96, 154, "O"),
        {
          id: "curve",
          kind: "path",
          d: cubicCurvePath(-1.2, 3.2),
          stroke: INK,
          strokeWidth: 1.5,
          drawAtStep: 2
        },
        pt("pt-max", gx(0), gy(2), { drawAtStep: 4 }),
        tx("lbl-max", 118, 92, "(0; 2)", { drawAtStep: 4 }),
        tx("lbl-ymax", 94, 100, "2", { drawAtStep: 4 }),
        ln("guide-min-x", gx(2), gy(-2), gx(2), 140, { dashed: true, drawAtStep: 5 }),
        ln("guide-min-y", gx(2), gy(-2), 110, gy(-2), { dashed: true, drawAtStep: 5 }),
        tx("lbl-xmin", gx(2) - 3, 153, "2", { drawAtStep: 5 }),
        tx("lbl-ymin", 86, gy(-2) + 4, "\u22122", { drawAtStep: 5 }),
        pt("pt-min", gx(2), gy(-2), { drawAtStep: 5 }),
        tx("lbl-min", gx(2) + 8, gy(-2) + 14, "(2; \u22122)", { drawAtStep: 5 })
      ]
    },
    steps: [
      {
        stepIndex: 0,
        startMs: 0,
        endMs: 6500,
        boardTitle: "Bước 0: Phân tích đề bài",
        boardLatex: String.raw`Đề hỏi giá trị cực tiểu, tức là tìm tung độ $y_{CT}$ (giá trị của hàm số).
Không phải điểm cực tiểu, tức hoành độ $x_{CT}$. Nhiều bạn rất hay nhầm chỗ này.`,
        speech:
          "Trước khi giải, hãy đọc kỹ đề. Đề hỏi giá trị cực tiểu, tức là tìm tung độ y cực tiểu. Nhiều bạn rất hay nhầm sang điểm cực tiểu, tức là hoành độ x cực tiểu.",
        penAction: {
          type: "circle",
          target: "prompt",
          highlightText: "Giá trị cực tiểu",
          color: PEN_RED
        }
      },
      {
        stepIndex: 1,
        startMs: 6500,
        endMs: 11500,
        boardTitle: "Bước 1: Tính đạo hàm",
        boardLatex: String.raw`Cực trị chỉ có thể xảy ra tại nơi đạo hàm đổi dấu, nên ta tính $y'$:
$$y' = 3x^2 - 6x = 3x(x-2)$$`,
        speech:
          "Cực trị chỉ có thể xảy ra tại nơi đạo hàm đổi dấu, vì vậy việc đầu tiên là tính đạo hàm. Đạo hàm y phẩy bằng ba x bình trừ sáu x, tức là ba x nhân x trừ hai.",
        penAction: { type: "underline", color: PEN_RED }
      },
      {
        stepIndex: 2,
        startMs: 11500,
        endMs: 16500,
        boardTitle: "Bước 2: Tìm các điểm nghi ngờ cực trị",
        boardLatex: String.raw`Giải $y'=0$ để tìm nơi đồ thị có tiếp tuyến nằm ngang:
$$3x(x-2)=0 \Leftrightarrow x=0 \text{ hoặc } x=2$$`,
        speech:
          "Cho đạo hàm bằng không, ta tìm được những điểm mà tiếp tuyến nằm ngang. Đó là x bằng không và x bằng hai. Đồ thị hàm bậc ba của ta có dạng như hình bên phải."
      },
      {
        stepIndex: 3,
        startMs: 16500,
        endMs: 24000,
        boardTitle: "Bước 3: Xét dấu đạo hàm, vì sao?",
        boardLatex: String.raw`Vì $y' = 3x^2 - 6x$ là tam thức bậc hai có hệ số $a = 3 > 0$, nên theo quy tắc "trong trái, ngoài cùng":
$y' < 0$ trong khoảng $(0; 2)$ và $y' > 0$ ngoài khoảng đó.`,
        speech:
          "Vì sao xét dấu được ngay? Vì y phẩy là tam thức bậc hai có hệ số a bằng ba, lớn hơn không. Theo quy tắc trong trái ngoài cùng, y phẩy mang dấu âm trong khoảng từ không đến hai, và mang dấu dương ở ngoài khoảng đó."
      },
      {
        stepIndex: 4,
        startMs: 24000,
        endMs: 31000,
        boardTitle: "Bước 4: Bảng biến thiên thu gọn",
        boardLatex: String.raw`Từ dấu của $y'$, ta lập bảng biến thiên:
$$\begin{array}{c|ccccccc} x & -\infty & & 0 & & 2 & & +\infty \\ \hline y' & & + & 0 & - & 0 & + & \\ \hline y & & \nearrow & 2 & \searrow & -2 & \nearrow & \end{array}$$`,
        speech:
          "Ta lập bảng biến thiên. Hàm số đồng biến rồi nghịch biến, nên tại x bằng không là điểm cực đại với giá trị hai. Sau đó hàm số nghịch biến rồi đồng biến trở lại, nên tại x bằng hai hàm số đạt cực tiểu.",
        highlightDiagramIds: ["pt-max", "lbl-max", "lbl-ymax"],
        penAction: { type: "box", color: PEN_RED }
      },
      {
        stepIndex: 5,
        startMs: 31000,
        endMs: 36000,
        boardTitle: "Bước 5: Tính giá trị cực tiểu",
        boardLatex: String.raw`Cực tiểu đạt tại $x=2$. Đề hỏi giá trị cực tiểu nên thay $x=2$ vào hàm số:
$$y_{CT} = y(2) = 2^3 - 3\cdot 2^2 + 2 = -2$$`,
        speech:
          "Hàm số đạt cực tiểu tại x bằng hai. Nhưng đề hỏi giá trị cực tiểu, nên ta phải thay x bằng hai vào hàm số, được y bằng tám trừ mười hai cộng hai, bằng âm hai.",
        highlightDiagramIds: ["pt-min", "lbl-min", "guide-min-x", "guide-min-y", "lbl-xmin", "lbl-ymin"],
        penAction: { type: "box", color: PEN_RED }
      },
      {
        stepIndex: 6,
        startMs: 36000,
        endMs: 39000,
        boardTitle: "Chốt đáp án",
        boardLatex: String.raw`Vậy giá trị cực tiểu của hàm số là
$$y_{CT} = -2 \quad \Rightarrow \quad \text{chọn đáp án C}$$`,
        speech: "Vậy giá trị cực tiểu của hàm số là âm hai. Chọn đáp án C.",
        highlightDiagramIds: ["pt-min", "lbl-min"],
        penAction: { type: "underline", color: PEN_RED }
      }
    ]
  },

  /* ------------------------------ CÂU 2 ------------------------------ */
  {
    questionId: "demo-q2",
    questionNumber: 2,
    questionLabel: "Câu 2",
    topicTag: "Thể tích khối chóp",
    promptHtml: String.raw`Cho hình chóp $S.ABC$ có đáy $ABC$ vuông tại $B$, $AB = a$, $BC = a\sqrt{3}$, $SA \perp (ABC)$ và $SA = 2a$. Tính thể tích khối chóp $S.ABC$.`,
    options: [
      { key: "A", textHtml: String.raw`$\dfrac{a^3\sqrt{3}}{3}$` },
      { key: "B", textHtml: String.raw`$\dfrac{a^3\sqrt{3}}{6}$` },
      { key: "C", textHtml: String.raw`$a^3\sqrt{3}$` },
      { key: "D", textHtml: String.raw`$\dfrac{2a^3\sqrt{3}}{3}$` }
    ],
    correctAnswer: "A",
    totalDurationMs: 36000,
    diagram: {
      type: "svg_vector",
      viewBox: DEFAULT_VIEWBOX,
      elements: [
        {
          id: "base-fill",
          kind: "path",
          d: "M70 220 L190 250 L300 205 Z",
          fill: "rgba(217,119,6,0.14)",
          stroke: "none",
          strokeWidth: 0,
          onlyWhenHighlighted: true
        },
        // Cạnh thấy: nét liền mảnh 1.4
        ln("ab", 70, 220, 190, 250, { strokeWidth: 1.4 }),
        ln("bc", 190, 250, 300, 205, { strokeWidth: 1.4 }),
        // Cạnh khuất: nét đứt mảnh 4 3
        ln("ac", 70, 220, 300, 205, {
          dashed: true,
          dashArray: "4 3",
          stroke: INK,
          strokeWidth: 1.4
        }),
        {
          id: "right-b",
          kind: "path",
          d: "M176.4 246.6 L189.4 241.3 L203 244.7",
          stroke: INK,
          strokeWidth: 1.1
        },
        tx("lbl-a", 52, 232, "A"),
        tx("lbl-b", 186, 270, "B"),
        tx("lbl-c", 306, 206, "C"),
        tx("lbl-len-a", 122, 258, "a", { fill: "#475569" }),
        tx("lbl-len-a3", 262, 240, "a\u221A3", { fill: "#475569" }),
        ln("sa", 70, 220, 70, 50, { strokeWidth: 1.4, drawAtStep: 2 }),
        ln("sb", 70, 50, 190, 250, { strokeWidth: 1.4, drawAtStep: 2 }),
        ln("sc", 70, 50, 300, 205, { strokeWidth: 1.4, drawAtStep: 2 }),
        tx("lbl-s", 58, 46, "S", { drawAtStep: 2 }),
        {
          id: "right-a",
          kind: "path",
          d: "M70 206 L83.6 209.4 L83.6 223.4",
          stroke: INK,
          strokeWidth: 1.1,
          drawAtStep: 2
        },
        tx("lbl-len-sa", 36, 138, "2a", { drawAtStep: 2, fill: "#475569" })
      ]
    },
    steps: [
      {
        stepIndex: 0,
        startMs: 0,
        endMs: 6500,
        boardTitle: "Bước 0: Phân tích đề bài",
        boardLatex: String.raw`Đề yêu cầu tính thể tích khối chóp, nên ta cần công thức $V=\dfrac{1}{3}S_{đáy}\cdot h$.
Dữ kiện: $AB=a$, $BC=a\sqrt{3}$, $SA=2a$. Vậy bài toán cần tìm diện tích đáy và chiều cao.`,
        speech:
          "Đọc kỹ đề: yêu cầu là tính thể tích khối chóp. Vậy ta cần hai thứ là diện tích đáy và chiều cao. Hãy xem đề đã cho dữ kiện nào phục vụ cho hai đại lượng này.",
        penAction: {
          type: "circle",
          target: "prompt",
          highlightText: "thể tích khối chóp",
          color: PEN_RED
        }
      },
      {
        stepIndex: 1,
        startMs: 6500,
        endMs: 12500,
        boardTitle: "Bước 1: Công thức thể tích",
        boardLatex: String.raw`Thể tích khối chóp bằng một phần ba tích của diện tích đáy và chiều cao:
$$V_{S.ABC}=\dfrac{1}{3}\cdot S_{ABC}\cdot h$$`,
        speech:
          "Thể tích khối chóp bằng một phần ba nhân diện tích đáy nhân chiều cao. Ta sẽ lần lượt tìm hai đại lượng còn thiếu.",
        penAction: { type: "underline", color: PEN_RED }
      },
      {
        stepIndex: 2,
        startMs: 12500,
        endMs: 19500,
        boardTitle: "Bước 2: Chiều cao, vì sao là SA?",
        boardLatex: String.raw`Vì $SA \perp (ABC)$ nên $SA$ vuông góc với mọi đường thẳng nằm trong mặt đáy, do đó $SA$ chính là đường cao:
$$h = SA = 2a$$`,
        speech:
          "Vì sao S A là chiều cao? Vì S A vuông góc với mặt phẳng A B C, tức là vuông góc với mọi đường thẳng nằm trong đáy. Do đó S A chính là đường cao, dài hai a.",
        highlightDiagramIds: ["sa", "right-a", "lbl-len-sa"],
        penAction: { type: "box", color: PEN_RED }
      },
      {
        stepIndex: 3,
        startMs: 19500,
        endMs: 27000,
        boardTitle: "Bước 3: Diện tích đáy",
        boardLatex: String.raw`Đáy $ABC$ vuông tại $B$ nên hai cạnh góc vuông là $AB$ và $BC$ (không phải $AC$):
$$S_{ABC}=\dfrac{1}{2}\cdot AB\cdot BC=\dfrac{1}{2}\cdot a\cdot a\sqrt{3}=\dfrac{a^2\sqrt{3}}{2}$$`,
        speech:
          "Tam giác A B C vuông tại B, nên hai cạnh góc vuông là A B và B C, chứ không phải A C. Diện tích bằng một phần hai tích hai cạnh góc vuông, bằng a bình căn ba chia hai.",
        highlightDiagramIds: ["base-fill", "ab", "bc", "right-b", "lbl-len-a", "lbl-len-a3"],
        penAction: { type: "box", color: PEN_RED }
      },
      {
        stepIndex: 4,
        startMs: 27000,
        endMs: 33000,
        boardTitle: "Bước 4: Thay số",
        boardLatex: String.raw`Thay $S_{ABC}$ và $h$ vào công thức:
$$V=\dfrac{1}{3}\cdot\dfrac{a^2\sqrt{3}}{2}\cdot 2a=\dfrac{a^3\sqrt{3}}{3}$$`,
        speech:
          "Bây giờ thay diện tích đáy và chiều cao vào công thức. Hai ở tử triệt tiêu hai ở mẫu, còn lại a mũ ba căn ba chia ba.",
        highlightDiagramIds: ["sa", "base-fill"],
        penAction: { type: "box", color: PEN_RED }
      },
      {
        stepIndex: 5,
        startMs: 33000,
        endMs: 36000,
        boardTitle: "Chốt đáp án",
        boardLatex: String.raw`Vậy thể tích khối chóp là
$$V_{S.ABC}=\dfrac{a^3\sqrt{3}}{3} \quad \Rightarrow \quad \text{chọn đáp án A}$$`,
        speech: "Vậy thể tích khối chóp là a mũ ba căn ba chia ba. Chọn đáp án A.",
        penAction: { type: "underline", color: PEN_RED }
      }
    ]
  },

  /* ------------------------------ CÂU 3 ------------------------------ */
  {
    questionId: "demo-q3",
    questionNumber: 3,
    questionLabel: "Câu 3",
    topicTag: "Xác suất có điều kiện",
    promptHtml: String.raw`Một hộp có $6$ bi xanh và $4$ bi đỏ. Lấy ngẫu nhiên lần lượt $2$ viên bi không hoàn lại. Tính xác suất để viên bi thứ hai lấy ra màu xanh, biết viên bi thứ nhất màu đỏ.`,
    options: [
      { key: "A", textHtml: String.raw`$\dfrac{3}{5}$` },
      { key: "B", textHtml: String.raw`$\dfrac{2}{3}$` },
      { key: "C", textHtml: String.raw`$\dfrac{1}{2}$` },
      { key: "D", textHtml: String.raw`$\dfrac{2}{5}$` }
    ],
    correctAnswer: "B",
    totalDurationMs: 30000,
    diagram: {
      type: "svg_vector",
      viewBox: DEFAULT_VIEWBOX,
      elements: [
        tx("turn-1", 133, 26, "Lần 1", { fill: "#64748B" }),
        tx("turn-2", 270, 26, "Lần 2", { fill: "#64748B" }),
        ln("br-x1", 40, 140, 150, 70),
        ln("br-d1", 40, 140, 150, 210),
        pt("root", 40, 140),
        tx("lbl-x1", 62, 94, "6/10"),
        tx("lbl-d1", 60, 198, "4/10"),
        pt("node-x1", 150, 70),
        pt("node-d1", 150, 210),
        tx("txt-x1", 138, 58, "Xanh"),
        tx("txt-d1", 112, 232, "Đỏ"),
        ln("br-d1-d2", 150, 210, 290, 245, { drawAtStep: 2 }),
        tx("lbl-d1-d2", 222, 248, "3/9", { drawAtStep: 2 }),
        pt("node-d2", 290, 245, { drawAtStep: 2 }),
        tx("txt-d2", 300, 249, "Đỏ", { drawAtStep: 2 }),
        ln("br-d1-x2", 150, 210, 290, 175, { drawAtStep: 3 }),
        tx("lbl-d1-x2", 210, 184, "6/9", { drawAtStep: 3 }),
        pt("node-x2", 290, 175, { drawAtStep: 3 }),
        tx("txt-x2", 300, 179, "Xanh", { drawAtStep: 3 })
      ]
    },
    steps: [
      {
        stepIndex: 0,
        startMs: 0,
        endMs: 6500,
        boardTitle: "Bước 0: Phân tích đề bài",
        boardLatex: String.raw`Từ khóa "biết" cho thấy đây là xác suất có điều kiện. Gọi $A$: bi thứ nhất đỏ, $B$: bi thứ hai xanh. Cần tính:
$$P(B \mid A)$$`,
        speech:
          "Chú ý từ khóa biết. Khi đề cho biết một điều đã xảy ra rồi hỏi xác suất của việc tiếp theo, đó là xác suất có điều kiện. Gọi A là bi thứ nhất đỏ, B là bi thứ hai xanh, ta cần tính xác suất của B biết A.",
        penAction: {
          type: "circle",
          target: "prompt",
          highlightText: "biết viên bi thứ nhất màu đỏ",
          color: PEN_RED
        }
      },
      {
        stepIndex: 1,
        startMs: 6500,
        endMs: 12500,
        boardTitle: "Bước 1: Hộp sau lần lấy đầu",
        boardLatex: String.raw`Bi thứ nhất đỏ và không hoàn lại, nên hộp chỉ còn $9$ bi, gồm $6$ xanh và $3$ đỏ:
$$6 + 3 = 9 \text{ (bi)}$$`,
        speech:
          "Bi thứ nhất màu đỏ và không được trả lại, nên trong hộp chỉ còn chín viên, gồm sáu bi xanh và ba bi đỏ.",
        highlightDiagramIds: ["br-d1", "node-d1", "txt-d1", "lbl-d1"],
        penAction: { type: "underline", color: PEN_RED }
      },
      {
        stepIndex: 2,
        startMs: 12500,
        endMs: 19500,
        boardTitle: "Bước 2: Vì sao chỉ xét 9 bi?",
        boardLatex: String.raw`Vì điều kiện "bi thứ nhất đỏ" đã xảy ra, không gian mẫu thu hẹp còn $9$ bi. Trong $9$ bi này có $6$ bi xanh:
$$\text{số bi thuận lợi}=6, \quad \text{số bi có thể lấy}=9$$`,
        speech:
          "Vì sao chỉ xét chín bi? Vì điều kiện bi thứ nhất đỏ đã xảy ra, nên không gian mẫu của ta thu hẹp lại còn chín viên. Trong chín viên này, có sáu viên xanh là thuận lợi cho ta.",
        highlightDiagramIds: ["br-d1-d2", "lbl-d1-d2", "node-d2", "txt-d2"]
      },
      {
        stepIndex: 3,
        startMs: 19500,
        endMs: 25500,
        boardTitle: "Bước 3: Tính xác suất",
        boardLatex: String.raw`Xác suất lấy được bi xanh trong $9$ bi còn lại:
$$P(B \mid A)=\dfrac{6}{9}=\dfrac{2}{3}$$`,
        speech:
          "Xác suất lấy được bi xanh bằng số bi thuận lợi chia cho số bi có thể lấy, là sáu phần chín, rút gọn bằng hai phần ba.",
        highlightDiagramIds: ["br-d1-x2", "lbl-d1-x2", "node-x2", "txt-x2"],
        penAction: { type: "box", color: PEN_RED }
      },
      {
        stepIndex: 4,
        startMs: 25500,
        endMs: 30000,
        boardTitle: "Chốt đáp án",
        boardLatex: String.raw`Vậy xác suất cần tìm là
$$P(B \mid A)=\dfrac{2}{3} \quad \Rightarrow \quad \text{chọn đáp án B}$$`,
        speech: "Vậy xác suất cần tìm là hai phần ba. Chọn đáp án B.",
        highlightDiagramIds: ["br-d1-x2", "lbl-d1-x2", "node-x2", "txt-x2"],
        penAction: { type: "underline", color: PEN_RED }
      }
    ]
  }
];

/* ------------------------------------------------------------------ */
/* Virtual Timeline                                                    */
/* ------------------------------------------------------------------ */

function chapterTitle(lesson: AiQuestionLesson): string {
  return lesson.questionLabel + (lesson.topicTag ? ": " + lesson.topicTag : "");
}

function buildTimeline(
  lessons: AiQuestionLesson[],
  examTitle: string
): VirtualTimelineSegment[] {
  const segs: VirtualTimelineSegment[] = [];
  let cursor = 0;
  const push = (
    kind: VirtualTimelineSegment["kind"],
    id: string,
    title: string,
    durationMs: number,
    questionLesson?: AiQuestionLesson
  ) => {
    segs.push({
      id,
      kind,
      globalStartMs: cursor,
      globalEndMs: cursor + durationMs,
      durationMs,
      questionLesson,
      title
    });
    cursor += durationMs;
  };

  push("intro", "intro", examTitle, INTRO_MS);
  lessons.forEach((lesson, i) => {
    // "transition" là khoảng thời gian trang giấy cuộn xuống câu kế tiếp
    if (i > 0) {
      push("transition", "transition-" + lesson.questionId, chapterTitle(lesson), TRANSITION_MS, lesson);
    }
    push("question", "question-" + lesson.questionId, chapterTitle(lesson), lesson.totalDurationMs, lesson);
  });
  push("outro", "outro", "Tổng kết", OUTRO_MS);
  return segs;
}

function findSegmentIndex(tl: VirtualTimelineSegment[], ms: number): number {
  for (let i = 0; i < tl.length; i++) {
    if (ms < tl[i].globalEndMs) return i;
  }
  return Math.max(0, tl.length - 1);
}

function segmentLabel(seg: VirtualTimelineSegment): string {
  if (seg.kind === "intro") return "Mở đầu";
  if (seg.kind === "outro") return "Tổng kết";
  if (seg.kind === "transition") return "Cuộn sang " + seg.title;
  return seg.title;
}

function getStepState(lesson: AiQuestionLesson, localMs: number) {
  let idx = -1;
  for (let i = 0; i < lesson.steps.length; i++) {
    if (localMs >= lesson.steps[i].startMs) idx = i;
  }
  if (idx < 0) return { idx: -1, progress: 0 };
  const step = lesson.steps[idx];
  const span = Math.max(1, step.endMs - step.startMs);
  return { idx, progress: clamp((localMs - step.startMs) / span, 0, 1) };
}

/* ------------------------------------------------------------------ */
/* Vùng 2: khối lời giải + bút stylus                                  */
/* ------------------------------------------------------------------ */

function PenOverlay({ action, progress }: { action: AiPenAction; progress: number }) {
  const color = action.color || PEN_RED;
  const p = clamp((progress - 0.75) / 0.25, 0, 1);
  if (action.type === "none" || p <= 0) return null;

  if (action.type === "arrow_next") {
    return (
      <ChevronRight
        aria-hidden
        className="absolute -right-6 top-1/2 -translate-y-1/2 w-[18px] h-[18px]"
        style={{ color, opacity: p }}
      />
    );
  }

  return (
    <svg
      aria-hidden
      className="pointer-events-none absolute -inset-1 w-[calc(100%+8px)] h-[calc(100%+8px)] overflow-visible"
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      style={{ clipPath: "inset(-20% " + (100 - p * 100) + "% -20% 0)" }}
    >
      {action.type === "underline" && (
        <line
          x1="2"
          y1="98"
          x2="98"
          y2="98"
          stroke={color}
          strokeWidth={2}
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
      )}
      {action.type === "box" && (
        <rect
          x="1"
          y="1"
          width="98"
          height="98"
          rx="3"
          fill="none"
          stroke={color}
          strokeWidth={1.8}
          vectorEffect="non-scaling-stroke"
        />
      )}
      {action.type === "circle" && (
        <ellipse
          cx="50"
          cy="50"
          rx="49"
          ry="49"
          fill="none"
          stroke={color}
          strokeWidth={1.8}
          vectorEffect="non-scaling-stroke"
        />
      )}
    </svg>
  );
}

function StepBlock({
  step,
  isCurrent,
  progress,
  mediaMap
}: {
  step: AiLessonStep;
  isCurrent: boolean;
  progress: number;
  mediaMap?: Record<string, string>;
}) {
  const lines = step.boardLatex.split("\n");
  const head = lines.slice(0, -1);
  const last = lines[lines.length - 1] ?? "";
  const reveal = isCurrent ? clamp(progress, 0, 1) * 100 : 100;
  const rawPen = step.penAction;
  // Bút nhấn trên đề gốc (target = "prompt") không vẽ quanh dòng lời giải
  const pen = rawPen && rawPen.target !== "prompt" && rawPen.type !== "none" ? rawPen : undefined;
  const clip =
    isCurrent && reveal < 100
      ? "inset(-8px " + (100 - reveal) + "% -8px -8px)"
      : "inset(-8px -8px -8px -8px)";

  return (
    <div
      className={cn(
        "rounded-lg border-l-[3px] pl-3 pr-3 py-2 transition-colors",
        isCurrent ? "border-[#1D4ED8] bg-blue-50/40" : "border-slate-200 bg-transparent"
      )}
    >
      {step.boardTitle && (
        <div className="text-[11px] font-bold tracking-wide text-[#1D4ED8] mb-1">
          {step.boardTitle}
        </div>
      )}
      <div className="relative w-fit max-w-full">
        <div
          className="text-[13px] sm:text-sm text-slate-800 leading-relaxed [&_.katex-display]:my-1 [&_.katex-display]:text-left [&_.katex-display]:overflow-x-auto [&_.katex-display]:overflow-y-hidden"
          style={{ clipPath: clip }}
        >
          {head.map((line, i) => (
            <div key={i} className="mb-1">
              <MathTextRenderer text={line} mediaMap={mediaMap} />
            </div>
          ))}
          <div
            className={cn("relative w-fit max-w-full", pen && "px-1.5 py-0.5")}
            title={pen?.highlightText}
          >
            <MathTextRenderer text={last} mediaMap={mediaMap} />
            {pen && <PenOverlay action={pen} progress={isCurrent ? progress : 1} />}
          </div>
        </div>

        {isCurrent && progress > 0 && progress < 1 && (
          <div
            aria-hidden
            className="pointer-events-none absolute bottom-0 -translate-x-[3px]"
            style={{ left: reveal + "%" }}
          >
            <span className="absolute left-0 bottom-0 block w-2 h-2 rounded-full bg-[#1D4ED8] shadow-[0_0_0_4px_rgba(29,78,216,0.18)]" />
            <PenTool
              className="absolute left-1 bottom-1 w-4 h-4 text-[#1D4ED8]"
              strokeWidth={2}
            />
          </div>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Vùng 3: hình vẽ SVG (nét mảnh, chuẩn đề thi)                        */
/* ------------------------------------------------------------------ */

function DiagramElementView({
  el,
  visible,
  highlighted
}: {
  el: AiDiagramElement;
  visible: boolean;
  highlighted: boolean;
}) {
  const fade = "opacity 0.6s ease, stroke 0.3s ease, stroke-width 0.3s ease, fill 0.3s ease";

  if (el.kind === "label") {
    return (
      <text
        x={el.x}
        y={el.y}
        fontSize={12.5}
        className="font-serif italic"
        fontWeight={highlighted ? 700 : 400}
        fill={highlighted ? PEN_RED : el.fill ?? INK}
        style={{ opacity: visible ? 1 : 0, transition: fade }}
      >
        {el.text}
      </text>
    );
  }

  if (el.kind === "point") {
    return (
      <circle
        cx={el.cx}
        cy={el.cy}
        r={el.r ?? 3}
        fill={highlighted ? PEN_RED : el.fill ?? INK}
        style={{ opacity: visible ? 1 : 0, transition: fade }}
      />
    );
  }

  // Mảng tô / mũi tên đặc: hiện mờ dần, không dùng nét vẽ
  const isSolidFill = el.fill !== undefined && el.fill !== "none";
  if (isSolidFill) {
    const shown = visible && (!el.onlyWhenHighlighted || highlighted);
    return (
      <path
        d={el.d}
        fill={el.fill}
        stroke={el.stroke ?? "none"}
        strokeWidth={el.strokeWidth ?? 0}
        style={{ opacity: shown ? 1 : 0, transition: fade }}
      />
    );
  }

  const baseStroke = el.stroke ?? (el.dashed ? "#64748B" : INK);
  const baseWidth = el.strokeWidth ?? (el.dashed ? 1.1 : 1.5);
  const color = highlighted ? PEN_RED : baseStroke;
  const width = highlighted ? baseWidth + 0.6 : baseWidth;

  const drawStyle: React.CSSProperties = el.dashed
    ? { strokeDasharray: el.dashArray ?? "3 3", opacity: visible ? 1 : 0, transition: fade }
    : {
        strokeDasharray: 1,
        strokeDashoffset: visible ? 0 : 1,
        transition: "stroke-dashoffset 1.1s ease-in-out, stroke 0.3s ease, stroke-width 0.3s ease"
      };

  const common = {
    stroke: color,
    strokeWidth: width,
    fill: "none",
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    pathLength: el.dashed ? undefined : 1,
    style: drawStyle
  };

  if (el.kind === "line") {
    return <line x1={el.x1} y1={el.y1} x2={el.x2} y2={el.y2} {...common} />;
  }
  if (el.kind === "circle") {
    return <circle cx={el.cx} cy={el.cy} r={el.r ?? 10} {...common} />;
  }
  return <path d={el.d} {...common} />;
}

function DiagramBoard({
  lesson,
  stepIdx,
  highlightIds
}: {
  lesson: AiQuestionLesson;
  stepIdx: number;
  highlightIds: Set<string>;
}) {
  const diagram = lesson.diagram;
  const hasContent =
    diagram && (diagram.baseImageUrl || (diagram.type !== "none" && diagram.elements.length > 0));
  const effectiveStep = Math.max(stepIdx, 0);

  return (
    <div className="relative h-full w-full bg-[#F8FAFC] bg-[radial-gradient(#cbd5e1_1px,transparent_1px)] [background-size:16px_16px] flex items-center justify-center p-2">
      <span className="absolute left-3 top-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
        Bảng hình vẽ
      </span>
      {!hasContent || !diagram ? (
        <span className="text-xs text-slate-400">Câu này không có hình vẽ</span>
      ) : (
        <div className="relative w-full max-h-full" style={{ aspectRatio: "360 / 280", maxWidth: "100%" }}>
          {diagram.baseImageUrl && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={diagram.baseImageUrl}
              alt=""
              className="absolute inset-0 w-full h-full object-contain"
            />
          )}
          {diagram.type !== "none" && diagram.elements.length > 0 && (
            <svg
              key={lesson.questionId}
              viewBox={diagram.viewBox || DEFAULT_VIEWBOX}
              className="absolute inset-0 w-full h-full"
              preserveAspectRatio="xMidYMid meet"
              role="img"
              aria-label={"Hình vẽ " + lesson.questionLabel}
            >
              {diagram.elements.map((el) => (
                <DiagramElementView
                  key={el.id}
                  el={el}
                  visible={(el.drawAtStep ?? 0) <= effectiveStep}
                  highlighted={highlightIds.has(el.id)}
                />
              ))}
            </svg>
          )}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Các "trang giấy" của bảng giảng                                     */
/* ------------------------------------------------------------------ */

function PageFrame({
  children,
  footer
}: {
  children: React.ReactNode;
  footer: string;
}) {
  return (
    <div className="h-full flex flex-col bg-white">
      <div className="flex-1 min-h-0 flex flex-col overflow-y-auto lg:overflow-hidden">{children}</div>
      <div
        className="shrink-0 flex items-center justify-center border-t border-dashed border-slate-300 bg-gradient-to-b from-white to-slate-50 text-[10px] font-medium tracking-wide text-slate-400"
        style={{ height: PAGE_PEEK }}
      >
        {footer}
      </div>
    </div>
  );
}

function IntroPage({
  examTitle,
  subtitle,
  count
}: {
  examTitle: string;
  subtitle: string;
  count: number;
}) {
  return (
    <div className="flex-1 flex flex-col bg-white min-h-[260px]">
      {/* Dải nhận diện TCT */}
      <div className="flex items-center justify-between gap-3 px-4 sm:px-6 pt-4 sm:pt-5">
        <div className="shrink-0 pr-1.5 pb-1.5">
          <div
            className="border-2 border-[#1D4ED8] bg-white px-3 py-1 shadow-[4px_4px_0_0_#F97316]"
            style={{ transform: "skewX(-8deg)" }}
          >
            <div className="text-center" style={{ transform: "skewX(8deg)" }}>
              <div className="text-2xl sm:text-3xl font-black italic leading-none tracking-tight text-[#1D4ED8]">
                TCT
              </div>
              <div className="mt-0.5 text-[7px] sm:text-[8px] font-semibold uppercase tracking-wider text-slate-700">
                Tâm Chí Tài
              </div>
            </div>
          </div>
        </div>

        <p className="hidden md:block flex-1 text-center text-xs lg:text-sm italic text-slate-700">
          Chuyên luyện thi vào 10, HSA, TSA và THPT
        </p>

        <div className="hidden sm:flex items-center shrink-0">
          <span
            className="block w-5 h-7 bg-[#F97316] mr-1.5"
            style={{ transform: "skewX(-20deg)" }}
          />
          <span
            className="block w-5 h-7 bg-[#F97316] mr-3"
            style={{ transform: "skewX(-20deg)" }}
          />
          <div
            className="border-2 border-[#1D4ED8] bg-white px-4 py-1.5"
            style={{ transform: "skewX(-20deg)" }}
          >
            <span
              className="block text-[10px] lg:text-[11px] italic font-semibold text-[#1D4ED8] whitespace-nowrap"
              style={{ transform: "skewX(20deg)" }}
            >
              Chuyên Toán Tư Duy - Trắc Nghiệm Tia Chớp
            </span>
          </div>
        </div>
      </div>

      {/* Khu vực trung tâm */}
      <div className="flex-1 flex flex-col items-center justify-center text-center px-6 pb-6">
        <h3 className="text-lg sm:text-2xl lg:text-3xl font-extrabold uppercase tracking-tight text-[#1D4ED8] max-w-3xl leading-tight">
          {"Chữa chi tiết: " + examTitle}
        </h3>
        <div className="mt-3 h-px w-20 bg-slate-300" />
        <p className="mt-3 text-sm sm:text-base font-semibold text-[#1D4ED8] max-w-2xl">{subtitle}</p>
        <p className="mt-1 text-xs sm:text-sm font-medium text-[#1D4ED8]">
          {count + " câu hỏi"}
        </p>
      </div>
    </div>
  );
}

function OutroPage({
  examTitle,
  count,
  onReplay
}: {
  examTitle: string;
  count: number;
  onReplay: () => void;
}) {
  return (
    <div className="flex-1 flex flex-col items-center justify-center text-center bg-white px-6 py-10">
      <div className="w-10 h-10 rounded-full bg-blue-50 border border-blue-200 flex items-center justify-center">
        <Check className="w-5 h-5 text-[#1D4ED8]" />
      </div>
      <h3 className="mt-4 text-xl sm:text-2xl font-extrabold uppercase text-[#1D4ED8]">
        Hoàn thành bài chữa
      </h3>
      <p className="mt-2 text-sm text-slate-600 max-w-md">
        {"Bạn đã xem hết " + count + " câu của " + examTitle + "."}
      </p>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onReplay();
        }}
        className="mt-5 inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#1D4ED8] text-white text-xs font-semibold cursor-pointer hover:bg-blue-800 transition"
      >
        <RotateCcw className="w-3.5 h-3.5" />
        <span>Xem lại từ đầu</span>
      </button>
    </div>
  );
}

function QuestionPage({
  lesson,
  stepIdx,
  progress,
  isActive,
  subsOn,
  mediaMap
}: {
  lesson: AiQuestionLesson;
  stepIdx: number;
  progress: number;
  isActive: boolean;
  subsOn: boolean;
  mediaMap?: Record<string, string>;
}) {
  const stepsScrollRef = useRef<HTMLDivElement>(null);
  const currentStep: AiLessonStep | undefined = stepIdx >= 0 ? lesson.steps[stepIdx] : undefined;
  const highlightIds = useMemo(
    () => new Set(currentStep?.highlightDiagramIds ?? []),
    [currentStep]
  );
  const answerRevealed = stepIdx >= 0 && stepIdx >= lesson.steps.length - 1;

  // Từ khóa đang được bút dạ quang nhấn trên đề gốc (giữ lại sau khi đã khoanh)
  let mark: { phrase: string; style: MarkSpec["style"] } | undefined;
  for (let i = 0; i <= stepIdx; i++) {
    const pa = lesson.steps[i]?.penAction;
    if (pa && pa.target === "prompt" && pa.type !== "none" && pa.type !== "arrow_next" && pa.highlightText) {
      if (i < stepIdx || progress > 0.2) mark = { phrase: pa.highlightText, style: pa.type };
    }
  }

  useEffect(() => {
    if (!isActive) return;
    const el = stepsScrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [isActive, stepIdx]);

  return (
    <PageFrame footer={"Hết " + lesson.questionLabel + (lesson.topicTag ? " • " + lesson.topicTag : "")}>
      {/* VÙNG 1: ĐỀ BÀI GHIM (hiển thị trọn vẹn đề và 4 đáp án) */}
      <div className="shrink-0 bg-white border-b border-slate-200/90 px-4 py-2.5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-[11px] font-bold text-[#1D4ED8] mb-0.5">
              {lesson.questionLabel + (lesson.topicTag ? " • " + lesson.topicTag : "")}
            </div>
            <div className="text-[13px] text-slate-800 leading-relaxed">
              <MathTextRenderer
                text={lesson.promptHtml}
                mediaMap={mediaMap}
                markPhrase={mark?.phrase}
                markStyle={mark?.style}
              />
            </div>
          </div>
          {lesson.correctAnswer && (
            <div
              className={cn(
                "shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition-colors",
                answerRevealed
                  ? "bg-blue-50 border-blue-200 text-[#1D4ED8]"
                  : "bg-[#F8FAFC] border-slate-200/90 text-slate-400"
              )}
            >
              {answerRevealed && <Check className="w-3 h-3" />}
              <span>
                {answerRevealed ? "Đáp án đúng: " + lesson.correctAnswer : "Đáp án: đang giải"}
              </span>
            </div>
          )}
        </div>
        {lesson.options && lesson.options.length > 0 && (
          <div className="mt-1.5 grid grid-cols-2 sm:grid-cols-4 gap-1.5">
            {lesson.options.map((o) => {
              const isRight = answerRevealed && o.key === lesson.correctAnswer;
              return (
                <div
                  key={o.key}
                  className={cn(
                    "flex items-center gap-1.5 px-2 py-1 rounded-md border text-[12px] transition-colors min-w-0",
                    isRight
                      ? "bg-blue-50 border-blue-200 text-[#1D4ED8] font-semibold"
                      : "bg-[#F8FAFC] border-slate-200/90 text-slate-700"
                  )}
                >
                  <span className="font-bold shrink-0">{o.key + "."}</span>
                  <MathTextRenderer text={o.textHtml} mediaMap={mediaMap} className="min-w-0" />
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* VÙNG 2 + VÙNG 3 */}
      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-5 lg:grid-rows-1">
        <div
          ref={stepsScrollRef}
          className="lg:col-span-3 min-h-[180px] max-h-[300px] lg:max-h-none overflow-auto bg-white px-3 py-3 space-y-2.5"
        >
          {stepIdx < 0 ? (
            <p className="text-xs text-slate-400 px-1">
              {isActive ? "Chuẩn bị giảng câu này..." : "Chưa giảng câu này."}
            </p>
          ) : (
            lesson.steps.slice(0, stepIdx + 1).map((st, i) => (
              <StepBlock
                key={lesson.questionId + "-" + st.stepIndex}
                step={st}
                isCurrent={i === stepIdx && isActive}
                progress={i === stepIdx ? progress : 1}
                mediaMap={mediaMap}
              />
            ))
          )}
        </div>
        <div className="lg:col-span-2 min-h-[220px] lg:min-h-0 border-t lg:border-t-0 lg:border-l border-slate-200/90 overflow-hidden">
          <DiagramBoard lesson={lesson} stepIdx={stepIdx} highlightIds={highlightIds} />
        </div>
      </div>

      {/* PHỤ ĐỀ */}
      {subsOn && (
        <div className="shrink-0 bg-slate-900 text-white px-4 py-2 min-h-[40px] flex items-center justify-center text-center text-xs sm:text-[13px] leading-snug">
          {isActive ? currentStep?.speech ?? "" : ""}
        </div>
      )}
    </PageFrame>
  );
}

/* ------------------------------------------------------------------ */
/* Nút điều khiển nhỏ                                                  */
/* ------------------------------------------------------------------ */

function IconButton({
  label,
  onClick,
  active,
  children
}: {
  label: string;
  onClick: () => void;
  active?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      aria-pressed={active === undefined ? undefined : active}
      className={cn(
        "w-8 h-8 inline-flex items-center justify-center rounded-lg border transition cursor-pointer",
        active
          ? "bg-blue-50 border-blue-200 text-[#1D4ED8]"
          : "bg-white border-slate-200/90 text-slate-600 hover:bg-[#F8FAFC]"
      )}
    >
      {children}
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* Component chính                                                     */
/* ------------------------------------------------------------------ */

type PageDef =
  | { kind: "intro" }
  | { kind: "question"; lesson: AiQuestionLesson }
  | { kind: "outro" };

export default function HomeworkVideoPlayer({
  examTitle,
  lessons,
  wrongQuestionNumbers,
  mediaMap,
  initialQuestionNumber,
  introSubtitle
}: HomeworkVideoPlayerProps) {
  const baseLessons = useMemo(
    () => (lessons && lessons.length > 0 ? lessons : DEMO_AI_LESSONS).map(normalizeLesson),
    [lessons]
  );

  const wrongSet = useMemo(() => new Set(wrongQuestionNumbers ?? []), [wrongQuestionNumbers]);
  const wrongCount = useMemo(
    () => baseLessons.filter((l) => wrongSet.has(l.questionNumber)).length,
    [baseLessons, wrongSet]
  );
  const hasWrongData = wrongQuestionNumbers !== undefined;

  const [wrongOnly, setWrongOnly] = useState(false);
  const effectiveWrongOnly = wrongOnly && wrongCount > 0;

  const shownLessons = useMemo(
    () => (effectiveWrongOnly ? baseLessons.filter((l) => wrongSet.has(l.questionNumber)) : baseLessons),
    [effectiveWrongOnly, baseLessons, wrongSet]
  );

  const timeline = useMemo(() => buildTimeline(shownLessons, examTitle), [shownLessons, examTitle]);
  const totalMs = timeline[timeline.length - 1]?.globalEndMs ?? 0;

  const pages = useMemo<PageDef[]>(
    () => [
      { kind: "intro" },
      ...shownLessons.map((lesson) => ({ kind: "question" as const, lesson })),
      { kind: "outro" }
    ],
    [shownLessons]
  );

  const subtitle = useMemo(() => {
    if (introSubtitle) return introSubtitle;
    const topics = Array.from(
      new Set(shownLessons.map((l) => l.topicTag).filter((t): t is string => Boolean(t)))
    );
    return topics.length > 0 ? "Chuyên đề: " + topics.join(" • ") : "Bài chữa bảng giảng AI";
  }, [introSubtitle, shownLessons]);

  const [globalMs, setGlobalMs] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const [voiceOn, setVoiceOn] = useState<boolean>(() => baseLessons.some((l) => Boolean(l.audioUrl)));
  const [subsOn, setSubsOn] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [hover, setHover] = useState<{ pct: number; ms: number } | null>(null);
  const [viewH, setViewH] = useState(0);

  const globalRef = useRef(0);
  const playingRef = useRef(false);
  const rateRef = useRef(1);
  const totalRef = useRef(totalMs);
  const timelineRef = useRef(timeline);
  const draggingRef = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const prevPageRef = useRef(0);

  playingRef.current = playing;
  rateRef.current = rate;
  totalRef.current = totalMs;
  timelineRef.current = timeline;

  const segIndex = findSegmentIndex(timeline, globalMs);
  const seg = timeline[segIndex];
  const lesson = seg?.kind === "question" ? seg.questionLesson : undefined;
  const localMs = seg ? globalMs - seg.globalStartMs : 0;
  const audioUrl = lesson?.audioUrl;

  const { idx: stepIdx, progress: stepProgress } = useMemo(
    () => (lesson ? getStepState(lesson, localMs) : { idx: -1, progress: 0 }),
    [lesson, localMs]
  );
  const currentStep: AiLessonStep | undefined = lesson && stepIdx >= 0 ? lesson.steps[stepIdx] : undefined;

  /* Trang giấy hiện tại: transition cuộn sang trang của câu kế tiếp */
  const pageIdx = useMemo(() => {
    if (!seg || seg.kind === "intro") return 0;
    if (seg.kind === "outro") return pages.length - 1;
    const id = seg.questionLesson?.questionId;
    const i = shownLessons.findIndex((l) => l.questionId === id);
    return 1 + Math.max(0, i);
  }, [seg, pages.length, shownLessons]);

  const jumpFar = Math.abs(pageIdx - prevPageRef.current) > 1;
  useEffect(() => {
    prevPageRef.current = pageIdx;
  }, [pageIdx]);

  /* Đo chiều cao khung xem */
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const update = () => setViewH(el.clientHeight);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const H = viewH || 420;

  /* ---- Seek ---- */
  const seek = useCallback((ms: number) => {
    const tl = timelineRef.current;
    const clamped = clamp(ms, 0, totalRef.current);
    globalRef.current = clamped;
    setGlobalMs(clamped);
    const s = tl[findSegmentIndex(tl, clamped)];
    const a = audioRef.current;
    if (a && s?.kind === "question" && s.questionLesson?.audioUrl) {
      try {
        a.currentTime = Math.max(0, (clamped - s.globalStartMs) / 1000);
      } catch {
        /* audio chưa sẵn sàng */
      }
    }
  }, []);

  /* ---- Reset khi đổi danh sách câu / câu khởi đầu ---- */
  useEffect(() => {
    setPlaying(false);
    let target = 0;
    if (initialQuestionNumber !== undefined) {
      const found = timeline.find(
        (s) => s.kind === "question" && s.questionLesson?.questionNumber === initialQuestionNumber
      );
      if (found) target = found.globalStartMs;
    }
    globalRef.current = target;
    setGlobalMs(target);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeline, initialQuestionNumber]);

  /* ---- Playback engine (requestAnimationFrame) ---- */
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = now - last;
      last = now;
      const tl = timelineRef.current;
      const cur = globalRef.current;
      const s = tl[findSegmentIndex(tl, cur)];
      const a = audioRef.current;
      let next: number;
      if (
        s?.kind === "question" &&
        s.questionLesson?.audioUrl &&
        a &&
        !a.paused &&
        !a.ended &&
        a.readyState >= 2
      ) {
        next = Math.min(s.globalStartMs + a.currentTime * 1000, s.globalEndMs);
        if (next < cur) next = cur;
      } else {
        next = cur + dt * rateRef.current;
      }
      if (next >= totalRef.current) {
        next = totalRef.current;
        globalRef.current = next;
        setGlobalMs(next);
        setPlaying(false);
        return;
      }
      globalRef.current = next;
      setGlobalMs(next);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  /* ---- Đồng bộ thẻ <audio> ---- */
  const segId = seg?.id;
  useEffect(() => {
    const a = audioRef.current;
    if (!a) return;
    if (!audioUrl) {
      a.pause();
      return;
    }
    if (a.getAttribute("src") !== audioUrl) a.src = audioUrl;
    const s = timelineRef.current[findSegmentIndex(timelineRef.current, globalRef.current)];
    try {
      a.currentTime = Math.max(0, (globalRef.current - (s?.globalStartMs ?? 0)) / 1000);
    } catch {
      /* bỏ qua */
    }
    a.playbackRate = rateRef.current;
    if (playingRef.current) a.play().catch(() => undefined);
  }, [audioUrl, segId]);

  useEffect(() => {
    const a = audioRef.current;
    if (!a) return;
    a.playbackRate = rate;
    a.muted = !voiceOn;
    if (audioUrl && playing) a.play().catch(() => undefined);
    else a.pause();
  }, [playing, rate, voiceOn, audioUrl]);

  /* ---- Giọng đọc AI dự phòng (Web Speech API) ---- */
  const speechText = lesson && !audioUrl ? currentStep?.speech ?? "" : "";
  useEffect(() => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    const synth = window.speechSynthesis;
    if (!voiceOn || !playing || !speechText) {
      synth.cancel();
      return;
    }
    synth.cancel();
    const u = new SpeechSynthesisUtterance(speechText);
    u.lang = "vi-VN";
    u.rate = clamp(rate, 0.8, 2);
    const voice = synth.getVoices().find((v) => v.lang && v.lang.toLowerCase().startsWith("vi"));
    if (voice) u.voice = voice;
    synth.speak(u);
    return () => synth.cancel();
  }, [voiceOn, playing, speechText, rate]);

  /* ---- Fullscreen ---- */
  useEffect(() => {
    const onChange = () => setIsFullscreen(document.fullscreenElement === rootRef.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const toggleFullscreen = () => {
    const el = rootRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => undefined);
    } else if (el.requestFullscreen) {
      el.requestFullscreen().catch(() => undefined);
    }
  };

  const togglePlay = () => {
    if (!playing && globalRef.current >= totalRef.current) seek(0);
    setPlaying((p) => !p);
  };

  /* ---- Thanh tua ---- */
  const msFromEvent = (clientX: number) => {
    const rect = barRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return { pct: 0, ms: 0 };
    const pct = clamp((clientX - rect.left) / rect.width, 0, 1);
    return { pct, ms: pct * totalMs };
  };

  const onBarMouseMove = (e: React.MouseEvent) => setHover(msFromEvent(e.clientX));
  const onBarPointerDown = (e: React.PointerEvent) => {
    draggingRef.current = true;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    seek(msFromEvent(e.clientX).ms);
  };
  const onBarPointerMove = (e: React.PointerEvent) => {
    if (draggingRef.current) seek(msFromEvent(e.clientX).ms);
  };
  const onBarPointerUp = (e: React.PointerEvent) => {
    draggingRef.current = false;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      /* bỏ qua */
    }
  };
  const onBarKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      seek(globalRef.current - 5000);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      seek(globalRef.current + 5000);
    } else if (e.key === " " || e.key === "Enter") {
      e.preventDefault();
      togglePlay();
    }
  };

  const chapterMarkers = useMemo(() => {
    if (totalMs <= 0) return [] as number[];
    const marks: number[] = [];
    timeline.forEach((s, i) => {
      const prev = timeline[i - 1];
      const isChapterStart =
        (s.kind === "question" && prev?.kind === "intro") ||
        s.kind === "transition" ||
        s.kind === "outro";
      if (isChapterStart) marks.push((s.globalStartMs / totalMs) * 100);
    });
    return marks;
  }, [timeline, totalMs]);

  const hoverSeg = hover ? timeline[findSegmentIndex(timeline, hover.ms)] : undefined;
  const progressPct = totalMs > 0 ? (globalMs / totalMs) * 100 : 0;

  const jumpToLesson = (l: AiQuestionLesson) => {
    const target = timeline.find((s) => s.kind === "question" && s.questionLesson?.questionId === l.questionId);
    if (target) seek(target.globalStartMs);
  };

  /* ---------------------------------------------------------------- */
  /* Render                                                           */
  /* ---------------------------------------------------------------- */

  const trackY = -pageIdx * H + (pageIdx > 0 ? PAGE_PEEK : 0);

  return (
    <div
      ref={rootRef}
      className={cn(
        "w-full flex flex-col gap-3",
        isFullscreen && "h-full bg-[#F1F5F9] p-3 overflow-y-auto"
      )}
    >
      <audio ref={audioRef} preload="auto" className="hidden" />

      {/* BẢNG GIẢNG: một tờ giấy dài, khung nhìn cuộn xuống từng câu */}
      <div
        onClick={togglePlay}
        className={cn(
          "relative flex flex-col bg-white border border-slate-200/90 rounded-xl overflow-hidden cursor-pointer",
          isFullscreen ? "flex-1 min-h-[320px]" : "h-[720px] sm:h-[660px] lg:h-auto lg:aspect-video"
        )}
      >
        <div ref={viewportRef} className="relative flex-1 min-h-0 overflow-hidden">
          <motion.div
            className="absolute left-0 right-0 top-0"
            style={{ height: H * pages.length }}
            initial={false}
            animate={{ y: trackY }}
            transition={jumpFar ? { duration: 0 } : SCROLL_TRANSITION}
          >
            {pages.map((p, i) => {
              if (Math.abs(i - pageIdx) > 1) return null;
              let content: React.ReactNode = null;
              if (p.kind === "intro") {
                content = (
                  <PageFrame footer="Tâm Chí Tài EduNexus">
                    <IntroPage examTitle={examTitle} subtitle={subtitle} count={shownLessons.length} />
                  </PageFrame>
                );
              } else if (p.kind === "outro") {
                content = (
                  <PageFrame footer="Kết thúc bài chữa">
                    <OutroPage
                      examTitle={examTitle}
                      count={shownLessons.length}
                      onReplay={() => {
                        seek(0);
                        setPlaying(true);
                      }}
                    />
                  </PageFrame>
                );
              } else {
                const isActive = i === pageIdx;
                let sIdx: number;
                let sProg: number;
                if (i < pageIdx) {
                  sIdx = p.lesson.steps.length - 1;
                  sProg = 1;
                } else if (i > pageIdx) {
                  sIdx = -1;
                  sProg = 0;
                } else if (seg?.kind === "question") {
                  sIdx = stepIdx;
                  sProg = stepProgress;
                } else {
                  sIdx = -1;
                  sProg = 0;
                }
                content = (
                  <QuestionPage
                    lesson={p.lesson}
                    stepIdx={sIdx}
                    progress={sProg}
                    isActive={isActive}
                    subsOn={subsOn}
                    mediaMap={mediaMap}
                  />
                );
              }
              return (
                <div
                  key={p.kind === "question" ? p.lesson.questionId : p.kind}
                  className="absolute left-0 right-0"
                  style={{ top: i * H, height: H }}
                >
                  {content}
                </div>
              );
            })}
          </motion.div>

          {/* Đuôi trang trước mờ nhẹ ở mép trên, như đang cuộn giấy */}
          {pageIdx > 0 && (
            <div
              aria-hidden
              className="pointer-events-none absolute inset-x-0 top-0 z-10 bg-gradient-to-b from-white/70 to-transparent"
              style={{ height: PAGE_PEEK }}
            />
          )}
        </div>

        {!playing && (
          <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
            <span className="w-14 h-14 rounded-full bg-[#1D4ED8]/90 text-white flex items-center justify-center">
              <Play className="w-6 h-6 fill-white ml-0.5" />
            </span>
          </div>
        )}
      </div>

      {/* ĐIỀU KHIỂN */}
      <div className="bg-white border border-slate-200/90 rounded-xl p-3 space-y-3">
        {/* Thanh tua tổng hợp */}
        <div
          ref={barRef}
          role="slider"
          tabIndex={0}
          aria-label="Thanh tua bài giảng"
          aria-valuemin={0}
          aria-valuemax={Math.round(totalMs / 1000)}
          aria-valuenow={Math.round(globalMs / 1000)}
          aria-valuetext={formatTime(globalMs) + " / " + formatTime(totalMs)}
          onKeyDown={onBarKeyDown}
          onMouseMove={onBarMouseMove}
          onMouseLeave={() => setHover(null)}
          onPointerDown={onBarPointerDown}
          onPointerMove={onBarPointerMove}
          onPointerUp={onBarPointerUp}
          className="group relative h-5 flex items-center cursor-pointer touch-none outline-none"
        >
          <div className="relative w-full h-1.5 group-hover:h-2.5 transition-all rounded-full bg-slate-200 overflow-hidden">
            <div
              className="absolute inset-y-0 left-0 bg-[#1D4ED8]"
              style={{ width: progressPct + "%" }}
            />
            {chapterMarkers.map((pct, i) => (
              <span
                key={i}
                className="absolute inset-y-0 w-[2px] -translate-x-1/2 bg-white"
                style={{ left: pct + "%" }}
              />
            ))}
          </div>
          <span
            className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3 h-3 rounded-full bg-[#1D4ED8] border-2 border-white opacity-0 group-hover:opacity-100 transition-opacity"
            style={{ left: progressPct + "%" }}
          />
          {hover && hoverSeg && (
            <div
              className="pointer-events-none absolute bottom-full mb-1.5 -translate-x-1/2 whitespace-nowrap rounded-md bg-slate-900 text-white text-[11px] font-medium px-2 py-1"
              style={{ left: clamp(hover.pct * 100, 8, 92) + "%" }}
            >
              {formatTime(hover.ms) + " • " + segmentLabel(hoverSeg)}
            </div>
          )}
        </div>

        {/* Hàng nút */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={togglePlay}
            aria-label={playing ? "Tạm dừng" : "Phát"}
            className="w-9 h-9 inline-flex items-center justify-center rounded-lg bg-[#1D4ED8] hover:bg-blue-800 text-white transition cursor-pointer"
          >
            {playing ? <Pause className="w-4 h-4 fill-white" /> : <Play className="w-4 h-4 fill-white ml-0.5" />}
          </button>
          <IconButton label="Lùi 5 giây" onClick={() => seek(globalRef.current - 5000)}>
            <RotateCcw className="w-4 h-4" />
          </IconButton>
          <IconButton label="Tiến 5 giây" onClick={() => seek(globalRef.current + 5000)}>
            <RotateCw className="w-4 h-4" />
          </IconButton>
          <span className="text-xs font-semibold text-slate-700 tabular-nums px-1">
            {formatTime(globalMs) + " / " + formatTime(totalMs)}
          </span>

          <div className="flex-1" />

          <div className="inline-flex rounded-lg border border-slate-200/90 overflow-hidden" role="group" aria-label="Tốc độ phát">
            {SPEEDS.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setRate(s)}
                aria-pressed={rate === s}
                className={cn(
                  "px-2 h-8 text-[11px] font-semibold transition cursor-pointer",
                  rate === s ? "bg-[#1D4ED8] text-white" : "bg-white text-slate-600 hover:bg-[#F8FAFC]"
                )}
              >
                {formatSpeed(s)}
              </button>
            ))}
          </div>

          <IconButton
            label={voiceOn ? "Tắt giọng đọc" : "Bật giọng đọc thử"}
            active={voiceOn}
            onClick={() => setVoiceOn((v) => !v)}
          >
            {voiceOn ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
          </IconButton>
          <IconButton
            label={subsOn ? "Tắt phụ đề" : "Bật phụ đề"}
            active={subsOn}
            onClick={() => setSubsOn((v) => !v)}
          >
            <Subtitles className="w-4 h-4" />
          </IconButton>
          <IconButton
            label={isFullscreen ? "Thoát toàn màn hình" : "Toàn màn hình"}
            onClick={toggleFullscreen}
          >
            {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
          </IconButton>
        </div>

        {/* Danh sách câu */}
        <div className="pt-3 border-t border-slate-100 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-700">
              Danh sách câu
            </span>
            {hasWrongData && (
              <button
                type="button"
                disabled={wrongCount === 0}
                onClick={() => setWrongOnly((v) => !v)}
                aria-pressed={effectiveWrongOnly}
                className={cn(
                  "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition",
                  wrongCount === 0
                    ? "bg-[#F8FAFC] border-slate-200/90 text-slate-400 cursor-not-allowed"
                    : effectiveWrongOnly
                      ? "bg-blue-50 border-blue-200 text-[#1D4ED8] cursor-pointer"
                      : "bg-white border-slate-200/90 text-slate-700 hover:bg-[#F8FAFC] cursor-pointer"
                )}
              >
                {effectiveWrongOnly && <Check className="w-3 h-3" />}
                <span>{"Chỉ phát câu làm sai (" + wrongCount + ")"}</span>
              </button>
            )}
          </div>

          <div className="flex gap-2 overflow-x-auto pb-1">
            {shownLessons.map((l) => {
              const active =
                lesson?.questionId === l.questionId ||
                (seg?.kind === "transition" && seg.questionLesson?.questionId === l.questionId);
              const isWrong = wrongSet.has(l.questionNumber);
              return (
                <button
                  key={l.questionId}
                  type="button"
                  onClick={() => {
                    jumpToLesson(l);
                    setPlaying(true);
                  }}
                  className={cn(
                    "shrink-0 text-left min-w-[132px] px-3 py-2 rounded-lg border transition cursor-pointer",
                    active
                      ? "bg-blue-50 border-blue-200"
                      : "bg-[#F8FAFC] border-slate-200/90 hover:bg-white"
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className={cn("text-xs font-bold", active ? "text-[#1D4ED8]" : "text-slate-800")}>
                      {l.questionLabel}
                    </span>
                    <span className="text-[10px] text-slate-500 tabular-nums">
                      {formatTime(l.totalDurationMs)}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500 truncate max-w-[150px] mt-0.5">
                    {l.topicTag || "Bài giảng"}
                  </div>
                  <div className="mt-1 flex items-center gap-1.5 text-[10px] font-semibold">
                    {active && playing && <span className="text-[#1D4ED8]">Đang phát</span>}
                    {active && !playing && <span className="text-[#1D4ED8]">Đang chọn</span>}
                    {isWrong && (
                      <span className="px-1.5 py-0.5 rounded bg-white border border-slate-200/90 text-[#DC2626]">
                        Làm sai
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

export { HomeworkVideoPlayer };
