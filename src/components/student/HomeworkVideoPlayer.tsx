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
}

/* ------------------------------------------------------------------ */
/* Tiện ích chung                                                      */
/* ------------------------------------------------------------------ */

const INTRO_MS = 3500;
const TRANSITION_MS = 1500;
const OUTRO_MS = 3000;
const SPEEDS = [1, 1.25, 1.5, 2];
const PEN_RED = "#DC2626";
const ACCENT = "#1D4ED8";
const AMBER = "#D97706";
const DEFAULT_VIEWBOX = "0 0 360 280";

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
/* MathTextRenderer: KaTeX + token ảnh, độc lập, gọn nhẹ               */
/* ------------------------------------------------------------------ */

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderPlain(s: string): string {
  return escapeHtml(s).replace(/\n/g, "<br/>");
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
function renderRichText(text: string, mediaMap?: Record<string, string>): string {
  const re =
    /\[img:\$?([^\]$]+)\$?\]|\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$|(\\begin\{(cases|aligned|array|matrix|pmatrix|bmatrix)\}[\s\S]+?\\end\{\5\})/g;
  let out = "";
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out += renderPlain(text.slice(last, m.index));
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
  if (last < text.length) out += renderPlain(text.slice(last));
  return out;
}

const MathTextRenderer = memo(function MathTextRenderer({
  text,
  mediaMap,
  className
}: {
  text: string;
  mediaMap?: Record<string, string>;
  className?: string;
}) {
  const html = useMemo(() => renderRichText(text || "", mediaMap), [text, mediaMap]);
  return <span className={className} dangerouslySetInnerHTML={{ __html: html }} />;
});

/* ------------------------------------------------------------------ */
/* Bộ dữ liệu mẫu: 3 câu Toán 12                                       */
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
): AiDiagramElement => ({ id, kind: "point", cx, cy, r: 4, ...o });

/** Đồ thị y = x^3 - 3x^2 + 2, gốc O(100;130), 52px/đơn vị trục x, 24px/đơn vị trục y. */
const CUBIC_PATH = (() => {
  const parts: string[] = [];
  for (let i = 0; i <= 44; i++) {
    const x = -1.2 + i * 0.1;
    const y = x * x * x - 3 * x * x + 2;
    const px = 100 + 52 * x;
    const py = 130 - 24 * y;
    parts.push((i === 0 ? "M" : "L") + px.toFixed(1) + " " + py.toFixed(1));
  }
  return parts.join(" ");
})();

export const DEMO_AI_LESSONS: AiQuestionLesson[] = [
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
    totalDurationMs: 24000,
    diagram: {
      type: "svg_vector",
      viewBox: DEFAULT_VIEWBOX,
      elements: [
        ln("axis-x", 20, 130, 335, 130, { strokeWidth: 1.4 }),
        ln("axis-y", 100, 272, 100, 14, { strokeWidth: 1.4 }),
        tx("lbl-x", 338, 146, "x"),
        tx("lbl-y", 108, 22, "y"),
        tx("lbl-o", 86, 146, "O"),
        {
          id: "curve",
          kind: "path",
          d: CUBIC_PATH,
          stroke: "#334155",
          strokeWidth: 2,
          drawAtStep: 1
        },
        pt("pt-max", 100, 82, { drawAtStep: 2, fill: "#334155" }),
        tx("lbl-max", 110, 76, "CĐ (0; 2)", { drawAtStep: 2 }),
        ln("guide-min-x", 204, 178, 204, 130, {
          dashed: true,
          strokeWidth: 1,
          stroke: "#94A3B8",
          drawAtStep: 3
        }),
        ln("guide-min-y", 204, 178, 100, 178, {
          dashed: true,
          strokeWidth: 1,
          stroke: "#94A3B8",
          drawAtStep: 3
        }),
        pt("pt-min", 204, 178, { drawAtStep: 3, fill: "#334155" }),
        tx("lbl-min", 212, 196, "CT (2; -2)", { drawAtStep: 3 })
      ]
    },
    steps: [
      {
        stepIndex: 0,
        startMs: 0,
        endMs: 5000,
        boardTitle: "Bước 1: Tính đạo hàm",
        boardLatex: String.raw`Đạo hàm của hàm số:
$$y' = 3x^2 - 6x = 3x(x-2)$$`,
        speech:
          "Đầu tiên, ta tính đạo hàm của hàm số. Đạo hàm y phẩy bằng ba x bình trừ sáu x, tức là ba x nhân x trừ hai.",
        penAction: { type: "underline", highlightText: "3x(x-2)", color: PEN_RED }
      },
      {
        stepIndex: 1,
        startMs: 5000,
        endMs: 10000,
        boardTitle: "Bước 2: Tìm điểm tới hạn",
        boardLatex: String.raw`Giải phương trình $y'=0$:
$$3x(x-2)=0 \Leftrightarrow x=0 \text{ hoặc } x=2$$`,
        speech:
          "Cho đạo hàm bằng không, ta được hai nghiệm là x bằng không và x bằng hai. Đồ thị hàm bậc ba có dạng như hình bên phải.",
        highlightDiagramIds: ["curve"]
      },
      {
        stepIndex: 2,
        startMs: 10000,
        endMs: 16000,
        boardTitle: "Bước 3: Xét dấu đạo hàm",
        boardLatex: String.raw`Xét dấu $y'$: $y'>0$ trên $(-\infty;0)$ và $(2;+\infty)$, $y'<0$ trên $(0;2)$.
Tại $x=0$, $y'$ đổi dấu từ $+$ sang $-$ nên điểm cực đại là $(0;2)$.`,
        speech:
          "Xét dấu đạo hàm. Tại x bằng không, đạo hàm đổi dấu từ dương sang âm, nên đây là điểm cực đại với tọa độ không phẩy hai.",
        highlightDiagramIds: ["pt-max", "lbl-max"]
      },
      {
        stepIndex: 3,
        startMs: 16000,
        endMs: 21000,
        boardTitle: "Bước 4: Xác định điểm cực tiểu",
        boardLatex: String.raw`Tại $x=2$, $y'$ đổi dấu từ $-$ sang $+$ nên đạt cực tiểu:
$$y(2)=2^3-3\cdot 2^2+2=-2$$`,
        speech:
          "Tại x bằng hai, đạo hàm đổi dấu từ âm sang dương, nên đây là điểm cực tiểu. Thay vào hàm số ta được y bằng âm hai.",
        highlightDiagramIds: ["pt-min", "lbl-min", "guide-min-x", "guide-min-y"],
        penAction: { type: "box", highlightText: "-2", color: PEN_RED }
      },
      {
        stepIndex: 4,
        startMs: 21000,
        endMs: 24000,
        boardTitle: "Kết luận",
        boardLatex: String.raw`Giá trị cực tiểu của hàm số là
$$y_{CT}=-2$$`,
        speech: "Vậy giá trị cực tiểu của hàm số là âm hai. Chọn đáp án C.",
        highlightDiagramIds: ["pt-min", "lbl-min"],
        penAction: { type: "box", highlightText: "-2", color: PEN_RED }
      }
    ]
  },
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
    totalDurationMs: 26000,
    diagram: {
      type: "svg_vector",
      viewBox: DEFAULT_VIEWBOX,
      elements: [
        ln("ab", 70, 220, 190, 250, { strokeWidth: 1.8 }),
        ln("bc", 190, 250, 300, 205, { strokeWidth: 1.8 }),
        ln("ac", 70, 220, 300, 205, { strokeWidth: 1.4, dashed: true }),
        {
          id: "right-b",
          kind: "path",
          d: "M176.4 246.6 L189.4 241.3 L203 244.7",
          stroke: "#334155",
          strokeWidth: 1.2,
          fill: "none"
        },
        tx("lbl-a", 52, 232, "A"),
        tx("lbl-b", 186, 270, "B"),
        tx("lbl-c", 306, 206, "C"),
        tx("lbl-len-a", 122, 258, "a", { fill: "#475569" }),
        tx("lbl-len-a3", 262, 240, "a\u221A3", { fill: "#475569" }),
        ln("sa", 70, 220, 70, 50, { strokeWidth: 1.8, drawAtStep: 1 }),
        ln("sb", 70, 50, 190, 250, { strokeWidth: 1.8, drawAtStep: 1 }),
        ln("sc", 70, 50, 300, 205, { strokeWidth: 1.8, drawAtStep: 1 }),
        tx("lbl-s", 58, 46, "S", { drawAtStep: 1 }),
        {
          id: "right-a",
          kind: "path",
          d: "M70 206 L83.6 209.4 L83.6 223.4",
          stroke: "#334155",
          strokeWidth: 1.2,
          fill: "none",
          drawAtStep: 1
        },
        tx("lbl-len-sa", 36, 138, "2a", { drawAtStep: 1, fill: "#475569" })
      ]
    },
    steps: [
      {
        stepIndex: 0,
        startMs: 0,
        endMs: 5500,
        boardTitle: "Bước 1: Nhắc lại công thức",
        boardLatex: String.raw`Thể tích khối chóp:
$$V_{S.ABC}=\dfrac{1}{3}\cdot S_{ABC}\cdot SA$$`,
        speech:
          "Thể tích khối chóp bằng một phần ba nhân diện tích đáy nhân chiều cao. Ta cần tìm diện tích đáy A B C và chiều cao.",
        highlightDiagramIds: ["ab", "bc", "ac", "right-b"],
        penAction: { type: "underline", color: PEN_RED }
      },
      {
        stepIndex: 1,
        startMs: 5500,
        endMs: 12000,
        boardTitle: "Bước 2: Xác định chiều cao",
        boardLatex: String.raw`Vì $SA \perp (ABC)$ nên $SA$ là đường cao của khối chóp:
$$h = SA = 2a$$`,
        speech:
          "Vì S A vuông góc với mặt phẳng A B C, nên S A chính là đường cao của khối chóp, có độ dài hai a.",
        highlightDiagramIds: ["sa", "right-a", "lbl-len-sa"],
        penAction: { type: "box", highlightText: "2a", color: PEN_RED }
      },
      {
        stepIndex: 2,
        startMs: 12000,
        endMs: 19500,
        boardTitle: "Bước 3: Tính diện tích đáy",
        boardLatex: String.raw`Đáy $ABC$ vuông tại $B$ nên:
$$S_{ABC}=\dfrac{1}{2}\cdot AB\cdot BC=\dfrac{1}{2}\cdot a\cdot a\sqrt{3}=\dfrac{a^2\sqrt{3}}{2}$$`,
        speech:
          "Tam giác A B C vuông tại B nên diện tích bằng một phần hai tích hai cạnh góc vuông, bằng a bình căn ba chia hai.",
        highlightDiagramIds: ["ab", "bc", "right-b", "lbl-len-a", "lbl-len-a3"],
        penAction: { type: "box", color: PEN_RED }
      },
      {
        stepIndex: 3,
        startMs: 19500,
        endMs: 26000,
        boardTitle: "Bước 4: Tính thể tích",
        boardLatex: String.raw`Thay vào công thức:
$$V=\dfrac{1}{3}\cdot\dfrac{a^2\sqrt{3}}{2}\cdot 2a=\dfrac{a^3\sqrt{3}}{3}$$`,
        speech:
          "Thay vào công thức, thể tích bằng a mũ ba căn ba chia ba. Chọn đáp án A.",
        highlightDiagramIds: ["sa", "ab", "bc", "ac"],
        penAction: { type: "box", color: PEN_RED }
      }
    ]
  },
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
    totalDurationMs: 24000,
    diagram: {
      type: "svg_vector",
      viewBox: DEFAULT_VIEWBOX,
      elements: [
        tx("turn-1", 133, 26, "Lần 1", { fill: "#64748B" }),
        tx("turn-2", 270, 26, "Lần 2", { fill: "#64748B" }),
        pt("root", 40, 140, { fill: "#334155" }),
        ln("br-x1", 40, 140, 150, 70),
        ln("br-d1", 40, 140, 150, 210),
        tx("lbl-x1", 62, 94, "6/10"),
        tx("lbl-d1", 60, 198, "4/10"),
        pt("node-x1", 150, 70, { fill: "#334155" }),
        pt("node-d1", 150, 210, { fill: "#334155" }),
        tx("txt-x1", 138, 58, "Xanh"),
        tx("txt-d1", 112, 232, "Đỏ"),
        ln("br-d1-d2", 150, 210, 290, 245, { drawAtStep: 1 }),
        tx("lbl-d1-d2", 222, 248, "3/9", { drawAtStep: 1 }),
        pt("node-d2", 290, 245, { fill: "#334155", drawAtStep: 1 }),
        tx("txt-d2", 300, 249, "Đỏ", { drawAtStep: 1 }),
        ln("br-d1-x2", 150, 210, 290, 175, { drawAtStep: 2 }),
        tx("lbl-d1-x2", 210, 184, "6/9", { drawAtStep: 2 }),
        pt("node-x2", 290, 175, { fill: "#334155", drawAtStep: 2 }),
        tx("txt-x2", 300, 179, "Xanh", { drawAtStep: 2 })
      ]
    },
    steps: [
      {
        stepIndex: 0,
        startMs: 0,
        endMs: 5000,
        boardTitle: "Bước 1: Đặt biến cố",
        boardLatex: String.raw`Gọi $A$: "bi thứ nhất màu đỏ", $B$: "bi thứ hai màu xanh". Cần tính:
$$P(B\mid A)$$`,
        speech:
          "Gọi A là biến cố bi thứ nhất màu đỏ, B là biến cố bi thứ hai màu xanh. Ta cần tính xác suất của B biết A.",
        penAction: { type: "underline", color: PEN_RED }
      },
      {
        stepIndex: 1,
        startMs: 5000,
        endMs: 11000,
        boardTitle: "Bước 2: Xét hộp sau lần lấy đầu",
        boardLatex: String.raw`Bi thứ nhất đỏ và không hoàn lại, hộp còn $9$ bi gồm $6$ xanh và $3$ đỏ.
$$6 + 3 = 9 \text{ bi}$$`,
        speech:
          "Vì bi thứ nhất màu đỏ và không được trả lại, trong hộp còn chín viên, gồm sáu bi xanh và ba bi đỏ.",
        highlightDiagramIds: ["br-d1", "node-d1", "txt-d1", "lbl-d1", "br-d1-d2", "lbl-d1-d2"]
      },
      {
        stepIndex: 2,
        startMs: 11000,
        endMs: 18000,
        boardTitle: "Bước 3: Tính xác suất",
        boardLatex: String.raw`Xác suất lấy được bi xanh trong $9$ bi còn lại:
$$P(B\mid A)=\dfrac{6}{9}=\dfrac{2}{3}$$`,
        speech:
          "Xác suất lấy được bi xanh trong chín bi còn lại là sáu phần chín, rút gọn bằng hai phần ba.",
        highlightDiagramIds: ["br-d1-x2", "lbl-d1-x2", "node-x2", "txt-x2"],
        penAction: { type: "box", color: PEN_RED }
      },
      {
        stepIndex: 3,
        startMs: 18000,
        endMs: 24000,
        boardTitle: "Kết luận",
        boardLatex: String.raw`Xác suất cần tìm là
$$P(B\mid A)=\dfrac{2}{3}$$`,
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
  if (seg.kind === "transition") return "Chuyển câu: " + seg.title;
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
          strokeWidth={2.2}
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
          strokeWidth={2}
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
          strokeWidth={2}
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
  const pen = step.penAction;
  const hasPen = Boolean(pen && pen.type !== "none");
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
          className="text-[13px] sm:text-sm text-slate-800 leading-relaxed [&_.katex-display]:my-1 [&_.katex-display]:text-left"
          style={{ clipPath: clip }}
        >
          {head.map((line, i) => (
            <div key={i}>
              <MathTextRenderer text={line} mediaMap={mediaMap} />
            </div>
          ))}
          <div
            className={cn("relative w-fit max-w-full", hasPen && "px-1.5 py-0.5")}
            title={pen?.highlightText}
          >
            <MathTextRenderer text={last} mediaMap={mediaMap} />
            {hasPen && pen && <PenOverlay action={pen} progress={isCurrent ? progress : 1} />}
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
/* Vùng 3: hình vẽ SVG                                                 */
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
  const baseStroke = el.stroke ?? "#334155";
  const baseWidth = el.strokeWidth ?? 1.6;
  const hl = el.kind === "point" || el.kind === "label" ? AMBER : ACCENT;
  const color = highlighted ? hl : baseStroke;
  const width = highlighted ? baseWidth + 1.2 : baseWidth;
  const fade = "opacity 0.6s ease, stroke 0.3s ease, stroke-width 0.3s ease, fill 0.3s ease";

  if (el.kind === "label") {
    return (
      <text
        x={el.x}
        y={el.y}
        fontSize={12}
        fontFamily="Georgia, 'Times New Roman', serif"
        fontStyle="italic"
        fontWeight={highlighted ? 700 : 400}
        fill={highlighted ? hl : el.fill ?? "#1E293B"}
        style={{ opacity: visible ? 1 : 0, transition: fade }}
      >
        {el.text}
      </text>
    );
  }

  if (el.kind === "point") {
    const r = el.r ?? 4;
    return (
      <g style={{ opacity: visible ? 1 : 0, transition: fade }}>
        {highlighted && (
          <circle cx={el.cx} cy={el.cy} r={r + 6} fill="none" stroke={AMBER} strokeWidth={1.4} opacity={0.55} />
        )}
        <circle cx={el.cx} cy={el.cy} r={highlighted ? r + 1 : r} fill={highlighted ? AMBER : el.fill ?? baseStroke} />
      </g>
    );
  }

  const drawStyle: React.CSSProperties = el.dashed
    ? { strokeDasharray: "5 4", opacity: visible ? 1 : 0, transition: fade }
    : {
        strokeDasharray: 1,
        strokeDashoffset: visible ? 0 : 1,
        transition: "stroke-dashoffset 1.1s ease-in-out, stroke 0.3s ease, stroke-width 0.3s ease"
      };

  const common = {
    stroke: color,
    strokeWidth: width,
    fill: el.fill ?? "none",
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

export { HomeworkVideoPlayer };

export default function HomeworkVideoPlayer({
  examTitle,
  lessons,
  wrongQuestionNumbers,
  mediaMap,
  initialQuestionNumber
}: HomeworkVideoPlayerProps) {
  const baseLessons = useMemo(
    () => (lessons && lessons.length > 0 ? lessons : DEMO_AI_LESSONS),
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

  const [globalMs, setGlobalMs] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const [voiceOn, setVoiceOn] = useState<boolean>(() => baseLessons.some((l) => Boolean(l.audioUrl)));
  const [subsOn, setSubsOn] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [hover, setHover] = useState<{ pct: number; ms: number } | null>(null);

  const globalRef = useRef(0);
  const playingRef = useRef(false);
  const rateRef = useRef(1);
  const totalRef = useRef(totalMs);
  const timelineRef = useRef(timeline);
  const draggingRef = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const stepsScrollRef = useRef<HTMLDivElement>(null);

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
  const highlightIds = useMemo(
    () => new Set(currentStep?.highlightDiagramIds ?? []),
    [currentStep]
  );
  const answerRevealed = Boolean(lesson && stepIdx >= lesson.steps.length - 1 && stepIdx >= 0);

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

  /* ---- Tự cuộn bảng lời giải ---- */
  const lessonId = lesson?.questionId;
  useEffect(() => {
    const el = stepsScrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [lessonId, stepIdx]);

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

  const renderBoard = () => {
    if (!seg) return null;

    if (seg.kind === "intro") {
      return (
        <div className="flex-1 flex flex-col items-center justify-center text-center bg-[#1D4ED8] text-white px-6 py-10">
          <div className="text-xs sm:text-sm font-semibold tracking-[0.2em] uppercase text-blue-100">
            Tâm Chí Tài EduNexus
          </div>
          <h3 className="mt-3 text-xl sm:text-3xl font-bold tracking-tight max-w-2xl">{examTitle}</h3>
          <div className="mt-4 h-px w-16 bg-white/60" />
          <p className="mt-4 text-sm text-blue-100">
            {"Bài chữa bảng giảng AI • " + shownLessons.length + " câu"}
          </p>
        </div>
      );
    }

    if (seg.kind === "transition") {
      const next = seg.questionLesson;
      return (
        <div className="flex-1 flex flex-col items-center justify-center text-center bg-white px-6 py-10">
          <div className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-400">Tiếp theo</div>
          <h3 className="mt-3 text-2xl sm:text-3xl font-bold text-[#1D4ED8]">{next?.questionLabel}</h3>
          {next?.topicTag && <p className="mt-2 text-sm text-slate-600">{next.topicTag}</p>}
        </div>
      );
    }

    if (seg.kind === "outro") {
      return (
        <div className="flex-1 flex flex-col items-center justify-center text-center bg-[#1D4ED8] text-white px-6 py-10">
          <div className="w-10 h-10 rounded-full bg-white/15 flex items-center justify-center">
            <Check className="w-5 h-5" />
          </div>
          <h3 className="mt-4 text-xl sm:text-2xl font-bold">Hoàn thành bài chữa</h3>
          <p className="mt-2 text-sm text-blue-100 max-w-md">
            {"Bạn đã xem hết " + shownLessons.length + " câu của " + examTitle + "."}
          </p>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              seek(0);
              setPlaying(true);
            }}
            className="mt-5 inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-white text-[#1D4ED8] text-xs font-semibold cursor-pointer hover:bg-blue-50 transition"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Xem lại từ đầu</span>
          </button>
        </div>
      );
    }

    if (!lesson) return null;

    return (
      <div className="flex-1 min-h-0 flex flex-col">
        {/* VÙNG 1: ĐỀ BÀI GHIM */}
        <div className="shrink-0 bg-white border-b border-slate-200/90 px-4 py-2.5 lg:max-h-[38%] lg:overflow-y-auto">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="text-[11px] font-bold text-[#1D4ED8] mb-0.5">
                {lesson.questionLabel + (lesson.topicTag ? " • " + lesson.topicTag : "")}
              </div>
              <div className="text-[13px] text-slate-800 leading-relaxed">
                <MathTextRenderer text={lesson.promptHtml} mediaMap={mediaMap} />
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
                      "flex items-center gap-1.5 px-2 py-1 rounded-md border text-[12px] transition-colors",
                      isRight
                        ? "bg-blue-50 border-blue-200 text-[#1D4ED8] font-semibold"
                        : "bg-[#F8FAFC] border-slate-200/90 text-slate-700"
                    )}
                  >
                    <span className="font-bold">{o.key + "."}</span>
                    <MathTextRenderer text={o.textHtml} mediaMap={mediaMap} />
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
            className="lg:col-span-3 min-h-[200px] max-h-[320px] lg:max-h-none overflow-auto bg-white px-3 py-3 space-y-2.5"
          >
            {stepIdx < 0 ? (
              <p className="text-xs text-slate-400 px-1">Bấm Play để bắt đầu bài giảng.</p>
            ) : (
              lesson.steps.slice(0, stepIdx + 1).map((st, i) => (
                <StepBlock
                  key={lesson.questionId + "-" + st.stepIndex}
                  step={st}
                  isCurrent={i === stepIdx}
                  progress={i === stepIdx ? stepProgress : 1}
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
            {currentStep?.speech ?? ""}
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      ref={rootRef}
      className={cn(
        "w-full flex flex-col gap-3",
        isFullscreen && "h-full bg-[#F1F5F9] p-3 overflow-y-auto"
      )}
    >
      <audio ref={audioRef} preload="auto" className="hidden" />

      {/* BẢNG GIẢNG */}
      <div
        onClick={togglePlay}
        className={cn(
          "relative flex flex-col bg-white border border-slate-200/90 rounded-xl overflow-hidden cursor-pointer",
          isFullscreen ? "flex-1 min-h-[320px]" : "lg:aspect-video"
        )}
      >
        <motion.div
          key={seg?.id}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.3 }}
          className="flex-1 min-h-0 flex flex-col"
        >
          {renderBoard()}
        </motion.div>

        {!playing && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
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
              const active = lesson?.questionId === l.questionId || (seg?.kind === "transition" && seg.questionLesson?.questionId === l.questionId);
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
