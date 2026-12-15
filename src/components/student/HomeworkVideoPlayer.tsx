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
  Eye,
  EyeOff
} from "lucide-react";
import type {
  AiDiagramElement,
  AiInkColor,
  AiLessonStep,
  AiQuestionLesson,
  TeacherAnnotationItem,
  VirtualTimelineSegment
} from "@/types/ai-lesson";

/** Kiểu mở rộng nội bộ tương thích ngược 100% với `src/types/ai-lesson.ts`. */
interface StatementVerdict {
  key: string;
  isTrue: boolean;
}

type StudioDiagramElement = Omit<AiDiagramElement, "kind"> & {
  kind: AiDiagramElement["kind"] | "arrow" | "polyline";
  points?: string;
};

type StudioLessonStep = AiLessonStep & {
  statementVerdicts?: StatementVerdict[];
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

const SPEEDS = [1, 1.25, 1.5, 2];
const PEN_RED = "#DC2626";
const INK = "#1E293B";
const DEFAULT_VIEWBOX = "0 0 360 280";
const PAPER_SCROLL_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];

const ANNOTATION_HEX: Record<TeacherAnnotationItem["color"], string> = {
  red: "#DC2626",
  blue: "#1D4ED8",
  slate: "#0F172A"
};

/** Màu chữ dòng giải: đen than chuẩn #0F172A, xanh dương cho mẹo / định lý, đỏ cho kết quả cốt lõi. */
const INK_CLASS: Record<AiInkColor, string> = {
  black: "text-[#0F172A]",
  blue: "text-[#1D4ED8]",
  red: "text-[#DC2626]"
};

/** Màu thương hiệu Trung tâm Tâm Chí Tài (TCT). */
const TCT_BLUE = "#0B3B8C";
const TCT_ORANGE = "#F58220";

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

/** Làm sạch thẻ `<break .../>`, ký hiệu nhấn cũ `[[...]]` hoặc `|` khi hiển thị phụ đề. */
function cleanSpeechForDisplay(raw?: string): string {
  if (!raw) return "";
  return String(raw)
    .replace(/<\s*break\b[^>]*\/?>/gi, " ")
    .replace(/\[\[([\s\S]*?)\]\]/g, "$1")
    .replace(/\s*\|\s*/g, ", ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeOptionKey(raw: string): string {
  return String(raw || "")
    .trim()
    .replace(/[.)\s]+$/g, "");
}

/**
 * Nhận diện dạng câu hỏi Trắc nghiệm Đúng / Sai (`a, b, c, d` hoặc mệnh đề dài)
 * để hiển thị danh sách mệnh đề kèm huy hiệu ĐÚNG / SAI thay vì gạch ngang đoạn văn dài.
 */
function isTrueFalseQuestion(lesson?: AiQuestionLesson): boolean {
  if (!lesson || !Array.isArray(lesson.options) || lesson.options.length === 0) return false;

  const hasExplicitVerdicts = lesson.steps.some((st) => {
    const verdicts = (st as StudioLessonStep).statementVerdicts;
    return Array.isArray(verdicts) && verdicts.length > 0;
  });
  if (hasExplicitVerdicts) return true;

  const cleanKeys = lesson.options.map((o) => normalizeOptionKey(o.key));
  if (cleanKeys.length >= 2 && cleanKeys.every((k) => /^[a-h]$/.test(k))) {
    return true;
  }

  const cleanAns = String(lesson.correctAnswer || "").trim();
  if (/^[ĐSđsTFtf,\s;-]{2,}$/.test(cleanAns) && !/^[A-H]$/i.test(cleanAns)) {
    return true;
  }

  const hasLongStatement = lesson.options.some((o) => String(o.textHtml || "").trim().length > 65);
  const isSingleMcqAnswer = /^[A-H]$/.test(cleanAns);
  return hasLongStatement && !isSingleMcqAnswer;
}

/** Dự phòng tách chuỗi đáp án dạng `ĐSĐS` / `TFTT` cho dữ liệu Đúng/Sai cũ chưa có `statementVerdicts`. */
function parseFallbackTrueFalseMap(lesson: AiQuestionLesson): Map<string, boolean> {
  const out = new Map<string, boolean>();
  const cleanAns = String(lesson.correctAnswer || "").trim();
  const options = lesson.options ?? [];
  if (!cleanAns || options.length === 0) return out;

  const tokens = cleanAns
    .toUpperCase()
    .replace(/[^ĐSTF]/g, "")
    .split("");
  if (tokens.length < 2) return out;

  options.forEach((opt, idx) => {
    const t = tokens[idx];
    if (!t) return;
    const key = normalizeOptionKey(opt.key).toLowerCase();
    if (!key) return;
    out.set(key, t === "Đ" || t === "T");
  });
  return out;
}

/**
 * Chuẩn hóa tỷ lệ giữa độ dài MP3 thực tế do trình duyệt giải mã và `lesson.totalDurationMs`
 * để tổng thời lượng các dòng luôn khớp 100.00% độ dài file âm thanh thật (sai số 0ms).
 */
function getAudioScaleRatio(audioEl: HTMLAudioElement | null, segDurationMs: number): number {
  if (
    !audioEl ||
    !Number.isFinite(audioEl.duration) ||
    audioEl.duration <= 0.5 ||
    segDurationMs <= 0
  ) {
    return 1;
  }
  const ratio = (audioEl.duration * 1000) / segDurationMs;
  return Number.isFinite(ratio) && ratio > 0.25 && ratio < 4 ? ratio : 1;
}

/* ------------------------------------------------------------------ */
/* Lọc ảnh trùng lặp khỏi đề bài bên trái (chỉ giữ 1 ảnh ở cột phải)  */
/* ------------------------------------------------------------------ */

const SAFE_URL = /^(https?:|data:image\/|blob:|\/)/i;

/**
 * Lọc bỏ 100% token ảnh `[img:...]` và thẻ `<img ...>` ra khỏi nội dung đề bài bên trái
 * để hình đề thi không bao giờ bị lặp 2 lần.
 */
function stripInlineImagesFromPrompt(html: string): string {
  if (!html) return "";
  return String(html)
    .replace(/\[img:\$?[^\]$]+\$?\]/gi, " ")
    .replace(/<img\b[^>]*\/?>/gi, " ")
    .replace(/<figure\b[^>]*>\s*<\/figure>/gi, " ")
    .replace(/<p\b[^>]*>\s*<\/p>/gi, " ")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Trích URL ảnh đầu tiên trong prompt (nếu dữ liệu cũ chưa điền diagram.baseImageUrl). */
function extractFirstImageUrlFromPrompt(
  promptHtml: string,
  mediaMap?: Record<string, string>
): string | undefined {
  if (!promptHtml) return undefined;

  const tokenMatch = promptHtml.match(/\[img:\$?([^\]$]+)\$?\]/i);
  if (tokenMatch && tokenMatch[1]) {
    const key = tokenMatch[1].trim();
    const mapped = mediaMap?.[key];
    if (mapped && SAFE_URL.test(mapped)) return mapped;
  }

  const imgMatch = promptHtml.match(/<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/i);
  if (imgMatch && imgMatch[1] && SAFE_URL.test(imgMatch[1].trim())) {
    return imgMatch[1].trim();
  }

  return undefined;
}

/** Gỡ tiền tố máy móc như "Bước 1:", "Phân tích giả thiết:" nếu còn sót từ dữ liệu cũ. */
function stripAccidentalStepPrefix(line: string): string {
  return String(line || "")
    .replace(
      /^\s*(?:Bước\s*\d+\s*[:.-]\s*|Phân tích giả thiết\s*[:.-]\s*|Phân tích đề(?:\s*bài)?\s*[:.-]\s*|Kết luận\s*[:.-]\s*)/i,
      ""
    )
    .trim();
}

/**
 * Sửa dữ liệu cũ khi AI lỡ bọc chữ tiếng Việt vào $...$ (VD: `$TCĐ: x = -1$` -> `TCĐ: $x = -1$`,
 * `$Mẫu số = 0$` -> `Mẫu số $= 0$`, `$Loại C, D$` -> `Loại C, D`)
 * để KaTeX không biến chữ tiếng Việt thành chữ nghiêng dính liền.
 */
function repairVietnameseInsideMath(line: string): string {
  return String(line || "").replace(/(?<!\$)\$(?!\$)([^$\n]+?)\$(?!\$)/g, (whole, inner: string) => {
    const trimmed = inner.trim();
    if (!trimmed || trimmed.includes("\\text{")) return whole;

    const colonMatch = trimmed.match(/^([^:=\\{}^_$]{2,40}?)\s*:\s*(.+)$/);
    if (colonMatch) {
      const label = colonMatch[1].trim();
      if (/\p{L}{2,}/u.test(label)) {
        return `${label}: $${colonMatch[2].trim()}$`;
      }
    }

    if (
      (VIETNAMESE_PROSE_WORD_RE.test(trimmed) || /^(?:TCĐ|TCN|Loại|Chọn|Đáp án)\b/i.test(trimmed)) &&
      !/[=<>+\-*/^_\\{}]/.test(trimmed)
    ) {
      return trimmed;
    }

    const proseHead = trimmed.match(
      /^((?:TCĐ|TCN|[\p{L}]{2,}(?:\s+[\p{L}]{1,})+))\s+((?:=|\\neq|\\le|\\ge|<|>|\\Rightarrow|\\Leftrightarrow|\\implies|\\to)[\s\S]+)$/u
    );
    if (proseHead) {
      const head = proseHead[1].trim();
      if (VIETNAMESE_PROSE_WORD_RE.test(head) || /^(?:TCĐ|TCN)$/i.test(head)) {
        return `${head} $${proseHead[2].trim()}$`;
      }
    }

    return whole;
  });
}

/* ------------------------------------------------------------------ */
/* MathTextRenderer: Chuẩn hóa bọc $ + KaTeX + Token ảnh + Highlight   */
/* ------------------------------------------------------------------ */

export interface PromptHighlightTerm {
  phrase: string;
  state: "active" | "past";
}

const LATEX_SIGNAL_RE =
  /\\(?:d?frac|lim|implies|Rightarrow|Leftrightarrow|iff|sqrt|vec|text|cdot|times|infty|le|ge|neq|approx|pm|mp|sin|cos|tan|cot|log|ln|int|sum|prod|perp|parallel|angle|triangle|over|left|right|to|rightarrow|nearrow|searrow|mid|begin|end)\b|[\^_]\{[^}]+\}/;

const VIETNAMESE_PROSE_WORD_RE =
  /[àáảãạăắằẳẵặâấầẩẫậđèéẻẽẹêếềểễệìíỉĩịòóỏõọôốồổỗộơớờởỡợùúủũụưứừửữựỳýỷỹỵ]/i;

const RICH_TOKEN_RE =
  /\[img:\$?([^\]$]+)\$?\]|\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$|(\\begin\{(cases|aligned|array|matrix|pmatrix|bmatrix)\}[\s\S]+?\\end\{\5\})/g;

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function renderPlain(s: string): string {
  return escapeHtml(s).replace(/\n/g, "<br/>");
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
  if (/^[A-Z]{2,5}$/.test(clean)) return false;
  if (MATH_WORD_WHITELIST.has(clean.toLowerCase())) return false;
  return /^[a-zA-Z]{2,}$/.test(clean);
}

function hasProseOutsideLatex(segment: string): boolean {
  const stripped = segment
    .replace(/\\text\{[^}]*\}/g, " ")
    .replace(/\\[a-zA-Z]+/g, " ");
  return stripped.split(/\s+/).some((w) => isProseWord(w));
}

function wrapBareLatexSegment(segment: string): string {
  if (!LATEX_SIGNAL_RE.test(segment)) return segment;

  const trimmed = segment.trim();
  if (!trimmed) return segment;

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

  if (!hasProseOutsideLatex(trimmed)) {
    const lead = segment.slice(0, segment.indexOf(trimmed));
    const tail = segment.slice(segment.indexOf(trimmed) + trimmed.length);
    return `${lead}$${trimmed}$${tail}`;
  }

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
    return (
      /^[a-zA-Z0-9_()[\]{}+\-*/=<>.,;:|'^!]+$/.test(t) &&
      (/[=+\-*/<>^_\\0-9()]/.test(t) || t.length === 1 || /^[A-Z]{2,5}$/.test(t))
    );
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

function ensureMathWrapped(rawText: string): string {
  if (!rawText) return "";

  const normalized = String(rawText)
    .replace(/\\\[([\s\S]*?)\\\]/g, (_, expr) => `$$${expr}$$`)
    .replace(/\\\(([\s\S]*?)\\\)/g, (_, expr) => `$${expr}$`);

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

function splitBoardLatexLines(rawText: string): string[] {
  const prepared = ensureMathWrapped(
    String(rawText || "")
      .split("\n")
      .map(repairVietnameseInsideMath)
      .join("\n")
  );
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
  return lines
    .map((l) => stripAccidentalStepPrefix(l))
    .filter((l) => l.length > 0);
}

function renderRichTextBase(prepared: string, mediaMap?: Record<string, string>): string {
  const re = new RegExp(RICH_TOKEN_RE.source, "g");
  let out = "";
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(prepared)) !== null) {
    if (m.index > last) out += renderPlain(prepared.slice(last, m.index));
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
  if (last < prepared.length) out += renderPlain(prepared.slice(last));
  return out;
}

function getAtomicTokenSpans(prepared: string): Array<{ start: number; end: number }> {
  const re = new RegExp(RICH_TOKEN_RE.source, "g");
  const spans: Array<{ start: number; end: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(prepared)) !== null) {
    spans.push({ start: m.index, end: m.index + m[0].length });
  }
  return spans;
}

function isRangeSafeForTokens(
  start: number,
  end: number,
  atomicSpans: Array<{ start: number; end: number }>
): boolean {
  for (const sp of atomicSpans) {
    const cutsStart = start > sp.start && start < sp.end;
    const cutsEnd = end > sp.start && end < sp.end;
    if (cutsStart || cutsEnd) return false;
  }
  return true;
}

function promptHighlightClass(state: "active" | "past"): string {
  if (state === "active") {
    return "bg-amber-100/90 border-b-2 border-[#DC2626] px-1 rounded-xs text-slate-900 font-medium";
  }
  return "border-b border-[#1D4ED8]/70 bg-blue-50/40 px-0.5 rounded-xs";
}

function renderRichText(
  text: string,
  mediaMap?: Record<string, string>,
  highlights?: PromptHighlightTerm[]
): string {
  const prepared = ensureMathWrapped(text || "");
  if (!highlights || highlights.length === 0) {
    return renderRichTextBase(prepared, mediaMap);
  }

  const atomicSpans = getAtomicTokenSpans(prepared);

  const sortedTerms = [...highlights]
    .filter((h) => h.phrase && h.phrase.trim().length >= 2)
    .sort((a, b) => {
      if (a.state !== b.state) return a.state === "active" ? -1 : 1;
      return b.phrase.length - a.phrase.length;
    });

  const accepted: Array<{ start: number; end: number; state: "active" | "past" }> = [];
  const overlapsExisting = (s: number, e: number) =>
    accepted.some((r) => s < r.end && e > r.start);

  for (const term of sortedTerms) {
    const rawPhrase = term.phrase.trim();
    const candidatePatterns: RegExp[] = [];

    const flexSpaces = escapeRegExp(rawPhrase).replace(/\\\s+|\s+/g, "\\s+");
    candidatePatterns.push(new RegExp(flexSpaces, "gi"));

    if (!rawPhrase.includes("$")) {
      candidatePatterns.push(new RegExp(`\\$\\s*${flexSpaces}\\s*\\$`, "gi"));
    }

    let matchedAny = false;
    for (const pattern of candidatePatterns) {
      let m: RegExpExecArray | null;
      while ((m = pattern.exec(prepared)) !== null) {
        const start = m.index;
        const end = m.index + m[0].length;
        if (end <= start) break;
        if (!overlapsExisting(start, end) && isRangeSafeForTokens(start, end, atomicSpans)) {
          accepted.push({ start, end, state: term.state });
          matchedAny = true;
        }
      }
      if (matchedAny) break;
    }
  }

  if (accepted.length === 0) {
    return renderRichTextBase(prepared, mediaMap);
  }

  accepted.sort((a, b) => a.start - b.start);

  let html = "";
  let cursor = 0;
  for (const seg of accepted) {
    if (seg.start > cursor) {
      html += renderRichTextBase(prepared.slice(cursor, seg.start), mediaMap);
    }
    const innerHtml = renderRichTextBase(prepared.slice(seg.start, seg.end), mediaMap);
    html += `<span class="${promptHighlightClass(seg.state)}">${innerHtml}</span>`;
    cursor = seg.end;
  }
  if (cursor < prepared.length) {
    html += renderRichTextBase(prepared.slice(cursor), mediaMap);
  }
  return html;
}

const MathTextRenderer = memo(function MathTextRenderer({
  text,
  mediaMap,
  className,
  highlights
}: {
  text: string;
  mediaMap?: Record<string, string>;
  className?: string;
  highlights?: PromptHighlightTerm[];
}) {
  const html = useMemo(
    () => renderRichText(text || "", mediaMap, highlights),
    [text, mediaMap, highlights]
  );
  return <span className={className} dangerouslySetInnerHTML={{ __html: html }} />;
});

/* ------------------------------------------------------------------ */
/* Nét bút tay SVG: Khoanh tròn elip, Gạch chéo loại đáp án, Gạch chân */
/* ------------------------------------------------------------------ */

function HandDrawnEllipse({
  color = PEN_RED,
  strokeWidth = 2,
  className
}: {
  color?: string;
  strokeWidth?: number;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 140 48"
      preserveAspectRatio="none"
      aria-hidden
      className={cn(
        "pointer-events-none absolute -inset-x-2 -inset-y-1 w-[calc(100%+16px)] h-[calc(100%+8px)] overflow-visible",
        className
      )}
    >
      <motion.path
        d="M 22 7 C 58 1, 110 2, 131 15 C 139 23, 133 39, 108 43 C 70 47, 25 45, 9 35 C 1 26, 4 11, 31 5"
        fill="none"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
        pathLength={1}
        strokeDasharray={1}
        initial={{ strokeDashoffset: 1, opacity: 0.45 }}
        animate={{ strokeDashoffset: 0, opacity: 1 }}
        transition={{ duration: 0.45, ease: "easeOut" }}
      />
    </svg>
  );
}

function HandDrawnStrike({ color = PEN_RED }: { color?: string }) {
  return (
    <svg
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      aria-hidden
      className="pointer-events-none absolute inset-0 w-full h-full overflow-visible"
    >
      <motion.path
        d="M 4 76 Q 50 48 96 24"
        fill="none"
        stroke={color}
        strokeWidth={1.85}
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
        pathLength={1}
        strokeDasharray={1}
        initial={{ strokeDashoffset: 1, opacity: 0.5 }}
        animate={{ strokeDashoffset: 0, opacity: 0.92 }}
        transition={{ duration: 0.32, ease: "easeOut" }}
      />
    </svg>
  );
}

function HandDrawnUnderline({ color = PEN_RED }: { color?: string }) {
  return (
    <svg
      viewBox="0 0 120 10"
      preserveAspectRatio="none"
      aria-hidden
      className="pointer-events-none block w-full h-2 -mt-1 overflow-visible"
    >
      <motion.path
        d="M 1 6 Q 42 2, 82 6 T 119 4"
        fill="none"
        stroke={color}
        strokeWidth={1.8}
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
        pathLength={1}
        strokeDasharray={1}
        initial={{ strokeDashoffset: 1, opacity: 0.5 }}
        animate={{ strokeDashoffset: 0, opacity: 1 }}
        transition={{ duration: 0.35, ease: "easeOut" }}
      />
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* Bộ dữ liệu mẫu: 3 câu Toán 12 viết tay iPad tự nhiên                */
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
): AiDiagramElement => ({ id, kind: "point", cx, cy, r: 3.5, ...o });

const arw = (
  id: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  o: Partial<StudioDiagramElement> = {}
): AiDiagramElement =>
  ({ id, kind: "arrow", x1, y1, x2, y2, ...o }) as unknown as AiDiagramElement;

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
    totalDurationMs: 28000,
    diagram: {
      type: "svg_vector",
      viewBox: DEFAULT_VIEWBOX,
      elements: [
        arw("axis-x", 20, 140, 344, 140, { stroke: "#334155", strokeWidth: 1.2 }),
        arw("axis-y", 110, 272, 110, 12, { stroke: "#334155", strokeWidth: 1.2 }),
        tx("lbl-x", 338, 158, "x"),
        tx("lbl-y", 119, 20, "y"),
        tx("lbl-o", 96, 154, "O"),
        {
          id: "curve",
          kind: "path",
          d: cubicCurvePath(-1.2, 3.2),
          stroke: INK,
          strokeWidth: 1.5,
          drawAtStep: 0
        },
        pt("pt-max", gx(0), gy(2), { drawAtStep: 1 }),
        tx("lbl-max", 118, 92, "CĐ(0; 2)", { drawAtStep: 1 }),
        tx("lbl-ymax", 94, 100, "2", { drawAtStep: 1 }),
        ln("guide-min-x", gx(2), gy(-2), gx(2), 140, {
          dashed: true,
          stroke: "#64748B",
          strokeWidth: 1.1,
          drawAtStep: 2
        }),
        ln("guide-min-y", gx(2), gy(-2), 110, gy(-2), {
          dashed: true,
          stroke: "#64748B",
          strokeWidth: 1.1,
          drawAtStep: 2
        }),
        tx("lbl-xmin", gx(2) - 3, 153, "2", { drawAtStep: 2 }),
        tx("lbl-ymin", 84, gy(-2) + 4, "\u22122", { drawAtStep: 2 }),
        pt("pt-min", gx(2), gy(-2), { drawAtStep: 2 }),
        tx("lbl-min", gx(2) + 8, gy(-2) + 14, "CT(2; \u22122)", { drawAtStep: 2 })
      ]
    },
    steps: [
      {
        stepIndex: 0,
        startMs: 0,
        endMs: 9000,
        boardTitle: "Tính đạo hàm và tìm nghiệm",
        inkColor: "black",
        boardLatex: String.raw`Hỏi giá trị cực tiểu $\Rightarrow$ tìm $y_{CT}$ (tránh nhầm sang $x_{CT}$).
$y' = 3x^2 - 6x = 0 \Leftrightarrow x = 0$ hoặc $x = 2$.`,
        speech:
          "Đề hỏi giá trị cực tiểu tức là tìm tung độ i cực tiểu. Đạo hàm nhanh được i phẩy bằng ba ích bình trừ sáu ích, cho bằng không ra hai nghiệm ích bằng không và ích bằng hai.",
        promptHighlights: ["Giá trị cực tiểu", String.raw`$y = x^3 - 3x^2 + 2$`],
        diagramNote: String.raw`Đồ thị có tiếp tuyến ngang tại $x = 0$ và $x = 2$.`,
        penAction: { type: "underline", target: "board", color: PEN_RED }
      },
      {
        stepIndex: 1,
        startMs: 9000,
        endMs: 18500,
        boardTitle: "Xác định điểm cực tiểu",
        inkColor: "blue",
        boardLatex: String.raw`Hệ số $a = 3 > 0 \Rightarrow y'$ đổi dấu âm sang dương qua $x = 2$.
Tại $x = 0$ là cực đại $y(0) = 2 \Rightarrow$ loại A, B.`,
        speech:
          "Vì hệ số a bằng ba dương nên theo quy tắc trong trái ngoài cùng, i phẩy đổi dấu từ âm sang dương qua ích bằng hai. Chỗ ích bằng không là cực đại bằng hai nên gạch ngay A và B.",
        promptHighlights: ["Giá trị cực tiểu"],
        crossedOptions: ["A", "B"],
        diagramNote: String.raw`Cực đại tại $(0; 2)$, điểm cực tiểu nằm tại $x = 2$.`,
        highlightDiagramIds: ["pt-max", "lbl-max", "lbl-ymax"]
      },
      {
        stepIndex: 2,
        startMs: 18500,
        endMs: 28000,
        boardTitle: "Tính tung độ và chốt đáp án",
        inkColor: "red",
        boardLatex: String.raw`$y_{CT} = y(2) = 2^3 - 3\cdot 2^2 + 2 = -2$ (loại D).
$\Rightarrow$ Chọn C.`,
        speech:
          "Thay ích bằng hai ngược vào hàm ban đầu, tám trừ mười hai cộng hai ra âm hai. Loại nốt đáp án Đê, khoanh gọn đáp án C.",
        promptHighlights: ["Giá trị cực tiểu", String.raw`$y = x^3 - 3x^2 + 2$`],
        crossedOptions: ["D"],
        diagramNote: String.raw`Gióng từ điểm cực tiểu $(2; -2)$ sang trục $Oy$ được $y_{CT} = -2$.`,
        highlightDiagramIds: [
          "pt-min",
          "lbl-min",
          "guide-min-x",
          "guide-min-y",
          "lbl-xmin",
          "lbl-ymin"
        ],
        penAction: { type: "circle", target: "board", color: PEN_RED }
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
        ln("sa", 70, 220, 70, 50, { stroke: INK, strokeWidth: 1.5, drawAtStep: 0 }),
        ln("sb", 70, 50, 190, 250, { stroke: INK, strokeWidth: 1.5, drawAtStep: 0 }),
        ln("sc", 70, 50, 300, 205, { stroke: INK, strokeWidth: 1.5, drawAtStep: 0 }),
        tx("lbl-s", 58, 46, "S", { drawAtStep: 0 }),
        {
          id: "right-a",
          kind: "path",
          d: "M70 206 L83.6 209.4 L83.6 223.4",
          stroke: INK,
          strokeWidth: 1.1,
          drawAtStep: 0
        },
        tx("lbl-len-sa", 32, 138, "h = 2a", { drawAtStep: 0, fill: "#475569" })
      ]
    },
    steps: [
      {
        stepIndex: 0,
        startMs: 0,
        endMs: 8500,
        boardTitle: "Xác định công thức và chiều cao",
        inkColor: "blue",
        boardLatex: String.raw`$V = \dfrac{1}{3} S_{\text{đáy}} \cdot h$ (nhớ có hệ số $\dfrac{1}{3}$, loại C).
$SA \perp (ABC) \Rightarrow h = SA = 2a$.`,
        speech:
          "Thể tích khối chóp bằng một phần ba diện tích đáy nhân chiều cao, loại ngay C nếu quên một phần ba. Vì S A vuông góc đáy nên chiều cao h chính bằng hai a.",
        promptHighlights: ["thể tích khối chóp", String.raw`$SA \perp (ABC)$`, String.raw`$SA = 2a$`],
        crossedOptions: ["C"],
        diagramNote: String.raw`$SA \perp (ABC)$ nên $h = SA = 2a$.`,
        highlightDiagramIds: ["sa", "right-a", "lbl-len-sa"],
        penAction: { type: "underline", target: "board", color: PEN_RED }
      },
      {
        stepIndex: 1,
        startMs: 8500,
        endMs: 17500,
        boardTitle: "Tính diện tích đáy ABC",
        inkColor: "black",
        boardLatex: String.raw`$\triangle ABC$ vuông tại $B \Rightarrow S_{ABC} = \dfrac{1}{2} \cdot a \cdot a\sqrt{3} = \dfrac{a^2\sqrt{3}}{2}$.`,
        speech:
          "Đáy A B C vuông tại B có hai cạnh góc vuông là a và a căn ba, nên diện tích đáy là một phần hai nhân a nhân a căn ba, bằng a bình căn ba phần hai.",
        promptHighlights: [
          String.raw`vuông tại $B$`,
          String.raw`$AB = a$`,
          String.raw`$BC = a\sqrt{3}$`
        ],
        diagramNote: String.raw`Đáy vuông tại $B$ với hai cạnh $AB = a$, $BC = a\sqrt{3}$.`,
        highlightDiagramIds: ["base-fill", "ab", "bc", "right-b", "lbl-len-a", "lbl-len-a3"]
      },
      {
        stepIndex: 2,
        startMs: 17500,
        endMs: 26000,
        boardTitle: "Rút gọn và chốt đáp án",
        inkColor: "red",
        boardLatex: String.raw`$V = \dfrac{1}{3} \cdot \dfrac{a^2\sqrt{3}}{2} \cdot 2a = \dfrac{a^3\sqrt{3}}{3}$ (loại B, D).
$\Rightarrow$ Chọn A.`,
        speech:
          "Lắp vào công thức, số hai trên tử triệt tiêu với số hai dưới mẫu, còn đẹp a mũ ba căn ba phần ba. Gạch B và Đê, chọn ngay A.",
        promptHighlights: ["thể tích khối chóp"],
        crossedOptions: ["B", "D"],
        highlightDiagramIds: ["sa", "base-fill"],
        penAction: { type: "circle", target: "board", color: PEN_RED }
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
        endMs: 6000,
        boardTitle: "Nhận diện xác suất có điều kiện",
        inkColor: "blue",
        boardLatex: String.raw`Biết lần 1 đã ra đỏ $\Rightarrow$ chỉ cần tính trực tiếp trên số bi còn lại trong hộp.`,
        speech:
          "Bài này có cụm từ biết viên bi thứ nhất màu đỏ, nên mình làm cực nhanh bằng cách đếm thẳng số bi còn lại trong hộp sau lần lấy đầu tiên.",
        promptHighlights: ["biết viên bi thứ nhất màu đỏ"]
      },
      {
        stepIndex: 1,
        startMs: 6000,
        endMs: 13500,
        boardTitle: "Số bi còn lại sau lần 1",
        inkColor: "black",
        boardLatex: String.raw`Không hoàn lại + bớt $1$ bi đỏ $\Rightarrow$ hộp còn $6$ xanh, $3$ đỏ (tổng $9$ bi).`,
        speech:
          "Vì lấy không hoàn lại và đã bốc mất một viên đỏ, trong hộp lúc này chỉ còn sáu bi xanh và ba bi đỏ, tổng cộng đúng chín viên. Số bi xanh nhiều hơn một nửa nên loại luôn C và Đê.",
        promptHighlights: ["không hoàn lại", String.raw`$6$ bi xanh và $4$ bi đỏ`],
        crossedOptions: ["C", "D"],
        diagramNote: String.raw`Xét nhánh dưới sau lần 1 ra Đỏ: trong hộp còn $9$ bi.`,
        highlightDiagramIds: ["br-d1", "node-d1", "txt-d1", "lbl-d1", "br-d1-d2", "lbl-d1-d2"],
        penAction: { type: "underline", target: "board", color: PEN_RED }
      },
      {
        stepIndex: 2,
        startMs: 13500,
        endMs: 24000,
        boardTitle: "Chốt đáp án B",
        inkColor: "red",
        boardLatex: String.raw`$P = \dfrac{6}{9} = \dfrac{2}{3}$ (loại A).
$\Rightarrow$ Chọn B.`,
        speech:
          "Xác suất lấy được bi xanh ở lần hai là sáu phần chín, rút gọn còn hai phần ba. Loại A, chọn đáp án B.",
        promptHighlights: ["viên bi thứ hai lấy ra màu xanh"],
        crossedOptions: ["A"],
        diagramNote: String.raw`Nhánh Đỏ $\to$ Xanh có xác suất $\dfrac{6}{9} = \dfrac{2}{3}$.`,
        highlightDiagramIds: ["br-d1-x2", "lbl-d1-x2", "node-x2", "txt-x2"],
        penAction: { type: "circle", target: "board", color: PEN_RED }
      }
    ]
  }
];

/* ------------------------------------------------------------------ */
/* Virtual Timeline trực tiếp từ 00:00 (Không Intro / Không Outro)     */
/* ------------------------------------------------------------------ */

function chapterTitle(lesson: AiQuestionLesson): string {
  return lesson.questionLabel + (lesson.topicTag ? ": " + lesson.topicTag : "");
}

function buildTimeline(lessons: AiQuestionLesson[]): VirtualTimelineSegment[] {
  const segs: VirtualTimelineSegment[] = [];
  let cursor = 0;

  lessons.forEach((lesson) => {
    const durationMs = Math.max(3000, lesson.totalDurationMs);
    segs.push({
      id: "question-" + lesson.questionId,
      kind: "question",
      globalStartMs: cursor,
      globalEndMs: cursor + durationMs,
      durationMs,
      questionLesson: lesson,
      title: chapterTitle(lesson)
    });
    cursor += durationMs;
  });

  return segs;
}

function findSegmentIndex(tl: VirtualTimelineSegment[], ms: number): number {
  for (let i = 0; i < tl.length; i++) {
    if (ms < tl[i].globalEndMs) return i;
  }
  return Math.max(0, tl.length - 1);
}

function getStepState(lesson: AiQuestionLesson, localMs: number) {
  if (!lesson.steps.length) return { idx: -1, progress: 0, rawProgress: 0 };
  let idx = 0;
  for (let i = 0; i < lesson.steps.length; i++) {
    if (localMs >= lesson.steps[i].startMs) idx = i;
  }
  const step = lesson.steps[idx];
  const span = Math.max(1, step.endMs - step.startMs);
  const rawProgress = clamp((localMs - step.startMs) / span, 0, 1);
  return { idx, progress: clamp(rawProgress / 0.86, 0, 1), rawProgress };
}

function buildPromptHighlights(
  lesson: AiQuestionLesson | undefined,
  stepIdx: number
): PromptHighlightTerm[] {
  if (!lesson || stepIdx < 0) return [];

  const getStepPhrases = (st: AiLessonStep, idx: number): string[] => {
    const list: string[] = [];
    if (Array.isArray(st.promptHighlights)) {
      st.promptHighlights.forEach((p) => {
        const clean = String(p || "").trim();
        if (clean.length >= 2) list.push(clean);
      });
    }
    if (list.length === 0) {
      const pa = st.penAction;
      const isPromptTarget =
        pa &&
        pa.type !== "none" &&
        Boolean(pa.highlightText) &&
        (pa.target === "prompt" || idx === 0);
      if (isPromptTarget && pa?.highlightText) {
        list.push(pa.highlightText.trim());
      }
    }
    return list;
  };

  const activeSet = new Set<string>();
  const terms: PromptHighlightTerm[] = [];

  const curStep = lesson.steps[stepIdx];
  if (curStep) {
    for (const p of getStepPhrases(curStep, stepIdx)) {
      const key = p.toLowerCase();
      if (!activeSet.has(key)) {
        activeSet.add(key);
        terms.push({ phrase: p, state: "active" });
      }
    }
  }

  const pastSeen = new Set<string>();
  for (let i = 0; i < stepIdx; i++) {
    const st = lesson.steps[i];
    if (!st) continue;
    for (const p of getStepPhrases(st, i)) {
      const key = p.toLowerCase();
      if (!activeSet.has(key) && !pastSeen.has(key)) {
        pastSeen.add(key);
        terms.push({ phrase: p, state: "past" });
      }
    }
  }

  return terms;
}

/* ------------------------------------------------------------------ */
/* Trải phẳng lời giải thành các dòng liền mạch (Click-to-Seek)        */
/* ------------------------------------------------------------------ */

interface NotebookLineItem {
  key: string;
  stepIndex: number;
  lineIndexInStep: number;
  /** "heading": tiêu đề ý có chấm tròn đỏ; "line": dòng biến đổi thụt lề bên dưới. */
  kind: "heading" | "line";
  text: string;
  lineStartMs: number;
  lineEndMs: number;
  inkColor: AiInkColor;
  emphasis: "none" | "underline" | "ellipse";
}

/** Tiêu đề ý chỉ chiếm một nhịp ngắn trong cửa sổ thời gian của bước; các dòng biến đổi chia theo độ dài. */
const HEADING_WEIGHT = 6;

function computeLineWindows(
  lines: string[],
  hasHeading: boolean
): Array<{ start: number; end: number }> {
  if (lines.length === 0) return [];
  const weights = lines.map((line, i) =>
    hasHeading && i === 0
      ? HEADING_WEIGHT
      : Math.max(14, line.replace(/\\[a-zA-Z]+/g, "x").replace(/[\s${}]/g, "").length)
  );
  const totalWeight = weights.reduce((a, b) => a + b, 0) || 1;
  let acc = 0;
  return weights.map((w) => {
    const start = acc / totalWeight;
    acc += w;
    const end = acc / totalWeight;
    return { start, end };
  });
}

/** Chuẩn hóa tiêu đề ý: bỏ tiền tố "Bước n:" và nhãn máy móc kiểu "Ý 1". */
function cleanStepHeading(rawTitle?: string): string {
  const cleaned = stripAccidentalStepPrefix(String(rawTitle || "").replace(/\s*\n\s*/g, " "));
  if (!cleaned) return "";
  if (/^Ý\s*\d+$/i.test(cleaned)) return "";
  return cleaned;
}

function buildNotebookLines(lesson: AiQuestionLesson | undefined): NotebookLineItem[] {
  if (!lesson || !Array.isArray(lesson.steps) || lesson.steps.length === 0) return [];
  const out: NotebookLineItem[] = [];
  const lastStepIdx = lesson.steps.length - 1;

  lesson.steps.forEach((step, sIdx) => {
    const bodyLines = splitBoardLatexLines(step.boardLatex || "");
    const heading = cleanStepHeading(step.boardTitle);
    if (bodyLines.length === 0 && !heading) return;

    const allTexts = heading ? [heading, ...bodyLines] : bodyLines;
    const windows = computeLineWindows(allTexts, Boolean(heading));
    const span = Math.max(1, step.endMs - step.startMs);
    const isFinalStep = sIdx === lastStepIdx;

    const rawPen = step.penAction;
    const isPromptPen = Boolean(
      rawPen &&
        (rawPen.target === "prompt" ||
          (step.stepIndex === 0 && Boolean(rawPen.highlightText)))
    );

    const inferredInk: AiInkColor =
      step.inkColor === "blue" || step.inkColor === "red" || step.inkColor === "black"
        ? step.inkColor
        : isFinalStep || (!isPromptPen && (rawPen?.type === "box" || rawPen?.type === "circle"))
          ? "red"
          : "black";

    allTexts.forEach((lineText, lIdx) => {
      const isHeading = Boolean(heading) && lIdx === 0;
      const win = windows[lIdx] ?? { start: 0, end: 1 };
      const isLastLine = lIdx === allTexts.length - 1 && !isHeading;

      let emphasis: NotebookLineItem["emphasis"] = "none";
      if (
        isLastLine &&
        (isFinalStep ||
          (!isPromptPen && (rawPen?.type === "circle" || rawPen?.type === "box")))
      ) {
        emphasis = lineText.length > 56 ? "underline" : "ellipse";
      } else if (isLastLine && !isPromptPen && rawPen?.type === "underline") {
        emphasis = "underline";
      }

      out.push({
        key: `${lesson.questionId}-s${sIdx}-l${lIdx}`,
        stepIndex: sIdx,
        lineIndexInStep: lIdx,
        kind: isHeading ? "heading" : "line",
        text: lineText,
        lineStartMs: Math.round(step.startMs + win.start * span),
        lineEndMs: Math.round(step.startMs + win.end * span),
        inkColor: isHeading ? "black" : emphasis === "ellipse" ? "red" : inferredInk,
        emphasis
      });
    });
  });

  return out;
}

/* ------------------------------------------------------------------ */
/* Lớp phủ chú thích vector giáo viên vẽ trực tiếp lên ảnh đề gốc      */
/* ------------------------------------------------------------------ */

function TeacherAnnotationsOverlay({
  questionId,
  annotations,
  effectiveStep,
  mediaMap
}: {
  questionId: string;
  annotations: TeacherAnnotationItem[];
  effectiveStep: number;
  mediaMap?: Record<string, string>;
}) {
  const visible = annotations.filter((a) => a.stepIndex <= effectiveStep);
  if (visible.length === 0) return null;

  return (
    <>
      <svg
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        className="pointer-events-none absolute inset-0 w-full h-full z-10 overflow-visible"
        aria-hidden
      >
        {visible.map((ann) => {
          const stroke = ANNOTATION_HEX[ann.color] ?? ANNOTATION_HEX.red;
          const isCurrent = ann.stepIndex === effectiveStep;
          const opacity = isCurrent ? 0.95 : 0.78;

          if (ann.kind === "dashed_line") {
            const x2 = ann.x2 ?? ann.x1;
            const y2 = ann.y2 ?? ann.y1;
            return (
              <motion.path
                key={`${questionId}-ann-${ann.id}`}
                d={`M ${ann.x1} ${ann.y1} L ${x2} ${y2}`}
                initial={{ strokeDashoffset: 20, opacity: 0.3 }}
                animate={{ strokeDashoffset: 0, opacity }}
                transition={{ duration: 0.48, ease: "easeOut" }}
                fill="none"
                stroke={stroke}
                strokeWidth={1.5}
                strokeDasharray="5 3"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            );
          }

          if (ann.kind === "solid_line") {
            const x2 = ann.x2 ?? ann.x1;
            const y2 = ann.y2 ?? ann.y1;
            return (
              <motion.path
                key={`${questionId}-ann-${ann.id}`}
                d={`M ${ann.x1} ${ann.y1} L ${x2} ${y2}`}
                pathLength={1}
                strokeDasharray={1}
                initial={{ strokeDashoffset: 1, opacity: 0.35 }}
                animate={{ strokeDashoffset: 0, opacity }}
                transition={{ duration: 0.48, ease: "easeOut" }}
                fill="none"
                stroke={stroke}
                strokeWidth={1.5}
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            );
          }

          if (ann.kind === "axes") {
            const ox = clamp(ann.x1, 4, 96);
            const oy = clamp(ann.y1, 4, 96);
            return (
              <g key={`${questionId}-ann-${ann.id}`}>
                <motion.path
                  d={`M 4 ${oy} L 96 ${oy}`}
                  pathLength={1}
                  strokeDasharray={1}
                  initial={{ strokeDashoffset: 1, opacity: 0.35 }}
                  animate={{ strokeDashoffset: 0, opacity }}
                  transition={{ duration: 0.48, ease: "easeOut" }}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={1.4}
                  strokeLinecap="round"
                  vectorEffect="non-scaling-stroke"
                />
                <motion.path
                  d={`M 93.2 ${oy - 1.8} L 96.2 ${oy} L 93.2 ${oy + 1.8}`}
                  initial={{ opacity: 0 }}
                  animate={{ opacity }}
                  transition={{ duration: 0.25, delay: 0.3 }}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={1.4}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
                <motion.path
                  d={`M ${ox} 96 L ${ox} 4`}
                  pathLength={1}
                  strokeDasharray={1}
                  initial={{ strokeDashoffset: 1, opacity: 0.35 }}
                  animate={{ strokeDashoffset: 0, opacity }}
                  transition={{ duration: 0.48, ease: "easeOut" }}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={1.4}
                  strokeLinecap="round"
                  vectorEffect="non-scaling-stroke"
                />
                <motion.path
                  d={`M ${ox - 1.8} 6.8 L ${ox} 3.8 L ${ox + 1.8} 6.8`}
                  initial={{ opacity: 0 }}
                  animate={{ opacity }}
                  transition={{ duration: 0.25, delay: 0.3 }}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={1.4}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              </g>
            );
          }

          return null;
        })}
      </svg>

      <div className="pointer-events-none absolute inset-0 z-20 overflow-visible">
        {visible.map((ann) => {
          const isCurrent = ann.stepIndex === effectiveStep;
          const textTone =
            ann.color === "red"
              ? "text-[#DC2626]"
              : ann.color === "blue"
                ? "text-[#1D4ED8]"
                : "text-slate-900";
          const dotTone =
            ann.color === "red"
              ? "bg-[#DC2626] ring-red-500/20"
              : ann.color === "blue"
                ? "bg-[#1D4ED8] ring-blue-500/20"
                : "bg-slate-900 ring-slate-500/20";
          const labelStyleCls =
            "whitespace-nowrap font-serif italic font-bold text-[11px] bg-white/75 backdrop-blur-[1px] px-1 py-0.5 rounded-xs leading-tight";

          if (ann.kind === "axes") {
            const ox = clamp(ann.x1, 4, 96);
            const oy = clamp(ann.y1, 4, 96);
            return (
              <motion.div
                key={`${questionId}-ann-lbl-${ann.id}`}
                initial={{ opacity: 0 }}
                animate={{ opacity: isCurrent ? 1 : 0.85 }}
                transition={{ duration: 0.35, delay: 0.2 }}
              >
                <span
                  className={cn("absolute leading-none", labelStyleCls, textTone)}
                  style={{
                    left: "94%",
                    top: `${clamp(oy + 4, 6, 94)}%`
                  }}
                >
                  x
                </span>
                <span
                  className={cn("absolute leading-none", labelStyleCls, textTone)}
                  style={{
                    left: `${clamp(ox + 2.5, 4, 94)}%`,
                    top: "4%"
                  }}
                >
                  y
                </span>
                <span
                  className={cn("absolute -translate-x-full translate-y-1", labelStyleCls, textTone)}
                  style={{
                    left: `${clamp(ox - 1.5, 10, 95)}%`,
                    top: `${clamp(oy + 1, 5, 90)}%`
                  }}
                >
                  {ann.label ? (
                    <MathTextRenderer text={ann.label} mediaMap={mediaMap} />
                  ) : (
                    "O"
                  )}
                </span>
              </motion.div>
            );
          }

          if (ann.kind === "pin") {
            const px = clamp(ann.x1, 2, 98);
            const py = clamp(ann.y1, 2, 98);
            const flipLeft = px > 66;
            const flipUp = py > 76;
            return (
              <motion.div
                key={`${questionId}-ann-lbl-${ann.id}`}
                initial={{ opacity: 0, scale: 0.7 }}
                animate={{ opacity: isCurrent ? 1 : 0.85, scale: 1 }}
                transition={{ duration: 0.3, ease: "easeOut" }}
                className="absolute"
                style={{ left: `${px}%`, top: `${py}%` }}
              >
                <span
                  className={cn(
                    "block w-2.5 h-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-xs",
                    dotTone,
                    isCurrent && "ring-4"
                  )}
                />
                {ann.label && (
                  <div
                    className={cn(
                      "absolute",
                      labelStyleCls,
                      textTone,
                      flipLeft ? "right-2.5" : "left-2.5",
                      flipUp ? "bottom-2" : "-top-2.5"
                    )}
                  >
                    <MathTextRenderer text={ann.label} mediaMap={mediaMap} />
                  </div>
                )}
              </motion.div>
            );
          }

          // Nhãn cho đường tiệm cận / đoạn thẳng: đẩy hẳn ra ngoài nét vẽ để không bao giờ che đứt nét
          if (!ann.label) return null;
          const x2 = ann.x2 ?? ann.x1;
          const y2 = ann.y2 ?? ann.y1;
          const isVertical = Math.abs(y2 - ann.y1) > Math.abs(x2 - ann.x1);

          if (isVertical) {
            const lineX = clamp((ann.x1 + x2) / 2, 4, 96);
            const anchorY = clamp(Math.min(ann.y1, y2) + 10, 8, 84);
            const pushLeft = lineX > 66;
            return (
              <motion.div
                key={`${questionId}-ann-lbl-${ann.id}`}
                initial={{ opacity: 0 }}
                animate={{ opacity: isCurrent ? 1 : 0.85 }}
                transition={{ duration: 0.3, delay: isCurrent ? 0.25 : 0 }}
                className="absolute"
                style={{ left: `${lineX}%`, top: `${anchorY}%` }}
              >
                <div
                  className={cn(
                    "absolute -translate-y-1/2",
                    labelStyleCls,
                    textTone,
                    pushLeft ? "right-2" : "left-2"
                  )}
                >
                  <MathTextRenderer text={ann.label} mediaMap={mediaMap} />
                </div>
              </motion.div>
            );
          }

          // Đường ngang / xiên: đẩy nhãn lên phía trên đường kẻ (hoặc xuống dưới nếu sát mép trên)
          const anchorX = clamp(Math.max(ann.x1, x2) - 4, 14, 92);
          const lineY = clamp((ann.y1 + y2) / 2, 8, 92);
          const nearTop = lineY < 14;
          const alignH =
            anchorX > 72
              ? "-translate-x-full"
              : anchorX < 28
                ? "translate-x-0"
                : "-translate-x-1/2";

          return (
            <motion.div
              key={`${questionId}-ann-lbl-${ann.id}`}
              initial={{ opacity: 0 }}
              animate={{ opacity: isCurrent ? 1 : 0.85 }}
              transition={{ duration: 0.3, delay: isCurrent ? 0.25 : 0 }}
              className="absolute"
              style={{ left: `${anchorX}%`, top: `${lineY}%` }}
            >
              <div
                className={cn(
                  "absolute",
                  labelStyleCls,
                  textTone,
                  alignH,
                  nearTop ? "mt-1.5" : "-translate-y-full -mt-1"
                )}
              >
                <MathTextRenderer text={ann.label} mediaMap={mediaMap} />
              </div>
            </motion.div>
          );
        })}
      </div>
    </>
  );
}

function DiagramElementView({
  el,
  visible,
  highlighted
}: {
  el: StudioDiagramElement;
  visible: boolean;
  highlighted: boolean;
}) {
  const fade = "opacity 0.5s ease, stroke 0.25s ease, stroke-width 0.25s ease, fill 0.25s ease";

  if (el.kind === "label") {
    const rawLabel = (el.text || "").trim();
    const isMathSymbol = /^[A-Za-z]'?$/.test(rawLabel);
    return (
      <text
        x={el.x}
        y={el.y}
        fontSize={isMathSymbol ? 13 : 11.5}
        className={isMathSymbol ? "font-serif italic" : "font-sans"}
        fontWeight={highlighted ? 700 : isMathSymbol ? 400 : 500}
        fill={highlighted ? PEN_RED : el.fill ?? INK}
        style={{
          opacity: visible ? 1 : 0,
          paintOrder: "stroke",
          stroke: "#FFFFFF",
          strokeWidth: 3.5,
          strokeLinejoin: "round",
          transition: fade
        }}
      >
        {el.text}
      </text>
    );
  }

  if (el.kind === "point") {
    const baseR = el.r ?? 3.5;
    return (
      <circle
        cx={el.cx}
        cy={el.cy}
        r={highlighted ? baseR + 0.6 : baseR}
        fill={highlighted ? PEN_RED : el.fill ?? INK}
        stroke={highlighted ? "#FFFFFF" : "none"}
        strokeWidth={highlighted ? 1.2 : 0}
        style={{ opacity: visible ? 1 : 0, transition: fade }}
      />
    );
  }

  const isSolidFill = el.kind === "path" && el.fill !== undefined && el.fill !== "none";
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
  const width = highlighted ? baseWidth + 0.7 : baseWidth;

  const drawStyle: React.CSSProperties = el.dashed
    ? { strokeDasharray: el.dashArray ?? "3 3", opacity: visible ? 1 : 0, transition: fade }
    : {
        strokeDasharray: 1,
        strokeDashoffset: visible ? 0 : 1,
        transition: "stroke-dashoffset 0.9s ease-in-out, stroke 0.25s ease, stroke-width 0.25s ease"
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

  if (el.kind === "arrow") {
    const x1 = Number(el.x1 ?? 0);
    const y1 = Number(el.y1 ?? 0);
    const x2 = Number(el.x2 ?? 0);
    const y2 = Number(el.y2 ?? 0);
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy);
    if (len < 1) return null;
    const angle = Math.atan2(dy, dx);
    const headLen = Math.min(8.5, Math.max(5.5, len * 0.22));
    const spread = 0.42;
    const ax1 = x2 - headLen * Math.cos(angle - spread);
    const ay1 = y2 - headLen * Math.sin(angle - spread);
    const ax2 = x2 - headLen * Math.cos(angle + spread);
    const ay2 = y2 - headLen * Math.sin(angle + spread);
    const shaftEndX = len > headLen ? x2 - headLen * 0.72 * Math.cos(angle) : x2;
    const shaftEndY = len > headLen ? y2 - headLen * 0.72 * Math.sin(angle) : y2;

    return (
      <g>
        <line x1={x1} y1={y1} x2={shaftEndX} y2={shaftEndY} {...common} />
        <polygon
          points={`${x2.toFixed(1)},${y2.toFixed(1)} ${ax1.toFixed(1)},${ay1.toFixed(1)} ${ax2.toFixed(1)},${ay2.toFixed(1)}`}
          fill={color}
          style={{ opacity: visible ? 1 : 0, transition: fade }}
        />
      </g>
    );
  }

  if (el.kind === "polyline") {
    const polyFill = el.fill && el.fill !== "none" ? el.fill : "none";
    if (el.points) {
      return <polyline points={el.points} {...common} fill={polyFill} />;
    }
    return <path d={el.d} {...common} fill={polyFill} />;
  }

  if (el.kind === "line") {
    return <line x1={el.x1} y1={el.y1} x2={el.x2} y2={el.y2} {...common} />;
  }
  if (el.kind === "circle") {
    const circleFill = el.fill && el.fill !== "none" ? el.fill : "none";
    return <circle cx={el.cx} cy={el.cy} r={el.r ?? 10} {...common} fill={circleFill} />;
  }
  return <path d={el.d} {...common} />;
}

/** Khung hình đề gốc duy nhất bên phải (nền trắng, không tiêu đề thừa, đồng bộ đúng nhịp từng bước). */
function TopQuestionVisual({
  lesson,
  resolvedImageUrl,
  stepIdx,
  hasStarted,
  showAll,
  highlightIds,
  diagramNote,
  isFullscreen,
  mediaMap
}: {
  lesson: AiQuestionLesson;
  resolvedImageUrl?: string;
  stepIdx: number;
  hasStarted: boolean;
  showAll: boolean;
  highlightIds: Set<string>;
  diagramNote?: string;
  isFullscreen: boolean;
  mediaMap?: Record<string, string>;
}) {
  const diagram = lesson.diagram;
  const hasBaseImage = Boolean(resolvedImageUrl);
  const hasSvgVector = Boolean(
    !hasBaseImage && diagram && diagram.type === "svg_vector" && diagram.elements.length > 0
  );
  if (!hasBaseImage && !hasSvgVector) return null;

  // Chỉ lộ toàn bộ chú thích khi bật "Hiện toàn bộ lời giải"; trước khi bấm Phát (00:00) giữ hình gốc sạch
  const annotationEffectiveStep = showAll
    ? Math.max(0, lesson.steps.length - 1)
    : hasStarted
      ? stepIdx
      : -1;
  const svgEffectiveStep = showAll
    ? Math.max(0, lesson.steps.length - 1)
    : hasStarted
      ? Math.max(stepIdx, 0)
      : 0;
  const teacherAnnotations = Array.isArray(lesson.annotations) ? lesson.annotations : [];

  return (
    <div className="flex flex-col items-center justify-center bg-white">
      {hasBaseImage ? (
        <div className="relative inline-block max-w-full leading-none">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={resolvedImageUrl}
            alt={"Hình minh họa " + lesson.questionLabel}
            className={cn(
              "block max-w-full w-auto h-auto bg-white mix-blend-multiply select-none",
              isFullscreen ? "max-h-[44vh]" : "max-h-[210px] lg:max-h-[240px]"
            )}
          />
          {teacherAnnotations.length > 0 && (
            <TeacherAnnotationsOverlay
              questionId={lesson.questionId}
              annotations={teacherAnnotations}
              effectiveStep={annotationEffectiveStep}
              mediaMap={mediaMap}
            />
          )}
        </div>
      ) : (
        diagram && (
          <div
            className={cn(
              "relative w-full",
              isFullscreen ? "max-w-[400px]" : "max-w-[270px]"
            )}
            style={{ aspectRatio: "360 / 280" }}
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
                  el={el as StudioDiagramElement}
                  visible={(el.drawAtStep ?? 0) <= svgEffectiveStep}
                  highlighted={hasStarted && highlightIds.has(el.id)}
                />
              ))}
            </svg>
          </div>
        )
      )}

      {(hasStarted || showAll) && diagramNote && (
        <motion.p
          key={lesson.questionId + "-note-" + stepIdx}
          initial={{ opacity: 0, y: 3 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.22 }}
          className={cn(
            "mt-1.5 text-center text-slate-600 leading-snug px-1",
            isFullscreen ? "text-[13px]" : "text-[11.5px]"
          )}
        >
          <MathTextRenderer text={diagramNote} mediaMap={mediaMap} />
        </motion.p>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Dải header thương hiệu TCT TÂM CHÍ TÀI trên đỉnh khung video 16:9   */
/* ------------------------------------------------------------------ */

function TctLogoMark() {
  return (
    <svg
      viewBox="0 0 96 46"
      className="h-9 w-auto shrink-0"
      role="img"
      aria-label="TCT Tâm Chí Tài"
    >
      {/* Bóng khối cam lệch phải và dưới */}
      <polygon points="7,7 79,7 93,21 93,43 7,43" fill={TCT_ORANGE} />
      {/* Khung chính nền trắng viền xanh đậm, vát chéo góc phải */}
      <polygon
        points="2,2 74,2 88,16 88,38 2,38"
        fill="#FFFFFF"
        stroke={TCT_BLUE}
        strokeWidth="2"
        strokeLinejoin="miter"
      />
      {/* Chữ T thứ nhất */}
      <rect x="8" y="8" width="22" height="5" fill={TCT_BLUE} />
      <rect x="16" y="8" width="6" height="18" fill={TCT_BLUE} />
      {/* Chữ C */}
      <path
        d="M 52 12 A 7 7 0 1 0 52 22"
        fill="none"
        stroke={TCT_BLUE}
        strokeWidth="5"
        strokeLinecap="butt"
      />
      {/* Điểm cắt trái tim nhỏ màu trắng ở thân chữ C */}
      <path
        d="M 40.1 19.3 C 37.1 17.2 38.3 14.7 40.1 16.1 C 41.9 14.7 43.1 17.2 40.1 19.3 Z"
        fill="#FFFFFF"
      />
      {/* Chữ T thứ hai */}
      <rect x="58" y="8" width="22" height="5" fill={TCT_BLUE} />
      <rect x="66" y="8" width="6" height="18" fill={TCT_BLUE} />
      <text
        x="45"
        y="34.6"
        textAnchor="middle"
        fontSize="6.4"
        fontWeight="800"
        fill={TCT_BLUE}
        fontFamily="Arial, Helvetica, sans-serif"
        textLength="70"
        lengthAdjust="spacingAndGlyphs"
      >
        TÂM CHÍ TÀI
      </text>
    </svg>
  );
}

function TctBrandBanner({
  items,
  activeId,
  onSelect
}: {
  items: Array<{ id: string; number: number }>;
  activeId?: string;
  onSelect: (id: string) => void;
}) {
  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className="@container shrink-0 bg-white border-b border-slate-200/90 px-3 py-1.5 cursor-default"
    >
      <div className="flex items-center gap-3">
        <TctLogoMark />
        <span className="hidden @xl:block min-w-0 truncate italic text-[11.5px] font-light text-[#0B3B8C]">
          Chuyên luyện thi vào 10, HSA, TSA và THPT
        </span>

        <div className="flex-1" />

        <div className="hidden @xl:flex items-center gap-1 shrink-0">
          <span
            aria-hidden
            className="block w-4 h-6 bg-[#F58220]"
            style={{ transform: "skewX(-24deg)" }}
          />
          <span
            aria-hidden
            className="block w-4 h-6 bg-[#F58220]"
            style={{ transform: "skewX(-24deg)" }}
          />
          <span
            className="hidden @3xl:flex items-center h-7 px-4 border-2 border-[#0B3B8C] bg-white"
            style={{ transform: "skewX(-24deg)" }}
          >
            <span
              className="block italic text-[11px] font-medium text-[#0B3B8C] whitespace-nowrap"
              style={{ transform: "skewX(24deg)" }}
            >
              Chuyên Toán Tư Duy - Trắc Nghiệm Tia Chớp
            </span>
          </span>
        </div>

        {items.length > 0 && (
          <div
            role="group"
            aria-label="Tiến độ các câu"
            className="flex items-center gap-1 max-w-[42%] overflow-x-auto pl-2 border-l border-slate-200/90 [scrollbar-width:none]"
          >
            {items.map((it) => {
              const active = it.id === activeId;
              return (
                <button
                  key={it.id}
                  type="button"
                  onClick={() => onSelect(it.id)}
                  aria-label={"Câu " + it.number}
                  aria-current={active ? "true" : undefined}
                  className={cn(
                    "shrink-0 min-w-6 h-6 px-1.5 rounded text-[11px] font-bold tabular-nums transition cursor-pointer border",
                    active
                      ? "bg-[#0B3B8C] border-[#0B3B8C] text-white"
                      : "bg-white border-slate-200/90 text-[#0B3B8C] hover:bg-slate-50"
                  )}
                >
                  {it.number}
                </button>
              );
            })}
          </div>
        )}
      </div>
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

  const timeline = useMemo(() => buildTimeline(shownLessons), [shownLessons]);
  const totalMs = timeline[timeline.length - 1]?.globalEndMs ?? 0;

  const hasAnyRealAudio = useMemo(
    () => baseLessons.some((l) => Boolean(l.audioUrl)),
    [baseLessons]
  );

  const [globalMs, setGlobalMs] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const [voiceOn, setVoiceOn] = useState<boolean>(hasAnyRealAudio);
  /** Ẩn thanh phụ đề đen mặc định để giữ trang giấy iPad thoáng rộng; bật khi bấm nút CC. */
  const [subsOn, setSubsOn] = useState(false);
  /** Nút Quick View: hiện toàn bộ lời giải trên trang vở trong tích tắc. */
  const [showAllSolution, setShowAllSolution] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [hover, setHover] = useState<{ pct: number; ms: number } | null>(null);

  const globalRef = useRef(0);
  const playingRef = useRef(false);
  const rateRef = useRef(1);
  const voiceOnRef = useRef(hasAnyRealAudio);
  const totalRef = useRef(totalMs);
  const timelineRef = useRef(timeline);
  const draggingRef = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const preloadAudioRef = useRef<HTMLAudioElement>(null);
  const activeAudioSrcRef = useRef<string>("");
  const pendingAudioSeekRef = useRef<{ localMs: number; segDurationMs: number } | null>(null);
  const failedAudioUrlsRef = useRef<Set<string>>(new Set());
  const preloadedUrlRef = useRef<string>("");
  const stepsScrollRef = useRef<HTMLDivElement>(null);
  const lineRefsMap = useRef<Record<string, HTMLDivElement | null>>({});
  const pendingJumpRef = useRef<{ questionNumber: number; autoPlay: boolean } | null>(null);
  const lastHandledJumpRef = useRef<{ q?: number; signal: number }>({
    q: undefined,
    signal: -1
  });

  playingRef.current = playing;
  rateRef.current = rate;
  voiceOnRef.current = voiceOn;
  totalRef.current = totalMs;
  timelineRef.current = timeline;

  useEffect(() => {
    if (hasAnyRealAudio) setVoiceOn(true);
  }, [hasAnyRealAudio]);

  const segIndex = findSegmentIndex(timeline, globalMs);
  const seg = timeline[segIndex];
  const lesson = seg?.questionLesson;
  const localMs = seg ? Math.max(0, globalMs - seg.globalStartMs) : 0;
  const audioUrl = lesson?.audioUrl || "";

  const isAudioUsable = useCallback(
    (url?: string) => Boolean(url && !failedAudioUrlsRef.current.has(url)),
    []
  );

  const { idx: stepIdx, rawProgress: rawStepProgress } = useMemo(
    () => (lesson ? getStepState(lesson, localMs) : { idx: -1, progress: 0, rawProgress: 0 }),
    [lesson, localMs]
  );
  const hasStarted = playing || localMs > 50;
  const currentStep: AiLessonStep | undefined =
    lesson && stepIdx >= 0 ? lesson.steps[stepIdx] : undefined;
  const highlightIds = useMemo(
    () => new Set(currentStep?.highlightDiagramIds ?? []),
    [currentStep]
  );
  const promptHighlights = useMemo(
    () =>
      buildPromptHighlights(
        lesson,
        showAllSolution
          ? Math.max(0, (lesson?.steps.length ?? 1) - 1)
          : hasStarted
            ? stepIdx
            : -1
      ),
    [lesson, stepIdx, hasStarted, showAllSolution]
  );

  /* ---- Tách sạch ảnh ra khỏi đề bài trái & gom thành 1 ảnh duy nhất bên phải ---- */
  const cleanPromptText = useMemo(
    () => (lesson ? stripInlineImagesFromPrompt(lesson.promptHtml) : ""),
    [lesson]
  );
  const resolvedImageUrl = useMemo(() => {
    if (!lesson) return undefined;
    if (lesson.diagram?.baseImageUrl) return lesson.diagram.baseImageUrl;
    return extractFirstImageUrlFromPrompt(lesson.promptHtml, mediaMap);
  }, [lesson, mediaMap]);

  const hasVisual = useMemo(() => {
    if (!lesson) return false;
    if (resolvedImageUrl) return true;
    return Boolean(
      lesson.diagram &&
        lesson.diagram.type === "svg_vector" &&
        lesson.diagram.elements.length > 0
    );
  }, [lesson, resolvedImageUrl]);

  /* ---- Nhận diện Đúng/Sai (a, b, c, d) vs Trắc nghiệm 4 lựa chọn (A, B, C, D) ---- */
  const isTrueFalse = useMemo(() => isTrueFalseQuestion(lesson), [lesson]);

  const statementVerdictsMap = useMemo(() => {
    const map = new Map<string, boolean>();
    if (!lesson || !isTrueFalse) return map;

    const hasExplicitVerdicts = lesson.steps.some((st) => {
      const v = (st as StudioLessonStep).statementVerdicts;
      return Array.isArray(v) && v.length > 0;
    });

    const isLast = lesson.steps.length > 0 && stepIdx === lesson.steps.length - 1;

    if (!hasExplicitVerdicts) {
      if (showAllSolution || (hasStarted && isLast && rawStepProgress >= 0.55)) {
        return parseFallbackTrueFalseMap(lesson);
      }
      return map;
    }

    if (showAllSolution) {
      for (let i = 0; i < lesson.steps.length; i++) {
        const verdicts = (lesson.steps[i] as StudioLessonStep)?.statementVerdicts;
        if (!Array.isArray(verdicts)) continue;
        verdicts.forEach((v) => {
          const k = normalizeOptionKey(v.key).toLowerCase();
          if (k) map.set(k, Boolean(v.isTrue));
        });
      }
      return map;
    }

    if (!hasStarted || stepIdx < 0) return map;

    for (let i = 0; i <= stepIdx; i++) {
      if (i === stepIdx && rawStepProgress < 0.35) continue;
      const verdicts = (lesson.steps[i] as StudioLessonStep)?.statementVerdicts;
      if (!Array.isArray(verdicts)) continue;
      verdicts.forEach((v) => {
        const k = normalizeOptionKey(v.key).toLowerCase();
        if (k) map.set(k, Boolean(v.isTrue));
      });
    }
    return map;
  }, [lesson, isTrueFalse, stepIdx, rawStepProgress, hasStarted, showAllSolution]);

  /* ---- Khóa đồng bộ gạch chéo đáp án sai (>= 35% tiến độ bước) & khoanh đáp án đúng (>= 55% bước cuối) ---- */
  const crossedOptionsSet = useMemo(() => {
    const out = new Set<string>();
    if (!lesson || isTrueFalse) return out;
    const correctKey = normalizeOptionKey(lesson.correctAnswer || "").toUpperCase();

    if (showAllSolution) {
      for (let i = 0; i < lesson.steps.length; i++) {
        const st = lesson.steps[i];
        if (!st || !Array.isArray(st.crossedOptions)) continue;
        st.crossedOptions.forEach((raw) => {
          const k = normalizeOptionKey(raw).toUpperCase();
          if (k && k !== correctKey) out.add(k);
        });
      }
      return out;
    }

    if (!hasStarted || stepIdx < 0) return out;

    for (let i = 0; i <= stepIdx; i++) {
      if (i === stepIdx && rawStepProgress < 0.35) continue;
      const st = lesson.steps[i];
      if (!st || !Array.isArray(st.crossedOptions)) continue;
      st.crossedOptions.forEach((raw) => {
        const k = normalizeOptionKey(raw).toUpperCase();
        if (k && k !== correctKey) out.add(k);
      });
    }
    return out;
  }, [lesson, isTrueFalse, stepIdx, rawStepProgress, hasStarted, showAllSolution]);

  const isFinalStep = Boolean(
    lesson && lesson.steps.length > 0 && stepIdx === lesson.steps.length - 1
  );
  const answerRevealed = Boolean(
    lesson &&
      !isTrueFalse &&
      lesson.correctAnswer &&
      (showAllSolution || (hasStarted && isFinalStep && rawStepProgress >= 0.55))
  );

  /* ---- Danh sách các dòng viết tay liền mạch trên trang vở ---- */
  const notebookLines = useMemo(() => buildNotebookLines(lesson), [lesson]);

  const activeLineIndex = useMemo(() => {
    if (notebookLines.length === 0) return -1;
    let idx = 0;
    for (let i = 0; i < notebookLines.length; i++) {
      if (localMs >= notebookLines[i].lineStartMs) idx = i;
    }
    return idx;
  }, [notebookLines, localMs]);

  const activeLineKey =
    activeLineIndex >= 0 && notebookLines[activeLineIndex]
      ? notebookLines[activeLineIndex].key
      : "";

  /* ---- Seek đồng bộ sai số 0ms theo scaleRatio thực tế của file MP3 ---- */
  const seekToGlobalMs = useCallback(
    (ms: number) => {
      const tl = timelineRef.current;
      const clamped = clamp(ms, 0, totalRef.current);
      globalRef.current = clamped;
      setGlobalMs(clamped);

      const targetSeg = tl[findSegmentIndex(tl, clamped)];
      const a = audioRef.current;
      const targetAudioUrl = targetSeg?.questionLesson?.audioUrl;

      if (!a) return;

      if (targetSeg && isAudioUsable(targetAudioUrl) && targetAudioUrl) {
        const targetLocalMs = Math.max(0, clamped - targetSeg.globalStartMs);
        try {
          if (activeAudioSrcRef.current !== targetAudioUrl) {
            activeAudioSrcRef.current = targetAudioUrl;
            pendingAudioSeekRef.current = {
              localMs: targetLocalMs,
              segDurationMs: targetSeg.durationMs
            };
            a.src = targetAudioUrl;
            a.load();
          } else if (a.readyState >= 1) {
            pendingAudioSeekRef.current = null;
            const scaleRatio = getAudioScaleRatio(a, targetSeg.durationMs);
            const targetSec = (targetLocalMs * scaleRatio) / 1000;
            a.currentTime = Number.isFinite(a.duration)
              ? Math.min(targetSec, Math.max(0, a.duration - 0.04))
              : targetSec;
          } else {
            pendingAudioSeekRef.current = {
              localMs: targetLocalMs,
              segDurationMs: targetSeg.durationMs
            };
          }
          a.playbackRate = rateRef.current;
          a.muted = !voiceOnRef.current;
          if (playingRef.current) {
            a.play().catch((err) => {
              if (err && err.name === "NotAllowedError") setPlaying(false);
            });
          }
        } catch {}
      } else {
        activeAudioSrcRef.current = "";
        pendingAudioSeekRef.current = null;
        a.pause();
      }
    },
    [isAudioUsable]
  );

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
        (s) => s.questionLesson?.questionNumber === initialQuestionNumber
      );
      if (found) {
        playingRef.current = shouldAutoPlay;
        seekToGlobalMs(found.globalStartMs);
        setPlaying(shouldAutoPlay);
        return;
      }
    }

    if (pendingJumpRef.current) {
      const pending = pendingJumpRef.current;
      pendingJumpRef.current = null;
      const found = timeline.find(
        (s) => s.questionLesson?.questionNumber === pending.questionNumber
      );
      if (found) {
        playingRef.current = pending.autoPlay;
        seekToGlobalMs(found.globalStartMs);
        setPlaying(pending.autoPlay);
        return;
      }
    }

    playingRef.current = false;
    setPlaying(false);
    seekToGlobalMs(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeline, initialQuestionNumber, jumpSignal]);

  /* ---- Xử lý sự kiện từ <audio> (Audio-Driven Sync sai số 0ms qua scaleRatio) ---- */
  const handleAudioLoadedMetadata = useCallback(() => {
    const a = audioRef.current;
    if (!a) return;
    if (pendingAudioSeekRef.current !== null) {
      const pending = pendingAudioSeekRef.current;
      pendingAudioSeekRef.current = null;
      const scaleRatio = getAudioScaleRatio(a, pending.segDurationMs);
      const sec = (pending.localMs * scaleRatio) / 1000;
      try {
        a.currentTime = Number.isFinite(a.duration)
          ? Math.min(sec, Math.max(0, a.duration - 0.04))
          : sec;
      } catch {}
    }
    a.playbackRate = rateRef.current;
    a.muted = !voiceOnRef.current;
    if (playingRef.current && a.paused) {
      a.play().catch((err) => {
        if (err && err.name === "NotAllowedError") setPlaying(false);
      });
    }
  }, []);

  const handleAudioTimeUpdate = useCallback(() => {
    if (!playingRef.current || draggingRef.current) return;
    const a = audioRef.current;
    if (!a || a.seeking || a.ended) return;

    const tl = timelineRef.current;
    const curSeg = tl[findSegmentIndex(tl, globalRef.current)];
    const segUrl = curSeg?.questionLesson?.audioUrl;
    if (!curSeg || !segUrl || activeAudioSrcRef.current !== segUrl) return;

    const scaleRatio = getAudioScaleRatio(a, curSeg.durationMs);
    const normalizedLocalMs = (a.currentTime * 1000) / scaleRatio;
    const cappedLocalMs = Math.min(normalizedLocalMs, Math.max(0, curSeg.durationMs - 10));
    const syncedGlobal = curSeg.globalStartMs + cappedLocalMs;

    globalRef.current = syncedGlobal;
    setGlobalMs(syncedGlobal);
  }, []);

  const handleAudioEnded = useCallback(() => {
    if (!playingRef.current) return;
    const tl = timelineRef.current;
    const idx = findSegmentIndex(tl, globalRef.current);
    const curSeg = tl[idx];
    if (!curSeg) return;

    const nextSeg = tl[idx + 1];
    if (!nextSeg) {
      const endMs = totalRef.current;
      globalRef.current = endMs;
      setGlobalMs(endMs);
      setPlaying(false);
      return;
    }

    const nextMs = nextSeg.globalStartMs;
    globalRef.current = nextMs;
    setGlobalMs(nextMs);
  }, []);

  const handleAudioError = useCallback(() => {
    const failedUrl = activeAudioSrcRef.current;
    if (failedUrl) {
      failedAudioUrlsRef.current.add(failedUrl);
      activeAudioSrcRef.current = "";
    }
  }, []);

  /* ---- Playback Engine 60fps: Khóa 100% theo audioRef.current.currentTime / scaleRatio ---- */
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();

    const tick = (now: number) => {
      const dt = now - last;
      last = now;

      if (draggingRef.current) {
        raf = requestAnimationFrame(tick);
        return;
      }

      const tl = timelineRef.current;
      const cur = globalRef.current;
      const curSeg = tl[findSegmentIndex(tl, cur)];
      const segAudioUrl = curSeg?.questionLesson?.audioUrl;
      const a = audioRef.current;

      if (curSeg && isAudioUsable(segAudioUrl)) {
        if (
          a &&
          activeAudioSrcRef.current === segAudioUrl &&
          !a.seeking &&
          !a.paused &&
          !a.ended &&
          a.readyState >= 2
        ) {
          const scaleRatio = getAudioScaleRatio(a, curSeg.durationMs);
          const normalizedLocalMs = (a.currentTime * 1000) / scaleRatio;
          const cappedLocalMs = Math.min(normalizedLocalMs, Math.max(0, curSeg.durationMs - 10));
          const syncedGlobal = curSeg.globalStartMs + cappedLocalMs;
          if (Math.abs(syncedGlobal - globalRef.current) >= 8) {
            globalRef.current = syncedGlobal;
            setGlobalMs(syncedGlobal);
          }
        }
        raf = requestAnimationFrame(tick);
        return;
      }

      let next = cur + dt * rateRef.current;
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
  }, [playing, isAudioUsable]);

  /* ---- Đồng bộ nguồn <audio> khi chuyển sang câu khác ---- */
  const segId = seg?.id;
  useEffect(() => {
    const a = audioRef.current;
    if (!a) return;

    if (!isAudioUsable(audioUrl) || !audioUrl) {
      activeAudioSrcRef.current = "";
      pendingAudioSeekRef.current = null;
      a.pause();
      return;
    }

    const curSeg = timelineRef.current[findSegmentIndex(timelineRef.current, globalRef.current)];
    const targetLocalMs = Math.max(0, globalRef.current - (curSeg?.globalStartMs ?? 0));
    const segDurMs = curSeg?.durationMs ?? 3000;

    if (activeAudioSrcRef.current !== audioUrl) {
      activeAudioSrcRef.current = audioUrl;
      pendingAudioSeekRef.current = { localMs: targetLocalMs, segDurationMs: segDurMs };
      a.src = audioUrl;
      a.load();
    } else if (a.readyState >= 1) {
      const scaleRatio = getAudioScaleRatio(a, segDurMs);
      const targetSec = (targetLocalMs * scaleRatio) / 1000;
      if (Math.abs(a.currentTime - targetSec) > 0.45) {
        try {
          a.currentTime = targetSec;
        } catch {}
      }
    }

    a.playbackRate = rateRef.current;
    a.muted = !voiceOnRef.current;
    if (playingRef.current) {
      a.play().catch((err) => {
        if (err && err.name === "NotAllowedError") setPlaying(false);
      });
    }
  }, [audioUrl, segId, isAudioUsable]);

  /* ---- Đồng bộ play / pause / tốc độ / âm lượng mà không reset currentTime ---- */
  useEffect(() => {
    const a = audioRef.current;
    if (!a) return;
    a.playbackRate = rate;
    a.muted = !voiceOn;
    if (isAudioUsable(audioUrl) && playing) {
      a.play().catch((err) => {
        if (err && err.name === "NotAllowedError") setPlaying(false);
      });
    } else {
      a.pause();
    }
  }, [playing, rate, voiceOn, audioUrl, isAudioUsable]);

  /* ---- Preload MP3 của câu kế tiếp khi đạt 70% thời lượng câu hiện tại ---- */
  useEffect(() => {
    if (!lesson || lesson.totalDurationMs <= 0) return;
    if (localMs / lesson.totalDurationMs < 0.7) return;

    const nextSeg = timeline[segIndex + 1];
    const nextAudioUrl = nextSeg?.questionLesson?.audioUrl;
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
    lesson && !isAudioUsable(audioUrl) ? cleanSpeechForDisplay(currentStep?.speech) : "";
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
    u.rate = clamp(rate * 1.15, 0.9, 2);
    const voice = synth
      .getVoices()
      .find((v) => v.lang && v.lang.toLowerCase().startsWith("vi"));
    if (voice) u.voice = voice;
    synth.speak(u);
    return () => synth.cancel();
  }, [voiceOn, playing, fallbackSpeechText, rate]);

  /* ---- Auto-Pan: Tự động cuộn trang vở mượt giữ dòng đang viết ở tầm mắt trung tâm ---- */
  const lessonId = lesson?.questionId;
  useEffect(() => {
    const container = stepsScrollRef.current;
    if (!container) return;
    if (!activeLineKey) {
      container.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    const lineEl = lineRefsMap.current[activeLineKey];
    if (!lineEl) return;

    const targetTop = Math.max(
      0,
      lineEl.offsetTop - container.clientHeight * 0.45 + lineEl.offsetHeight / 2
    );
    container.scrollTo({ top: targetTop, behavior: "smooth" });
  }, [lessonId, activeLineKey, showAllSolution]);

  /* ---- Toàn màn hình: chỉ phóng to khung video 16:9 (frameRef), không lộ giao diện web phía ngoài ---- */
  useEffect(() => {
    const onChange = () => setIsFullscreen(document.fullscreenElement === frameRef.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const toggleFullscreen = () => {
    const el = frameRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => undefined);
    } else if (el.requestFullscreen) {
      el.requestFullscreen().catch(() => undefined);
    }
  };

  const togglePlay = useCallback(() => {
    if (!playingRef.current && globalRef.current >= totalRef.current - 50) {
      playingRef.current = true;
      seekToGlobalMs(0);
      setPlaying(true);
      return;
    }
    setPlaying((p) => !p);
  }, [seekToGlobalMs]);

  const togglePlayRef = useRef(togglePlay);
  togglePlayRef.current = togglePlay;

  /* ---- Phím tắt bàn phím toàn cục: Space (Play/Pause), ArrowLeft/Right (-/+5s) ---- */
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          tag === "SELECT" ||
          target.isContentEditable ||
          Boolean(target.closest("[contenteditable='true']"))
        ) {
          return;
        }
      }

      if (e.code === "Space" || e.key === " ") {
        if (
          target &&
          (target.tagName === "BUTTON" || target.tagName === "A") &&
          rootRef.current &&
          !rootRef.current.contains(target)
        ) {
          return;
        }
        e.preventDefault();
        togglePlayRef.current();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        seekToGlobalMs(globalRef.current - 5000);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        seekToGlobalMs(globalRef.current + 5000);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [seekToGlobalMs]);

  /* ---- Click-to-Seek theo từng dòng trên trang vở ---- */
  const handleSeekToLine = useCallback(
    (line: NotebookLineItem) => {
      if (!seg) return;
      const targetGlobalMs = seg.globalStartMs + line.lineStartMs;
      playingRef.current = true;
      seekToGlobalMs(targetGlobalMs);
      setPlaying(true);
    },
    [seg, seekToGlobalMs]
  );

  /* ---- Thanh tua tổng hợp (dùng chung cho thanh thường & thanh điều khiển fullscreen) ---- */
  const msFromEvent = (clientX: number, el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    if (!rect || rect.width === 0) return { pct: 0, ms: 0 };
    const pct = clamp((clientX - rect.left) / rect.width, 0, 1);
    return { pct, ms: pct * totalMs };
  };

  const onBarMouseMove = (e: React.MouseEvent<HTMLElement>) =>
    setHover(msFromEvent(e.clientX, e.currentTarget));
  const onBarPointerDown = (e: React.PointerEvent<HTMLElement>) => {
    draggingRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    seekToGlobalMs(msFromEvent(e.clientX, e.currentTarget).ms);
  };
  const onBarPointerMove = (e: React.PointerEvent<HTMLElement>) => {
    if (draggingRef.current) seekToGlobalMs(msFromEvent(e.clientX, e.currentTarget).ms);
  };
  const onBarPointerUp = (e: React.PointerEvent<HTMLElement>) => {
    draggingRef.current = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}
  };
  const onBarKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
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
    const target = timeline.find((s) => s.questionLesson?.questionId === l.questionId);
    if (target) seekToGlobalMs(target.globalStartMs);
  };

  /* ---------------------------------------------------------------- */
  /* Thanh tua dùng chung + Render khung video bài giảng studio 16:9   */
  /* ---------------------------------------------------------------- */

  const renderSeekBar = (dark: boolean) => (
    <div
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
      <div
        className={cn(
          "relative w-full h-1.5 group-hover:h-2.5 transition-all rounded-full overflow-hidden",
          dark ? "bg-white/30" : "bg-slate-200"
        )}
      >
        <div
          className={cn("absolute inset-y-0 left-0", dark ? "bg-[#60A5FA]" : "bg-[#1D4ED8]")}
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
        className={cn(
          "absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3 h-3 rounded-full border-2 border-white opacity-0 group-hover:opacity-100 transition-opacity",
          dark ? "bg-[#60A5FA]" : "bg-[#1D4ED8]"
        )}
        style={{ left: progressPct + "%" }}
      />
      {hover && hoverSeg && (
        <div
          className="pointer-events-none absolute bottom-full mb-1.5 -translate-x-1/2 whitespace-nowrap rounded-md bg-slate-900 text-white text-[11px] font-medium px-2 py-1 z-40"
          style={{ left: clamp(hover.pct * 100, 8, 92) + "%" }}
        >
          {formatTime(hover.ms) + " • " + hoverSeg.title}
        </div>
      )}
    </div>
  );

  const bannerItems = shownLessons.map((l) => ({ id: l.questionId, number: l.questionNumber }));

  const selectLessonFromBanner = (id: string) => {
    const target = shownLessons.find((l) => l.questionId === id);
    if (!target) return;
    playingRef.current = true;
    jumpToLesson(target);
    setPlaying(true);
  };

  /** Dòng bắt đầu bằng ký hiệu suy ra (⇒ / ⇔) tự làm dấu đầu dòng, không thêm dấu chấm "•". */
  const startsWithImplication = (text: string) =>
    /^\s*\$\$?\s*\\(?:Rightarrow|Leftrightarrow|implies|iff|to)\b/.test(text);

  const renderCurrentScene = () => {
    if (!lesson) {
      return (
        <div className="flex-1 min-h-0 flex items-center justify-center bg-[#F1F5F9] text-xs text-slate-400">
          Chưa có bài giảng bảng trắng AI cho đề này.
        </div>
      );
    }

    const correctKey = normalizeOptionKey(lesson.correctAnswer || "").toUpperCase();
    const headingSize = isFullscreen ? "text-[17px] sm:text-[18px]" : "text-[14px] sm:text-[14.5px]";
    const bodySize = isFullscreen ? "text-[16px] sm:text-[17px]" : "text-[13.5px] sm:text-[14px]";
    const allShortStatements =
      isTrueFalse &&
      Boolean(lesson.options?.every((o) => String(o.textHtml || "").trim().length <= 42));

    return (
      <div
        className={cn(
          "flex-1 min-h-0 flex flex-col gap-2 bg-[#F1F5F9] p-2.5",
          isFullscreen && "pb-[84px]"
        )}
      >
        {/* KHUNG ĐỀ BÀI PHÍA TRÊN: nền xanh nhạt, đề sạch (không token ảnh) + phương án 4 lựa chọn hoặc Đúng/Sai */}
        <div
          className={cn(
            "shrink-0 overflow-y-auto rounded-lg bg-[#F0F6FF] border border-blue-100/80 px-3 py-2",
            isFullscreen ? "max-h-[44%]" : "max-h-[225px]"
          )}
        >
          <div
            className={cn(
              "text-slate-900 leading-snug",
              isFullscreen ? "text-[15.5px]" : "text-[13px]"
            )}
          >
            <span className="font-bold text-[#0B3B8C] mr-1.5">
              {"Câu " + lesson.questionNumber + "."}
            </span>
            <MathTextRenderer
              text={cleanPromptText}
              mediaMap={mediaMap}
              highlights={promptHighlights}
            />
          </div>

          {lesson.options && lesson.options.length > 0 && (
            isTrueFalse ? (
              <div
                className={cn(
                  "mt-1.5 grid gap-1",
                  allShortStatements ? "grid-cols-1 sm:grid-cols-2" : "grid-cols-1"
                )}
              >
                {lesson.options.map((o) => {
                  const cleanKey = normalizeOptionKey(o.key).toLowerCase();
                  const verdict = statementVerdictsMap.get(cleanKey);

                  return (
                    <div
                      key={o.key}
                      className={cn(
                        "flex items-start justify-between gap-2 rounded-md bg-white/80 border border-blue-100/70 px-2.5 py-1 leading-snug",
                        isFullscreen ? "text-[14.5px]" : "text-[12.5px]"
                      )}
                    >
                      <div className="min-w-0 flex items-baseline gap-1.5 text-slate-800">
                        <span className="font-bold text-[#0B3B8C] shrink-0">
                          {cleanKey + ")"}
                        </span>
                        <MathTextRenderer
                          text={o.textHtml}
                          mediaMap={mediaMap}
                          className="min-w-0"
                        />
                      </div>

                      {verdict !== undefined && (
                        <motion.span
                          key={`${lesson.questionId}-tf-${cleanKey}-${verdict ? "t" : "f"}`}
                          initial={{ opacity: 0, scale: 0.88 }}
                          animate={{ opacity: 1, scale: 1 }}
                          transition={{ duration: 0.22, ease: "easeOut" }}
                          className={cn(
                            "shrink-0 inline-flex items-center px-2 py-0.5 rounded border text-[10.5px] font-bold tracking-wide",
                            verdict
                              ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                              : "bg-red-50 text-red-700 border-red-200"
                          )}
                        >
                          {verdict ? "ĐÚNG" : "SAI"}
                        </motion.span>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="mt-1.5 grid grid-cols-2 sm:grid-cols-4 gap-x-3 gap-y-1">
                {lesson.options.map((o) => {
                  const optKey = normalizeOptionKey(o.key).toUpperCase();
                  const isCrossed = crossedOptionsSet.has(optKey);
                  const isRight = answerRevealed && optKey === correctKey;

                  return (
                    <div key={o.key} className="relative flex items-center min-w-0 py-0.5">
                      <div
                        className={cn(
                          "relative inline-flex items-baseline gap-1 px-1.5 py-0.5 leading-snug transition-colors max-w-full",
                          isFullscreen ? "text-[15px]" : "text-[12.5px]",
                          isRight
                            ? "text-[#DC2626] font-bold"
                            : isCrossed
                              ? "text-slate-400"
                              : "text-slate-800"
                        )}
                      >
                        <span className="font-bold shrink-0">{optKey + "."}</span>
                        <MathTextRenderer text={o.textHtml} mediaMap={mediaMap} className="min-w-0" />

                        {isCrossed && <HandDrawnStrike color={PEN_RED} />}
                        {isRight && <HandDrawnEllipse color={PEN_RED} strokeWidth={2} />}
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          )}
        </div>

        {/* KHU VỰC CHÍNH: 2 khung trắng sạch trên nền xám nhạt (62% lời giải / 38% hình minh họa) */}
        <div
          className={cn(
            "flex-1 min-h-0 grid gap-2 grid-cols-1",
            hasVisual && "lg:grid-cols-[62fr_38fr]"
          )}
        >
          {/* KHUNG TRÁI: Lời giải chi tiết (font sans-serif chuẩn, KaTeX sắc nét, thoáng rộng) */}
          <div
            className={cn(
              "relative flex flex-col rounded-lg bg-white border border-slate-200/90 overflow-hidden",
              isFullscreen ? "min-h-0" : "min-h-[250px] lg:min-h-[280px]"
            )}
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setShowAllSolution((v) => !v);
              }}
              className={cn(
                "absolute top-1.5 right-2.5 z-20 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11px] font-medium transition cursor-pointer shadow-2xs",
                showAllSolution
                  ? "bg-blue-50 border-blue-200 text-[#1D4ED8]"
                  : "bg-white/95 border-slate-200/90 text-slate-600 hover:text-[#1D4ED8] hover:border-blue-200"
              )}
              title={
                showAllSolution
                  ? "Quay lại chế độ hiện theo giọng giảng"
                  : "Xem nhanh toàn bộ lời giải"
              }
            >
              {showAllSolution ? (
                <>
                  <EyeOff className="w-3.5 h-3.5" />
                  <span>Hiện theo giọng giảng</span>
                </>
              ) : (
                <>
                  <Eye className="w-3.5 h-3.5" />
                  <span>Hiện toàn bộ lời giải</span>
                </>
              )}
            </button>

            <div
              ref={stepsScrollRef}
              className="relative flex-1 min-h-0 overflow-y-auto px-3.5 py-1.5 font-sans text-[#0F172A] [&_.katex-display]:my-0.5 [&_.katex-display]:text-left [&_.katex-display]:overflow-x-auto [&_.katex-display]:overflow-y-hidden"
            >
              {notebookLines.length === 0 || (!showAllSolution && !hasStarted) ? (
                <p className="text-[13.5px] text-slate-400 pt-1">
                  Bấm Phát để bắt đầu nghe giảng và xem lời giải.
                </p>
              ) : (
                <div className="flex flex-col space-y-0.5">
                  {notebookLines.map((line, idx) => {
                    const visibleByTime = showAllSolution || idx <= activeLineIndex;
                    if (!visibleByTime) return null;

                    const isHeading = line.kind === "heading";
                    const isCurrentLine = idx === activeLineIndex;
                    let linePct = 100;
                    if (!showAllSolution && isCurrentLine) {
                      const dur = Math.max(1, line.lineEndMs - line.lineStartMs);
                      const rawRatio = clamp((localMs - line.lineStartMs) / dur, 0, 1);
                      linePct = clamp(rawRatio / 0.88, 0, 1) * 100;
                    }

                    const revealStyle: React.CSSProperties | undefined =
                      !showAllSolution && isCurrentLine && linePct < 98
                        ? {
                            clipPath: `inset(-8px ${100 - linePct}% -8px -4px)`,
                            opacity: clamp(0.3 + (linePct / 100) * 0.7, 0.3, 1)
                          }
                        : undefined;

                    const showEllipse =
                      line.emphasis === "ellipse" && (showAllSolution || linePct >= 95);
                    const showUnderline =
                      line.emphasis === "underline" && (showAllSolution || linePct >= 95);
                    const implication = !isHeading && startsWithImplication(line.text);

                    return (
                      <div
                        key={line.key}
                        ref={(node) => {
                          lineRefsMap.current[line.key] = node;
                        }}
                        role="button"
                        tabIndex={0}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleSeekToLine(line);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            e.stopPropagation();
                            handleSeekToLine(line);
                          }
                        }}
                        title="Bấm để nghe lại từ dòng này"
                        className={cn(
                          "group relative flex items-start gap-1.5 rounded-md px-2 py-0.5 -mx-2 leading-snug cursor-pointer transition-colors hover:bg-blue-50/60",
                          isHeading
                            ? cn("mt-1.5 first:mt-0 font-semibold", headingSize)
                            : cn("pl-5", bodySize),
                          INK_CLASS[line.inkColor],
                          showAllSolution && isCurrentLine && "bg-blue-50/60",
                          idx === 0 && "pr-36"
                        )}
                      >
                        {isHeading ? (
                          <span
                            aria-hidden
                            className="shrink-0 mt-[0.52em] w-2 h-2 rounded-full bg-[#DC2626]"
                          />
                        ) : implication ? (
                          <span aria-hidden className="shrink-0 w-2" />
                        ) : (
                          <span
                            aria-hidden
                            className="shrink-0 w-2 text-center text-slate-400 select-none"
                          >
                            •
                          </span>
                        )}

                        <div className="relative min-w-0 max-w-full">
                          <div
                            style={revealStyle}
                            className={cn(
                              "relative inline-block max-w-full",
                              showEllipse && "px-2 font-semibold"
                            )}
                          >
                            <MathTextRenderer text={line.text} mediaMap={mediaMap} />
                            {showUnderline && <HandDrawnUnderline color={PEN_RED} />}
                            {showEllipse && <HandDrawnEllipse color={PEN_RED} strokeWidth={2} />}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* KHUNG PHẢI: Hình minh họa duy nhất (chỉ hiện khi câu có ảnh gốc hoặc sơ đồ SVG động) */}
          {hasVisual && (
            <div
              className={cn(
                "rounded-lg bg-white border border-slate-200/90 overflow-y-auto p-2.5 flex items-center justify-center",
                isFullscreen ? "min-h-0" : "min-h-[220px] lg:min-h-[280px]"
              )}
            >
              <TopQuestionVisual
                lesson={lesson}
                resolvedImageUrl={resolvedImageUrl}
                stepIdx={stepIdx}
                hasStarted={hasStarted}
                showAll={showAllSolution}
                highlightIds={highlightIds}
                diagramNote={currentStep?.diagramNote}
                isFullscreen={isFullscreen}
                mediaMap={mediaMap}
              />
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div
      ref={rootRef}
      aria-label={"Bảng giảng AI: " + examTitle}
      className="w-full flex flex-col gap-3"
    >
      <audio
        ref={audioRef}
        preload="auto"
        onLoadedMetadata={handleAudioLoadedMetadata}
        onTimeUpdate={handleAudioTimeUpdate}
        onEnded={handleAudioEnded}
        onError={handleAudioError}
        className="hidden"
      />
      <audio ref={preloadAudioRef} preload="auto" className="hidden" />

      {/* KHUNG VIDEO BÀI GIẢNG STUDIO (frameRef: duy nhất phần này được phóng to khi Toàn màn hình) */}
      <div
        ref={frameRef}
        onClick={togglePlay}
        className={cn(
          "relative flex flex-col bg-white overflow-hidden cursor-pointer",
          isFullscreen
            ? "w-full h-full"
            : "border border-slate-200/90 rounded-xl min-h-[480px] xl:min-h-[520px]"
        )}
      >
        <TctBrandBanner
          items={bannerItems}
          activeId={lesson?.questionId}
          onSelect={selectLessonFromBanner}
        />

        <div
          className={cn(
            "relative flex-1 flex flex-col overflow-hidden",
            isFullscreen ? "min-h-0" : "min-h-[430px] xl:min-h-[468px]"
          )}
        >
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.div
              key={seg?.id || "empty"}
              initial={{ opacity: 0, y: 28 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -28 }}
              transition={{ duration: 0.45, ease: PAPER_SCROLL_EASE }}
              className="flex-1 min-h-0 flex flex-col"
            >
              {renderCurrentScene()}
            </motion.div>
          </AnimatePresence>
        </div>

        {/* PHỤ ĐỀ (ẨN MẶC ĐỊNH — BẬT KHI HỌC SINH BẤM NÚT CC) */}
        {subsOn && hasStarted && currentStep?.speech && (
          <div
            className={cn(
              "pointer-events-none absolute left-1/2 -translate-x-1/2 z-20 max-w-[86%] rounded-md bg-slate-900/85 px-3 py-1.5 text-center text-white leading-snug",
              isFullscreen ? "bottom-24 text-[15px]" : "bottom-2 text-xs sm:text-[13px]"
            )}
          >
            {cleanSpeechForDisplay(currentStep.speech)}
          </div>
        )}

        {/* NÚT PLAY TRÒN LỚN THÔNG MINH: chỉ hiện khi chưa bắt đầu phát (00:00); tạm dừng giữa bài không che chữ */}
        {!playing && localMs <= 50 && !showAllSolution && (
          <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                togglePlay();
              }}
              aria-label="Phát bài giảng"
              className="pointer-events-auto w-14 h-14 rounded-full bg-[#1D4ED8]/90 hover:bg-[#1D4ED8] text-white flex items-center justify-center shadow-sm transition cursor-pointer"
            >
              <Play className="w-6 h-6 fill-white ml-0.5" />
            </button>
          </div>
        )}

        {/* THANH ĐIỀU KHIỂN TỐI GIẢN KHI TOÀN MÀN HÌNH */}
        {isFullscreen && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="absolute inset-x-0 bottom-0 z-30 bg-slate-900/80 px-4 pt-2.5 pb-2.5 space-y-1 text-white cursor-default"
          >
            {renderSeekBar(true)}
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={togglePlay}
                aria-label={playing ? "Tạm dừng" : "Phát"}
                className="w-8 h-8 inline-flex items-center justify-center rounded-md hover:bg-white/15 transition cursor-pointer"
              >
                {playing ? (
                  <Pause className="w-4 h-4 fill-white" />
                ) : (
                  <Play className="w-4 h-4 fill-white ml-0.5" />
                )}
              </button>
              <span className="text-xs font-semibold tabular-nums">
                {formatTime(globalMs) + " / " + formatTime(totalMs)}
              </span>

              <div className="flex-1" />

              <div
                className="inline-flex rounded-md border border-white/25 overflow-hidden"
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
                      "px-2 h-7 text-[11px] font-semibold transition cursor-pointer",
                      rate === s ? "bg-white text-slate-900" : "text-white hover:bg-white/15"
                    )}
                  >
                    {formatSpeed(s)}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => setVoiceOn((v) => !v)}
                aria-label={voiceOn ? "Tắt âm thanh" : "Bật âm thanh"}
                className="w-8 h-8 inline-flex items-center justify-center rounded-md hover:bg-white/15 transition cursor-pointer"
              >
                {voiceOn ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
              </button>
              <button
                type="button"
                onClick={toggleFullscreen}
                aria-label="Thoát toàn màn hình"
                className="w-8 h-8 inline-flex items-center justify-center rounded-md hover:bg-white/15 transition cursor-pointer"
              >
                <Minimize2 className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* THANH ĐIỀU KHIỂN CHUẨN VIDEO & DANH SÁCH CÂU (nằm ngoài khung video) */}
      <div className="bg-white border border-slate-200/90 rounded-xl p-3 space-y-3">
        {renderSeekBar(false)}

        {/* Hàng nút điều khiển */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={togglePlay}
            aria-label={playing ? "Tạm dừng" : "Phát"}
            title={playing ? "Tạm dừng (Space)" : "Phát (Space)"}
            className="w-9 h-9 inline-flex items-center justify-center rounded-lg bg-[#1D4ED8] hover:bg-blue-800 text-white transition cursor-pointer"
          >
            {playing ? (
              <Pause className="w-4 h-4 fill-white" />
            ) : (
              <Play className="w-4 h-4 fill-white ml-0.5" />
            )}
          </button>
          <IconButton
            label="Lùi 5 giây (Mũi tên trái)"
            onClick={() => seekToGlobalMs(globalRef.current - 5000)}
          >
            <RotateCcw className="w-4 h-4" />
          </IconButton>
          <IconButton
            label="Tiến 5 giây (Mũi tên phải)"
            onClick={() => seekToGlobalMs(globalRef.current + 5000)}
          >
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
            label={subsOn ? "Tắt phụ đề (CC)" : "Bật phụ đề (CC)"}
            active={subsOn}
            onClick={() => setSubsOn((v) => !v)}
          >
            <Subtitles className="w-4 h-4" />
          </IconButton>
          <IconButton label="Toàn màn hình" onClick={toggleFullscreen}>
            <Maximize2 className="w-4 h-4" />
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
              <span className="hidden sm:inline text-[10.5px] text-slate-400">
                Bấm từng dòng lời giải để nghe lại • Space: Phát/Dừng • Mũi tên: ±5s
              </span>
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
                    playingRef.current = true;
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
