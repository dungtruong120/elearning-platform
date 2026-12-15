"use client";

import React, {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { AnimatePresence, motion } from "framer-motion";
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
  PenTool
} from "lucide-react";
import type {
  AiDiagramElement,
  AiLessonStep,
  AiPenAction,
  AiQuestionLesson,
  VirtualTimelineSegment
} from "@/types/ai-lesson";

type AiLessonStepWithNote = AiLessonStep & {
  diagramNote?: string;
};

/* ------------------------------------------------------------------ */
/* Props                                                               */
/* ------------------------------------------------------------------ */

export interface HomeworkVideoPlayerProps {
  examTitle: string;
  /** Nếu không truyền hoặc rỗng, tự động dùng bộ 3 câu Toán 12 mẫu DEMO_AI_LESSONS. */
  lessons?: AiQuestionLesson[];
  /** Số thứ tự các câu học sinh làm sai (để lọc "Chỉ phát câu làm sai"). */
  wrongQuestionNumbers?: number[];
  mediaMap?: Record<string, string>;
  /** Tự động nhảy tới câu này khi khởi tạo hoặc khi jumpSignal thay đổi. */
  initialQuestionNumber?: number;
  /** Tăng giá trị mỗi khi cần nhảy thẳng & tự động phát tới initialQuestionNumber (kể cả khi bấm lại cùng 1 câu). */
  jumpSignal?: number;
}

/* ------------------------------------------------------------------ */
/* Hằng số & tiện ích                                                  */
/* ------------------------------------------------------------------ */

const INTRO_MS = 3500;
const OUTRO_MS = 3000;
const SPEEDS = [1, 1.25, 1.5, 2];
const PEN_RED = "#DC2626";
const INK = "#1E293B";
const DEFAULT_VIEWBOX = "0 0 360 280";
const PAPER_SCROLL_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];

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

/** Bỏ thẻ nhấn SSML `[[...]]` và `|` khi hiển thị phụ đề hoặc đọc bằng Web Speech API. */
function cleanSpeechForDisplay(raw?: string): string {
  if (!raw) return "";
  return String(raw)
    .replace(/\[\[([\s\S]*?)\]\]/g, "$1")
    .replace(/\s*\|\s*/g, ", ")
    .replace(/\s+/g, " ")
    .trim();
}

/* ------------------------------------------------------------------ */
/* MathTextRenderer: Tự động chuẩn hóa bọc $ + KaTeX + Token ảnh       */
/* ------------------------------------------------------------------ */

interface MarkSpec {
  phrase: string;
  style: "underline" | "circle" | "box";
}

const LATEX_SIGNAL_RE =
  /\\(?:d?frac|lim|implies|Rightarrow|Leftrightarrow|iff|sqrt|vec|text|cdot|times|infty|le|ge|neq|approx|pm|mp|sin|cos|tan|cot|log|ln|int|sum|prod|perp|parallel|angle|triangle|over|left|right|to|rightarrow|nearrow|searrow|mid|begin|end)\b|[\^_]\{[^}]+\}/;

const VIETNAMESE_PROSE_WORD_RE =
  /[àáảãạăắằẳẵặâấầẩẫậđèéẻẽẹêếềểễệìíỉĩịòóỏõọôốồổỗộơớờởỡợùúủũụưứừửữựỳýỷỹỵ]/i;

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
  const cleaned = src
    .replace(/\\in\s+fty/gi, "\\infty")
    .replace(
      /(\\infty|\\cup|\\cap|\\notin|\\subseteq|\\subset(?![a-zA-Z])|\\in(?![a-zA-Z])|\\forall|\\exists|\\rightarrow|\\Rightarrow|\\Leftrightarrow|\\implies)([a-zA-Z])/g,
      "$1 $2"
    )
    .trim();

  try {
    return katex.renderToString(cleaned, {
      displayMode,
      throwOnError: false,
      strict: "ignore",
      output: "html"
    });
  } catch {
    return escapeHtml(src);
  }
}

const MATH_WORD_WHITELIST = new Set([
  "sin", "cos", "tan", "cot", "sec", "csc", "arcsin", "arccos", "arctan",
  "log", "ln", "lg", "lim", "max", "min", "sup", "inf", "exp", "det", "deg",
  "mod", "gcd", "lcm", "arg", "dim", "ker", "hom", "oxy", "oxyz", "dx", "dy", "dt", "du"
]);

function isProseWord(word: string): boolean {
  const clean = word.replace(/^[^a-zA-Zà-ỹÀ-ỸđĐ]+|[^a-zA-Zà-ỹÀ-ỸđĐ]+$/g, "");
  if (!clean) return false;
  if (VIETNAMESE_PROSE_WORD_RE.test(clean)) return true;
  if (clean.length < 2) return false;
  if (/^[A-Z]{2,5}$/.test(clean)) return false; // Nhãn hình học/hệ trục: AB, ABC, SA, CT...
  if (MATH_WORD_WHITELIST.has(clean.toLowerCase())) return false;
  return /^[a-zA-Z]{2,}$/.test(clean);
}

function hasProseOutsideLatex(segment: string): boolean {
  const stripped = segment
    .replace(/\\text\{[^}]*\}/g, " ")
    .replace(/\\[a-zA-Z]+/g, " ");
  return stripped.split(/\s+/).some((w) => isProseWord(w));
}

/**
 * Quét một đoạn text thuần (chưa có dấu `$`) nhưng có chứa lệnh LaTeX thô (VD: `y = \frac{2x-1}{x+1}`)
 * và bọc chính xác phần biểu thức toán học trong `$...$` mà không làm vỡ ngoặc `{...}`.
 */
function wrapBareLatexSegment(segment: string): string {
  if (!LATEX_SIGNAL_RE.test(segment)) return segment;

  const trimmed = segment.trim();
  if (!trimmed) return segment;

  // Nếu dòng có cấu trúc "Lời dẫn tiếng Việt: <biểu thức chứa LaTeX>"
  const colonIdx = segment.indexOf(":");
  if (colonIdx > 0) {
    const left = segment.slice(0, colonIdx + 1);
    const right = segment.slice(colonIdx + 1);
    if (!LATEX_SIGNAL_RE.test(left) && LATEX_SIGNAL_RE.test(right)) {
      const rightTrim = right.trim();
      const leadSpace = right.slice(0, right.indexOf(rightTrim));
      const wrappedRight = hasProseOutsideLatex(rightTrim)
        ? wrapBareLatexSegment(rightTrim)
        : `$${rightTrim}$`;
      return left + leadSpace + wrappedRight;
    }
  }

  // Nếu toàn bộ đoạn không có từ văn xuôi (bỏ qua \text{...}), bọc trọn trong $...$
  if (!hasProseOutsideLatex(trimmed)) {
    const lead = segment.slice(0, segment.indexOf(trimmed));
    const tail = segment.slice(segment.indexOf(trimmed) + trimmed.length);
    return `${lead}$${trimmed}$${tail}`;
  }

  // Đoạn pha trộn chữ tiếng Việt + lệnh LaTeX: gom các cụm toán học liên tiếp kèm ngoặc cân bằng
  const tokens: string[] = [];
  let i = 0;
  while (i < segment.length) {
    if (/\s/.test(segment[i])) {
      let j = i;
      while (j < segment.length && /\s/.test(segment[j])) j++;
      tokens.push(segment.slice(i, j));
      i = j;
      continue;
    }

    let j = i;
    let braceDepth = 0;
    while (j < segment.length) {
      const ch = segment[j];
      if (ch === "{") braceDepth += 1;
      else if (ch === "}" && braceDepth > 0) braceDepth -= 1;
      else if (braceDepth === 0 && /\s/.test(ch)) break;
      j++;
    }
    tokens.push(segment.slice(i, j));
    i = j;
  }

  const isMathToken = (tok: string): boolean => {
    const t = tok.trim();
    if (!t) return false;
    if (LATEX_SIGNAL_RE.test(t)) return true;
    if (isProseWord(t)) return false;
    return /^[a-zA-Z0-9_()[\]{}+\-*/=<>.,;:|'^!]+$/.test(t) &&
      (/[=+\-*/<>^_\\0-9()]/.test(t) || t.length === 1 || /^[A-Z]{2,5}$/.test(t));
  };

  let out = "";
  let idx = 0;
  while (idx < tokens.length) {
    if (!isMathToken(tokens[idx])) {
      out += tokens[idx];
      idx++;
      continue;
    }

    let end = idx;
    let hasLatexCmd = LATEX_SIGNAL_RE.test(tokens[idx]);
    while (end + 1 < tokens.length) {
      const next = tokens[end + 1];
      if (/^\s+$/.test(next)) {
        if (end + 2 < tokens.length && isMathToken(tokens[end + 2])) {
          if (LATEX_SIGNAL_RE.test(tokens[end + 2])) hasLatexCmd = true;
          end += 2;
          continue;
        }
        break;
      }
      if (isMathToken(next)) {
        if (LATEX_SIGNAL_RE.test(next)) hasLatexCmd = true;
        end += 1;
        continue;
      }
      break;
    }

    const chunk = tokens.slice(idx, end + 1).join("");
    if (hasLatexCmd) {
      const trailingPunct = chunk.match(/([.,;:])$/);
      if (trailingPunct && !chunk.endsWith("\\.")) {
        out += `$${chunk.slice(0, -1).trim()}$${trailingPunct[1]}`;
      } else {
        out += `$${chunk.trim()}$`;
      }
    } else {
      out += chunk;
    }
    idx = end + 1;
  }

  return out;
}

/**
 * Chuẩn hóa `boardLatex` trước khi đưa vào KaTeX:
 * - Đổi `\[...\]` -> `$$...$$`, `\(...\)` -> `$...$`
 * - Tự động bọc `$...$` cho các dòng hoặc cụm có lệnh LaTeX thô (`\frac`, `\lim`, `\implies`, `\sqrt`, `^{`, `_{`...)
 *   nhưng chưa có dấu `$` bao quanh.
 */
function ensureMathWrapped(rawText: string): string {
  if (!rawText) return "";

  let normalized = String(rawText)
    .replace(/\\\[([\s\S]*?)\\\]/g, (_, expr) => `$$${expr}$$`)
    .replace(/\\\(([\s\S]*?)\\\)/g, (_, expr) => `$${expr}$`);

  // Bảo vệ các block đã bọc đúng ($$...$$, $...$, \begin{...}...\end{...}, [img:...])
  const existingMathRe =
    /\[img:\$?([^\]$]+)\$?\]|\$\$[\s\S]+?\$\$|\$[^$\n]+?\$|\\begin\{(cases|aligned|array|matrix|pmatrix|bmatrix)\}[\s\S]+?\\end\{\2\}/g;

  let result = "";
  let last = 0;
  let m: RegExpExecArray | null;

  while ((m = existingMathRe.exec(normalized)) !== null) {
    if (m.index > last) {
      const plainChunk = normalized.slice(last, m.index);
      result += plainChunk
        .split("\n")
        .map((line) => wrapBareLatexSegment(line))
        .join("\n");
    }
    result += m[0];
    last = m.index + m[0].length;
  }

  if (last < normalized.length) {
    const tail = normalized.slice(last);
    result += tail
      .split("\n")
      .map((line) => wrapBareLatexSegment(line))
      .join("\n");
  }

  return result;
}

/**
 * Tách các dòng trong `boardLatex` mà KHÔNG cắt đôi block `$$...$$` hay `\begin{...}...\end{...}`.
 */
function splitBoardLatexLines(rawText: string): string[] {
  const prepared = ensureMathWrapped(rawText);
  const lines: string[] = [];
  let current = "";
  let inDisplayMath = false;
  let envDepth = 0;

  let i = 0;
  while (i < prepared.length) {
    if (prepared[i] === "$" && prepared[i + 1] === "$") {
      inDisplayMath = !inDisplayMath;
      current += "$$";
      i += 2;
      continue;
    }
    if (prepared.startsWith("\\begin{", i)) {
      envDepth += 1;
      current += "\\begin{";
      i += 7;
      continue;
    }
    if (prepared.startsWith("\\end{", i)) {
      envDepth = Math.max(0, envDepth - 1);
      current += "\\end{";
      i += 5;
      continue;
    }
    if (prepared[i] === "\n" && !inDisplayMath && envDepth === 0) {
      lines.push(current);
      current = "";
      i += 1;
      continue;
    }
    current += prepared[i];
    i += 1;
  }

  lines.push(current);
  return lines.filter((l, idx) => l.trim().length > 0 || idx === lines.length - 1);
}

const SAFE_URL = /^(https?:|data:image\/|blob:|\/)/i;

function renderRichText(
  text: string,
  mediaMap?: Record<string, string>,
  mark?: MarkSpec
): string {
  const prepared = ensureMathWrapped(text || "");
  const re =
    /\[img:\$?([^\]$]+)\$?\]|\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$|(\\begin\{(cases|aligned|array|matrix|pmatrix|bmatrix)\}[\s\S]+?\\end\{\5\})/g;
  let out = "";
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(prepared)) !== null) {
    if (m.index > last) out += renderPlain(prepared.slice(last, m.index), mark);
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
  if (last < prepared.length) out += renderPlain(prepared.slice(last), mark);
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
/* Bộ dữ liệu mẫu: 3 câu Toán 12 chuẩn sư phạm 4 bước & nét mảnh SGK   */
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

const gx = (x: number) => 110 + 48 * x;
const gy = (y: number) => 140 - 22 * y;
const f3 = (x: number) => x * x * x - 3 * x * x + 2;
const df3 = (x: number) => 3 * x * x - 6 * x;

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
    totalDurationMs: 36000,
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
          drawAtStep: 1
        },
        pt("pt-max", gx(0), gy(2), { drawAtStep: 3 }),
        tx("lbl-max", 118, 92, "(0; 2)", { drawAtStep: 3 }),
        tx("lbl-ymax", 94, 100, "2", { drawAtStep: 3 }),
        ln("guide-min-x", gx(2), gy(-2), gx(2), 140, {
          dashed: true,
          stroke: "#64748B",
          strokeWidth: 1.1,
          drawAtStep: 4
        }),
        ln("guide-min-y", gx(2), gy(-2), 110, gy(-2), {
          dashed: true,
          stroke: "#64748B",
          strokeWidth: 1.1,
          drawAtStep: 4
        }),
        tx("lbl-xmin", gx(2) - 3, 153, "2", { drawAtStep: 4 }),
        tx("lbl-ymin", 86, gy(-2) + 4, "\u22122", { drawAtStep: 4 }),
        pt("pt-min", gx(2), gy(-2), { drawAtStep: 4 }),
        tx("lbl-min", gx(2) + 8, gy(-2) + 14, "(2; \u22122)", { drawAtStep: 4 })
      ]
    },
    steps: [
      {
        stepIndex: 0,
        startMs: 0,
        endMs: 6500,
        boardTitle: "Bước 0: Phân tích đề bài",
        boardLatex: String.raw`Đề hỏi giá trị cực tiểu, tức là tìm tung độ $y_{CT}$, không phải hoành độ điểm cực tiểu $x_{CT}$.
Hướng giải: tính $y'$, tìm nghiệm, lập bảng biến thiên rồi thay $x_{CT}$ vào hàm số.`,
        speech:
          "Thầy chào các em. Quan sát đề bài, từ khóa cực kỳ quan trọng là [[giá trị cực tiểu]] | Đề hỏi giá trị cực tiểu nghĩa là tìm [[tung độ y cực tiểu]], nhiều bạn rất hay nhầm sang điểm cực tiểu x bằng hai.",
        diagramNote: String.raw`Cần tìm tung độ $y_{CT}$ của điểm thấp nhất cục bộ trên đồ thị.`,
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
        endMs: 13000,
        boardTitle: "Bước 1: Tính đạo hàm và tìm nghiệm",
        boardLatex: String.raw`Tại điểm cực trị của hàm đa thức, đạo hàm bằng $0$:
$$y' = 3x^2 - 6x = 3x(x-2) = 0 \Leftrightarrow x = 0 \text{ hoặc } x = 2$$`,
        speech:
          "Ta tính đạo hàm y phẩy bằng ba x bình phương trừ sáu x. Cho đạo hàm bằng không, ta giải được hai nghiệm là [[x bằng không]] và [[x bằng hai]].",
        diagramNote: String.raw`Đồ thị hàm bậc ba có tiếp tuyến nằm ngang tại $x = 0$ và $x = 2$.`,
        penAction: { type: "underline", color: PEN_RED }
      },
      {
        stepIndex: 2,
        startMs: 13000,
        endMs: 21000,
        boardTitle: "Bước 2: Tại sao xét được dấu ngay?",
        boardLatex: String.raw`Vì $y'=3x^2-6x$ là tam thức bậc hai có hệ số $a=3>0$, theo quy tắc "trong trái, ngoài cùng":
$y'<0$ trên khoảng $(0;2)$ và $y'>0$ ngoài khoảng đó.`,
        speech:
          "Tại sao ta biết ngay dấu của y phẩy? | Vì y phẩy là tam thức bậc hai có hệ số a bằng ba dương, nên theo quy tắc [[trong trái, ngoài cùng]], y phẩy âm trong khoảng không hai và dương ở ngoài khoảng đó."
      },
      {
        stepIndex: 3,
        startMs: 21000,
        endMs: 28000,
        boardTitle: "Bước 3: Bảng biến thiên thu gọn",
        boardLatex: String.raw`$$\begin{array}{c|ccccccc} x & -\infty & & 0 & & 2 & & +\infty \\ \hline y' & & + & 0 & - & 0 & + & \\ \hline y & & \nearrow & 2 & \searrow & -2 & \nearrow & \end{array}$$`,
        speech:
          "Lập bảng biến thiên ta thấy ngay tại x bằng không hàm số đạt [[cực đại bằng hai]] | còn tại x bằng hai đạo hàm đổi dấu từ âm sang dương nên đạt [[cực tiểu]].",
        diagramNote: String.raw`Điểm cực đại của đồ thị nằm tại tọa độ $(0; 2)$.`,
        highlightDiagramIds: ["pt-max", "lbl-max", "lbl-ymax"],
        penAction: { type: "box", color: PEN_RED }
      },
      {
        stepIndex: 4,
        startMs: 28000,
        endMs: 36000,
        boardTitle: "Bước 4: Tính tung độ và chốt đáp án",
        boardLatex: String.raw`Thay $x_{CT}=2$ vào hàm số ban đầu:
$$y_{CT} = y(2) = 2^3 - 3\cdot 2^2 + 2 = -2 \quad \Rightarrow \quad \text{Chọn C}$$`,
        speech:
          "Thay x bằng hai vào hàm số ban đầu, ta được tám trừ mười hai cộng hai bằng [[âm hai]] | Vậy giá trị cực tiểu bằng âm hai, các em chọn [[đáp án C]].",
        diagramNote: String.raw`Gióng từ điểm cực tiểu $(2; -2)$ sang trục $Oy$ được $y_{CT} = -2$.`,
        highlightDiagramIds: [
          "pt-min",
          "lbl-min",
          "guide-min-x",
          "guide-min-y",
          "lbl-xmin",
          "lbl-ymin"
        ],
        penAction: { type: "box", color: PEN_RED }
      }
    ] as AiLessonStepWithNote[]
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
    totalDurationMs: 34000,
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
        ln("ab", 70, 220, 190, 250, { stroke: INK, strokeWidth: 1.5 }),
        ln("bc", 190, 250, 300, 205, { stroke: INK, strokeWidth: 1.5 }),
        ln("ac", 70, 220, 300, 205, {
          dashed: true,
          dashArray: "4 3",
          stroke: "#64748B",
          strokeWidth: 1.2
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
        ln("sa", 70, 220, 70, 50, { stroke: INK, strokeWidth: 1.5, drawAtStep: 1 }),
        ln("sb", 70, 50, 190, 250, { stroke: INK, strokeWidth: 1.5, drawAtStep: 1 }),
        ln("sc", 70, 50, 300, 205, { stroke: INK, strokeWidth: 1.5, drawAtStep: 1 }),
        tx("lbl-s", 58, 46, "S", { drawAtStep: 1 }),
        {
          id: "right-a",
          kind: "path",
          d: "M70 206 L83.6 209.4 L83.6 223.4",
          stroke: INK,
          strokeWidth: 1.1,
          drawAtStep: 1
        },
        tx("lbl-len-sa", 36, 138, "2a", { drawAtStep: 1, fill: "#475569" })
      ]
    },
    steps: [
      {
        stepIndex: 0,
        startMs: 0,
        endMs: 6500,
        boardTitle: "Bước 0: Phân tích đề bài",
        boardLatex: String.raw`Đề yêu cầu tính thể tích khối chóp $S.ABC$, ta cần xác định 2 yếu tố: chiều cao $h$ và diện tích đáy $S_{ABC}$.
Lưu ý bẫy hay gặp: quên hệ số $\dfrac{1}{3}$ của khối chóp.`,
        speech:
          "Các em quan sát đề câu hai. Để tính [[thể tích khối chóp]], ta cần tìm chiều cao và diện tích đáy | Lưu ý rất nhiều bạn hay quên [[hệ số một phần ba]] ở đầu công thức.",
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
        endMs: 14000,
        boardTitle: "Bước 1: Xác định chiều cao (tại sao là SA?)",
        boardLatex: String.raw`Vì $SA \perp (ABC)$ nên $SA$ vuông góc với mặt phẳng đáy, suy ra $SA$ chính là chiều cao:
$$h = SA = 2a$$`,
        speech:
          "Tại sao S A là chiều cao của khối chóp? | Vì giả thiết cho [[S A vuông góc với mặt phẳng đáy]], nên độ dài đường cao h chính bằng [[hai a]].",
        diagramNote: String.raw`Cạnh $SA$ vuông góc với mặt đáy $(ABC)$ nên $h = SA = 2a$.`,
        highlightDiagramIds: ["sa", "right-a", "lbl-len-sa"],
        penAction: { type: "underline", color: PEN_RED }
      },
      {
        stepIndex: 2,
        startMs: 14000,
        endMs: 24000,
        boardTitle: "Bước 2: Tính diện tích đáy ABC",
        boardLatex: String.raw`Đáy $ABC$ vuông tại $B$ nên hai cạnh góc vuông là $AB$ và $BC$:
$$S_{ABC}=\dfrac{1}{2}\cdot AB\cdot BC=\dfrac{1}{2}\cdot a\cdot a\sqrt{3}=\dfrac{a^2\sqrt{3}}{2}$$`,
        speech:
          "Tam giác A B C [[vuông tại B]] nên hai cạnh góc vuông là A B và B C. Diện tích đáy bằng một phần hai tích hai cạnh góc vuông, kết quả là [[a bình phương căn ba chia hai]].",
        diagramNote: String.raw`Đáy $ABC$ vuông tại $B$ với hai cạnh góc vuông $AB = a$, $BC = a\sqrt{3}$.`,
        highlightDiagramIds: ["base-fill", "ab", "bc", "right-b", "lbl-len-a", "lbl-len-a3"],
        penAction: { type: "box", color: PEN_RED }
      },
      {
        stepIndex: 3,
        startMs: 24000,
        endMs: 34000,
        boardTitle: "Bước 3: Thay số và chốt đáp án",
        boardLatex: String.raw`$$V_{S.ABC}=\dfrac{1}{3}\cdot S_{ABC}\cdot SA=\dfrac{1}{3}\cdot\dfrac{a^2\sqrt{3}}{2}\cdot 2a=\dfrac{a^3\sqrt{3}}{3} \quad \Rightarrow \quad \text{Chọn A}$$`,
        speech:
          "Thay vào công thức một phần ba diện tích đáy nhân chiều cao, số hai ở tử rút gọn với số hai ở mẫu, còn lại [[a mũ ba căn ba chia ba]] | Ta chọn [[đáp án A]].",
        highlightDiagramIds: ["sa", "base-fill"],
        penAction: { type: "box", color: PEN_RED }
      }
    ] as AiLessonStepWithNote[]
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
    totalDurationMs: 28000,
    diagram: {
      type: "svg_vector",
      viewBox: DEFAULT_VIEWBOX,
      elements: [
        tx("turn-1", 133, 26, "Lần 1", { fill: "#64748B" }),
        tx("turn-2", 270, 26, "Lần 2", { fill: "#64748B" }),
        ln("br-x1", 40, 140, 150, 70, { stroke: INK, strokeWidth: 1.5 }),
        ln("br-d1", 40, 140, 150, 210, { stroke: INK, strokeWidth: 1.5 }),
        pt("root", 40, 140),
        tx("lbl-x1", 62, 94, "6/10"),
        tx("lbl-d1", 60, 198, "4/10"),
        pt("node-x1", 150, 70),
        pt("node-d1", 150, 210),
        tx("txt-x1", 138, 58, "Xanh"),
        tx("txt-d1", 112, 232, "Đỏ"),
        ln("br-d1-d2", 150, 210, 290, 245, {
          dashed: true,
          stroke: "#64748B",
          strokeWidth: 1.2,
          drawAtStep: 1
        }),
        tx("lbl-d1-d2", 222, 248, "3/9", { drawAtStep: 1 }),
        pt("node-d2", 290, 245, { drawAtStep: 1 }),
        tx("txt-d2", 300, 249, "Đỏ", { drawAtStep: 1 }),
        ln("br-d1-x2", 150, 210, 290, 175, { stroke: INK, strokeWidth: 1.5, drawAtStep: 2 }),
        tx("lbl-d1-x2", 210, 184, "6/9", { drawAtStep: 2 }),
        pt("node-x2", 290, 175, { drawAtStep: 2 }),
        tx("txt-x2", 300, 179, "Xanh", { drawAtStep: 2 })
      ]
    },
    steps: [
      {
        stepIndex: 0,
        startMs: 0,
        endMs: 7000,
        boardTitle: "Bước 0: Phân tích đề bài",
        boardLatex: String.raw`Cụm từ "biết viên bi thứ nhất màu đỏ" báo hiệu đây là bài toán xác suất có điều kiện $P(B \mid A)$.
Gọi $A$: bi thứ nhất đỏ; $B$: bi thứ hai xanh.`,
        speech:
          "Các em chú ý cụm từ [[biết viên bi thứ nhất màu đỏ]] | Khi đề cho trước một biến cố đã xảy ra, đây là bài toán [[xác suất có điều kiện]] P của B với điều kiện A.",
        penAction: {
          type: "circle",
          target: "prompt",
          highlightText: "biết viên bi thứ nhất màu đỏ",
          color: PEN_RED
        }
      },
      {
        stepIndex: 1,
        startMs: 7000,
        endMs: 14500,
        boardTitle: "Bước 1: Không gian mẫu thu hẹp sau lần 1",
        boardLatex: String.raw`Vì bi thứ nhất màu đỏ đã được lấy ra và không hoàn lại, trong hộp chỉ còn:
$$6 \text{ bi xanh} + 3 \text{ bi đỏ} = 9 \text{ bi}$$`,
        speech:
          "Tại sao ta chỉ xét chín viên bi ở lần hai? | Vì viên bi đầu tiên màu đỏ đã lấy ra và [[không trả lại hộp]], nên hộp chỉ còn sáu bi xanh và ba bi đỏ, tổng cộng [[chín viên]].",
        diagramNote: String.raw`Chỉ xét nhánh dưới sau khi lần 1 đã ra bi Đỏ (còn $9$ bi).`,
        highlightDiagramIds: ["br-d1", "node-d1", "txt-d1", "lbl-d1", "br-d1-d2", "lbl-d1-d2"],
        penAction: { type: "underline", color: PEN_RED }
      },
      {
        stepIndex: 2,
        startMs: 14500,
        endMs: 22000,
        boardTitle: "Bước 2: Tính xác suất nhánh thuận lợi",
        boardLatex: String.raw`Trong $9$ bi còn lại có $6$ bi xanh thuận lợi cho biến cố $B$:
$$P(B \mid A) = \dfrac{6}{9} = \dfrac{2}{3}$$`,
        speech:
          "Quan sát sơ đồ cây bên phải, trên nhánh bi thứ nhất đỏ, xác suất để lần hai ra bi xanh là [[sáu phần chín]], rút gọn bằng [[hai phần ba]].",
        diagramNote: String.raw`Nhánh Đỏ $\to$ Xanh có xác suất $\dfrac{6}{9} = \dfrac{2}{3}$.`,
        highlightDiagramIds: ["br-d1-x2", "lbl-d1-x2", "node-x2", "txt-x2"],
        penAction: { type: "box", color: PEN_RED }
      },
      {
        stepIndex: 3,
        startMs: 22000,
        endMs: 28000,
        boardTitle: "Bước 3: Chốt đáp án",
        boardLatex: String.raw`Vậy xác suất cần tìm là $P(B \mid A) = \dfrac{2}{3} \quad \Rightarrow \quad \text{Chọn B}$`,
        speech: "Vậy xác suất cần tìm là [[hai phần ba]]. Các em chọn [[đáp án B]].",
        highlightDiagramIds: ["br-d1-x2", "lbl-d1-x2", "node-x2", "txt-x2"],
        penAction: { type: "underline", color: PEN_RED }
      }
    ] as AiLessonStepWithNote[]
  }
];

/* ------------------------------------------------------------------ */
/* Virtual Timeline (Intro -> Câu 1 -> Câu 2 -> ... -> Outro)          */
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
  lessons.forEach((lesson) => {
    push(
      "question",
      "question-" + lesson.questionId,
      chapterTitle(lesson),
      Math.max(3000, lesson.totalDurationMs),
      lesson
    );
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
/* Vùng 2: Khối lời giải + cây bút stylus (Render KaTeX trước clipPath)*/
/* ------------------------------------------------------------------ */

function PenOverlay({ action, progress }: { action: AiPenAction; progress: number }) {
  const color = action.color || PEN_RED;
  const p = clamp((progress - 0.75) / 0.25, 0, 1);
  if (action.type === "none" || p <= 0) return null;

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
  step: AiLessonStepWithNote;
  isCurrent: boolean;
  progress: number;
  mediaMap?: Record<string, string>;
}) {
  // Tách dòng an toàn (không bao giờ cắt ngang block $$...$$ hay \begin{...}...\end{...})
  const lines = useMemo(() => splitBoardLatexLines(step.boardLatex || ""), [step.boardLatex]);
  const head = lines.slice(0, -1);
  const last = lines[lines.length - 1] ?? "";
  const revealPct = isCurrent ? clamp(progress, 0, 1) * 100 : 100;
  const rawPen = step.penAction;
  const isPromptPen =
    rawPen &&
    (rawPen.target === "prompt" ||
      (step.stepIndex === 0 && Boolean(rawPen.highlightText)));
  const pen = rawPen && !isPromptPen && rawPen.type !== "none" ? rawPen : undefined;

  // Render 100% KaTeX HTML hoàn chỉnh TRƯỚC, sau đó mới quét lộ dần bằng clipPath trên DOM
  const clipStyle: React.CSSProperties =
    isCurrent && revealPct < 100
      ? { clipPath: `inset(-8px ${100 - revealPct}% -8px -8px)` }
      : {};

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
          style={clipStyle}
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
            style={{ left: revealPct + "%" }}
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
/* Vùng 3: Bảng hình vẽ nền trắng sạch + Thẻ Chỉ Dẫn Hình Học Đồng Bộ  */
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
  highlightIds,
  diagramNote,
  mediaMap
}: {
  lesson: AiQuestionLesson;
  stepIdx: number;
  highlightIds: Set<string>;
  diagramNote?: string;
  mediaMap?: Record<string, string>;
}) {
  const diagram = lesson.diagram;
  const hasBaseImage = Boolean(diagram?.baseImageUrl);
  const hasSvgVector = Boolean(
    diagram && diagram.type === "svg_vector" && diagram.elements.length > 0
  );
  const hasContent = hasBaseImage || hasSvgVector;
  const effectiveStep = Math.max(stepIdx, 0);

  return (
    <div className="relative h-full w-full bg-white flex flex-col p-3">
      <div className="shrink-0 flex items-center justify-between gap-2 pb-1.5">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
          Bảng hình vẽ
        </span>
      </div>

      <div className="flex-1 min-h-0 flex items-center justify-center">
        {!hasContent || !diagram ? (
          <span className="text-xs text-slate-400">Câu này không có hình vẽ</span>
        ) : hasBaseImage ? (
          <div className="w-full h-full flex items-center justify-center p-1">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={diagram.baseImageUrl}
              alt={"Hình minh họa " + lesson.questionLabel}
              className="max-w-full max-h-full object-contain rounded-md border border-slate-200/70 bg-white"
            />
          </div>
        ) : (
          <div
            className="relative w-full max-h-full"
            style={{ aspectRatio: "360 / 280", maxWidth: "100%" }}
          >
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
          </div>
        )}
      </div>

      {/* Thẻ Chỉ Dẫn Hình Học Đồng Bộ (chống vẽ lệch tọa độ trên ảnh đề gốc) */}
      {diagramNote && (
        <motion.div
          key={lesson.questionId + "-note-" + stepIdx}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.25 }}
          className="shrink-0 mt-2 bg-blue-50/80 border-l-4 border-[#1D4ED8] px-3 py-2 text-xs text-slate-800 leading-relaxed rounded-r-md"
        >
          <MathTextRenderer text={diagramNote} mediaMap={mediaMap} />
        </motion.div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Màn hình Intro TCT, Outro & Trang câu hỏi                           */
/* ------------------------------------------------------------------ */

function IntroCoverTct({
  examTitle,
  count
}: {
  examTitle: string;
  count: number;
}) {
  return (
    <div className="flex-1 min-h-0 flex flex-col bg-white">
      {/* Dải Header nhận diện Trung tâm Tâm Chí Tài (TCT) */}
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

      {/* Khu vực trung tâm bìa */}
      <div className="flex-1 flex flex-col items-center justify-center text-center px-6 pb-6">
        <h3 className="text-lg sm:text-2xl lg:text-3xl font-extrabold uppercase tracking-tight text-[#1D4ED8] max-w-3xl leading-tight">
          {examTitle}
        </h3>
        <div className="mt-3.5 h-px w-20 bg-slate-200" />
        <p className="mt-3.5 text-xs sm:text-sm font-semibold text-[#1D4ED8]">
          {"Bài giảng chữa chi tiết • Giọng đọc AI Thầy Nam Minh • " + count + " câu"}
        </p>
      </div>
    </div>
  );
}

function OutroCoverTct({
  examTitle,
  count,
  onReplay
}: {
  examTitle: string;
  count: number;
  onReplay: () => void;
}) {
  return (
    <div className="flex-1 min-h-0 flex flex-col items-center justify-center text-center bg-white px-6 py-10">
      <div className="w-10 h-10 rounded-full bg-blue-50 border border-blue-200 flex items-center justify-center">
        <Check className="w-5 h-5 text-[#1D4ED8]" />
      </div>
      <h3 className="mt-4 text-xl sm:text-2xl font-extrabold uppercase tracking-tight text-[#1D4ED8]">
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

export default function HomeworkVideoPlayer({
  examTitle,
  lessons,
  wrongQuestionNumbers,
  mediaMap,
  initialQuestionNumber,
  jumpSignal = 0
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
    () =>
      effectiveWrongOnly
        ? baseLessons.filter((l) => wrongSet.has(l.questionNumber))
        : baseLessons,
    [effectiveWrongOnly, baseLessons, wrongSet]
  );

  const timeline = useMemo(
    () => buildTimeline(shownLessons, examTitle),
    [shownLessons, examTitle]
  );
  const totalMs = timeline[timeline.length - 1]?.globalEndMs ?? 0;

  const hasAnyRealAudio = useMemo(
    () => baseLessons.some((l) => Boolean(l.audioUrl)),
    [baseLessons]
  );

  const [globalMs, setGlobalMs] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const [voiceOn, setVoiceOn] = useState<boolean>(hasAnyRealAudio);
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
  const preloadAudioRef = useRef<HTMLAudioElement>(null);
  const preloadedUrlRef = useRef<string>("");
  const stepsScrollRef = useRef<HTMLDivElement>(null);
  const pendingJumpRef = useRef<{ questionNumber: number; autoPlay: boolean } | null>(null);
  const lastHandledJumpRef = useRef<{ q?: number; signal: number }>({
    q: undefined,
    signal: -1
  });

  playingRef.current = playing;
  rateRef.current = rate;
  totalRef.current = totalMs;
  timelineRef.current = timeline;

  useEffect(() => {
    if (hasAnyRealAudio) setVoiceOn(true);
  }, [hasAnyRealAudio]);

  const segIndex = findSegmentIndex(timeline, globalMs);
  const seg = timeline[segIndex];
  const lesson = seg?.kind === "question" ? seg.questionLesson : undefined;
  const localMs = seg ? Math.max(0, globalMs - seg.globalStartMs) : 0;
  const audioUrl = lesson?.audioUrl || "";

  const { idx: stepIdx, progress: stepProgress } = useMemo(
    () => (lesson ? getStepState(lesson, localMs) : { idx: -1, progress: 0 }),
    [lesson, localMs]
  );
  const currentStep: AiLessonStepWithNote | undefined =
    lesson && stepIdx >= 0 ? (lesson.steps[stepIdx] as AiLessonStepWithNote) : undefined;
  const highlightIds = useMemo(
    () => new Set(currentStep?.highlightDiagramIds ?? []),
    [currentStep]
  );
  const answerRevealed = Boolean(lesson && stepIdx >= lesson.steps.length - 1 && stepIdx >= 0);

  // Từ khóa nhấn bằng dạ quang vàng trên đề gốc (Bước 0)
  const promptMark = useMemo(() => {
    if (!lesson || stepIdx < 0) return undefined;
    let found: MarkSpec | undefined;
    for (let i = 0; i <= stepIdx; i++) {
      const pa = lesson.steps[i]?.penAction;
      const isPromptTarget =
        pa &&
        pa.type !== "none" &&
        Boolean(pa.highlightText) &&
        (pa.target === "prompt" || i === 0);
      if (isPromptTarget && pa?.highlightText && (i < stepIdx || stepProgress > 0.15)) {
        found = { phrase: pa.highlightText, style: pa.type as MarkSpec["style"] };
      }
    }
    return found;
  }, [lesson, stepIdx, stepProgress]);

  /* ---- Seek đồng bộ chính xác với <audio> ---- */
  const seekToGlobalMs = useCallback((ms: number) => {
    const tl = timelineRef.current;
    const clamped = clamp(ms, 0, totalRef.current);
    globalRef.current = clamped;
    setGlobalMs(clamped);

    const targetSeg = tl[findSegmentIndex(tl, clamped)];
    const a = audioRef.current;
    if (a && targetSeg?.kind === "question" && targetSeg.questionLesson?.audioUrl) {
      const targetLocalSec = Math.max(0, (clamped - targetSeg.globalStartMs) / 1000);
      try {
        if (a.getAttribute("src") !== targetSeg.questionLesson.audioUrl) {
          a.src = targetSeg.questionLesson.audioUrl;
        }
        a.currentTime = targetLocalSec;
        if (playingRef.current && a.paused) {
          a.play().catch(() => undefined);
        }
      } catch {}
    }
  }, []);

  /* ---- Deep-link nhảy thẳng tới initialQuestionNumber & đồng bộ timeline ---- */
  useEffect(() => {
    const isNewJumpRequest =
      initialQuestionNumber !== undefined &&
      (lastHandledJumpRef.current.q !== initialQuestionNumber ||
        lastHandledJumpRef.current.signal !== jumpSignal);

    if (isNewJumpRequest) {
      lastHandledJumpRef.current = { q: initialQuestionNumber, signal: jumpSignal };
      const shouldAutoPlay = jumpSignal > 0;

      if (effectiveWrongOnly && !wrongSet.has(initialQuestionNumber)) {
        pendingJumpRef.current = {
          questionNumber: initialQuestionNumber,
          autoPlay: shouldAutoPlay
        };
        setWrongOnly(false);
        return;
      }

      const found = timeline.find(
        (s) => s.kind === "question" && s.questionLesson?.questionNumber === initialQuestionNumber
      );
      if (found) {
        seekToGlobalMs(found.globalStartMs);
        setPlaying(shouldAutoPlay);
        return;
      }
    }

    if (pendingJumpRef.current) {
      const pending = pendingJumpRef.current;
      pendingJumpRef.current = null;
      const found = timeline.find(
        (s) => s.kind === "question" && s.questionLesson?.questionNumber === pending.questionNumber
      );
      if (found) {
        seekToGlobalMs(found.globalStartMs);
        setPlaying(pending.autoPlay);
        return;
      }
    }

    setPlaying(false);
    globalRef.current = 0;
    setGlobalMs(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeline, initialQuestionNumber, jumpSignal]);

  /* ---- Playback Engine 60fps đồng bộ MP3 thật (không bao giờ cắt ngang âm thanh) ---- */
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();

    const tick = (now: number) => {
      const dt = now - last;
      last = now;
      const tl = timelineRef.current;
      const cur = globalRef.current;
      const curSeg = tl[findSegmentIndex(tl, cur)];
      const a = audioRef.current;
      let next: number;

      if (
        curSeg?.kind === "question" &&
        curSeg.questionLesson?.audioUrl &&
        a &&
        !a.paused &&
        !a.ended &&
        a.readyState >= 2
      ) {
        const audioDrivenMs = curSeg.globalStartMs + a.currentTime * 1000;
        // Giữ nguyên trong câu hiện tại cho tới khi audio thực sự đọc xong
        next = Math.min(Math.max(audioDrivenMs, cur), Math.max(curSeg.globalEndMs - 30, curSeg.globalStartMs));
      } else if (
        curSeg?.kind === "question" &&
        curSeg.questionLesson?.audioUrl &&
        a &&
        a.ended
      ) {
        // Khi MP3 của câu hiện tại đã phát hết 100%, chuyển sang câu tiếp theo
        next = curSeg.globalEndMs;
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

  /* ---- Đồng bộ src, tốc độ và trạng thái phát của <audio> ---- */
  const segId = seg?.id;
  useEffect(() => {
    const a = audioRef.current;
    if (!a) return;
    if (!audioUrl) {
      a.pause();
      return;
    }

    if (a.getAttribute("src") !== audioUrl) {
      a.src = audioUrl;
    }

    const curSeg = timelineRef.current[findSegmentIndex(timelineRef.current, globalRef.current)];
    const targetSec = Math.max(0, (globalRef.current - (curSeg?.globalStartMs ?? 0)) / 1000);
    if (Math.abs(a.currentTime - targetSec) > 0.35) {
      try {
        a.currentTime = targetSec;
      } catch {}
    }

    a.playbackRate = rateRef.current;
    a.muted = !voiceOn;
    if (playingRef.current) {
      a.play().catch(() => undefined);
    }
  }, [audioUrl, segId, voiceOn]);

  useEffect(() => {
    const a = audioRef.current;
    if (!a) return;
    a.playbackRate = rate;
    a.muted = !voiceOn;
    if (audioUrl && playing) {
      a.play().catch(() => undefined);
    } else {
      a.pause();
    }
  }, [playing, rate, voiceOn, audioUrl]);

  /* ---- Preload MP3 của câu kế tiếp khi đạt 70% thời lượng câu hiện tại ---- */
  useEffect(() => {
    if (!lesson || lesson.totalDurationMs <= 0) return;
    if (localMs / lesson.totalDurationMs < 0.7) return;

    const nextSeg = timeline[segIndex + 1];
    const nextAudioUrl =
      nextSeg?.kind === "question" ? nextSeg.questionLesson?.audioUrl : undefined;
    if (!nextAudioUrl || preloadedUrlRef.current === nextAudioUrl) return;

    const pre = preloadAudioRef.current;
    if (pre) {
      preloadedUrlRef.current = nextAudioUrl;
      pre.src = nextAudioUrl;
      pre.load();
    }
  }, [lesson, localMs, timeline, segIndex]);

  /* ---- Fallback Web Speech API khi câu demo chưa có audioUrl ---- */
  const fallbackSpeechText =
    lesson && !audioUrl ? cleanSpeechForDisplay(currentStep?.speech) : "";
  useEffect(() => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    const synth = window.speechSynthesis;
    if (!voiceOn || !playing || !fallbackSpeechText) {
      synth.cancel();
      return;
    }
    synth.cancel();
    const u = new SpeechSynthesisUtterance(fallbackSpeechText);
    u.lang = "vi-VN";
    u.rate = clamp(rate * 1.12, 0.9, 2);
    const voice = synth
      .getVoices()
      .find((v) => v.lang && v.lang.toLowerCase().startsWith("vi"));
    if (voice) u.voice = voice;
    synth.speak(u);
    return () => synth.cancel();
  }, [voiceOn, playing, fallbackSpeechText, rate]);

  /* ---- Tự cuộn cột lời giải tới bước mới nhất ---- */
  const lessonId = lesson?.questionId;
  useEffect(() => {
    const el = stepsScrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [lessonId, stepIdx]);

  /* ---- Toàn màn hình ---- */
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
    if (!playing && globalRef.current >= totalRef.current) seekToGlobalMs(0);
    setPlaying((p) => !p);
  };

  /* ---- Thanh tua tổng hợp ---- */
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
    seekToGlobalMs(msFromEvent(e.clientX).ms);
  };
  const onBarPointerMove = (e: React.PointerEvent) => {
    if (draggingRef.current) seekToGlobalMs(msFromEvent(e.clientX).ms);
  };
  const onBarPointerUp = (e: React.PointerEvent) => {
    draggingRef.current = false;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {}
  };
  const onBarKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      seekToGlobalMs(globalRef.current - 5000);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      seekToGlobalMs(globalRef.current + 5000);
    } else if (e.key === " " || e.key === "Enter") {
      e.preventDefault();
      togglePlay();
    }
  };

  const chapterMarkers = useMemo(() => {
    if (totalMs <= 0) return [] as number[];
    return timeline.slice(1).map((s) => (s.globalStartMs / totalMs) * 100);
  }, [timeline, totalMs]);

  const hoverSeg = hover ? timeline[findSegmentIndex(timeline, hover.ms)] : undefined;
  const progressPct = totalMs > 0 ? (globalMs / totalMs) * 100 : 0;

  const jumpToLesson = (l: AiQuestionLesson) => {
    const target = timeline.find(
      (s) => s.kind === "question" && s.questionLesson?.questionId === l.questionId
    );
    if (target) seekToGlobalMs(target.globalStartMs);
  };

  /* ---------------------------------------------------------------- */
  /* Render nội dung từng trang (Smooth Paper Scroll)                 */
  /* ---------------------------------------------------------------- */

  const renderCurrentScene = () => {
    if (!seg) return null;

    if (seg.kind === "intro") {
      return <IntroCoverTct examTitle={examTitle} count={shownLessons.length} />;
    }

    if (seg.kind === "outro") {
      return (
        <OutroCoverTct
          examTitle={examTitle}
          count={shownLessons.length}
          onReplay={() => {
            seekToGlobalMs(0);
            setPlaying(true);
          }}
        />
      );
    }

    if (!lesson) return null;

    return (
      <div className="flex-1 min-h-0 flex flex-col bg-white">
        {/* VÙNG 1: ĐỀ BÀI GHIM PHÍA TRÊN */}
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
                  markPhrase={promptMark?.phrase}
                  markStyle={promptMark?.style}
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
                  {answerRevealed
                    ? "Đáp án đúng: " + lesson.correctAnswer
                    : "Đáp án: đang giải"}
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

        {/* VÙNG 2 (TRÁI 60%) + VÙNG 3 (PHẢI 40% - NỀN TRẮNG SẠCH) */}
        <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-5 lg:grid-rows-1">
          <div
            ref={stepsScrollRef}
            className="lg:col-span-3 min-h-[190px] max-h-[300px] lg:max-h-none overflow-auto bg-white px-3 py-3 space-y-2.5"
          >
            {stepIdx < 0 ? (
              <p className="text-xs text-slate-400 px-1">Bấm Play để bắt đầu bài giảng.</p>
            ) : (
              lesson.steps.slice(0, stepIdx + 1).map((st, i) => (
                <StepBlock
                  key={lesson.questionId + "-" + st.stepIndex}
                  step={st as AiLessonStepWithNote}
                  isCurrent={i === stepIdx}
                  progress={i === stepIdx ? stepProgress : 1}
                  mediaMap={mediaMap}
                />
              ))
            )}
          </div>

          <div className="lg:col-span-2 min-h-[220px] lg:min-h-0 bg-white border-t lg:border-t-0 lg:border-l border-slate-200/90 overflow-hidden">
            <DiagramBoard
              lesson={lesson}
              stepIdx={stepIdx}
              highlightIds={highlightIds}
              diagramNote={currentStep?.diagramNote}
              mediaMap={mediaMap}
            />
          </div>
        </div>

        {/* PHỤ ĐỀ (đã làm sạch thẻ nhấn [[...]] và |) */}
        {subsOn && (
          <div className="shrink-0 bg-slate-900 text-white px-4 py-2 min-h-[40px] flex items-center justify-center text-center text-xs sm:text-[13px] leading-snug">
            {cleanSpeechForDisplay(currentStep?.speech)}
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
      <audio ref={preloadAudioRef} preload="auto" className="hidden" />

      {/* KHUNG BẢNG GIẢNG (16:9 trên Desktop, dọc trên Mobile) */}
      <div
        onClick={togglePlay}
        className={cn(
          "relative flex flex-col bg-white border border-slate-200/90 rounded-xl overflow-hidden cursor-pointer",
          isFullscreen ? "flex-1 min-h-[320px]" : "lg:aspect-video"
        )}
      >
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.div
            key={seg?.id || "empty"}
            initial={{ opacity: 0, y: 36 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -36 }}
            transition={{ duration: 0.45, ease: PAPER_SCROLL_EASE }}
            className="flex-1 min-h-0 flex flex-col"
          >
            {renderCurrentScene()}
          </motion.div>
        </AnimatePresence>

        {!playing && (
          <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
            <span className="w-14 h-14 rounded-full bg-[#1D4ED8]/90 text-white flex items-center justify-center">
              <Play className="w-6 h-6 fill-white ml-0.5" />
            </span>
          </div>
        )}
      </div>

      {/* THANH ĐIỀU KHIỂN CHUẨN VIDEO & DANH SÁCH CÂU */}
      <div className="bg-white border border-slate-200/90 rounded-xl p-3 space-y-3">
        {/* Thanh tua tổng hợp có vạch chia phân đoạn */}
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
              className="pointer-events-none absolute bottom-full mb-1.5 -translate-x-1/2 whitespace-nowrap rounded-md bg-slate-900 text-white text-[11px] font-medium px-2 py-1 z-30"
              style={{ left: clamp(hover.pct * 100, 8, 92) + "%" }}
            >
              {formatTime(hover.ms) + " • " + segmentLabel(hoverSeg)}
            </div>
          )}
        </div>

        {/* Hàng nút điều khiển */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={togglePlay}
            aria-label={playing ? "Tạm dừng" : "Phát"}
            className="w-9 h-9 inline-flex items-center justify-center rounded-lg bg-[#1D4ED8] hover:bg-blue-800 text-white transition cursor-pointer"
          >
            {playing ? (
              <Pause className="w-4 h-4 fill-white" />
            ) : (
              <Play className="w-4 h-4 fill-white ml-0.5" />
            )}
          </button>
          <IconButton label="Lùi 5 giây" onClick={() => seekToGlobalMs(globalRef.current - 5000)}>
            <RotateCcw className="w-4 h-4" />
          </IconButton>
          <IconButton label="Tiến 5 giây" onClick={() => seekToGlobalMs(globalRef.current + 5000)}>
            <RotateCw className="w-4 h-4" />
          </IconButton>
          <span className="text-xs font-semibold text-slate-700 tabular-nums px-1">
            {formatTime(globalMs) + " / " + formatTime(totalMs)}
          </span>

          <div className="flex-1" />

          <div
            className="inline-flex rounded-lg border border-slate-200/90 overflow-hidden"
            role="group"
            aria-label="Tốc độ phát"
          >
            {SPEEDS.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setRate(s)}
                aria-pressed={rate === s}
                className={cn(
                  "px-2 h-8 text-[11px] font-semibold transition cursor-pointer",
                  rate === s
                    ? "bg-[#1D4ED8] text-white"
                    : "bg-white text-slate-600 hover:bg-[#F8FAFC]"
                )}
              >
                {formatSpeed(s)}
              </button>
            ))}
          </div>

          <IconButton
            label={voiceOn ? "Tắt âm thanh" : "Bật âm thanh"}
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
            {isFullscreen ? (
              <Minimize2 className="w-4 h-4" />
            ) : (
              <Maximize2 className="w-4 h-4" />
            )}
          </IconButton>
        </div>

        {/* Thanh nhắc thông minh & bộ lọc câu làm sai */}
        {wrongCount > 0 && (
          <div className="pt-3 border-t border-slate-100">
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#F8FAFC] border border-slate-200/90">
              <div className="text-xs text-slate-700 leading-snug">
                <span className="font-bold text-[#DC2626]">{wrongCount} câu làm sai</span>
                <span> đã có bài giảng bảng trắng AI. Bật chế độ lọc để ôn tập trọng tâm.</span>
              </div>
              <button
                type="button"
                onClick={() => setWrongOnly((v) => !v)}
                aria-pressed={effectiveWrongOnly}
                className={cn(
                  "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-[11px] font-semibold transition cursor-pointer shrink-0",
                  effectiveWrongOnly
                    ? "bg-[#DC2626] border-[#DC2626] text-white"
                    : "bg-white border-red-200 text-[#DC2626] hover:bg-red-50"
                )}
              >
                {effectiveWrongOnly && <Check className="w-3 h-3" />}
                <span>{"Chỉ phát câu làm sai (" + wrongCount + " câu)"}</span>
              </button>
            </div>
          </div>
        )}

        {/* Thanh chọn nhanh câu hỏi & trạng thái câu đang phát */}
        <div className={cn("space-y-2", wrongCount === 0 && "pt-3 border-t border-slate-100")}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-700">
                Danh sách câu ({shownLessons.length})
              </span>
              {lesson && (
                <span className="px-2 py-0.5 rounded bg-blue-50 border border-blue-200 text-[10px] font-semibold text-[#1D4ED8]">
                  {"Đang phát: " + lesson.questionLabel}
                </span>
              )}
            </div>

            {hasWrongData && wrongCount === 0 && (
              <span className="text-[11px] font-medium text-slate-400">
                Không có câu làm sai trong bộ bài giảng này
              </span>
            )}
          </div>

          <div className="flex gap-2 overflow-x-auto pb-1">
            {shownLessons.map((l) => {
              const active = lesson?.questionId === l.questionId;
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
                    <span
                      className={cn(
                        "text-xs font-bold",
                        active ? "text-[#1D4ED8]" : "text-slate-800"
                      )}
                    >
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
