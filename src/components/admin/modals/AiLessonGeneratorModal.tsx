"use client";

import React, { useState, useMemo, useEffect, useRef, useCallback } from "react";
import katex from "katex";
import "katex/dist/katex.min.css";
import {
  X,
  PenTool,
  Play,
  Loader2,
  Check,
  RefreshCw,
  Square,
  Volume2,
  Edit3,
  Save,
  Plus,
  Trash2,
  ArrowUp,
  ArrowDown,
  Minus,
  Slash,
  Crosshair,
  MapPin,
  Undo2,
  Download,
  Upload
} from "lucide-react";
import { supabase as defaultSupabaseClient } from "@/lib/supabaseClient";
import HomeworkVideoPlayer from "@/components/student/HomeworkVideoPlayer";
import type {
  AiLessonStep,
  AiQuestionLesson,
  ExamExportPayload,
  ImportedLessonItem,
  LessonPackPayload,
  TeacherAnnotationItem
} from "@/types/ai-lesson";

export interface AiLessonGeneratorModalProps {
  isOpen: boolean;
  exam: any | null;
  onClose: () => void;
  onExamUpdated?: (updatedExam: any) => void | Promise<void>;
  supabase?: any;
  showToast?: (msg: string, type?: "success" | "error") => void;
}

interface FlatQuestionItem {
  key: string;
  sectionIndex: number;
  sectionTitle: string;
  questionIndex: number;
  isFlatRoot: boolean;
  questionId: string;
  questionNumber: number;
  questionLabel: string;
  type: string;
  promptHtml: string;
  options: { key: string; textHtml: string }[];
  correctAnswer: string;
  solutionHtml: string;
  defaultTeacherSolution: string;
  imageUrl?: string;
  aiLesson?: AiQuestionLesson;
}

/* ------------------------------------------------------------------ */
/* Tiện ích màu sắc, bắt góc 6° & xuất canvas tạm cho Gemini Vision   */
/* ------------------------------------------------------------------ */

const ANN_COLOR_HEX: Record<TeacherAnnotationItem["color"], string> = {
  red: "#DC2626",
  blue: "#1D4ED8",
  slate: "#0F172A"
};

const ANN_KIND_NAME: Record<TeacherAnnotationItem["kind"], string> = {
  dashed_line: "Nét đứt",
  solid_line: "Nét liền",
  axes: "Trục Oxy",
  pin: "Điểm"
};

const clampPct = (v: number) => Math.min(100, Math.max(0, Math.round(v * 10) / 10));

/**
 * Tự động bắt thẳng đứng hoặc nằm ngang nếu góc lệch dưới 6 độ tính theo pixel thực của ảnh.
 */
function snapLineOrthogonal(
  x1Pct: number,
  y1Pct: number,
  x2Pct: number,
  y2Pct: number,
  widthPx: number,
  heightPx: number
): { x2: number; y2: number; snapped: "H" | "V" | null } {
  const safeW = Math.max(1, widthPx);
  const safeH = Math.max(1, heightPx);
  const dxPx = ((x2Pct - x1Pct) / 100) * safeW;
  const dyPx = ((y2Pct - y1Pct) / 100) * safeH;
  if (Math.hypot(dxPx, dyPx) < 4) {
    return { x2: clampPct(x2Pct), y2: clampPct(y2Pct), snapped: null };
  }

  const angleDeg = Math.abs((Math.atan2(dyPx, dxPx) * 180) / Math.PI);
  if (angleDeg < 6 || Math.abs(180 - angleDeg) < 6) {
    return { x2: clampPct(x2Pct), y2: clampPct(y1Pct), snapped: "H" };
  }
  if (Math.abs(90 - angleDeg) < 6) {
    return { x2: clampPct(x1Pct), y2: clampPct(y2Pct), snapped: "V" };
  }
  return { x2: clampPct(x2Pct), y2: clampPct(y2Pct), snapped: null };
}

/**
 * Render tạm ảnh đề gốc + các nét chú thích vector giáo viên vừa vẽ ra base64 JPEG
 * để gửi cho Gemini Vision đọc chính xác hình (tuyệt đối KHÔNG lưu lên Storage).
 */
async function renderAnnotatedImageToBase64(
  imageUrl: string,
  annotations: TeacherAnnotationItem[]
): Promise<string | null> {
  if (typeof window === "undefined" || !imageUrl) return null;

  return new Promise<string | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";

    const timer = setTimeout(() => resolve(null), 7000);

    img.onload = () => {
      clearTimeout(timer);
      try {
        const natW = img.naturalWidth || 720;
        const natH = img.naturalHeight || 560;
        const scale = Math.min(1, 1024 / Math.max(natW, natH));
        const w = Math.max(240, Math.round(natW * scale));
        const h = Math.max(180, Math.round(natH * scale));

        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(null);
          return;
        }

        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);

        const pxX = (pct: number) => (pct / 100) * w;
        const pxY = (pct: number) => (pct / 100) * h;

        const drawLabelPill = (text: string, x: number, y: number, color: string) => {
          if (!text) return;
          ctx.save();
          ctx.font = "600 13px sans-serif";
          const metrics = ctx.measureText(text);
          const padX = 6;
          const boxW = metrics.width + padX * 2;
          const boxH = 22;
          const bx = Math.min(w - boxW - 4, Math.max(4, x > w * 0.68 ? x - boxW - 6 : x + 6));
          const by = Math.min(h - boxH - 4, Math.max(4, y > h * 0.8 ? y - boxH - 4 : y - 10));

          ctx.fillStyle = "rgba(255,255,255,0.94)";
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.5;
          ctx.fillRect(bx, by, boxW, boxH);
          ctx.strokeRect(bx, by, boxW, boxH);

          ctx.fillStyle = color;
          ctx.textBaseline = "middle";
          ctx.fillText(text, bx + padX, by + boxH / 2);
          ctx.restore();
        };

        for (const ann of annotations) {
          const stroke = ANN_COLOR_HEX[ann.color] ?? ANN_COLOR_HEX.red;
          ctx.save();
          ctx.strokeStyle = stroke;
          ctx.fillStyle = stroke;
          ctx.lineCap = "round";
          ctx.lineJoin = "round";

          if (ann.kind === "dashed_line" || ann.kind === "solid_line") {
            const x1 = pxX(ann.x1);
            const y1 = pxY(ann.y1);
            const x2 = pxX(ann.x2 ?? ann.x1);
            const y2 = pxY(ann.y2 ?? ann.y1);
            ctx.lineWidth = 2.8;
            ctx.setLineDash(ann.kind === "dashed_line" ? [10, 6] : []);
            ctx.beginPath();
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
            ctx.stroke();

            const tag = `[B${ann.stepIndex}]${ann.label ? " " + ann.label : ""}`;
            drawLabelPill(tag, x2, y2, stroke);
          } else if (ann.kind === "axes") {
            const ox = pxX(ann.x1);
            const oy = pxY(ann.y1);
            ctx.lineWidth = 2.4;
            ctx.setLineDash([]);

            // Ox
            ctx.beginPath();
            ctx.moveTo(pxX(4), oy);
            ctx.lineTo(pxX(96), oy);
            ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(pxX(96) - 9, oy - 5);
            ctx.lineTo(pxX(96), oy);
            ctx.lineTo(pxX(96) - 9, oy + 5);
            ctx.stroke();

            // Oy
            ctx.beginPath();
            ctx.moveTo(ox, pxY(96));
            ctx.lineTo(ox, pxY(4));
            ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(ox - 5, pxY(4) + 9);
            ctx.lineTo(ox, pxY(4));
            ctx.lineTo(ox + 5, pxY(4) + 9);
            ctx.stroke();

            ctx.font = "italic 700 15px serif";
            ctx.fillText("x", pxX(94), Math.min(h - 6, oy + 18));
            ctx.fillText("y", Math.min(w - 16, ox + 8), pxY(4) + 14);
            drawLabelPill(`[B${ann.stepIndex}] ${ann.label || "O(0;0)"}`, ox, oy + 12, stroke);
          } else if (ann.kind === "pin") {
            const px = pxX(ann.x1);
            const py = pxY(ann.y1);
            ctx.beginPath();
            ctx.arc(px, py, 5.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = "#FFFFFF";
            ctx.lineWidth = 2;
            ctx.stroke();
            const tag = `[B${ann.stepIndex}]${ann.label ? " " + ann.label : ""}`;
            drawLabelPill(tag, px, py, stroke);
          }

          ctx.restore();
        }

        const dataUrl = canvas.toDataURL("image/jpeg", 0.88);
        resolve(dataUrl);
      } catch {
        // Trường hợp ảnh từ domain bên thứ ba không cho CORS canvas export
        resolve(null);
      }
    };

    img.onerror = () => {
      clearTimeout(timer);
      resolve(null);
    };

    img.src = imageUrl;
  });
}

/* ------------------------------------------------------------------ */
/* Tiện ích tách câu hỏi (hỗ trợ q.prompt_html) & render KaTeX độc lập */
/* ------------------------------------------------------------------ */

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function stripHtmlForTeacherBox(raw: any): string {
  if (!raw) return "";
  return String(raw)
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const SAFE_IMG_URL = /^(https?:|data:image\/|blob:|\/)/i;

function renderCompactMathHtml(text: string, mediaMap?: Record<string, string>): string {
  const cleaned = String(text || "")
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div)>/gi, "\n")
    .replace(/<[^>]+>/g, "");

  const re =
    /\[img:\$?([^\]$]+)\$?\]|\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$|(\\begin\{(cases|aligned|array|matrix|pmatrix|bmatrix)\}[\s\S]+?\\end\{\5\})/g;
  let out = "";
  let last = 0;
  let m: RegExpExecArray | null;

  while ((m = re.exec(cleaned)) !== null) {
    if (m.index > last) {
      out += escapeHtml(cleaned.slice(last, m.index)).replace(/\n/g, "<br/>");
    }
    if (m[1] !== undefined) {
      const url = mediaMap?.[m[1].trim()];
      if (url && SAFE_IMG_URL.test(url)) {
        out += `<img src="${escapeHtml(url)}" alt="" style="display:inline-block;max-height:7rem;max-width:100%;margin:4px 0;border-radius:6px" />`;
      }
    } else {
      const expr = m[2] ?? m[3] ?? m[4] ?? "";
      const displayMode = m[2] !== undefined || m[4] !== undefined;
      try {
        out += katex.renderToString(expr, {
          displayMode,
          throwOnError: false,
          strict: "ignore",
          output: "html"
        });
      } catch {
        out += escapeHtml(expr);
      }
    }
    last = m.index + m[0].length;
  }

  if (last < cleaned.length) {
    out += escapeHtml(cleaned.slice(last)).replace(/\n/g, "<br/>");
  }
  return out;
}

function extractOptionsFromQuestion(q: any): { key: string; textHtml: string }[] {
  const raw = q?.options ?? q?.choices ?? q?.answers;
  if (!Array.isArray(raw)) return [];
  const letters = ["A", "B", "C", "D", "E", "F"];
  return raw
    .map((opt: any, idx: number) => {
      if (typeof opt === "string") {
        return { key: letters[idx] || String(idx + 1), textHtml: opt };
      }
      if (opt && typeof opt === "object") {
        const key = String(opt.key ?? opt.label ?? opt.id ?? letters[idx] ?? idx + 1).trim();
        const textHtml = String(
          opt.textHtml ?? opt.text_html ?? opt.content ?? opt.text ?? opt.html ?? ""
        ).trim();
        return { key, textHtml };
      }
      return null;
    })
    .filter((x): x is { key: string; textHtml: string } => Boolean(x && x.textHtml));
}

function extractImageFromQuestion(q: any, mediaMap?: Record<string, string>): string | undefined {
  const direct = String(
    q?.imageUrl ?? q?.image_url ?? q?.image ?? q?.ai_lesson?.diagram?.baseImageUrl ?? ""
  ).trim();
  if (direct && SAFE_IMG_URL.test(direct)) return direct;

  const prompt = String(
    q?.prompt_html ??
      q?.content ??
      q?.question_html ??
      q?.question ??
      q?.prompt ??
      q?.promptHtml ??
      q?.text ??
      ""
  );
  const imgToken = prompt.match(/\[img:\$?([^\]$]+)\$?\]/i);
  if (imgToken && imgToken[1]) {
    const resolved = mediaMap?.[imgToken[1].trim()];
    if (resolved && SAFE_IMG_URL.test(resolved)) return resolved;
  }

  const srcImg = prompt.match(/<img[^>]+src=["']([^"']+)["']/i);
  if (srcImg && srcImg[1] && SAFE_IMG_URL.test(srcImg[1])) return srcImg[1];

  return undefined;
}

function parseRootDataArray(exam: any): { list: any[]; isSections: boolean } {
  let raw: any = exam?.data ?? exam?.sections ?? exam?.questions;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      raw = [];
    }
  }
  if (!Array.isArray(raw) || raw.length === 0) {
    return { list: [], isSections: false };
  }
  const isSections = raw.some((item: any) => Array.isArray(item?.questions));
  return { list: raw, isSections };
}

function flattenExamQuestions(
  exam: any,
  mediaMap?: Record<string, string>
): FlatQuestionItem[] {
  const { list, isSections } = parseRootDataArray(exam);
  const items: FlatQuestionItem[] = [];
  let seq = 0;

  const pushQuestion = (
    q: any,
    sectionIndex: number,
    sectionTitle: string,
    questionIndex: number,
    isFlatRoot: boolean
  ) => {
    if (!q || typeof q !== "object") return;
    seq += 1;
    const rawExisting = q.ai_lesson ?? q.aiLesson;
    const questionNumber =
      Number(rawExisting?.questionNumber ?? rawExisting?.orderIndex ?? q.questionNumber ?? q.number) ||
      seq;
    const questionId = String(q.id || `q-${sectionIndex}-${questionIndex}-${seq}`).trim();
    const promptHtml = String(
      q.prompt_html ??
        q.content ??
        q.question_html ??
        q.question ??
        q.promptHtml ??
        q.prompt ??
        q.text ??
        ""
    ).trim();
    const options = extractOptionsFromQuestion(q);
    const correctAnswer = String(
      q.correctAnswer ?? q.correct_answer ?? q.answer ?? q.correct ?? q.key ?? ""
    ).trim();
    const solutionHtml = String(
      q.solution_html ?? q.solution ?? q.explanation ?? ""
    ).trim();
    const inferredType = String(
      q.type ??
        q.questionType ??
        q.question_type ??
        (options.length > 0
          ? options.every((o) => /^[a-h]$/i.test(o.key.trim()) && o.key === o.key.toLowerCase())
            ? "true_false"
            : "multiple_choice"
          : "short_answer")
    ).trim();
    const existingLesson =
      rawExisting && Array.isArray(rawExisting.steps) && rawExisting.steps.length > 0
        ? (rawExisting as AiQuestionLesson)
        : undefined;
    const defaultTeacherSolution =
      existingLesson?.teacherSolution ||
      q.teacher_solution ||
      stripHtmlForTeacherBox(solutionHtml);

    items.push({
      key: `${sectionIndex}:${questionIndex}:${questionId}`,
      sectionIndex,
      sectionTitle,
      questionIndex,
      isFlatRoot,
      questionId,
      questionNumber,
      questionLabel: `Câu ${questionNumber}`,
      type: inferredType,
      promptHtml,
      options,
      correctAnswer,
      solutionHtml,
      defaultTeacherSolution,
      imageUrl: extractImageFromQuestion(q, mediaMap),
      aiLesson: existingLesson
    });
  };

  if (isSections) {
    list.forEach((sec: any, sIdx: number) => {
      const secTitle = String(sec?.title ?? sec?.name ?? sec?.label ?? `Phần ${sIdx + 1}`).trim();
      if (Array.isArray(sec?.questions)) {
        sec.questions.forEach((q: any, qIdx: number) => pushQuestion(q, sIdx, secTitle, qIdx, false));
      }
    });
  } else {
    list.forEach((q: any, qIdx: number) => pushQuestion(q, 0, "Danh sách câu hỏi", qIdx, true));
  }

  return items;
}

/**
 * Tạo payload chuẩn `exam-export-[id].json` để đưa vào Local Studio soạn bài giảng & vẽ SVG.
 */
function buildExamExportPayload(
  exam: any,
  questionsList: FlatQuestionItem[]
): ExamExportPayload {
  return {
    examId: String(exam?.id ?? "exam").trim(),
    examTitle: String(exam?.title ?? "Đề thi").trim(),
    totalQuestions: questionsList.length,
    exportedAt: new Date().toISOString(),
    questions: questionsList.map((item, idx) => ({
      questionId: item.questionId,
      orderIndex: item.questionNumber || idx + 1,
      sectionTitle: item.sectionTitle,
      type: item.type,
      promptHtml: item.promptHtml,
      options: item.options,
      correctAnswer: item.correctAnswer,
      solutionHtml: item.solutionHtml,
      imageUrl: item.imageUrl || null
    }))
  };
}

/**
 * Kiểm tra tính hợp lệ của cấu trúc `LessonPackPayload` (`lesson-pack.json`) trước khi nhập.
 */
function validateLessonPackPayload(raw: unknown): {
  valid: boolean;
  error?: string;
  payload?: LessonPackPayload;
  invalidItems: string[];
} {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      valid: false,
      error: "File JSON không đúng định dạng đối tượng LessonPackPayload.",
      invalidItems: []
    };
  }

  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.lessons) || obj.lessons.length === 0) {
    return {
      valid: false,
      error: "File lesson-pack.json thiếu mảng `lessons` hoặc mảng đang trống.",
      invalidItems: []
    };
  }

  const validLessons: ImportedLessonItem[] = [];
  const invalidItems: string[] = [];

  obj.lessons.forEach((entry: unknown, idx: number) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      invalidItems.push(`Mục #${idx + 1}: không phải đối tượng hợp lệ`);
      return;
    }

    const item = entry as Record<string, unknown>;
    const qId = String(item.questionId ?? "").trim();
    const audioUrl = String(item.audioUrl ?? "").trim();
    const steps = item.steps;

    if (!qId) {
      invalidItems.push(`Mục #${idx + 1}: thiếu questionId`);
      return;
    }
    if (!audioUrl) {
      invalidItems.push(`Câu ${qId}: thiếu audioUrl`);
      return;
    }
    if (!Array.isArray(steps) || steps.length === 0) {
      invalidItems.push(`Câu ${qId}: thiếu mảng steps hoặc steps rỗng`);
      return;
    }

    const hasValidStep = steps.every((st: unknown) => {
      if (!st || typeof st !== "object" || Array.isArray(st)) return false;
      const s = st as Record<string, unknown>;
      const hasLines = Array.isArray(s.boardLines);
      const hasLatex = typeof s.boardLatex === "string";
      const hasSpeech = typeof s.speech === "string";
      const hasTimes = Number.isFinite(Number(s.startMs)) && Number.isFinite(Number(s.endMs));
      return (hasLines || hasLatex) && hasSpeech && hasTimes;
    });

    if (!hasValidStep) {
      invalidItems.push(`Câu ${qId}: một hoặc nhiều bước trong steps thiếu boardLines/speech/startMs/endMs`);
      return;
    }

    validLessons.push({
      questionId: qId,
      orderIndex: item.orderIndex !== undefined ? Number(item.orderIndex) || undefined : undefined,
      topicTag: typeof item.topicTag === "string" ? item.topicTag.trim() : undefined,
      audioUrl,
      durationMs: Number(item.durationMs) || 0,
      steps: steps as ImportedLessonItem["steps"],
      customSvg: typeof item.customSvg === "string" ? item.customSvg : undefined,
      mathScene: item.mathScene,
      caption: typeof item.caption === "string" ? item.caption : undefined
    });
  });

  if (validLessons.length === 0) {
    return {
      valid: false,
      error: `Không có bài giảng hợp lệ nào trong file JSON (${invalidItems.slice(0, 3).join("; ")}).`,
      invalidItems
    };
  }

  return {
    valid: true,
    payload: {
      version: "1.0",
      examId: String(obj.examId ?? "").trim(),
      examTitle: typeof obj.examTitle === "string" ? obj.examTitle.trim() : undefined,
      generatedAt: typeof obj.generatedAt === "string" ? obj.generatedAt : undefined,
      lessons: validLessons
    },
    invalidItems
  };
}

/**
 * Chuyển đổi 1 phần tử `ImportedLessonItem` từ `lesson-pack.json` sang `AiQuestionLesson`
 * gắn liền đề bài/đáp án/ảnh gốc của câu tương ứng trong đề thi (KHÔNG gọi API AI).
 */
function convertImportedLessonToAiLesson(
  imported: ImportedLessonItem,
  target: FlatQuestionItem
): AiQuestionLesson {
  const existing = target.aiLesson;
  let cursor = 0;

  const normalizedSteps: AiLessonStep[] = imported.steps.map((st, idx) => {
    const anyStep = st as any;
    const lines: string[] = Array.isArray(st.boardLines)
      ? st.boardLines.map((l) => String(l ?? "").trim()).filter(Boolean)
      : typeof anyStep.boardLatex === "string"
        ? anyStep.boardLatex
            .split(/\r?\n/)
            .map((l: string) => l.trim())
            .filter(Boolean)
        : [];
    const rawStart = Number(st.startMs);
    const rawEnd = Number(st.endMs);
    const startMs = Number.isFinite(rawStart) && rawStart >= 0 ? rawStart : cursor;
    const endMs = Number.isFinite(rawEnd) && rawEnd > startMs ? rawEnd : startMs + 3000;
    cursor = Math.max(cursor, endMs);

    const highlightParts = Array.isArray(st.highlightParts)
      ? st.highlightParts.map((x) => String(x || "").trim()).filter(Boolean)
      : undefined;
    const highlightLabels = Array.isArray(st.highlightLabels)
      ? st.highlightLabels.map((x) => String(x || "").trim()).filter(Boolean)
      : undefined;

    const cleanTitle = String(st.title ?? anyStep.boardTitle ?? "").trim();

    return {
      id: st.id,
      stepIndex: idx,
      startMs,
      endMs,
      title: cleanTitle || undefined,
      boardTitle: cleanTitle || undefined,
      boardLines: lines,
      boardLatex: lines.join("\n"),
      speech: String(st.speech ?? "").trim(),
      highlightParts: highlightParts && highlightParts.length > 0 ? highlightParts : undefined,
      highlightDiagramIds: highlightParts && highlightParts.length > 0 ? highlightParts : undefined,
      highlightLabels: highlightLabels && highlightLabels.length > 0 ? highlightLabels : undefined,
      promptHighlights: Array.isArray(anyStep.promptHighlights)
        ? anyStep.promptHighlights
        : undefined,
      crossedOptions: Array.isArray(anyStep.crossedOptions) ? anyStep.crossedOptions : undefined,
      statementVerdicts: Array.isArray(anyStep.statementVerdicts)
        ? anyStep.statementVerdicts
        : undefined,
      diagramNote: typeof anyStep.diagramNote === "string" ? anyStep.diagramNote : undefined,
      inkColor: anyStep.inkColor,
      penAction: anyStep.penAction
    };
  });

  const maxStepEnd = normalizedSteps.reduce((acc, s) => Math.max(acc, s.endMs), 0);
  const totalDurationMs = Math.max(
    3000,
    Number(imported.durationMs) > 0 ? Number(imported.durationMs) : maxStepEnd || 3000
  );
  const baseImageUrl = target.imageUrl || existing?.diagram?.baseImageUrl;
  const cleanCustomSvg =
    typeof imported.customSvg === "string" && imported.customSvg.trim()
      ? imported.customSvg.trim()
      : undefined;
  const cleanCaption =
    typeof imported.caption === "string" && imported.caption.trim()
      ? imported.caption.trim()
      : undefined;

  return {
    questionId: target.questionId,
    questionNumber: target.questionNumber,
    orderIndex: Number(imported.orderIndex) || target.questionNumber,
    questionLabel: target.questionLabel,
    topicTag: imported.topicTag?.trim() || existing?.topicTag,
    promptHtml: target.promptHtml,
    options: target.options.length > 0 ? target.options : existing?.options,
    correctAnswer: target.correctAnswer || existing?.correctAnswer,
    teacherSolution: existing?.teacherSolution,
    audioUrl: imported.audioUrl.trim(),
    durationMs: totalDurationMs,
    totalDurationMs,
    customSvg: cleanCustomSvg,
    mathScene: imported.mathScene ?? undefined,
    caption: cleanCaption,
    diagram: baseImageUrl
      ? {
          type: "image_overlay",
          baseImageUrl,
          elements: [],
          ...(imported.mathScene ? { mathScene: imported.mathScene } : {})
        }
      : imported.mathScene
        ? {
            type: "svg_vector",
            viewBox: "0 0 360 280",
            elements: [],
            mathScene: imported.mathScene
          }
        : undefined,
    annotations: existing?.annotations,
    steps: normalizedSteps,
    updatedAt: new Date().toISOString()
  };
}

/**
 * Hợp nhất (merge / ghi đè nếu trùng questionId) hàng loạt bài giảng từ `lesson-pack.json`
 * vào cấu trúc `data` (và `sections` / `questions`) của đề thi hiện tại.
 */
function cloneWithBatchImportedLessons(
  exam: any,
  updatesByLocationKey: Map<string, AiQuestionLesson>
): any {
  const { list, isSections } = parseRootDataArray(exam);
  const nextData = list.map((entry: any, idx: number) => {
    if (isSections) {
      if (!Array.isArray(entry?.questions)) return entry;
      let changed = false;
      const nextQuestions = entry.questions.map((q: any, qIdx: number) => {
        const locKey = `${idx}:${qIdx}`;
        const importedLesson = updatesByLocationKey.get(locKey);
        if (!importedLesson) return q;
        changed = true;
        return {
          ...q,
          ai_lesson: importedLesson
        };
      });
      return changed ? { ...entry, questions: nextQuestions } : entry;
    }

    const locKey = `0:${idx}`;
    const importedLesson = updatesByLocationKey.get(locKey);
    if (!importedLesson) return entry;
    return {
      ...entry,
      ai_lesson: importedLesson
    };
  });

  return {
    ...exam,
    data: nextData,
    sections: isSections ? nextData : exam.sections,
    questions: !isSections && Array.isArray(exam.questions) ? nextData : exam.questions,
    updated_at: new Date().toISOString()
  };
}

function cloneWithUpdatedQuestionLesson(
  exam: any,
  item: FlatQuestionItem,
  lesson: AiQuestionLesson,
  teacherSolution: string
): any {
  const { list, isSections } = parseRootDataArray(exam);
  const nextData = list.map((entry: any, idx: number) => {
    if (isSections) {
      if (idx !== item.sectionIndex || !Array.isArray(entry?.questions)) return entry;
      return {
        ...entry,
        questions: entry.questions.map((q: any, qIdx: number) =>
          qIdx === item.questionIndex
            ? {
                ...q,
                teacher_solution: teacherSolution,
                ai_lesson: lesson
              }
            : q
        )
      };
    }
    if (idx !== item.questionIndex) return entry;
    return {
      ...entry,
      teacher_solution: teacherSolution,
      ai_lesson: lesson
    };
  });

  return {
    ...exam,
    data: nextData,
    sections: isSections ? nextData : exam.sections,
    questions: !isSections && Array.isArray(exam.questions) ? nextData : exam.questions,
    updated_at: new Date().toISOString()
  };
}

function reindexDraftSteps(steps: AiLessonStep[]): {
  steps: AiLessonStep[];
  totalDurationMs: number;
} {
  let cursor = 0;
  const normalized = steps.map((st, idx) => {
    const prevSpan = Math.max(2500, (st.endMs || 0) - (st.startMs || 0) || 4000);
    const startMs = cursor;
    const endMs = cursor + prevSpan;
    cursor = endMs;
    return {
      ...st,
      stepIndex: idx,
      startMs,
      endMs
    };
  });
  return { steps: normalized, totalDurationMs: Math.max(cursor, 3000) };
}

/* ------------------------------------------------------------------ */
/* Công cụ vẽ chú thích vector trực tiếp trên ảnh đề gốc (Admin)       */
/* ------------------------------------------------------------------ */

function TeacherImageAnnotator({
  imageUrl,
  stepCount,
  annotations,
  onChange,
  onAiSyncFromImage,
  disabled,
  syncingAi
}: {
  imageUrl: string;
  stepCount: number;
  annotations: TeacherAnnotationItem[];
  onChange: (next: TeacherAnnotationItem[]) => void;
  onAiSyncFromImage: () => void;
  disabled?: boolean;
  syncingAi?: boolean;
}) {
  const [tool, setTool] = useState<TeacherAnnotationItem["kind"]>("dashed_line");
  const [drawColor, setDrawColor] = useState<TeacherAnnotationItem["color"]>("red");
  const [drawStepIndex, setDrawStepIndex] = useState<number>(Math.min(1, Math.max(0, stepCount - 1)));
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [dragLine, setDragLine] = useState<{
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    snapped: "H" | "V" | null;
  } | null>(null);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const labelInputRef = useRef<HTMLInputElement | null>(null);

  const safeStepCount = Math.max(1, stepCount);
  useEffect(() => {
    if (drawStepIndex >= safeStepCount) {
      setDrawStepIndex(safeStepCount - 1);
    }
  }, [safeStepCount, drawStepIndex]);

  const selectedAnn = useMemo(
    () => annotations.find((a) => a.id === selectedId) ?? null,
    [annotations, selectedId]
  );

  const getPointerPct = (e: React.PointerEvent) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) {
      return { xPct: 50, yPct: 50, width: 1, height: 1 };
    }
    const xPct = clampPct(((e.clientX - rect.left) / rect.width) * 100);
    const yPct = clampPct(((e.clientY - rect.top) / rect.height) * 100);
    return { xPct, yPct, width: rect.width, height: rect.height };
  };

  const commitNewAnnotation = (ann: TeacherAnnotationItem) => {
    onChange([...annotations, ann]);
    setSelectedId(ann.id);
    setTimeout(() => labelInputRef.current?.focus(), 30);
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    if (disabled || syncingAi) return;
    e.preventDefault();
    const { xPct, yPct } = getPointerPct(e);
    const id = `ann-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

    if (tool === "axes") {
      commitNewAnnotation({
        id,
        stepIndex: drawStepIndex,
        kind: "axes",
        x1: xPct,
        y1: yPct,
        label: "O(0;0)",
        color: drawColor
      });
      return;
    }

    if (tool === "pin") {
      commitNewAnnotation({
        id,
        stepIndex: drawStepIndex,
        kind: "pin",
        x1: xPct,
        y1: yPct,
        label: "",
        color: drawColor
      });
      return;
    }

    // dashed_line hoặc solid_line: kéo thả chuột
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDragLine({ x1: xPct, y1: yPct, x2: xPct, y2: yPct, snapped: null });
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!dragLine) return;
    const { xPct, yPct, width, height } = getPointerPct(e);
    const snappedRes = snapLineOrthogonal(dragLine.x1, dragLine.y1, xPct, yPct, width, height);
    setDragLine({
      x1: dragLine.x1,
      y1: dragLine.y1,
      x2: snappedRes.x2,
      y2: snappedRes.y2,
      snapped: snappedRes.snapped
    });
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (!dragLine) return;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {}

    const { xPct, yPct, width, height } = getPointerPct(e);
    const snappedRes = snapLineOrthogonal(dragLine.x1, dragLine.y1, xPct, yPct, width, height);
    const dist = Math.hypot(snappedRes.x2 - dragLine.x1, snappedRes.y2 - dragLine.y1);
    const startX = dragLine.x1;
    const startY = dragLine.y1;
    setDragLine(null);

    if (dist < 1.8) return;

    const id = `ann-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    commitNewAnnotation({
      id,
      stepIndex: drawStepIndex,
      kind: tool === "solid_line" ? "solid_line" : "dashed_line",
      x1: startX,
      y1: startY,
      x2: snappedRes.x2,
      y2: snappedRes.y2,
      label: "",
      color: drawColor
    });
  };

  const updateAnnotation = (id: string, patch: Partial<TeacherAnnotationItem>) => {
    onChange(annotations.map((a) => (a.id === id ? { ...a, ...patch } : a)));
  };

  const deleteAnnotation = (id: string) => {
    onChange(annotations.filter((a) => a.id !== id));
    if (selectedId === id) setSelectedId(null);
  };

  const handleUndoLast = () => {
    if (annotations.length === 0) return;
    const last = annotations[annotations.length - 1];
    onChange(annotations.slice(0, -1));
    if (selectedId === last.id) setSelectedId(null);
  };

  const handleClearAll = () => {
    onChange([]);
    setSelectedId(null);
  };

  return (
    <div className="bg-white border border-slate-200/90 rounded-xl p-3.5 space-y-3">
      <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-100">
        <div>
          <h5 className="text-xs font-bold text-slate-900">
            Vẽ chú thích trực tiếp lên hình (Hiển thị theo từng bước)
          </h5>
          <p className="text-[11px] text-slate-500 mt-0.5">
            Tọa độ vector chuẩn hóa 0–100% (0 byte Storage). Kẻ đường lệch dưới 6 độ tự bắt thẳng ngang/dọc.
          </p>
        </div>
        <span className="shrink-0 px-2 py-0.5 rounded bg-blue-50 border border-blue-200 text-[11px] font-bold text-[#1D4ED8]">
          {annotations.length} nét
        </span>
      </div>

      {/* Bộ chọn bước hiển thị + màu nét */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <label className="text-[11px] font-semibold text-slate-600 shrink-0">
            Hiển thị từ:
          </label>
          <select
            disabled={disabled || syncingAi}
            value={drawStepIndex}
            onChange={(e) => setDrawStepIndex(Number(e.target.value))}
            className="rounded-lg border border-slate-200/90 bg-[#F8FAFC] px-2 py-1 text-xs font-semibold text-slate-800 outline-none focus:border-[#1D4ED8] cursor-pointer"
          >
            {Array.from({ length: safeStepCount }, (_, idx) => (
              <option key={idx} value={idx}>
                {"Bước " + idx}
              </option>
            ))}
          </select>
        </div>

        <div className="inline-flex items-center gap-1">
          {(
            [
              { id: "red", label: "Đỏ", dot: "bg-[#DC2626]" },
              { id: "blue", label: "Xanh", dot: "bg-[#1D4ED8]" },
              { id: "slate", label: "Đen", dot: "bg-slate-900" }
            ] as const
          ).map((c) => (
            <button
              key={c.id}
              type="button"
              disabled={disabled || syncingAi}
              onClick={() => setDrawColor(c.id)}
              className={
                "inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11px] font-semibold cursor-pointer transition " +
                (drawColor === c.id
                  ? "bg-slate-100 border-slate-400 text-slate-900"
                  : "bg-white border-slate-200/90 text-slate-600 hover:bg-[#F8FAFC]")
              }
            >
              <span className={`w-2.5 h-2.5 rounded-full ${c.dot}`} />
              <span>{c.label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Thanh công cụ 4 nút vẽ tối giản */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
        {(
          [
            { id: "dashed_line", label: "Kẻ nét đứt", Icon: Minus },
            { id: "solid_line", label: "Kẻ nét liền", Icon: Slash },
            { id: "axes", label: "Gắn trục Oxy", Icon: Crosshair },
            { id: "pin", label: "Chấm điểm", Icon: MapPin }
          ] as const
        ).map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            disabled={disabled || syncingAi}
            onClick={() => setTool(id)}
            className={
              "px-2 py-1.5 rounded-lg border text-[11px] font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition disabled:opacity-50 " +
              (tool === id
                ? "bg-[#1D4ED8] border-[#1D4ED8] text-white"
                : "bg-[#F8FAFC] hover:bg-white border-slate-200/90 text-slate-700")
            }
          >
            <Icon className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">{label}</span>
          </button>
        ))}
      </div>

      {/* Khung ảnh tương tác kéo thả chuột / click đặt trục & điểm */}
      <div className="bg-[#F8FAFC] border border-slate-200/90 rounded-lg p-2 flex flex-col items-center justify-center">
        <div
          ref={stageRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          className="relative inline-block max-w-full leading-none touch-none select-none cursor-crosshair"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={imageUrl}
            alt="Ảnh đề gốc để vẽ chú thích"
            draggable={false}
            className="block max-w-full max-h-[260px] w-auto h-auto rounded border border-slate-200 bg-white select-none pointer-events-none"
          />

          {/* Lớp SVG hiển thị tất cả nét đã vẽ + nét đang kéo thả */}
          <svg
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            className="pointer-events-none absolute inset-0 w-full h-full z-10 overflow-visible"
          >
            {annotations.map((ann) => {
              const stroke = ANN_COLOR_HEX[ann.color] ?? ANN_COLOR_HEX.red;
              const isSelected = ann.id === selectedId;
              const isActiveStep = ann.stepIndex === drawStepIndex;
              const opacity = isSelected ? 1 : isActiveStep ? 0.95 : 0.6;
              const strokeW = isSelected ? 2.6 : 1.9;

              if (ann.kind === "dashed_line" || ann.kind === "solid_line") {
                return (
                  <line
                    key={ann.id}
                    x1={ann.x1}
                    y1={ann.y1}
                    x2={ann.x2 ?? ann.x1}
                    y2={ann.y2 ?? ann.y1}
                    stroke={stroke}
                    strokeWidth={strokeW}
                    strokeDasharray={ann.kind === "dashed_line" ? "6 4" : undefined}
                    strokeLinecap="round"
                    opacity={opacity}
                    vectorEffect="non-scaling-stroke"
                  />
                );
              }

              if (ann.kind === "axes") {
                const ox = clampPct(ann.x1);
                const oy = clampPct(ann.y1);
                return (
                  <g key={ann.id} opacity={opacity}>
                    <line
                      x1={4}
                      y1={oy}
                      x2={96}
                      y2={oy}
                      stroke={stroke}
                      strokeWidth={isSelected ? 2.2 : 1.7}
                      vectorEffect="non-scaling-stroke"
                    />
                    <path
                      d={`M 93.2 ${oy - 1.8} L 96.2 ${oy} L 93.2 ${oy + 1.8}`}
                      fill="none"
                      stroke={stroke}
                      strokeWidth={1.6}
                      vectorEffect="non-scaling-stroke"
                    />
                    <line
                      x1={ox}
                      y1={96}
                      x2={ox}
                      y2={4}
                      stroke={stroke}
                      strokeWidth={isSelected ? 2.2 : 1.7}
                      vectorEffect="non-scaling-stroke"
                    />
                    <path
                      d={`M ${ox - 1.8} 6.8 L ${ox} 3.8 L ${ox + 1.8} 6.8`}
                      fill="none"
                      stroke={stroke}
                      strokeWidth={1.6}
                      vectorEffect="non-scaling-stroke"
                    />
                  </g>
                );
              }

              return null;
            })}

            {dragLine && (
              <line
                x1={dragLine.x1}
                y1={dragLine.y1}
                x2={dragLine.x2}
                y2={dragLine.y2}
                stroke={ANN_COLOR_HEX[drawColor]}
                strokeWidth={2.2}
                strokeDasharray={tool === "dashed_line" ? "6 4" : undefined}
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            )}
          </svg>

          {/* Lớp điểm chấm & nhãn trên ảnh editor */}
          <div className="pointer-events-none absolute inset-0 z-20 overflow-visible">
            {annotations.map((ann) => {
              const isSelected = ann.id === selectedId;
              const hex = ANN_COLOR_HEX[ann.color] ?? ANN_COLOR_HEX.red;

              if (ann.kind === "axes") {
                return (
                  <React.Fragment key={ann.id}>
                    <span
                      className="absolute font-serif italic font-bold text-[11px] bg-white/85 px-0.5 leading-none"
                      style={{ left: "93%", top: `${Math.min(94, ann.y1 + 4)}%`, color: hex }}
                    >
                      x
                    </span>
                    <span
                      className="absolute font-serif italic font-bold text-[11px] bg-white/85 px-0.5 leading-none"
                      style={{ left: `${Math.min(93, ann.x1 + 2.5)}%`, top: "4%", color: hex }}
                    >
                      y
                    </span>
                    <span
                      className="absolute -translate-x-full translate-y-1 bg-white/95 px-1 py-0.5 rounded border text-[10px] font-bold leading-none whitespace-nowrap"
                      style={{
                        left: `${Math.max(12, ann.x1 - 1)}%`,
                        top: `${Math.min(90, ann.y1 + 1)}%`,
                        borderColor: hex,
                        color: hex
                      }}
                    >
                      {`B${ann.stepIndex} • ${ann.label || "O"}`}
                    </span>
                  </React.Fragment>
                );
              }

              if (ann.kind === "pin") {
                return (
                  <div
                    key={ann.id}
                    className="absolute"
                    style={{ left: `${ann.x1}%`, top: `${ann.y1}%` }}
                  >
                    <span
                      className={
                        "block w-3 h-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white " +
                        (isSelected ? "ring-4 ring-amber-400/50" : "")
                      }
                      style={{ backgroundColor: hex }}
                    />
                    <span
                      className="absolute left-2 -top-2.5 bg-white/95 px-1.5 py-0.5 rounded border text-[10px] font-semibold leading-none whitespace-nowrap"
                      style={{ borderColor: hex, color: hex }}
                    >
                      {`B${ann.stepIndex}${ann.label ? " • " + ann.label : ""}`}
                    </span>
                  </div>
                );
              }

              const ax = ann.x2 ?? ann.x1;
              const ay = ann.y2 ?? ann.y1;
              return (
                <div
                  key={ann.id}
                  className="absolute"
                  style={{ left: `${ax}%`, top: `${ay}%` }}
                >
                  <span
                    className={
                      "absolute bg-white/95 px-1.5 py-0.5 rounded border text-[10px] font-semibold leading-none whitespace-nowrap " +
                      (ax > 64 ? "right-1.5" : "left-1.5") +
                      " " +
                      (ay > 80 ? "bottom-1.5" : "-top-2.5")
                    }
                    style={{ borderColor: hex, color: hex }}
                  >
                    {`B${ann.stepIndex}${ann.label ? " • " + ann.label : ""}`}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        <div className="mt-1.5 w-full flex items-center justify-between text-[10.5px] text-slate-500">
          <span>
            {tool === "dashed_line" || tool === "solid_line"
              ? "Giữ và kéo chuột trên ảnh để kẻ đường."
              : tool === "axes"
                ? "Click 1 điểm trên ảnh để đặt gốc tọa độ O(0;0)."
                : "Click 1 điểm trên ảnh để chấm điểm chú thích."}
          </span>
          {dragLine?.snapped && (
            <span className="font-semibold text-[#1D4ED8]">
              {dragLine.snapped === "H" ? "Đã bắt thẳng ngang" : "Đã bắt thẳng dọc"}
            </span>
          )}
        </div>
      </div>

      {/* Ô sửa nhanh nhãn / màu / bước của nét đang chọn */}
      {selectedAnn && (
        <div className="bg-[#F8FAFC] border border-blue-200 rounded-lg p-2.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold text-[#1D4ED8]">
              {`Đang chỉnh: ${ANN_KIND_NAME[selectedAnn.kind]} (Bước ${selectedAnn.stepIndex})`}
            </span>
            <button
              type="button"
              onClick={() => deleteAnnotation(selectedAnn.id)}
              className="text-[11px] font-semibold text-[#DC2626] hover:underline inline-flex items-center gap-1 cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
              <span>Xóa nét này</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-12 gap-1.5">
            <input
              ref={labelInputRef}
              type="text"
              value={selectedAnn.label ?? ""}
              onChange={(e) => updateAnnotation(selectedAnn.id, { label: e.target.value })}
              placeholder='Nhập nhãn (VD: TCĐ: x = -1, TCN: y = 1, (-2; 4)...)'
              className="sm:col-span-7 rounded-md border border-slate-200/90 bg-white px-2.5 py-1.5 text-xs text-slate-800 outline-none focus:border-[#1D4ED8]"
            />
            <select
              value={selectedAnn.stepIndex}
              onChange={(e) =>
                updateAnnotation(selectedAnn.id, { stepIndex: Number(e.target.value) })
              }
              className="sm:col-span-3 rounded-md border border-slate-200/90 bg-white px-2 py-1.5 text-xs font-medium text-slate-700 outline-none focus:border-[#1D4ED8]"
            >
              {Array.from({ length: safeStepCount }, (_, idx) => (
                <option key={idx} value={idx}>
                  {"Bước " + idx}
                </option>
              ))}
            </select>
            <select
              value={selectedAnn.color}
              onChange={(e) =>
                updateAnnotation(selectedAnn.id, {
                  color: e.target.value as TeacherAnnotationItem["color"]
                })
              }
              className="sm:col-span-2 rounded-md border border-slate-200/90 bg-white px-2 py-1.5 text-xs font-medium text-slate-700 outline-none focus:border-[#1D4ED8]"
            >
              <option value="red">Đỏ</option>
              <option value="blue">Xanh</option>
              <option value="slate">Đen</option>
            </select>
          </div>
        </div>
      )}

      {/* Danh sách chip các nét đã đặt + nút Xóa nét cuối / Xóa tất cả */}
      <div className="space-y-2">
        {annotations.length > 0 && (
          <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
            {annotations.map((ann) => {
              const isSelected = ann.id === selectedId;
              return (
                <button
                  key={ann.id}
                  type="button"
                  onClick={() => {
                    setSelectedId(ann.id);
                    setDrawStepIndex(ann.stepIndex);
                  }}
                  className={
                    "inline-flex items-center gap-1.5 px-2 py-1 rounded-md border text-[11px] font-medium cursor-pointer transition " +
                    (isSelected
                      ? "bg-blue-50 border-[#1D4ED8] text-[#1D4ED8]"
                      : "bg-[#F8FAFC] border-slate-200/90 text-slate-700 hover:bg-white")
                  }
                >
                  <span
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{ backgroundColor: ANN_COLOR_HEX[ann.color] }}
                  />
                  <span className="font-bold">{"B" + ann.stepIndex}</span>
                  <span className="truncate max-w-[120px]">
                    {ann.label || ANN_KIND_NAME[ann.kind]}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-slate-100">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={disabled || syncingAi || annotations.length === 0}
              onClick={handleUndoLast}
              className="px-2.5 py-1.5 rounded-lg border border-slate-200/90 bg-white hover:bg-[#F8FAFC] text-[11px] font-semibold text-slate-700 inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
            >
              <Undo2 className="w-3.5 h-3.5" />
              <span>Xóa nét cuối</span>
            </button>
            <button
              type="button"
              disabled={disabled || syncingAi || annotations.length === 0}
              onClick={handleClearAll}
              className="px-2.5 py-1.5 rounded-lg border border-slate-200/90 bg-white hover:bg-red-50 text-[11px] font-semibold text-[#DC2626] inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Xóa tất cả</span>
            </button>
          </div>
        </div>

        {/* Nút gửi ảnh canvas tạm cho Gemini Vision viết lại kịch bản khớp 100% */}
        <button
          type="button"
          disabled={disabled || syncingAi || annotations.length === 0}
          onClick={onAiSyncFromImage}
          className="w-full py-2 px-3 rounded-lg bg-[#1D4ED8] hover:bg-blue-800 disabled:opacity-45 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition"
        >
          {syncingAi ? (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>AI đang đọc hình thầy vẽ &amp; cập nhật kịch bản...</span>
            </>
          ) : (
            <>
              <RefreshCw className="w-3.5 h-3.5" />
              <span>AI cập nhật kịch bản theo hình thầy vừa vẽ</span>
            </>
          )}
        </button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Component chính                                                     */
/* ------------------------------------------------------------------ */

export default function AiLessonGeneratorModal({
  isOpen,
  exam,
  onClose,
  onExamUpdated,
  supabase: propSupabase,
  showToast
}: AiLessonGeneratorModalProps) {
  const effectiveSupabase = propSupabase || defaultSupabaseClient;

  const [workingExam, setWorkingExam] = useState<any | null>(exam);
  const [teacherNotesMap, setTeacherNotesMap] = useState<Record<string, string>>({});
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [statusFilter, setStatusFilter] = useState<"all" | "missing" | "done">("all");
  const [generatingKey, setGeneratingKey] = useState<string | null>(null);
  const [previewKey, setPreviewKey] = useState<string | null>(null);
  const [errorMap, setErrorMap] = useState<Record<string, string>>({});
  const [isImportingPack, setIsImportingPack] = useState<boolean>(false);
  const [packBanner, setPackBanner] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  // State cho Trình Sửa Từng Bước (Step Editor) & Nét vẽ chú thích vector trên ảnh
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [draftSteps, setDraftSteps] = useState<AiLessonStep[]>([]);
  const [draftAnnotations, setDraftAnnotations] = useState<TeacherAnnotationItem[]>([]);
  const [savingStepsMode, setSavingStepsMode] = useState<
    null | "text_only" | "tts_only" | "ai_sync_image"
  >(null);

  const [batchProgress, setBatchProgress] = useState<{
    running: boolean;
    current: number;
    total: number;
    message: string;
  }>({
    running: false,
    current: 0,
    total: 0,
    message: ""
  });

  const workingExamRef = useRef<any | null>(exam);
  const abortBatchRef = useRef<boolean>(false);
  const importPackInputRef = useRef<HTMLInputElement | null>(null);
  /**
   * Theo dõi examId đã khởi tạo để KHÔNG BAO GIỜ ghi đè / reset `teacherNotesMap`
   * khi state nội bộ hoặc prop `exam` cập nhật trong lúc giáo viên đang gõ.
   */
  const initializedExamIdRef = useRef<string | null>(null);

  const mediaMap = useMemo<Record<string, string>>(
    () => (workingExam?.media_map || workingExam?.mediaMap || {}) as Record<string, string>,
    [workingExam]
  );

  useEffect(() => {
    if (!isOpen) {
      initializedExamIdRef.current = null;
      return;
    }
    if (!exam) return;

    const incomingId = String(exam.id ?? "");
    if (initializedExamIdRef.current === incomingId) {
      return;
    }

    initializedExamIdRef.current = incomingId;
    setWorkingExam(exam);
    workingExamRef.current = exam;
    const flat = flattenExamQuestions(exam, exam?.media_map || exam?.mediaMap);
    const notes: Record<string, string> = {};
    flat.forEach((item) => {
      notes[item.key] = item.defaultTeacherSolution;
    });
    setTeacherNotesMap(notes);
    setSelectedKeys(new Set());
    setPreviewKey(null);
    setEditingKey(null);
    setDraftSteps([]);
    setDraftAnnotations([]);
    setSavingStepsMode(null);
    setErrorMap({});
    setPackBanner(null);
    setIsImportingPack(false);
    setStatusFilter("all");
    abortBatchRef.current = false;
  }, [isOpen, exam]);

  const questionsList = useMemo(
    () => (workingExam ? flattenExamQuestions(workingExam, mediaMap) : []),
    [workingExam, mediaMap]
  );

  const doneCount = useMemo(
    () => questionsList.filter((q) => Boolean(q.aiLesson)).length,
    [questionsList]
  );

  const filteredQuestions = useMemo(() => {
    if (statusFilter === "done") return questionsList.filter((q) => Boolean(q.aiLesson));
    if (statusFilter === "missing") return questionsList.filter((q) => !q.aiLesson);
    return questionsList;
  }, [questionsList, statusFilter]);

  const persistExamToSupabase = useCallback(
    async (updatedExam: any) => {
      if (!effectiveSupabase || !updatedExam?.id) return;
      const isHomework =
        updatedExam.sourceType === "homework" ||
        updatedExam.isHomework === true ||
        updatedExam.is_homework === true;
      const table = isHomework ? "homeworks" : "practice_exams";
      try {
        await effectiveSupabase
          .from(table)
          .update({
            data: updatedExam.data,
            updated_at: new Date().toISOString()
          })
          .eq("id", updatedExam.id);
      } catch (err) {
        console.error(`[AiLessonGeneratorModal] Lỗi lưu ${table}:`, err);
      }
    },
    [effectiveSupabase]
  );

  const generateSingleQuestion = useCallback(
    async (item: FlatQuestionItem): Promise<boolean> => {
      const currentExam = workingExamRef.current;
      if (!currentExam) return false;

      setGeneratingKey(item.key);
      setErrorMap((prev) => {
        const next = { ...prev };
        delete next[item.key];
        return next;
      });

      const teacherSolution = (teacherNotesMap[item.key] ?? item.defaultTeacherSolution ?? "").trim();
      const preservedAnnotations =
        editingKey === item.key ? draftAnnotations : item.aiLesson?.annotations;

      try {
        const res = await fetch("/api/admin/generate-ai-lesson", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: "full",
            examId: String(currentExam.id),
            questionId: item.questionId,
            questionNumber: item.questionNumber,
            questionLabel: item.questionLabel,
            promptHtml: item.promptHtml,
            options: item.options,
            correctAnswer: item.correctAnswer || undefined,
            teacherSolution: teacherSolution || undefined,
            imageUrl: item.imageUrl,
            annotations:
              preservedAnnotations && preservedAnnotations.length > 0
                ? preservedAnnotations
                : undefined,
            voiceName: "vi-VN-NamMinhNeural"
          })
        });

        const payload = await res.json().catch(() => ({}));
        if (!res.ok || !payload?.success || !payload?.lesson) {
          throw new Error(payload?.error || `Lỗi máy chủ (${res.status})`);
        }

        const lesson = payload.lesson as AiQuestionLesson;
        const nextExam = cloneWithUpdatedQuestionLesson(
          workingExamRef.current,
          item,
          lesson,
          teacherSolution
        );

        workingExamRef.current = nextExam;
        setWorkingExam(nextExam);
        if (editingKey === item.key) {
          setDraftSteps(lesson.steps.map((s) => ({ ...s })));
          setDraftAnnotations((lesson.annotations || []).map((a) => ({ ...a })));
        }

        await persistExamToSupabase(nextExam);
        if (onExamUpdated) {
          await onExamUpdated(nextExam);
        }

        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Không thể tạo bài giảng AI.";
        setErrorMap((prev) => ({ ...prev, [item.key]: msg }));
        return false;
      } finally {
        setGeneratingKey(null);
      }
    },
    [teacherNotesMap, persistExamToSupabase, onExamUpdated, editingKey, draftAnnotations]
  );

  const handleSingleGenerateClick = async (item: FlatQuestionItem) => {
    if (batchProgress.running || generatingKey || savingStepsMode) return;
    const ok = await generateSingleQuestion(item);
    if (showToast) {
      if (ok) {
        showToast(
          `Đã tạo xong bài giảng AI cho ${item.questionLabel} và lưu lên hệ thống.`,
          "success"
        );
      } else {
        showToast(`Tạo bài giảng AI cho ${item.questionLabel} chưa thành công.`, "error");
      }
    }
  };

  /* ---------------------------------------------------------------- */
  /* Các thao tác của Trình Sửa Từng Bước (Step Editor + Vector Draw) */
  /* ---------------------------------------------------------------- */

  const handleToggleStepEditor = (item: FlatQuestionItem) => {
    if (!item.aiLesson) return;
    if (editingKey === item.key) {
      setEditingKey(null);
      setDraftSteps([]);
      setDraftAnnotations([]);
      return;
    }
    setEditingKey(item.key);
    setDraftSteps(
      item.aiLesson.steps.map((st) => ({
        ...st,
        promptHighlights: st.promptHighlights ? [...st.promptHighlights] : undefined,
        imagePins: st.imagePins ? st.imagePins.map((p) => ({ ...p })) : undefined,
        penAction: st.penAction ? { ...st.penAction } : undefined,
        highlightDiagramIds: st.highlightDiagramIds ? [...st.highlightDiagramIds] : undefined
      }))
    );
    setDraftAnnotations((item.aiLesson.annotations || []).map((a) => ({ ...a })));
  };

  const handleUpdateDraftStep = (
    idx: number,
    patch: Partial<
      Pick<AiLessonStep, "boardTitle" | "boardLatex" | "speech" | "diagramNote" | "promptHighlights">
    >
  ) => {
    setDraftSteps((prev) =>
      prev.map((st, i) => {
        if (i !== idx) return st;
        const next: AiLessonStep = { ...st, ...patch };
        if (patch.boardTitle !== undefined) {
          next.title = patch.boardTitle;
        }
        if (patch.boardLatex !== undefined) {
          next.boardLines = patch.boardLatex
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean);
        }
        return next;
      })
    );
  };

  const handleAddDraftStep = () => {
    setDraftSteps((prev) => {
      const lastEnd = prev[prev.length - 1]?.endMs ?? 0;
      const nextIdx = prev.length;
      return [
        ...prev,
        {
          stepIndex: nextIdx,
          startMs: lastEnd,
          endMs: lastEnd + 4000,
          boardTitle: `Bước ${nextIdx}: Giải thích bổ sung`,
          boardLatex: "",
          speech: "",
          diagramNote: ""
        }
      ];
    });
  };

  const handleDeleteDraftStep = (idx: number) => {
    setDraftSteps((prev) => {
      if (prev.length <= 1) return prev;
      return prev.filter((_, i) => i !== idx).map((st, i) => ({ ...st, stepIndex: i }));
    });
    setDraftAnnotations((prev) =>
      prev.map((a) => ({
        ...a,
        stepIndex: a.stepIndex > idx ? a.stepIndex - 1 : Math.min(a.stepIndex, Math.max(0, draftSteps.length - 2))
      }))
    );
  };

  const handleMoveDraftStep = (idx: number, dir: -1 | 1) => {
    setDraftSteps((prev) => {
      const target = idx + dir;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      const temp = next[idx];
      next[idx] = next[target];
      next[target] = temp;
      return next.map((st, i) => ({ ...st, stepIndex: i }));
    });
  };

  const handleSaveStepEditor = async (
    item: FlatQuestionItem,
    saveMode: "text_only" | "tts_only"
  ) => {
    if (!item.aiLesson || !workingExamRef.current || draftSteps.length === 0) return;
    if (batchProgress.running || generatingKey || savingStepsMode) return;

    setSavingStepsMode(saveMode);
    setErrorMap((prev) => {
      const next = { ...prev };
      delete next[item.key];
      return next;
    });

    const teacherSolution = (
      teacherNotesMap[item.key] ??
      item.aiLesson.teacherSolution ??
      item.defaultTeacherSolution ??
      ""
    ).trim();

    const { steps: reindexedSteps, totalDurationMs } = reindexDraftSteps(draftSteps);
    const preparedLesson: AiQuestionLesson = {
      ...item.aiLesson,
      teacherSolution: teacherSolution || undefined,
      annotations: draftAnnotations.length > 0 ? draftAnnotations : undefined,
      steps: reindexedSteps,
      totalDurationMs,
      updatedAt: new Date().toISOString()
    };

    try {
      let finalLesson = preparedLesson;

      if (saveMode === "tts_only") {
        const res = await fetch("/api/admin/generate-ai-lesson", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: "tts_only",
            examId: String(workingExamRef.current.id),
            questionId: item.questionId,
            questionNumber: item.questionNumber,
            questionLabel: item.questionLabel,
            voiceName: item.aiLesson.voiceName || "vi-VN-NamMinhNeural",
            annotations: draftAnnotations.length > 0 ? draftAnnotations : undefined,
            existingLesson: preparedLesson
          })
        });

        const payload = await res.json().catch(() => ({}));
        if (!res.ok || !payload?.success || !payload?.lesson) {
          throw new Error(payload?.error || `Lỗi thu âm lại MP3 (${res.status})`);
        }
        finalLesson = payload.lesson as AiQuestionLesson;
      }

      const nextExam = cloneWithUpdatedQuestionLesson(
        workingExamRef.current,
        item,
        finalLesson,
        teacherSolution
      );

      workingExamRef.current = nextExam;
      setWorkingExam(nextExam);
      setDraftSteps(finalLesson.steps.map((s) => ({ ...s })));
      setDraftAnnotations((finalLesson.annotations || []).map((a) => ({ ...a })));

      await persistExamToSupabase(nextExam);
      if (onExamUpdated) {
        await onExamUpdated(nextExam);
      }

      if (showToast) {
        showToast(
          saveMode === "tts_only"
            ? `Đã lưu nét vẽ & thu âm lại MP3 cho ${item.questionLabel}.`
            : `Đã lưu thay đổi nội dung & nét chú thích cho ${item.questionLabel}.`,
          "success"
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Không thể lưu chỉnh sửa bài giảng.";
      setErrorMap((prev) => ({ ...prev, [item.key]: msg }));
      if (showToast) {
        showToast(msg, "error");
      }
    } finally {
      setSavingStepsMode(null);
    }
  };

  /**
   * Render ảnh đề gốc + các nét vector giáo viên vẽ ra canvas base64 tạm thời (không lưu Storage)
   * và gửi Gemini Vision viết lại kịch bản + thu âm khớp 100% với hình vừa vẽ.
   */
  const handleAiSyncFromAnnotations = async (item: FlatQuestionItem, activeImageUrl: string) => {
    if (!workingExamRef.current || draftAnnotations.length === 0) return;
    if (batchProgress.running || generatingKey || savingStepsMode) return;

    setSavingStepsMode("ai_sync_image");
    setErrorMap((prev) => {
      const next = { ...prev };
      delete next[item.key];
      return next;
    });

    const teacherSolution = (
      teacherNotesMap[item.key] ??
      item.aiLesson?.teacherSolution ??
      item.defaultTeacherSolution ??
      ""
    ).trim();

    try {
      const annotatedImageBase64 = await renderAnnotatedImageToBase64(
        activeImageUrl,
        draftAnnotations
      );

      const res = await fetch("/api/admin/generate-ai-lesson", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "full",
          examId: String(workingExamRef.current.id),
          questionId: item.questionId,
          questionNumber: item.questionNumber,
          questionLabel: item.questionLabel,
          promptHtml: item.promptHtml,
          options: item.options,
          correctAnswer: item.correctAnswer || undefined,
          teacherSolution: teacherSolution || undefined,
          imageUrl: activeImageUrl,
          annotatedImageBase64: annotatedImageBase64 || undefined,
          annotations: draftAnnotations,
          voiceName: item.aiLesson?.voiceName || "vi-VN-NamMinhNeural"
        })
      });

      const payload = await res.json().catch(() => ({}));
      if (!res.ok || !payload?.success || !payload?.lesson) {
        throw new Error(payload?.error || `AI cập nhật kịch bản thất bại (${res.status})`);
      }

      const lesson = payload.lesson as AiQuestionLesson;
      const nextExam = cloneWithUpdatedQuestionLesson(
        workingExamRef.current,
        item,
        lesson,
        teacherSolution
      );

      workingExamRef.current = nextExam;
      setWorkingExam(nextExam);
      setDraftSteps(lesson.steps.map((s) => ({ ...s })));
      setDraftAnnotations((lesson.annotations || draftAnnotations).map((a) => ({ ...a })));

      await persistExamToSupabase(nextExam);
      if (onExamUpdated) {
        await onExamUpdated(nextExam);
      }

      if (showToast) {
        showToast(
          `AI đã cập nhật kịch bản và thu âm khớp theo hình vẽ của thầy cho ${item.questionLabel}.`,
          "success"
        );
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Không thể đồng bộ kịch bản theo hình vẽ.";
      setErrorMap((prev) => ({ ...prev, [item.key]: msg }));
      if (showToast) {
        showToast(msg, "error");
      }
    } finally {
      setSavingStepsMode(null);
    }
  };

  /* ---------------------------------------------------------------- */
  /* Local Studio Pipeline: Xuất đề JSON & Nhập lesson-pack.json      */
  /* ---------------------------------------------------------------- */

  const handleExportExamJson = () => {
    const currentExam = workingExamRef.current;
    if (!currentExam || questionsList.length === 0) {
      const msg = "Đề thi chưa có câu hỏi nào để xuất JSON.";
      setPackBanner({ type: "error", message: msg });
      showToast?.(msg, "error");
      return;
    }

    const payload = buildExamExportPayload(currentExam, questionsList);
    const safeId = String(currentExam.id ?? "exam").replace(/[^a-zA-Z0-9_-]/g, "_");
    const fileName = `exam-export-${safeId}.json`;

    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json;charset=utf-8"
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);

    const msg = `Đã xuất ${questionsList.length} câu hỏi ra file ${fileName}.`;
    setPackBanner({ type: "success", message: msg });
    showToast?.(msg, "success");
  };

  const handleImportLessonPackFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    const currentExam = workingExamRef.current;
    if (!currentExam) return;

    setIsImportingPack(true);
    setPackBanner(null);

    try {
      const rawText = await file.text();
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawText);
      } catch {
        throw new Error(`File "${file.name}" không phải JSON hợp lệ.`);
      }

      const validation = validateLessonPackPayload(parsedJson);
      if (!validation.valid || !validation.payload) {
        throw new Error(validation.error || "Cấu trúc lesson-pack.json không hợp lệ.");
      }

      const currentQuestions = flattenExamQuestions(
        currentExam,
        currentExam?.media_map || currentExam?.mediaMap
      );
      const questionById = new Map<string, FlatQuestionItem>();
      currentQuestions.forEach((q) => {
        questionById.set(q.questionId, q);
      });

      const updatesByLoc = new Map<string, AiQuestionLesson>();
      const unmatchedIds: string[] = [];

      validation.payload.lessons.forEach((importedItem) => {
        const matchedQuestion = questionById.get(importedItem.questionId);
        if (!matchedQuestion) {
          unmatchedIds.push(importedItem.questionId);
          return;
        }
        const aiLesson = convertImportedLessonToAiLesson(importedItem, matchedQuestion);
        updatesByLoc.set(`${matchedQuestion.sectionIndex}:${matchedQuestion.questionIndex}`, aiLesson);
      });

      const importedCount = updatesByLoc.size;
      if (importedCount === 0) {
        throw new Error(
          `Không tìm thấy câu hỏi nào khớp questionId với đề thi hiện tại (${unmatchedIds.length} mã câu không khớp).`
        );
      }

      const nextExam = cloneWithBatchImportedLessons(currentExam, updatesByLoc);
      workingExamRef.current = nextExam;
      setWorkingExam(nextExam);
      setEditingKey(null);
      setDraftSteps([]);
      setDraftAnnotations([]);

      await persistExamToSupabase(nextExam);
      if (onExamUpdated) {
        await onExamUpdated(nextExam);
      }

      const notes: string[] = [];
      if (unmatchedIds.length > 0) {
        notes.push(`${unmatchedIds.length} mã câu không khớp đề hiện tại`);
      }
      if (validation.invalidItems.length > 0) {
        notes.push(`${validation.invalidItems.length} mục không hợp lệ đã bỏ qua`);
      }
      const suffix = notes.length > 0 ? ` (${notes.join(", ")})` : "";
      const successMsg = `Đã nhập thành công ${importedCount}/${currentQuestions.length} bài giảng từ ${file.name}${suffix}.`;

      setPackBanner({ type: "success", message: successMsg });
      showToast?.(successMsg, "success");
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Không thể nhập file lesson-pack.json.";
      setPackBanner({ type: "error", message: msg });
      showToast?.(msg, "error");
    } finally {
      setIsImportingPack(false);
    }
  };

  /* ---------------------------------------------------------------- */
  /* Tạo hàng loạt cuốn chiếu                                         */
  /* ---------------------------------------------------------------- */

  const handleBatchGenerate = async () => {
    if (batchProgress.running || generatingKey || savingStepsMode) return;
    const queue = questionsList.filter((q) => selectedKeys.has(q.key));
    if (queue.length === 0) return;

    abortBatchRef.current = false;
    setEditingKey(null);
    setBatchProgress({
      running: true,
      current: 0,
      total: queue.length,
      message: `Đang khởi động tạo ${queue.length} câu...`
    });

    let successCount = 0;
    for (let i = 0; i < queue.length; i++) {
      if (abortBatchRef.current) break;
      const item = queue[i];
      setBatchProgress({
        running: true,
        current: i + 1,
        total: queue.length,
        message: `Đang tạo ${item.questionLabel} (${i + 1}/${queue.length}): Biên kịch & thu âm MP3...`
      });

      const ok = await generateSingleQuestion(item);
      if (ok) {
        successCount += 1;
        setSelectedKeys((prev) => {
          const next = new Set(prev);
          next.delete(item.key);
          return next;
        });
      }
    }

    const wasAborted = abortBatchRef.current;
    setBatchProgress({ running: false, current: 0, total: 0, message: "" });

    if (showToast) {
      showToast(
        wasAborted
          ? `Đã dừng hàng loạt. Hoàn tất và lưu ${successCount}/${queue.length} câu.`
          : `Đã tạo và lưu xong ${successCount}/${queue.length} bài giảng AI.`,
        successCount > 0 ? "success" : "error"
      );
    }
  };

  const handleSelectAllMissing = () => {
    const next = new Set<string>();
    questionsList.forEach((q) => {
      if (!q.aiLesson) next.add(q.key);
    });
    setSelectedKeys(next);
  };

  const toggleSelectKey = (key: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  if (!isOpen || !workingExam) return null;

  const progressPct =
    batchProgress.total > 0
      ? Math.round((batchProgress.current / batchProgress.total) * 100)
      : 0;
  const isBusy =
    batchProgress.running ||
    Boolean(generatingKey) ||
    Boolean(savingStepsMode) ||
    isImportingPack;

  return (
    <div
      onClick={() => {
        if (!isBusy) onClose();
      }}
      className="fixed inset-0 z-[520] bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-[#F1F5F9] rounded-2xl w-full max-w-6xl max-h-[92vh] border border-slate-200/90 flex flex-col overflow-hidden text-left font-sans"
      >
        {/* HEADER */}
        <div className="bg-white px-5 py-4 border-b border-slate-200/90 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <PenTool className="w-4 h-4 text-[#1D4ED8] shrink-0" />
              <h3 className="text-sm sm:text-base font-bold text-slate-900 truncate">
                {"Quản lý Bài giảng Bảng trắng AI • " + workingExam.title}
              </h3>
              <span className="px-2.5 py-0.5 rounded-md bg-blue-50 text-[#1D4ED8] border border-blue-200 text-xs font-bold shrink-0">
                {"Đã tạo " + doneCount + "/" + questionsList.length + " câu"}
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Hỗ trợ Xuất đề JSON và Nhập trực tiếp lesson-pack.json từ Local Studio (không gọi lại API AI), hoặc tạo và chỉnh sửa từng bước kèm chú thích vector trên ảnh gốc.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <input
              ref={importPackInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleImportLessonPackFile}
              className="hidden"
            />

            <button
              type="button"
              disabled={isBusy || questionsList.length === 0}
              onClick={handleExportExamJson}
              className="px-3 py-2 rounded-lg border border-slate-200/90 bg-white hover:bg-[#F8FAFC] disabled:opacity-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition"
              title="Xuất toàn bộ câu hỏi ra file exam-export-[id].json để đưa vào Local Studio"
            >
              <Download className="w-3.5 h-3.5 text-[#1D4ED8]" />
              <span>Xuất đề JSON</span>
            </button>

            <button
              type="button"
              disabled={isBusy}
              onClick={() => importPackInputRef.current?.click()}
              className="px-3 py-2 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100/70 disabled:opacity-50 text-[#1D4ED8] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition"
              title="Nhập trực tiếp file lesson-pack.json từ Local Studio (không gọi lại API AI)"
            >
              {isImportingPack ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Đang nhập...</span>
                </>
              ) : (
                <>
                  <Upload className="w-3.5 h-3.5" />
                  <span>Nhập lesson-pack.json</span>
                </>
              )}
            </button>

            {batchProgress.running ? (
              <button
                type="button"
                onClick={() => {
                  abortBatchRef.current = true;
                }}
                className="px-3.5 py-2 rounded-lg bg-[#DC2626] hover:bg-red-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition"
              >
                <Square className="w-3.5 h-3.5 fill-white" />
                <span>Dừng chạy hàng loạt</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={selectedKeys.size === 0 || isBusy}
                onClick={handleBatchGenerate}
                className="px-3.5 py-2 rounded-lg bg-[#1D4ED8] hover:bg-blue-800 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition"
              >
                <Play className="w-3.5 h-3.5 fill-white" />
                <span>{"Tạo hàng loạt các câu đã chọn (" + selectedKeys.size + ")"}</span>
              </button>
            )}

            <button
              type="button"
              disabled={isBusy}
              onClick={onClose}
              className="p-2 rounded-lg border border-slate-200/90 bg-white hover:bg-[#F8FAFC] text-slate-500 hover:text-slate-800 disabled:opacity-40 cursor-pointer"
              title="Đóng cửa sổ"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* THÔNG BÁO KẾT QUẢ XUẤT / NHẬP LESSON-PACK.JSON */}
        {packBanner && (
          <div
            className={
              "px-5 py-2.5 border-b flex items-center justify-between gap-3 text-xs font-medium shrink-0 " +
              (packBanner.type === "success"
                ? "bg-blue-50/80 border-blue-200 text-[#1D4ED8]"
                : "bg-red-50 border-red-200 text-[#DC2626]")
            }
          >
            <span>{packBanner.message}</span>
            <button
              type="button"
              onClick={() => setPackBanner(null)}
              className="p-1 rounded hover:bg-white/70 cursor-pointer shrink-0"
              aria-label="Đóng thông báo"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* THANH TIẾN TRÌNH CHẠY HÀNG LOẠT */}
        {batchProgress.running && (
          <div className="bg-blue-50 border-b border-blue-200 px-5 py-3 space-y-2 shrink-0">
            <div className="flex items-center justify-between gap-2 text-xs font-semibold text-[#1D4ED8]">
              <div className="flex items-center gap-2 min-w-0">
                <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                <span className="truncate">{batchProgress.message}</span>
              </div>
              <span className="font-mono shrink-0">{progressPct}%</span>
            </div>
            <div className="w-full h-1.5 bg-blue-100 rounded-full overflow-hidden">
              <div
                className="h-full bg-[#1D4ED8] transition-all duration-300"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </div>
        )}

        {/* THANH CÔNG CỤ CHỌN NHANH & LỌC */}
        <div className="bg-white px-5 py-2.5 border-b border-slate-200/90 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={isBusy}
              onClick={handleSelectAllMissing}
              className="px-3 py-1.5 rounded-lg bg-[#F8FAFC] hover:bg-slate-100 border border-slate-200/90 text-xs font-semibold text-slate-700 cursor-pointer disabled:opacity-50"
            >
              {"Chọn tất cả câu chưa tạo (" + (questionsList.length - doneCount) + ")"}
            </button>
            {selectedKeys.size > 0 && (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => setSelectedKeys(new Set())}
                className="px-3 py-1.5 rounded-lg bg-white hover:bg-[#F8FAFC] border border-slate-200/90 text-xs font-semibold text-slate-500 cursor-pointer disabled:opacity-50"
              >
                Bỏ chọn ({selectedKeys.size})
              </button>
            )}
          </div>

          <div className="inline-flex items-center gap-1 bg-[#F1F5F9] p-1 rounded-lg border border-slate-200/80">
            {[
              { id: "all", label: `Tất cả (${questionsList.length})` },
              { id: "missing", label: `Chưa tạo (${questionsList.length - doneCount})` },
              { id: "done", label: `Đã tạo (${doneCount})` }
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id as "all" | "missing" | "done")}
                className={
                  "px-2.5 py-1 rounded-md text-[11px] font-semibold transition cursor-pointer " +
                  (statusFilter === tab.id
                    ? "bg-white text-[#1D4ED8] border border-slate-200/90"
                    : "text-slate-600 hover:text-slate-900")
                }
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {/* DANH SÁCH CÂU HỎI */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-3 custom-scrollbar">
          {filteredQuestions.length === 0 ? (
            <div className="bg-white border border-slate-200/90 rounded-xl py-12 text-center text-xs text-slate-500">
              {questionsList.length === 0
                ? "Đề thi này chưa có dữ liệu câu hỏi đã tách. Hãy mở trình sửa đề để kiểm tra trước."
                : "Không có câu hỏi nào trong nhóm lọc này."}
            </div>
          ) : (
            filteredQuestions.map((item) => {
              const isSelected = selectedKeys.has(item.key);
              const isGenerating = generatingKey === item.key;
              const isPreviewing = previewKey === item.key;
              const isEditingSteps = editingKey === item.key;
              const errMsg = errorMap[item.key];
              const durationSec = item.aiLesson
                ? Math.round(
                    (Number(item.aiLesson.totalDurationMs ?? item.aiLesson.durationMs) || 0) / 1000
                  )
                : 0;
              const activeImageUrl =
                item.imageUrl || item.aiLesson?.diagram?.baseImageUrl || undefined;
              const savedAnnotationsCount = item.aiLesson?.annotations?.length ?? 0;
              const hasCustomSvg = Boolean(item.aiLesson?.customSvg?.trim());
              const hasMathScene = Boolean(
                item.aiLesson?.mathScene || item.aiLesson?.diagram?.mathScene
              );

              return (
                <div
                  key={item.key}
                  className="bg-white border border-slate-200/90 rounded-xl p-4 space-y-3"
                >
                  {/* Hàng tiêu đề câu + nút thao tác */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-100">
                    <div className="flex items-center gap-2.5 flex-wrap">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        disabled={isBusy}
                        onChange={() => toggleSelectKey(item.key)}
                        className="w-4 h-4 rounded border-slate-300 accent-[#1D4ED8] cursor-pointer"
                        aria-label={`Chọn ${item.questionLabel}`}
                      />
                      <span className="text-xs font-bold text-slate-900">{item.questionLabel}</span>
                      {item.correctAnswer && (
                        <span className="px-2 py-0.5 rounded bg-[#F8FAFC] border border-slate-200/90 text-[11px] font-semibold text-slate-700">
                          {"Đáp án: " + item.correctAnswer}
                        </span>
                      )}
                      {item.aiLesson ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-blue-50 border border-blue-200 text-[11px] font-semibold text-[#1D4ED8]">
                          <Check className="w-3 h-3" />
                          <span>
                            {"Đã tạo (" +
                              durationSec +
                              "s • " +
                              item.aiLesson.steps.length +
                              " bước" +
                              (item.aiLesson.audioUrl ? " • Có MP3" : " • Văn bản") +
                              (hasCustomSvg
                                ? " • Có SVG"
                                : hasMathScene
                                  ? " • Hình 2D/3D"
                                  : "") +
                              (savedAnnotationsCount > 0
                                ? ` • ${savedAnnotationsCount} nét vẽ`
                                : "") +
                              ")"}
                          </span>
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded bg-[#F8FAFC] border border-slate-200/90 text-[11px] font-medium text-slate-500">
                          Chưa tạo bài giảng
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-2 flex-wrap">
                      {item.aiLesson && (
                        <>
                          <button
                            type="button"
                            disabled={isBusy && !isEditingSteps}
                            onClick={() => handleToggleStepEditor(item)}
                            className={
                              "px-3 py-1.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition disabled:opacity-50 " +
                              (isEditingSteps
                                ? "bg-[#1D4ED8] border-[#1D4ED8] text-white"
                                : "bg-white hover:bg-[#F8FAFC] border-slate-200/90 text-slate-700")
                            }
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            <span>
                              {isEditingSteps
                                ? "Đóng sửa bước"
                                : activeImageUrl
                                  ? "Sửa bước & Vẽ hình"
                                  : "Sửa từng bước"}
                            </span>
                          </button>

                          <button
                            type="button"
                            onClick={() => setPreviewKey(isPreviewing ? null : item.key)}
                            className={
                              "px-3 py-1.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition " +
                              (isPreviewing
                                ? "bg-blue-50 border-blue-200 text-[#1D4ED8]"
                                : "bg-white hover:bg-[#F8FAFC] border-slate-200/90 text-slate-700")
                            }
                          >
                            <Volume2 className="w-3.5 h-3.5 text-[#1D4ED8]" />
                            <span>{isPreviewing ? "Ẩn khung xem thử" : "Xem & Nghe thử"}</span>
                          </button>
                        </>
                      )}

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleSingleGenerateClick(item)}
                        className={
                          "px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition disabled:opacity-50 " +
                          (item.aiLesson
                            ? "bg-white hover:bg-[#F8FAFC] text-[#1D4ED8] border border-blue-200"
                            : "bg-[#1D4ED8] hover:bg-blue-800 text-white")
                        }
                      >
                        {isGenerating ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            <span>Đang tạo...</span>
                          </>
                        ) : item.aiLesson ? (
                          <>
                            <RefreshCw className="w-3.5 h-3.5" />
                            <span>Tạo lại</span>
                          </>
                        ) : (
                          <>
                            <PenTool className="w-3.5 h-3.5" />
                            <span>Tạo bài giảng AI</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>

                  {/* Nội dung đề bài gốc */}
                  <div
                    className="text-xs sm:text-[13px] text-slate-800 leading-relaxed bg-[#F8FAFC] border border-slate-200/80 rounded-lg px-3.5 py-2.5"
                    dangerouslySetInnerHTML={{
                      __html: renderCompactMathHtml(item.promptHtml, mediaMap)
                    }}
                  />

                  {item.options.length > 0 && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-1.5">
                      {item.options.map((opt) => (
                        <div
                          key={opt.key}
                          className={
                            "px-2.5 py-1.5 rounded-md border text-xs flex items-start gap-1.5 " +
                            (opt.key.toUpperCase() === item.correctAnswer.toUpperCase()
                              ? "bg-blue-50/70 border-blue-200 text-[#1D4ED8] font-semibold"
                              : "bg-white border-slate-200/80 text-slate-700")
                          }
                        >
                          <span className="font-bold shrink-0">{opt.key}.</span>
                          <span
                            className="min-w-0"
                            dangerouslySetInnerHTML={{
                              __html: renderCompactMathHtml(opt.textHtml, mediaMap)
                            }}
                          />
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Ô lời giải & mẹo giải nhanh của giáo viên */}
                  <div className="space-y-1.5">
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-600">
                      Lời giải &amp; Mẹo giải nhanh của giáo viên (AI sẽ bám sát phương pháp này)
                    </label>
                    <textarea
                      rows={3}
                      disabled={isGenerating || batchProgress.running}
                      value={teacherNotesMap[item.key] ?? ""}
                      onChange={(e) => {
                        const nextVal = e.target.value;
                        setTeacherNotesMap((prev) => ({
                          ...prev,
                          [item.key]: nextVal
                        }));
                      }}
                      placeholder="Nhập hướng dẫn giải, công thức giải nhanh hoặc cảnh báo bẫy học sinh hay gặp (nếu bỏ trống AI sẽ giải theo chuẩn SGK)..."
                      className="w-full rounded-lg border border-slate-200/90 bg-white px-3 py-2 text-xs text-slate-800 leading-relaxed outline-none focus:border-[#1D4ED8] resize-y disabled:bg-[#F8FAFC]"
                    />
                  </div>

                  {/* TRÌNH SỬA TỪNG BƯỚC (STEP EDITOR) + BẢNG VẼ CHÚ THÍCH VECTOR TRÊN ẢNH GỐC */}
                  {isEditingSteps && item.aiLesson && (
                    <div className="bg-[#F8FAFC] border border-slate-200/90 rounded-xl p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-200/80">
                        <div>
                          <h4 className="text-xs font-bold uppercase tracking-wider text-slate-800">
                            {"Sửa từng bước bài giảng — " + item.questionLabel}
                          </h4>
                          <p className="text-[11px] text-slate-500 mt-0.5">
                            Chỉnh trực tiếp lời giải, lời thoại tự nhiên (không cần ký hiệu đặc biệt) và vẽ chú thích vector lên ảnh gốc.
                          </p>
                        </div>

                        <button
                          type="button"
                          disabled={Boolean(savingStepsMode)}
                          onClick={handleAddDraftStep}
                          className="px-3 py-1.5 rounded-lg bg-white hover:bg-blue-50 text-[#1D4ED8] border border-blue-200 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer transition disabled:opacity-50"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>Thêm bước</span>
                        </button>
                      </div>

                      <div
                        className={
                          activeImageUrl
                            ? "grid grid-cols-1 xl:grid-cols-12 gap-4 items-start"
                            : "space-y-2.5"
                        }
                      >
                        {/* CỘT DANH SÁCH BƯỚC */}
                        <div className={activeImageUrl ? "xl:col-span-7 space-y-2.5" : "space-y-2.5"}>
                          {draftSteps.map((st, sIdx) => {
                            const stepSec = Math.max(
                              0,
                              Math.round(((st.endMs || 0) - (st.startMs || 0)) / 100) / 10
                            );
                            const stepAnnsCount = draftAnnotations.filter(
                              (a) => a.stepIndex === sIdx
                            ).length;

                            return (
                              <div
                                key={`${item.key}-draft-${sIdx}`}
                                className="bg-white border border-slate-200/90 rounded-lg p-3.5 space-y-2.5"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <span className="px-2 py-0.5 rounded bg-blue-50 text-[#1D4ED8] border border-blue-200 text-[11px] font-bold">
                                      {"Bước " + sIdx}
                                    </span>
                                    {stepSec > 0 && (
                                      <span className="text-[11px] text-slate-400 tabular-nums">
                                        {stepSec.toFixed(1) + "s"}
                                      </span>
                                    )}
                                    {stepAnnsCount > 0 && (
                                      <span className="px-1.5 py-0.5 rounded bg-[#F8FAFC] border border-slate-200 text-[10px] font-semibold text-slate-600">
                                        {stepAnnsCount + " nét vẽ trên hình"}
                                      </span>
                                    )}
                                  </div>

                                  <div className="flex items-center gap-1">
                                    <button
                                      type="button"
                                      disabled={sIdx === 0 || Boolean(savingStepsMode)}
                                      onClick={() => handleMoveDraftStep(sIdx, -1)}
                                      className="p-1.5 rounded-md border border-slate-200/90 bg-white hover:bg-[#F8FAFC] text-slate-600 disabled:opacity-35 cursor-pointer"
                                      title="Đưa lên trên"
                                    >
                                      <ArrowUp className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      disabled={
                                        sIdx === draftSteps.length - 1 || Boolean(savingStepsMode)
                                      }
                                      onClick={() => handleMoveDraftStep(sIdx, 1)}
                                      className="p-1.5 rounded-md border border-slate-200/90 bg-white hover:bg-[#F8FAFC] text-slate-600 disabled:opacity-35 cursor-pointer"
                                      title="Đưa xuống dưới"
                                    >
                                      <ArrowDown className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      disabled={draftSteps.length <= 1 || Boolean(savingStepsMode)}
                                      onClick={() => handleDeleteDraftStep(sIdx)}
                                      className="p-1.5 rounded-md border border-slate-200/90 bg-white hover:bg-red-50 text-slate-500 hover:text-[#DC2626] disabled:opacity-35 cursor-pointer"
                                      title="Xóa bước này"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                </div>

                                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                                  <div className="space-y-1">
                                    <label className="block text-[11px] font-semibold text-slate-600">
                                      Tiêu đề bước (boardTitle)
                                    </label>
                                    <input
                                      type="text"
                                      disabled={Boolean(savingStepsMode)}
                                      value={st.boardTitle ?? ""}
                                      onChange={(e) =>
                                        handleUpdateDraftStep(sIdx, { boardTitle: e.target.value })
                                      }
                                      placeholder="VD: Bước 0: Phân tích giả thiết"
                                      className="w-full rounded-lg border border-slate-200/90 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 outline-none focus:border-[#1D4ED8] disabled:bg-[#F8FAFC]"
                                    />
                                  </div>

                                  <div className="space-y-1">
                                    <label className="block text-[11px] font-semibold text-slate-600">
                                      Từ khóa gạch chân trên đề (ngăn bằng dấu ;)
                                    </label>
                                    <input
                                      type="text"
                                      disabled={Boolean(savingStepsMode)}
                                      value={(st.promptHighlights || []).join("; ")}
                                      onChange={(e) => {
                                        const parts = e.target.value
                                          .split(";")
                                          .map((x) => x.trim())
                                          .filter(Boolean);
                                        handleUpdateDraftStep(sIdx, {
                                          promptHighlights: parts.length > 0 ? parts : undefined
                                        });
                                      }}
                                      placeholder="VD: giá trị cực tiểu; $SA = 2a$"
                                      className="w-full rounded-lg border border-slate-200/90 bg-white px-3 py-1.5 text-xs text-slate-800 outline-none focus:border-[#1D4ED8] disabled:bg-[#F8FAFC]"
                                    />
                                  </div>
                                </div>

                                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                                  <div className="space-y-1">
                                    <label className="block text-[11px] font-semibold text-slate-600">
                                      Công thức &amp; Lời giải trên bảng (KaTeX $...$)
                                    </label>
                                    <textarea
                                      rows={3}
                                      disabled={Boolean(savingStepsMode)}
                                      value={st.boardLatex ?? ""}
                                      onChange={(e) =>
                                        handleUpdateDraftStep(sIdx, { boardLatex: e.target.value })
                                      }
                                      placeholder="Nhập nội dung và công thức KaTeX ($...$, $$...$$)..."
                                      className="w-full rounded-lg border border-slate-200/90 bg-white px-3 py-2 text-xs font-mono text-slate-800 leading-relaxed outline-none focus:border-[#1D4ED8] resize-y disabled:bg-[#F8FAFC]"
                                    />
                                  </div>

                                  <div className="space-y-1">
                                    <label className="block text-[11px] font-semibold text-slate-600">
                                      Lời thoại thầy đọc (ElevenLabs / Edge-TTS)
                                    </label>
                                    <textarea
                                      rows={3}
                                      disabled={Boolean(savingStepsMode)}
                                      value={st.speech ?? ""}
                                      onChange={(e) =>
                                        handleUpdateDraftStep(sIdx, { speech: e.target.value })
                                      }
                                      placeholder="Viết tiếng Việt tự nhiên, dùng dấu phẩy và dấu chấm để ngắt nhịp..."
                                      className="w-full rounded-lg border border-slate-200/90 bg-white px-3 py-2 text-xs text-slate-800 leading-relaxed outline-none focus:border-[#1D4ED8] resize-y disabled:bg-[#F8FAFC]"
                                    />
                                  </div>
                                </div>

                                <div className="space-y-1">
                                  <label className="block text-[11px] font-semibold text-slate-600">
                                    Chú thích ngắn dưới hình vẽ (diagramNote, tùy chọn)
                                  </label>
                                  <input
                                    type="text"
                                    disabled={Boolean(savingStepsMode)}
                                    value={st.diagramNote ?? ""}
                                    onChange={(e) =>
                                      handleUpdateDraftStep(sIdx, { diagramNote: e.target.value })
                                    }
                                    placeholder="VD: Đường tiệm cận đứng là nét đứt tại $x = -1$"
                                    className="w-full rounded-lg border border-slate-200/90 bg-white px-3 py-1.5 text-xs text-slate-800 outline-none focus:border-[#1D4ED8] disabled:bg-[#F8FAFC]"
                                  />
                                </div>
                              </div>
                            );
                          })}
                        </div>

                        {/* CỘT PHẢI: CÔNG CỤ VẼ CHÚ THÍCH VECTOR TRỰC TIẾP TRÊN ẢNH ĐỀ GỐC */}
                        {activeImageUrl && (
                          <div className="xl:col-span-5 xl:sticky xl:top-2">
                            <TeacherImageAnnotator
                              imageUrl={activeImageUrl}
                              stepCount={draftSteps.length}
                              annotations={draftAnnotations}
                              onChange={setDraftAnnotations}
                              onAiSyncFromImage={() =>
                                handleAiSyncFromAnnotations(item, activeImageUrl)
                              }
                              disabled={Boolean(savingStepsMode) || isGenerating}
                              syncingAi={savingStepsMode === "ai_sync_image"}
                            />
                          </div>
                        )}
                      </div>

                      <div className="pt-2 border-t border-slate-200/80 flex flex-wrap items-center justify-end gap-2">
                        <button
                          type="button"
                          disabled={Boolean(savingStepsMode)}
                          onClick={() => {
                            setEditingKey(null);
                            setDraftSteps([]);
                            setDraftAnnotations([]);
                          }}
                          className="px-3 py-2 rounded-lg border border-slate-200/90 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-600 cursor-pointer disabled:opacity-50"
                        >
                          Đóng
                        </button>

                        <button
                          type="button"
                          disabled={Boolean(savingStepsMode) || draftSteps.length === 0}
                          onClick={() => handleSaveStepEditor(item, "text_only")}
                          className="px-3.5 py-2 rounded-lg border border-slate-200/90 bg-white hover:bg-[#F8FAFC] text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5 cursor-pointer transition disabled:opacity-50"
                        >
                          {savingStepsMode === "text_only" ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin text-[#1D4ED8]" />
                          ) : (
                            <Save className="w-3.5 h-3.5 text-[#1D4ED8]" />
                          )}
                          <span>Lưu thay đổi (Chữ &amp; Nét vẽ)</span>
                        </button>

                        <button
                          type="button"
                          disabled={Boolean(savingStepsMode) || draftSteps.length === 0}
                          onClick={() => handleSaveStepEditor(item, "tts_only")}
                          className="px-3.5 py-2 rounded-lg bg-[#1D4ED8] hover:bg-blue-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition disabled:opacity-50"
                        >
                          {savingStepsMode === "tts_only" ? (
                            <>
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              <span>Đang thu âm lại MP3...</span>
                            </>
                          ) : (
                            <>
                              <Volume2 className="w-3.5 h-3.5" />
                              <span>Lưu &amp; Thu âm lại MP3 (Nhanh)</span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  )}

                  {errMsg && (
                    <div className="px-3 py-2 rounded-lg bg-red-50 border border-red-200 text-xs font-medium text-[#DC2626]">
                      {errMsg}
                    </div>
                  )}

                  {/* Khung xem & nghe thử trực tiếp ngay trên Admin */}
                  {isPreviewing && item.aiLesson && (
                    <div className="pt-2 border-t border-slate-100">
                      <HomeworkVideoPlayer
                        examTitle={workingExam.title}
                        lessons={[
                          isEditingSteps
                            ? {
                                ...item.aiLesson,
                                annotations:
                                  draftAnnotations.length > 0 ? draftAnnotations : undefined
                              }
                            : item.aiLesson
                        ]}
                        mediaMap={mediaMap}
                      />
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}

export { AiLessonGeneratorModal };
