"use client";

import React, { useState, useMemo, useCallback, useEffect, useRef } from "react";
import {
  ArrowLeft,
  Video,
  PenTool,
  FileText,
  BookOpen,
  Clock,
  Play,
  ExternalLink,
  Layers,
  Zap,
  Award,
  Loader2,
  Printer,
  Camera,
  CheckCircle2,
  Eye,
  Sparkles,
  X,
  Send,
  ImagePlus
} from "lucide-react";
import katex from "katex";
import "katex/dist/katex.min.css";
import { Profile, ExamAttempt } from "@/types";
import { SeasonalHeaderAccent } from "@/components/common/SeasonalTheme";
import {
  openPrintableDynamicAnswerSheet,
  formatStudentAutoSBD,
  resolveCompleteExamObject,
  gradeOMRSubmission
} from "@/lib/omrEngine";
import { ExamEntryModal } from "@/components/student/ExamEntryModal";
import { DigitalAnswerSheetView } from "@/components/student/paper/DigitalAnswerSheetView";
import { PaperScanModal } from "@/components/student/paper/PaperScanModal";
import { PaperReviewView } from "@/components/student/paper/PaperReviewView";
import HomeworkVideoPlayer from "@/components/student/HomeworkVideoPlayer";
import type { AiQuestionLesson } from "@/types/ai-lesson";
import { supabase } from "@/lib/supabaseClient";

const SafePaperScanModal = PaperScanModal as React.ComponentType<any>;

interface LessonWorkspaceViewProps {
  lesson: any;
  profile?: Profile | null;
  onBackToCatalog: () => void;
  onStartQuiz: (
    quizId: string,
    quizTitle: string,
    isHomework: boolean,
    durationMinutes?: number
  ) => void;
}

interface VideoAiMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  imagePreview?: string;
}

interface ResolvedAiBundle {
  key: string;
  title: string;
  examObj: any;
  lessons: AiQuestionLesson[];
  mediaMap: Record<string, string>;
  quizItem?: any;
}

/**
 * Chuẩn hóa link YouTube hoặc Google Drive sang URL nhúng iframe gốc mượt mà
 */
function getEmbedVideoUrl(url: string): string {
  if (!url) return "";
  try {
    const trimmed = url.trim();
    const ytPatterns = [
      /(?:youtube\.com\/watch\?(?:.*&)?v=)([a-zA-Z0-9_-]{11})/,
      /(?:youtu\.be\/)([a-zA-Z0-9_-]{11})/,
      /(?:youtube(?:-nocookie)?\.com\/embed\/)([a-zA-Z0-9_-]{11})/,
      /(?:youtube\.com\/shorts\/)([a-zA-Z0-9_-]{11})/
    ];

    for (const regex of ytPatterns) {
      const match = trimmed.match(regex);
      if (match && match[1]) {
        return `https://www.youtube.com/embed/${match[1]}?rel=0&modestbranding=1`;
      }
    }

    if (trimmed.includes("drive.google.com/file/d/")) {
      const fileId = trimmed.split("/file/d/")[1]?.split("/")[0];
      if (fileId) {
        return `https://drive.google.com/file/d/${fileId}/preview`;
      }
    }

    return trimmed;
  } catch {
    return url;
  }
}

/**
 * Nén ảnh qua canvas về maxWidth = 1024px (JPEG 0.8) để tiết kiệm token và băng thông
 */
function compressImageToJpegBase64(
  fileOrBlob: Blob,
  maxWidth = 1024,
  quality = 0.8
): Promise<string> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(fileOrBlob);
    const img = new Image();

    img.onload = () => {
      try {
        const srcW = img.naturalWidth || img.width || 1024;
        const srcH = img.naturalHeight || img.height || 768;
        const scale = srcW > maxWidth ? maxWidth / srcW : 1;

        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(srcW * scale));
        canvas.height = Math.max(1, Math.round(srcH * scale));

        const ctx = canvas.getContext("2d");
        if (!ctx) {
          throw new Error("Không khởi tạo được canvas nén ảnh.");
        }

        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

        const compressed = canvas.toDataURL("image/jpeg", quality);
        URL.revokeObjectURL(objectUrl);
        resolve(compressed);
      } catch (err) {
        URL.revokeObjectURL(objectUrl);
        reject(err);
      }
    };

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === "string") resolve(reader.result);
        else reject(new Error("Không đọc được file ảnh."));
      };
      reader.onerror = () => reject(new Error("Không đọc được file ảnh."));
      reader.readAsDataURL(fileOrBlob);
    };

    img.src = objectUrl;
  });
}

function sanitizeAiLatex(tex: string): string {
  if (!tex) return "";
  return String(tex)
    .replace(/\\in\s+fty/gi, "\\infty")
    .replace(
      /(\\infty|\\cup|\\cap|\\notin|\\subseteq|\\subset(?![a-zA-Z])|\\in(?![a-zA-Z])|\\forall|\\exists|\\rightarrow|\\Rightarrow|\\Leftrightarrow|\\perp|\\parallel)([a-zA-Z])/g,
      "$1 $2"
    );
}

/* ------------------------------------------------------------------ */
/* Helpers đọc & chuẩn hóa dữ liệu bài giảng AI thật từ đề / BTVN      */
/* ------------------------------------------------------------------ */

function safeParseJson<T = unknown>(raw: unknown): T | undefined {
  if (raw === null || raw === undefined) return undefined;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    try {
      return JSON.parse(trimmed) as T;
    } catch {
      return undefined;
    }
  }
  return raw as T;
}

function extractFlatQuestionsFromSource(source: any): any[] {
  if (!source || typeof source !== "object") return [];
  const candidates: unknown[] = [source?.data, source?.sections, source?.questions];
  const flat: any[] = [];
  const seen = new Set<any>();

  const collect = (container: any) => {
    const parsed = safeParseJson<any>(container);
    if (!parsed) return;

    if (Array.isArray(parsed)) {
      parsed.forEach((entry: any) => {
        if (!entry || typeof entry !== "object") return;
        if (Array.isArray(entry.questions)) {
          entry.questions.forEach((q: any) => {
            if (q && typeof q === "object" && !seen.has(q)) {
              seen.add(q);
              flat.push(q);
            }
          });
        } else if (Array.isArray(entry.sections)) {
          collect(entry.sections);
        } else if (!seen.has(entry)) {
          seen.add(entry);
          flat.push(entry);
        }
      });
      return;
    }

    if (typeof parsed === "object") {
      if (Array.isArray(parsed.sections)) collect(parsed.sections);
      if (Array.isArray(parsed.questions)) collect(parsed.questions);
    }
  };

  for (const c of candidates) {
    collect(c);
    if (flat.length > 0) break;
  }

  return flat;
}

function resolveMediaMapFromSource(source: any): Record<string, string> {
  const merged: Record<string, string> = {};
  if (!source || typeof source !== "object") return merged;

  const assignMap = (raw: unknown) => {
    const parsed = safeParseJson<Record<string, string>>(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      Object.assign(merged, parsed);
    }
  };

  assignMap(source?.media_map);
  assignMap(source?.mediaMap);

  const parsedData = safeParseJson<any>(source?.data);
  if (parsedData && typeof parsedData === "object") {
    if (!Array.isArray(parsedData)) {
      assignMap(parsedData.media_map);
      assignMap(parsedData.mediaMap);
      if (Array.isArray(parsedData.sections)) {
        parsedData.sections.forEach((sec: any) => {
          assignMap(sec?.media_map);
          assignMap(sec?.mediaMap);
        });
      }
    } else {
      parsedData.forEach((entry: any) => {
        assignMap(entry?.media_map);
        assignMap(entry?.mediaMap);
      });
    }
  }

  const parsedSections = safeParseJson<any>(source?.sections);
  if (Array.isArray(parsedSections)) {
    parsedSections.forEach((sec: any) => {
      assignMap(sec?.media_map);
      assignMap(sec?.mediaMap);
    });
  }

  return merged;
}

function extractOptionsForLessonFallback(q: any): { key: string; textHtml: string }[] | undefined {
  const raw = q?.options ?? q?.choices ?? q?.answers;
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const letters = ["A", "B", "C", "D", "E", "F"];
  const list = raw
    .map((opt: any, idx: number) => {
      if (typeof opt === "string") {
        return { key: letters[idx] || String(idx + 1), textHtml: opt };
      }
      if (opt && typeof opt === "object") {
        const key = String(opt.key ?? opt.label ?? opt.id ?? letters[idx] ?? idx + 1).trim();
        const textHtml = String(
          opt.textHtml ?? opt.text_html ?? opt.content ?? opt.text ?? opt.html ?? ""
        ).trim();
        return textHtml ? { key, textHtml } : null;
      }
      return null;
    })
    .filter((x): x is { key: string; textHtml: string } => Boolean(x));
  return list.length > 0 ? list : undefined;
}

function resolveAiLessonsFromSource(source: any): AiQuestionLesson[] | undefined {
  if (!source || typeof source !== "object") return undefined;

  const flatQuestions = extractFlatQuestionsFromSource(source);
  const questionById = new Map<string, any>();
  flatQuestions.forEach((q: any) => {
    const id = String(q?.id ?? "").trim();
    if (id && !questionById.has(id)) questionById.set(id, q);
  });

  const extracted: { order: number; lesson: AiQuestionLesson }[] = [];
  const seenIds = new Set<string>();

  const normalizeLessonRecord = (
    rawCandidate: unknown,
    fallbackNumber: number,
    fallbackId?: string,
    questionObj?: any
  ): AiQuestionLesson | null => {
    const rawLesson = safeParseJson<any>(rawCandidate);
    if (!rawLesson || typeof rawLesson !== "object") return null;
    if (!Array.isArray(rawLesson.steps) || rawLesson.steps.length === 0) return null;

    const qId = String(
      rawLesson.questionId ?? rawLesson.question_id ?? questionObj?.id ?? fallbackId ?? `q-${fallbackNumber}`
    ).trim();
    const matchedQuestion = questionObj || questionById.get(qId);

    const qNum =
      Number(
        rawLesson.questionNumber ??
          rawLesson.question_number ??
          rawLesson.orderIndex ??
          rawLesson.order_index ??
          matchedQuestion?.questionNumber ??
          matchedQuestion?.question_number ??
          matchedQuestion?.orderIndex ??
          matchedQuestion?.order_index ??
          matchedQuestion?.number
      ) || fallbackNumber;

    const fallbackPrompt = String(
      matchedQuestion?.prompt_html ??
        matchedQuestion?.content ??
        matchedQuestion?.question_html ??
        matchedQuestion?.question ??
        matchedQuestion?.promptHtml ??
        matchedQuestion?.prompt ??
        matchedQuestion?.text ??
        ""
    ).trim();

    const fallbackOptions = extractOptionsForLessonFallback(matchedQuestion);
    const fallbackCorrect = String(
      matchedQuestion?.correctAnswer ??
        matchedQuestion?.correct_answer ??
        matchedQuestion?.answer ??
        matchedQuestion?.correct ??
        matchedQuestion?.key ??
        ""
    ).trim();
    const fallbackImageUrl = String(
      matchedQuestion?.imageUrl ?? matchedQuestion?.image_url ?? matchedQuestion?.image ?? ""
    ).trim();

    let cursor = 0;
    const normalizedSteps = rawLesson.steps.map((st: any, sIdx: number) => {
      const rawStart = Number(st?.startMs ?? st?.start_ms);
      const rawEnd = Number(st?.endMs ?? st?.end_ms);
      const startMs = Number.isFinite(rawStart) && rawStart >= 0 ? rawStart : cursor;
      const endMs = Number.isFinite(rawEnd) && rawEnd > startMs ? rawEnd : startMs + 3500;
      cursor = Math.max(cursor, endMs);

      const boardLines = Array.isArray(st?.boardLines)
        ? st.boardLines.map((l: unknown) => String(l ?? "").trim()).filter(Boolean)
        : undefined;
      const boardLatex =
        typeof st?.boardLatex === "string" && st.boardLatex.trim()
          ? st.boardLatex
          : boardLines && boardLines.length > 0
            ? boardLines.join("\n")
            : "";
      const boardTitle = String(st?.boardTitle ?? st?.title ?? "").trim() || undefined;
      const highlightParts = Array.isArray(st?.highlightParts)
        ? st.highlightParts.map((x: unknown) => String(x || "").trim()).filter(Boolean)
        : undefined;
      const highlightDiagramIds = Array.isArray(st?.highlightDiagramIds)
        ? st.highlightDiagramIds
        : highlightParts;

      return {
        ...st,
        stepIndex: typeof st?.stepIndex === "number" ? st.stepIndex : sIdx,
        startMs,
        endMs,
        title: st?.title ?? boardTitle,
        boardTitle,
        boardLines,
        boardLatex,
        speech: String(st?.speech ?? ""),
        highlightParts,
        highlightDiagramIds,
        highlightLabels: Array.isArray(st?.highlightLabels) ? st.highlightLabels : undefined
      };
    });

    const maxStepEnd = normalizedSteps.reduce(
      (acc: number, st: any) => Math.max(acc, Number(st?.endMs) || 0),
      0
    );
    const totalDurationMs =
      Number(rawLesson.totalDurationMs ?? rawLesson.total_duration_ms ?? rawLesson.durationMs) ||
      Math.max(3000, maxStepEnd);

    const existingDiagram = rawLesson.diagram;
    const resolvedDiagram = existingDiagram
      ? existingDiagram
      : fallbackImageUrl
        ? {
            type: "image_overlay",
            baseImageUrl: fallbackImageUrl,
            elements: [],
            ...(rawLesson.mathScene ? { mathScene: rawLesson.mathScene } : {})
          }
        : undefined;

    return {
      ...rawLesson,
      questionId: qId,
      questionNumber: qNum,
      orderIndex: Number(rawLesson.orderIndex) || qNum,
      questionLabel: String(
        rawLesson.questionLabel || rawLesson.question_label || `Câu ${qNum}`
      ).trim(),
      promptHtml: String(rawLesson.promptHtml || rawLesson.prompt_html || fallbackPrompt),
      options:
        Array.isArray(rawLesson.options) && rawLesson.options.length > 0
          ? rawLesson.options
          : fallbackOptions,
      correctAnswer: String(rawLesson.correctAnswer || fallbackCorrect).trim() || undefined,
      durationMs: totalDurationMs,
      totalDurationMs,
      customSvg:
        typeof rawLesson.customSvg === "string" && rawLesson.customSvg.trim()
          ? rawLesson.customSvg.trim()
          : undefined,
      mathScene: rawLesson.mathScene ?? existingDiagram?.mathScene,
      caption:
        typeof rawLesson.caption === "string" && rawLesson.caption.trim()
          ? rawLesson.caption.trim()
          : undefined,
      diagram: resolvedDiagram,
      steps: normalizedSteps
    } as AiQuestionLesson;
  };

  flatQuestions.forEach((q: any, idx: number) => {
    const rawLesson = q?.ai_lesson ?? q?.aiLesson;
    const normalized = normalizeLessonRecord(rawLesson, idx + 1, q?.id, q);
    if (!normalized || seenIds.has(normalized.questionId)) return;

    const sortOrder =
      typeof q?.order_index === "number"
        ? q.order_index
        : typeof q?.orderIndex === "number"
          ? q.orderIndex
          : normalized.questionNumber;

    seenIds.add(normalized.questionId);
    extracted.push({ order: sortOrder, lesson: normalized });
  });

  if (extracted.length > 0) {
    extracted.sort((a, b) => a.order - b.order);
    return extracted.map((x) => x.lesson);
  }

  const parsedTop = safeParseJson<any>(
    source?.aiLessons ??
      source?.ai_lessons ??
      source?.lessonPack?.lessons ??
      source?.lesson_pack?.lessons
  );
  if (Array.isArray(parsedTop) && parsedTop.length > 0) {
    const list: AiQuestionLesson[] = [];
    parsedTop.forEach((item, idx) => {
      const normalized = normalizeLessonRecord(item, idx + 1);
      if (normalized && !seenIds.has(normalized.questionId)) {
        seenIds.add(normalized.questionId);
        list.push(normalized);
      }
    });
    if (list.length > 0) {
      list.sort((a, b) => a.questionNumber - b.questionNumber);
      return list;
    }
  } else if (parsedTop && typeof parsedTop === "object") {
    const list: AiQuestionLesson[] = [];
    Object.entries(parsedTop).forEach(([key, val], idx) => {
      const normalized = normalizeLessonRecord(val, idx + 1, key);
      if (normalized && !seenIds.has(normalized.questionId)) {
        seenIds.add(normalized.questionId);
        list.push(normalized);
      }
    });
    if (list.length > 0) {
      list.sort((a, b) => a.questionNumber - b.questionNumber);
      return list;
    }
  }

  return undefined;
}

function normalizeAnswerValue(v: any): string {
  if (v === undefined || v === null) return "";
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
    return String(v).trim().toUpperCase();
  }
  try {
    return JSON.stringify(v).toUpperCase();
  } catch {
    return "";
  }
}

function computeWrongQuestionNumbersForSource(examObj: any, attempt: any): number[] | undefined {
  if (!attempt || !examObj) return undefined;

  if (attempt?.omr_raw_data) {
    try {
      const graded = gradeOMRSubmission(attempt.omr_raw_data, examObj);
      if (Array.isArray(graded?.questionDetails) && graded.questionDetails.length > 0) {
        return graded.questionDetails
          .filter((d) => d.status !== "correct")
          .map((d) => Number(d.questionOrder))
          .filter((n) => !isNaN(n) && n > 0);
      }
    } catch {}
  }

  const questions = extractFlatQuestionsFromSource(examObj);
  if (questions.length === 0) return undefined;

  const answers = safeParseJson<any>(
    attempt?.answers ?? attempt?.studentAnswers ?? attempt?.student_answers
  );
  if (!answers || typeof answers !== "object") return undefined;

  const wrong: number[] = [];
  let comparable = 0;

  questions.forEach((q: any, idx: number) => {
    const number =
      Number(
        q?.ai_lesson?.questionNumber ??
          q?.aiLesson?.questionNumber ??
          q?.questionNumber ??
          q?.question_number ??
          q?.number
      ) || idx + 1;
    const correct = normalizeAnswerValue(
      q?.correctAnswer ?? q?.correct_answer ?? q?.answer ?? q?.correct ?? q?.key
    );
    if (!correct) return;

    let studentRaw: any;
    if (Array.isArray(answers)) {
      const entry = answers[idx];
      studentRaw =
        entry && typeof entry === "object" && !Array.isArray(entry)
          ? entry.answer ?? entry.selected ?? entry.value
          : entry;
    } else {
      studentRaw =
        answers[q?.id] ??
        answers[String(q?.id)] ??
        answers[number] ??
        answers[String(number)] ??
        answers[idx];
    }

    comparable += 1;
    if (normalizeAnswerValue(studentRaw) !== correct) wrong.push(number);
  });

  return comparable > 0 ? wrong : undefined;
}

function getQuizLookupKey(item: any, prefix: string, idx: number): string {
  const id = String(item?.quiz_id || item?.exam_id || item?.id || "").trim();
  return id ? `${prefix}:${id}` : `${prefix}:idx_${idx}`;
}

function AiMathRenderer({ content }: { content: string }) {
  if (!content) return null;

  let text = String(content).normalize("NFC");
  text = text.replace(/\\\[([\s\S]*?)\\\]/g, (_, m) => `$$${m}$$`);
  text = text.replace(/\\\(([\s\S]*?)\\\)/g, (_, m) => `$${m}$`);

  const parts = text.split(/(\$\$[\s\S]*?\$\$|\$[^\$]+?\$)/g);

  return (
    <span className="block text-[13px] font-normal leading-[1.65] text-slate-800 [&_.katex]:text-[1.03em] [&_.katex]:font-normal [&_.katex]:text-slate-800 [&_.katex-display]:my-1.5">
      {parts.map((part, idx) => {
        if (!part) return null;

        if (part.startsWith("$")) {
          const isBlock = part.startsWith("$$");
          const rawMath = sanitizeAiLatex(
            isBlock ? part.slice(2, -2).trim() : part.slice(1, -1).trim()
          );
          if (!rawMath) return null;

          if (!isBlock && /^[+-]?\d+(?:[.,]\d+)?$/.test(rawMath)) {
            return <span key={idx}>{rawMath}</span>;
          }

          const needsDisplaySize =
            !isBlock &&
            !rawMath.startsWith("\\displaystyle") &&
            /(?:\\frac|\\int|\\sum|\\lim|\\prod)(?![a-zA-Z])/.test(rawMath);
          const math = needsDisplaySize ? `\\displaystyle ${rawMath}` : rawMath;

          try {
            return (
              <span
                key={idx}
                className={
                  isBlock
                    ? "block my-1.5 text-center overflow-x-auto custom-scrollbar font-normal"
                    : "inline align-baseline px-0.5 font-normal"
                }
                dangerouslySetInnerHTML={{
                  __html: katex.renderToString(math, {
                    displayMode: isBlock,
                    throwOnError: false
                  })
                }}
              />
            );
          } catch {
            return (
              <span key={idx} className="italic text-[#1D4ED8] px-0.5">
                {rawMath}
              </span>
            );
          }
        }

        const boldSegments = part.split(/(\*\*[^*]+\*\*)/g);
        return (
          <span key={idx} className="whitespace-pre-line">
            {boldSegments.map((seg, sIdx) => {
              if (seg.startsWith("**") && seg.endsWith("**") && seg.length > 4) {
                return (
                  <strong key={sIdx} className="font-semibold text-slate-900">
                    {seg.slice(2, -2)}
                  </strong>
                );
              }
              return <React.Fragment key={sIdx}>{seg}</React.Fragment>;
            })}
          </span>
        );
      })}
    </span>
  );
}

export function LessonWorkspaceView({
  lesson,
  profile,
  onBackToCatalog,
  onStartQuiz
}: LessonWorkspaceViewProps) {
  const allVideos: any[] = useMemo(
    () => (Array.isArray(lesson?.video_list) ? lesson.video_list : []),
    [lesson?.video_list]
  );

  const lectureVideos = useMemo(() => {
    return allVideos.filter((v) => !v?.type || v.type === "lecture");
  }, [allVideos]);

  const homeworkSolutionVideos = useMemo(() => {
    return allVideos.filter((v) => v?.type === "homework_solution");
  }, [allVideos]);

  // Tách BTVN thành 2 nhóm rõ ràng: Đề làm trực tuyến/OMR & File đề tải về (PDF/Drive)
  const { quizHomeworks, driveHomeworks } = useMemo(() => {
    const allHw = Array.isArray(lesson?.homework_files) ? lesson.homework_files : [];
    const quizList: any[] = [];
    const driveList: any[] = [];

    allHw.forEach((hw: any) => {
      if (!hw) return;
      const isDrive = hw.is_drive_file === true || hw.is_quiz === false;
      if (isDrive) driveList.push(hw);
      else quizList.push(hw);
    });

    return { quizHomeworks: quizList, driveHomeworks: driveList };
  }, [lesson?.homework_files]);

  // Tách Đề kiểm tra định kỳ thành 2 nhóm rõ ràng: Đề làm trực tuyến & File đề tải về (PDF/Drive)
  const { quizTests, driveTests } = useMemo(() => {
    const allTests = Array.isArray(lesson?.test_quizzes) ? lesson.test_quizzes : [];
    const quizList: any[] = [];
    const driveList: any[] = [];

    allTests.forEach((test: any) => {
      if (!test) return;
      const isDrive = test.is_drive_file === true || test.is_quiz === false;
      if (isDrive) driveList.push(test);
      else quizList.push(test);
    });

    return { quizTests: quizList, driveTests: driveList };
  }, [lesson?.test_quizzes]);

  // Nạp dữ liệu đề/BTVN thật (chứa ai_lesson) từ Supabase nếu lesson chỉ giữ bản tham chiếu rút gọn
  const [hydratedAiRecords, setHydratedAiRecords] = useState<Record<string, any>>({});
  const [activeAiBundleKey, setActiveAiBundleKey] = useState<string>("");
  const [targetAiQuestionNumber, setTargetAiQuestionNumber] = useState<number | null>(null);
  const [playerJumpKey, setPlayerJumpKey] = useState<number>(0);
  const playerSectionRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    setHydratedAiRecords({});

    const hydrateAiData = async () => {
      const nextMap: Record<string, any> = {};

      const hwTargets: Array<{ key: string; id: string; title: string }> = [];
      quizHomeworks.forEach((hw, idx) => {
        const key = getQuizLookupKey(hw, "hw", idx);
        const localObj = resolveCompleteExamObject(hw) || hw;
        const localLessons = resolveAiLessonsFromSource(localObj);
        if (localLessons && localLessons.length > 0) {
          nextMap[key] = localObj;
          return;
        }
        const id = String(hw?.quiz_id || hw?.exam_id || hw?.id || "").trim();
        const title = String(hw?.title || "").trim();
        if (id || title) hwTargets.push({ key, id, title });
      });

      const testTargets: Array<{ key: string; id: string; title: string }> = [];
      quizTests.forEach((test, idx) => {
        const key = getQuizLookupKey(test, "test", idx);
        const localObj = resolveCompleteExamObject(test) || test;
        const localLessons = resolveAiLessonsFromSource(localObj);
        if (localLessons && localLessons.length > 0) {
          nextMap[key] = localObj;
          return;
        }
        const id = String(test?.quiz_id || test?.exam_id || test?.id || "").trim();
        const title = String(test?.title || "").trim();
        if (id || title) testTargets.push({ key, id, title });
      });

      // 1. Nạp từ bảng homeworks (tối ưu Egress: chỉ lấy các cột cần thiết, không select("*"))
      try {
        const hwIds = hwTargets.map((t) => t.id).filter(Boolean);
        const lessonId = String(lesson?.id || "").trim();
        if (hwIds.length > 0 || lessonId) {
          const orParts: string[] = [];
          if (lessonId) orParts.push(`lesson_id.eq.${lessonId}`);
          hwIds.forEach((id) => {
            orParts.push(`id.eq.${id}`);
            orParts.push(`lesson_id.eq.${id}`);
          });

          const { data: hwRows } = await supabase
            .from("homeworks")
            .select("id, lesson_id, title, data, sections, media_map, duration_minutes")
            .or(orParts.join(","))
            .limit(12);

          if (Array.isArray(hwRows)) {
            hwRows.forEach((row: any, rIdx: number) => {
              const matchedTarget = hwTargets.find(
                (t) =>
                  (t.id && (String(row.id) === t.id || String(row.lesson_id) === t.id)) ||
                  (t.title &&
                    String(row.title || "")
                      .trim()
                      .toLowerCase() === t.title.toLowerCase())
              );
              const k = matchedTarget ? matchedTarget.key : `hw_db:${row.id || rIdx}`;
              nextMap[k] = row;
            });
          }
        }
      } catch (err) {
        console.warn("[LessonWorkspaceView] Không nạp được dữ liệu bài giảng AI từ homeworks:", err);
      }

      // 2. Nạp từ bảng practice_exams cho các đề kiểm tra định kỳ chưa có sẵn data local
      try {
        const testIds = testTargets.map((t) => t.id).filter(Boolean);
        if (testIds.length > 0) {
          const { data: examRows } = await supabase
            .from("practice_exams")
            .select("id, title, data, media_map, duration_minutes")
            .in("id", testIds)
            .limit(12);

          if (Array.isArray(examRows)) {
            examRows.forEach((row: any) => {
              const matchedTarget = testTargets.find((t) => t.id && String(row.id) === t.id);
              if (matchedTarget) {
                nextMap[matchedTarget.key] = row;
              }
            });
          }
        }
      } catch (err) {
        console.warn(
          "[LessonWorkspaceView] Không nạp được dữ liệu bài giảng AI từ practice_exams:",
          err
        );
      }
// 3. Dự phòng: Nếu chính `lesson` đang mở là 1 đề trong `practice_exams` (mở từ Kho luyện đề)
      //    mà prop `lesson` chưa có sẵn `ai_lesson` trong `data`
      try {
        const currentId = String(lesson?.id || lesson?.exam_id || lesson?.quiz_id || "").trim();
        const rootHasAi = resolveAiLessonsFromSource(lesson);
        if (currentId && (!rootHasAi || rootHasAi.length === 0)) {
          const { data: selfExamRow } = await supabase
            .from("practice_exams")
            .select("id, title, data, media_map, duration_minutes")
            .eq("id", currentId)
            .maybeSingle();

          if (selfExamRow) {
            nextMap[`hw_db:${selfExamRow.id}`] = selfExamRow;
          }
        }
      } catch (err) {
        console.warn("[LessonWorkspaceView] Không nạp được bài giảng AI từ chính practice_exams:", err);
      }
      if (!cancelled && Object.keys(nextMap).length > 0) {
        setHydratedAiRecords(nextMap);
      }
    };

    hydrateAiData();
    return () => {
      cancelled = true;
    };
  }, [lesson?.id, quizHomeworks, quizTests]);

  // Tổng hợp tất cả bộ bài giảng AI thật có trong buổi học (lesson gốc + BTVN + Đề kiểm tra)
  const aiLessonBundles = useMemo<ResolvedAiBundle[]>(() => {
    const bundles: ResolvedAiBundle[] = [];
    const seenKeys = new Set<string>();
    const rootMedia = resolveMediaMapFromSource(lesson);

    const pushBundle = (
      key: string,
      title: string,
      examObj: any,
      quizItem?: any
    ) => {
      if (seenKeys.has(key) || !examObj) return;
      const lessons = resolveAiLessonsFromSource(examObj);
      if (!lessons || lessons.length === 0) return;
      seenKeys.add(key);
      bundles.push({
        key,
        title: String(title || examObj?.title || lesson?.title || "Bài giảng AI").trim(),
        examObj,
        lessons,
        mediaMap: { ...rootMedia, ...resolveMediaMapFromSource(examObj) },
        quizItem
      });
    };

    // 1. Kiểm tra trực tiếp trên đối tượng `lesson` (nếu lesson gắn sẵn aiLessons / ai_lessons / sections)
    pushBundle("lesson_root", lesson?.title || "Bài giảng AI của buổi học", lesson);

    // 2. Gom từ từng BTVN (ưu tiên bản đã hydrate từ Supabase / localStorage)
    quizHomeworks.forEach((hw, idx) => {
      const key = getQuizLookupKey(hw, "hw", idx);
      const localResolved = resolveCompleteExamObject(hw) || hw;
      const hydrated = hydratedAiRecords[key];
      const mergedObj = hydrated ? { ...localResolved, ...hydrated } : localResolved;
      pushBundle(key, hw?.title || hydrated?.title || `BTVN Phần ${idx + 1}`, mergedObj, hw);
    });

    // 3. Gom từ từng Đề kiểm tra định kỳ
    quizTests.forEach((test, idx) => {
      const key = getQuizLookupKey(test, "test", idx);
      const localResolved = resolveCompleteExamObject(test) || test;
      const hydrated = hydratedAiRecords[key];
      const mergedObj = hydrated ? { ...localResolved, ...hydrated } : localResolved;
      pushBundle(
        key,
        test?.title || hydrated?.title || `Đề kiểm tra ${idx + 1}`,
        mergedObj,
        test
      );
    });

    // 4. Các bản ghi `homeworks` liên kết trực tiếp qua `lesson_id` chưa nằm trong `homework_files`
    Object.entries(hydratedAiRecords).forEach(([key, row]) => {
      if (key.startsWith("hw_db:")) {
        pushBundle(key, row?.title || lesson?.title || "Bài tập về nhà", row, row);
      }
    });

    return bundles;
  }, [lesson, quizHomeworks, quizTests, hydratedAiRecords]);

  useEffect(() => {
    if (aiLessonBundles.length === 0) {
      setActiveAiBundleKey("");
    } else if (!aiLessonBundles.some((b) => b.key === activeAiBundleKey)) {
      setActiveAiBundleKey(aiLessonBundles[0].key);
    }
  }, [aiLessonBundles, activeAiBundleKey]);

  const activeAiBundle = useMemo(
    () =>
      aiLessonBundles.find((b) => b.key === activeAiBundleKey) ||
      aiLessonBundles[0] ||
      null,
    [aiLessonBundles, activeAiBundleKey]
  );

  const realAiLessons = activeAiBundle?.lessons ?? [];
  const hasRealAiLessons = realAiLessons.length > 0;
  const totalRealAiQuestions = useMemo(
    () => aiLessonBundles.reduce((sum, b) => sum + b.lessons.length, 0),
    [aiLessonBundles]
  );
  const activeAiMediaMap = useMemo<Record<string, string>>(
    () => activeAiBundle?.mediaMap || resolveMediaMapFromSource(lesson),
    [activeAiBundle, lesson]
  );

  const [videoTab, setVideoTab] = useState<"lecture" | "ai_board" | "homework_solution">(() => {
    if (lectureVideos.length > 0) return "lecture";
    if (homeworkSolutionVideos.length > 0) return "homework_solution";
    return "ai_board";
  });
  const [selectedLectureIdx, setSelectedLectureIdx] = useState<number>(0);
  const [selectedSolutionIdx, setSelectedSolutionIdx] = useState<number>(0);
  const userPickedTabRef = useRef<boolean>(false);

  const handleSelectVideoTab = useCallback(
    (tab: "lecture" | "ai_board" | "homework_solution") => {
      userPickedTabRef.current = true;
      setVideoTab(tab);
    },
    []
  );

  // TRỢ GIẢNG AI (VIDEO_QA) STATE & REFS
  const [isAiDrawerOpen, setIsAiDrawerOpen] = useState<boolean>(false);
  const [aiMessages, setAiMessages] = useState<VideoAiMessage[]>([]);
  const [aiInputText, setAiInputText] = useState<string>("");
  const [aiDraftImageBase64, setAiDraftImageBase64] = useState<string | null>(null);
  const [isAiLoading, setIsAiLoading] = useState<boolean>(false);
  const aiFileInputRef = useRef<HTMLInputElement | null>(null);
  const aiChatEndRef = useRef<HTMLDivElement | null>(null);

  // Đặt lại cờ chọn tab thủ công khi chuyển sang bài học khác
  useEffect(() => {
    userPickedTabRef.current = false;
    setSelectedLectureIdx(0);
    setSelectedSolutionIdx(0);
  }, [lesson?.id]);

  // Tự động chọn tab mặc định phù hợp (chỉ khi học sinh chưa tự tay chuyển tab)
  useEffect(() => {
    if (userPickedTabRef.current) return;
    if (lectureVideos.length > 0) {
      setVideoTab("lecture");
    } else if (hasRealAiLessons) {
      setVideoTab("ai_board");
    } else if (homeworkSolutionVideos.length > 0) {
      setVideoTab("homework_solution");
    } else {
      setVideoTab("ai_board");
    }
  }, [lesson?.id, lectureVideos.length, homeworkSolutionVideos.length, hasRealAiLessons]);

  const [selectedQuizForEntry, setSelectedQuizForEntry] = useState<any | null>(null);
  const [isEntryHomework, setIsEntryHomework] = useState<boolean>(false);
  const [isEntryModalOpen, setIsEntryModalOpen] = useState<boolean>(false);
  const [isResolvingExam, setIsResolvingExam] = useState<boolean>(false);

  const [activeDigitalExam, setActiveDigitalExam] = useState<any | null>(null);
  const [activePaperScanExam, setActivePaperScanExam] = useState<any | null>(null);
  const [reviewingPaperAttempt, setReviewingPaperAttempt] = useState<{
    attempt: ExamAttempt;
    exam: any;
  } | null>(null);

  // Lưu trữ danh sách các lượt nộp bài (bao gồm cả Web và Giấy) để đồng bộ tiến độ hoàn thành
  const [studentAttempts, setStudentAttempts] = useState<any[]>([]);

  // Số báo danh tự động của học sinh (đồng bộ 100% với Bảng SBD Lớp của Admin)
  const [studentAutoSbd, setStudentAutoSbd] = useState<string>(() =>
    formatStudentAutoSBD(profile)
  );

  const loadStudentAttemptsFromStorage = useCallback(() => {
    if (typeof window === "undefined") return;
    try {
      const raw = localStorage.getItem("edunexus_attempts");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          setStudentAttempts(parsed);
        }
      }
    } catch {}
  }, []);

  useEffect(() => {
    loadStudentAttemptsFromStorage();
    if (typeof window !== "undefined") {
      window.addEventListener("storage", loadStudentAttemptsFromStorage);
      return () => window.removeEventListener("storage", loadStudentAttemptsFromStorage);
    }
  }, [loadStudentAttemptsFromStorage]);

  useEffect(() => {
    if (profile?.student_code) {
      setStudentAutoSbd(
        String(profile.student_code).replace(/\D/g, "").padStart(6, "0").slice(-6)
      );
    } else {
      setStudentAutoSbd(formatStudentAutoSBD(profile));
    }
  }, [profile]);

  const fallbackProfile: Profile = useMemo(() => {
    if (profile) return profile;
    return {
      id: "student-guest",
      username: "student",
      full_name: "Học sinh",
      role: "student",
      grade: "Lớp 12",
      school: "THPT"
    } as Profile;
  }, [profile]);

  // Tìm lượt nộp điểm cao nhất của học sinh cho 1 BTVN hoặc Đề KT cụ thể
  const findBestAttemptForQuizItem = useCallback(
    (quizItem: any) => {
      if (!quizItem || studentAttempts.length === 0) return null;
      const qId = String(quizItem.id || quizItem.quiz_id || quizItem.exam_id || "")
        .trim()
        .toLowerCase();
      const qTitle = String(quizItem.title || "").trim().toLowerCase();
      const stuId = String(fallbackProfile.id || "").trim().toLowerCase();
      const stuName = String(fallbackProfile.full_name || "").trim().toLowerCase();

      const matching = studentAttempts.filter((a: any) => {
        if (!a) return false;
        const aStuId = String(a.studentId || a.student_id || a.user_id || "").trim().toLowerCase();
        const aStuName = String(a.studentName || a.student_name || a.full_name || "")
          .trim()
          .toLowerCase();
        const isMyAttempt =
          (stuId && aStuId === stuId) ||
          (stuName && aStuName === stuName) ||
          aStuId.includes(stuId);
        if (!isMyAttempt) return false;

        const aQId = String(a.quizId || a.quiz_id || a.exam_id || "").trim().toLowerCase();
        const aQTitle = String(a.examTitle || a.quizTitle || a.title || "").trim().toLowerCase();
        return (qId && aQId === qId) || (qTitle && aQTitle === qTitle);
      });

      if (matching.length === 0) return null;
      return matching.reduce((best, cur) =>
        Number(cur.score ?? cur.points ?? 0) >= Number(best.score ?? best.points ?? 0) ? cur : best
      );
    },
    [studentAttempts, fallbackProfile]
  );

  // Tính danh sách câu làm sai của học sinh cho bộ bài giảng AI đang mở (để bật lọc "Chỉ phát câu làm sai")
  const activeAiWrongNumbers = useMemo(() => {
    if (!activeAiBundle) return undefined;
    const bestAttempt = findBestAttemptForQuizItem(
      activeAiBundle.quizItem || activeAiBundle.examObj
    );
    return computeWrongQuestionNumbersForSource(activeAiBundle.examObj, bestAttempt);
  }, [activeAiBundle, findBestAttemptForQuizItem]);

  const wrongQuestionsWithAi = useMemo(() => {
    if (
      !realAiLessons ||
      realAiLessons.length === 0 ||
      !activeAiWrongNumbers ||
      activeAiWrongNumbers.length === 0
    ) {
      return [] as AiQuestionLesson[];
    }
    const wrongSet = new Set(activeAiWrongNumbers);
    return realAiLessons.filter((l) => wrongSet.has(l.questionNumber));
  }, [realAiLessons, activeAiWrongNumbers]);

  const handleWatchAiQuestion = useCallback(
    (qNum: number, bundleKey?: string) => {
      setReviewingPaperAttempt(null);
      if (bundleKey) {
        setActiveAiBundleKey(bundleKey);
      }
      userPickedTabRef.current = true;
      setVideoTab("ai_board");
      setTargetAiQuestionNumber(qNum);
      setPlayerJumpKey((k) => k + 1);
    },
    []
  );

  useEffect(() => {
    if (playerJumpKey > 0 && !reviewingPaperAttempt) {
      const timer = setTimeout(() => {
        playerSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 80);
      return () => clearTimeout(timer);
    }
  }, [playerJumpKey, reviewingPaperAttempt]);

  const activeTabVideos = useMemo(() => {
    if (videoTab === "lecture") return lectureVideos;
    if (videoTab === "homework_solution") return homeworkSolutionVideos;
    return [];
  }, [videoTab, lectureVideos, homeworkSolutionVideos]);

  const currentPlayingVideo = useMemo(() => {
    if (videoTab === "lecture") {
      return lectureVideos[selectedLectureIdx] || lectureVideos[0] || null;
    }
    if (videoTab === "homework_solution") {
      return homeworkSolutionVideos[selectedSolutionIdx] || homeworkSolutionVideos[0] || null;
    }
    return null;
  }, [
    videoTab,
    lectureVideos,
    selectedLectureIdx,
    homeworkSolutionVideos,
    selectedSolutionIdx
  ]);

  const currentEmbedUrl = useMemo(() => {
    return currentPlayingVideo?.url ? getEmbedVideoUrl(currentPlayingVideo.url) : "";
  }, [currentPlayingVideo?.url]);

  // HỖ TRỢ DÁN ẢNH TRỰC TIẾP (CTRL + V / CMD + V) + TỰ ĐỘNG NÉN <= 1024px (JPEG 0.8)
  const attachCompressedImage = useCallback(async (fileOrBlob: Blob) => {
    try {
      const compressedDataUrl = await compressImageToJpegBase64(fileOrBlob, 1024, 0.8);
      setAiDraftImageBase64(compressedDataUrl);
    } catch (err) {
      console.warn("Lỗi nén ảnh đính kèm:", err);
    }
  }, []);

  const readClipboardImage = useCallback(
    (clipboardData: DataTransfer | null) => {
      if (!clipboardData?.items) return false;
      for (let i = 0; i < clipboardData.items.length; i++) {
        const item = clipboardData.items[i];
        if (item.type && item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (!file) continue;
          attachCompressedImage(file);
          return true;
        }
      }
      return false;
    },
    [attachCompressedImage]
  );

  useEffect(() => {
    if (!isAiDrawerOpen) return;
    const handleWindowPaste = (e: ClipboardEvent) => {
      const handled = readClipboardImage(e.clipboardData);
      if (handled) {
        e.preventDefault();
      }
    };
    window.addEventListener("paste", handleWindowPaste);
    return () => window.removeEventListener("paste", handleWindowPaste);
  }, [isAiDrawerOpen, readClipboardImage]);

  useEffect(() => {
    if (isAiDrawerOpen && aiChatEndRef.current) {
      aiChatEndRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [aiMessages.length, isAiDrawerOpen, isAiLoading]);

  const handleAiFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    attachCompressedImage(file);
    e.target.value = "";
  };

  // GỬI CÂU HỎI TỚI POST /api/ai-tutor VỚI MODE "VIDEO_QA"
  const handleSendAiPrompt = async (customPrompt?: string) => {
    const promptText = (customPrompt !== undefined ? customPrompt : aiInputText).trim();
    if ((!promptText && !aiDraftImageBase64) || isAiLoading) return;

    const attachedImg = aiDraftImageBase64;

    const userMsg: VideoAiMessage = {
      id: "vu-" + Date.now(),
      role: "user",
      text: promptText || "Nhờ Gia sư AI giải thích giúp đoạn bài giảng trong ảnh này.",
      imagePreview: attachedImg || undefined
    };

    const recentMessages = [...aiMessages.slice(-6), userMsg];

    if (customPrompt === undefined) setAiInputText("");
    setAiDraftImageBase64(null);
    setAiMessages((prev) => [...prev, userMsg]);
    setIsAiLoading(true);

    try {
      const res = await fetch("/api/ai-tutor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "VIDEO_QA",
          lessonTitle: lesson?.title || "Bài giảng video",
          questionText: `Học sinh đang xem "${currentPlayingVideo?.title || activeAiBundle?.title || lesson?.title || "Bài giảng"}".`,
          messages: recentMessages.map((m) => ({
            role: m.role === "assistant" ? "model" : "user",
            text: m.text
          })),
          imageBase64: attachedImg || undefined,
          imageMimeType: "image/jpeg"
        })
      });

      let replyText = "Gia sư AI đang tạm bận, em vui lòng thử gửi lại sau vài giây nhé.";
      if (res.ok) {
        const data = await res.json();
        replyText =
          data?.reply ||
          data?.message ||
          data?.answer ||
          data?.text ||
          "Em có thể nói rõ hơn bước biến đổi nào em đang thấy vướng không?";
      }

      setAiMessages((prev) => [
        ...prev,
        {
          id: "va-" + Date.now(),
          role: "assistant",
          text: replyText
        }
      ]);
    } catch {
      setAiMessages((prev) => [
        ...prev,
        {
          id: "va-" + Date.now(),
          role: "assistant",
          text: "Không thể kết nối tới Gia sư AI lúc này. Em kiểm tra lại mạng và thử lại nhé."
        }
      ]);
    } finally {
      setIsAiLoading(false);
    }
  };

  const lectureFiles = useMemo(
    () => (Array.isArray(lesson?.lecture_files) ? lesson.lecture_files : []),
    [lesson?.lecture_files]
  );
  const handwrittenNotes = useMemo(
    () => (Array.isArray(lesson?.handwritten_notes) ? lesson.handwritten_notes : []),
    [lesson?.handwritten_notes]
  );
  const extraResources = useMemo(
    () => (Array.isArray(lesson?.extra_resources) ? lesson.extra_resources : []),
    [lesson?.extra_resources]
  );

  const totalLearningDocsCount =
    lectureFiles.length +
    handwrittenNotes.length +
    extraResources.length +
    driveHomeworks.length +
    driveTests.length;

  /**
   * Nạp đầy đủ dữ liệu câu hỏi của đề thi / BTVN từ localStorage hoặc Supabase
   * Tối ưu Egress: chỉ kéo các trường cần thiết, không dùng select("*")
   */
  const resolveFullExamData = useCallback(async (rawQuizItem: any, isHw: boolean) => {
    if (!rawQuizItem) return null;

    const pickNonEmpty = (...cands: any[]) => {
      for (let c of cands) {
        if (!c) continue;
        if (typeof c === "string") {
          try {
            c = JSON.parse(c);
          } catch {
            continue;
          }
        }
        if (Array.isArray(c) && c.length > 0) return c;
      }
      return [];
    };

    const localResolved = resolveCompleteExamObject(rawQuizItem);
    const localQuestions = pickNonEmpty(
      localResolved?.sections,
      localResolved?.data,
      localResolved?.questions
    );

    if (localQuestions.length > 0) {
      return {
        ...localResolved,
        data: localQuestions,
        sections: localQuestions,
        is_homework: isHw
      };
    }

    const targetId = String(
      rawQuizItem.quiz_id || rawQuizItem.exam_id || rawQuizItem.id || ""
    ).trim();
    const targetTitle = String(rawQuizItem.title || "").trim();

    try {
      setIsResolvingExam(true);

      const targetTable = isHw ? "homeworks" : "practice_exams";
      const selectCols = isHw
        ? "id, lesson_id, title, data, sections, media_map, duration_minutes"
        : "id, title, data, media_map, duration_minutes";

      let dbRecord: any = null;

      if (targetId) {
        const filterStr = isHw
          ? `id.eq.${targetId},lesson_id.eq.${targetId}`
          : `id.eq.${targetId}`;

        const { data: byId } = await supabase
          .from(targetTable)
          .select(selectCols)
          .or(filterStr)
          .limit(1)
          .maybeSingle();

        if (byId) dbRecord = byId;
      }

      if (!dbRecord && targetTitle) {
        const { data: byTitle } = await supabase
          .from(targetTable)
          .select(selectCols)
          .ilike("title", `%${targetTitle}%`)
          .limit(1)
          .maybeSingle();

        if (byTitle) dbRecord = byTitle;
      }

      if (dbRecord) {
        const validSections = pickNonEmpty(dbRecord.sections, dbRecord.data);
        return {
          ...rawQuizItem,
          ...dbRecord,
          data: validSections,
          sections: validSections,
          is_homework: isHw
        };
      }
    } catch (err) {
      console.warn("Lỗi nạp dữ liệu đề thi:", err);
    } finally {
      setIsResolvingExam(false);
    }

    return {
      ...rawQuizItem,
      is_homework: isHw
    };
  }, []);

  const handleOpenExamEntry = async (quizItem: any, isHomeworkFlag: boolean) => {
    const resolved = await resolveFullExamData(quizItem, isHomeworkFlag);
    setSelectedQuizForEntry(resolved);
    setIsEntryHomework(isHomeworkFlag);
    setIsEntryModalOpen(true);
  };

  const handlePrintSheetForQuiz = async (quizItem: any, isHomeworkFlag: boolean) => {
    const resolved = await resolveFullExamData(quizItem, isHomeworkFlag);
    openPrintableDynamicAnswerSheet({
      ...resolved,
      examTitle:
        resolved?.title || (isHomeworkFlag ? "Bài tập về nhà" : "Đề kiểm tra định kỳ"),
      studentSbd: studentAutoSbd,
      studentName: fallbackProfile.full_name || ""
    });
  };

  const handlePaperScanCompleted = useCallback(
    (attemptRecord: ExamAttempt) => {
      const scannedExam = activePaperScanExam;
      setActivePaperScanExam(null);
      loadStudentAttemptsFromStorage();
      if (attemptRecord && scannedExam) {
        setReviewingPaperAttempt({
          attempt: attemptRecord,
          exam: scannedExam
        });
      }
    },
    [activePaperScanExam, loadStudentAttemptsFromStorage]
  );

  if (activeDigitalExam) {
    return (
      <DigitalAnswerSheetView
        exam={activeDigitalExam}
        profile={fallbackProfile}
        isHomework={isEntryHomework}
        onBack={() => setActiveDigitalExam(null)}
        onSubmitted={(attemptRecord) => {
          const targetEx = activeDigitalExam;
          setActiveDigitalExam(null);
          loadStudentAttemptsFromStorage();
          setReviewingPaperAttempt({
            attempt: attemptRecord,
            exam: targetEx
          });
        }}
      />
    );
  }

  if (reviewingPaperAttempt) {
    return (
      <PaperReviewView
        attempt={reviewingPaperAttempt.attempt}
        exam={reviewingPaperAttempt.exam}
        profile={fallbackProfile}
        onBack={() => setReviewingPaperAttempt(null)}
        onWatchAiQuestion={(qNum) => {
          const targetExamId = String(
            reviewingPaperAttempt.exam?.id ||
              reviewingPaperAttempt.exam?.quiz_id ||
              ""
          ).trim();
          const matchedBundle = aiLessonBundles.find(
            (b) =>
              (targetExamId &&
                (b.key.endsWith(`:${targetExamId}`) ||
                  String(b.examObj?.id || "") === targetExamId)) ||
              b.lessons.some((l) => l.questionNumber === qNum)
          );
          handleWatchAiQuestion(qNum, matchedBundle?.key);
        }}
      />
    );
  }

  const totalInteractiveQuizCount = quizHomeworks.length + quizTests.length;

  return (
    <div className="fixed inset-0 z-[100] bg-[#F1F5F9] antialiased text-slate-800 tracking-tight flex flex-col overflow-hidden">
      {/* 1. HEADER 3 PHẦN CÂN ĐỐI — TIÊU ĐỀ BÀI HỌC NỔI BẬT Ở CHÍNH GIỮA */}
      <header className="h-15 sm:h-16 bg-white border-b border-slate-200/90 flex items-center justify-between gap-3 px-3.5 sm:px-6 shrink-0 z-20">
        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={onBackToCatalog}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200/90 bg-white hover:bg-[#F8FAFC] transition text-xs font-semibold text-slate-700 cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5 text-slate-500" />
            <span>Quay lại</span>
          </button>
        </div>

        <div className="flex-1 text-center px-2 min-w-0">
          <div className="flex items-center justify-center gap-1.5 min-w-0">
            <SeasonalHeaderAccent />
            <h1
              className="text-base sm:text-lg font-bold text-slate-900 truncate"
              title={lesson?.title || "Chi tiết bài học"}
            >
              {lesson?.title || "Chi tiết bài học"}
            </h1>
          </div>
          <p className="text-[11px] font-medium text-slate-500 truncate mt-0.5">
            Chương trình học • {lesson?.format || "Zoom"} • {lesson?.duration || 45} phút
          </p>
        </div>

        <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
          {isResolvingExam && (
            <span className="hidden md:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-blue-50 text-[#1D4ED8] border border-blue-200 text-[11px] font-semibold">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              Đang nạp...
            </span>
          )}

          <button
            type="button"
            onClick={() => setIsAiDrawerOpen((prev) => !prev)}
            className={`inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg border text-xs font-semibold transition cursor-pointer ${
              isAiDrawerOpen
                ? "bg-[#1D4ED8] text-white border-[#1D4ED8]"
                : "bg-[#F8FAFC] hover:bg-blue-50/50 text-slate-700 hover:text-[#1D4ED8] border-slate-200/90"
            }`}
          >
            <Sparkles
              className={`w-3.5 h-3.5 ${isAiDrawerOpen ? "text-white" : "text-[#1D4ED8]"}`}
            />
            <span className="hidden sm:inline">Gia sư AI</span>
          </button>

          <div className="text-right hidden sm:block">
            <p className="text-xs font-semibold text-slate-800 leading-tight">
              {profile?.full_name || "Học sinh"}
            </p>
            <p className="text-[10px] font-medium text-slate-500 uppercase">
              {profile?.grade || "Lớp 12"} • SBD: {studentAutoSbd}
            </p>
          </div>
          <div className="w-8 h-8 rounded-full bg-[#1D4ED8] text-white flex items-center justify-center text-xs font-semibold">
            {profile?.full_name ? profile.full_name.charAt(0).toUpperCase() : "T"}
          </div>
        </div>
      </header>

      {/* 2. KHÔNG GIAN HỌC TẬP THEATER MODE (PLAYER FULL-WIDTH PHÍA TRÊN + 2 THẺ NGANG PHÍA DƯỚI) */}
      <main className="flex-1 overflow-y-auto custom-scrollbar p-3.5 sm:p-5 lg:p-6">
        <div className="max-w-7xl mx-auto space-y-5 text-left">
          {/* KHỐI TRÊN (THEATER MODE FULL-WIDTH): VIDEO LÝ THUYẾT / BẢNG GIẢNG AI / VIDEO CHỮA BTVN */}
          <div ref={playerSectionRef} className="w-full space-y-4">
            {/* Thanh chuyển chế độ xem 3 tab */}
            <div className="bg-white p-1 rounded-xl border border-slate-200/90 grid grid-cols-1 sm:grid-cols-3 gap-1.5">
              <button
                type="button"
                onClick={() => handleSelectVideoTab("lecture")}
                className={`py-2 px-3 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-2 cursor-pointer ${
                  videoTab === "lecture"
                    ? "bg-[#1D4ED8] text-white"
                    : "bg-white text-slate-600 hover:bg-[#F8FAFC] hover:text-slate-900"
                }`}
              >
                <Video className="w-3.5 h-3.5" />
                <span>Video Bài Giảng Lý Thuyết</span>
                <span
                  className={`px-1.5 py-0.2 rounded text-[10px] font-semibold ${
                    videoTab === "lecture"
                      ? "bg-white/20 text-white"
                      : "bg-slate-100 text-slate-600"
                  }`}
                >
                  {lectureVideos.length}
                </span>
              </button>

              <button
                type="button"
                onClick={() => handleSelectVideoTab("ai_board")}
                className={`py-2 px-3 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-2 cursor-pointer ${
                  videoTab === "ai_board"
                    ? "bg-[#1D4ED8] text-white"
                    : "bg-white text-slate-600 hover:bg-[#F8FAFC] hover:text-slate-900"
                }`}
              >
                <PenTool className="w-3.5 h-3.5" />
                <span>Bảng Giảng AI Từng Bước</span>
                <span
                  className={`px-1.5 py-0.2 rounded text-[10px] font-semibold ${
                    videoTab === "ai_board"
                      ? "bg-white/20 text-white"
                      : hasRealAiLessons
                        ? "bg-blue-50 text-[#1D4ED8]"
                        : "bg-slate-100 text-slate-600"
                  }`}
                >
                  {totalRealAiQuestions > 0 ? `${totalRealAiQuestions} câu` : "0 câu"}
                </span>
              </button>

              <button
                type="button"
                onClick={() => handleSelectVideoTab("homework_solution")}
                className={`py-2 px-3 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-2 cursor-pointer ${
                  videoTab === "homework_solution"
                    ? "bg-[#1D4ED8] text-white"
                    : "bg-white text-slate-600 hover:bg-[#F8FAFC] hover:text-slate-900"
                }`}
              >
                <Play className="w-3.5 h-3.5" />
                <span>Video Chữa Chi Tiết BTVN</span>
                <span
                  className={`px-1.5 py-0.2 rounded text-[10px] font-semibold ${
                    videoTab === "homework_solution"
                      ? "bg-white/20 text-white"
                      : "bg-slate-100 text-slate-600"
                  }`}
                >
                  {homeworkSolutionVideos.length}
                </span>
              </button>
            </div>

            {/* NỘI DUNG KHUNG TRÌNH PHÁT CHÍNH (FULL-WIDTH THEATER MODE) */}
            {videoTab === "ai_board" ? (
              hasRealAiLessons ? (
                <div className="w-full space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    {aiLessonBundles.length > 1 ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {aiLessonBundles.map((bundle) => {
                          const isActive = bundle.key === activeAiBundle?.key;
                          return (
                            <button
                              key={bundle.key}
                              type="button"
                              onClick={() => setActiveAiBundleKey(bundle.key)}
                              className={`px-2.5 py-1 rounded-lg border text-xs font-semibold transition cursor-pointer ${
                                isActive
                                  ? "bg-[#1D4ED8] text-white border-[#1D4ED8]"
                                  : "bg-white text-slate-700 border-slate-200/90 hover:bg-[#F8FAFC]"
                              }`}
                            >
                              {bundle.title} ({bundle.lessons.length} câu)
                            </button>
                          );
                        })}
                      </div>
                    ) : (
                      <div />
                    )}

                    <span className="inline-flex items-center px-2.5 py-1 rounded-lg bg-blue-50 border border-blue-200 text-[11px] font-semibold text-[#1D4ED8]">
                      {"Bài giảng AI: " + realAiLessons.length + " câu"}
                    </span>
                  </div>

                  <div className="w-full min-h-[480px] xl:min-h-[540px]">
                    <HomeworkVideoPlayer
                      examTitle={activeAiBundle?.title || lesson?.title || "Bài giảng AI"}
                      lessons={realAiLessons}
                      wrongQuestionNumbers={activeAiWrongNumbers}
                      mediaMap={activeAiMediaMap}
                      initialQuestionNumber={targetAiQuestionNumber ?? undefined}
                      jumpSignal={playerJumpKey}
                    />
                  </div>

                  {wrongQuestionsWithAi.length > 0 && (
                    <div className="bg-white p-4 rounded-xl border border-slate-200/90 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold uppercase tracking-wider text-slate-800">
                          {"Chữa nhanh các câu bạn làm sai (" + wrongQuestionsWithAi.length + " câu)"}
                        </span>
                        <span className="text-[11px] text-slate-500">
                          Bấm vào câu để nhảy thẳng đến lời giảng
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {wrongQuestionsWithAi.map((qLesson) => (
                          <button
                            key={qLesson.questionId}
                            type="button"
                            onClick={() => handleWatchAiQuestion(qLesson.questionNumber)}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition cursor-pointer ${
                              targetAiQuestionNumber === qLesson.questionNumber
                                ? "bg-[#1D4ED8] text-white border-[#1D4ED8]"
                                : "bg-[#F8FAFC] hover:bg-blue-50 text-slate-700 hover:text-[#1D4ED8] border-slate-200/90"
                            }`}
                          >
                            <Play className="w-3 h-3 fill-current" />
                            <span>{qLesson.questionLabel}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="bg-white border border-slate-200/90 rounded-xl py-10 px-6 flex flex-col sm:flex-row items-center gap-4 text-center sm:text-left">
                  <div className="w-11 h-11 rounded-xl bg-[#F8FAFC] border border-slate-200/90 text-[#1D4ED8] flex items-center justify-center shrink-0">
                    <PenTool className="w-5 h-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <h3 className="font-semibold text-sm text-slate-800">
                      Chưa có bài giảng bảng trắng AI
                    </h3>
                    <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                      Đề thi này chưa có video chữa bài AI. Bạn có thể xem tài liệu PDF hoặc video YouTube bên cạnh.
                    </p>
                  </div>
                  {(lectureVideos.length > 0 || homeworkSolutionVideos.length > 0) && (
                    <button
                      type="button"
                      onClick={() =>
                        handleSelectVideoTab(
                          lectureVideos.length > 0 ? "lecture" : "homework_solution"
                        )
                      }
                      className="px-3.5 py-2 rounded-lg bg-[#1D4ED8] hover:bg-blue-800 text-white text-xs font-semibold transition cursor-pointer shrink-0"
                    >
                      {lectureVideos.length > 0 ? "Xem video bài giảng" : "Xem video chữa BTVN"}
                    </button>
                  )}
                </div>
              )
            ) : currentEmbedUrl ? (
              <div className="space-y-2">
                <div className="aspect-video max-h-[600px] w-full mx-auto bg-black rounded-xl overflow-hidden border border-slate-200/90">
                  <iframe
                    src={currentEmbedUrl}
                    className="w-full h-full border-0"
                    allowFullScreen
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                    title={currentPlayingVideo?.title || "Video bài học"}
                  />
                </div>

                {/* Thanh thao tác nhỏ gọn ngay dưới khung video */}
                <div className="flex flex-wrap items-center justify-between gap-2 px-1">
                  <span className="text-[11px] text-slate-500 font-medium">
                    Cắt ảnh đoạn bài giảng (Win + Shift + S) rồi nhấn Ctrl + V dán vào khung chat
                  </span>
                  <button
                    type="button"
                    onClick={() => setIsAiDrawerOpen(true)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white hover:bg-blue-50/50 text-[#1D4ED8] border border-slate-200/90 text-xs font-semibold transition cursor-pointer shrink-0"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Hỏi Gia sư AI</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="bg-white border border-slate-200/90 rounded-xl py-8 px-6 flex flex-col sm:flex-row items-center gap-4 text-center sm:text-left">
                <div className="w-11 h-11 rounded-xl bg-[#F8FAFC] border border-slate-200/90 text-[#1D4ED8] flex items-center justify-center shrink-0">
                  {videoTab === "lecture" ? (
                    <Video className="w-5 h-5" />
                  ) : (
                    <PenTool className="w-5 h-5" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <h3 className="font-semibold text-sm text-slate-800">
                    {videoTab === "lecture"
                      ? "Chưa có video bài giảng lý thuyết"
                      : "Chưa có video chữa chi tiết bài tập về nhà"}
                  </h3>
                  <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                    {videoTab === "lecture"
                      ? "Nội dung video đang được giáo viên cập nhật. Bạn có thể chuyển sang Bảng giảng AI hoặc xem tài liệu và làm bài tập bên dưới."
                      : "Video chữa chi tiết BTVN sẽ hiển thị tại đây ngay khi giáo viên đăng tải."}
                  </p>
                </div>
                {hasRealAiLessons && (
                  <button
                    type="button"
                    onClick={() => handleSelectVideoTab("ai_board")}
                    className="px-3.5 py-2 rounded-lg bg-[#1D4ED8] hover:bg-blue-800 text-white text-xs font-semibold transition cursor-pointer shrink-0"
                  >
                    Mở Bảng giảng AI
                  </button>
                )}
              </div>
            )}

            {videoTab !== "ai_board" && activeTabVideos.length > 1 && (
              <div className="bg-white p-3.5 rounded-xl border border-slate-200/90 space-y-2">
                <h4 className="text-[10px] font-bold uppercase text-slate-400 tracking-wider flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5 text-slate-400" /> Danh sách các phần video (
                  {activeTabVideos.length})
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                  {activeTabVideos.map((vid, idx) => {
                    const isSelected =
                      (videoTab === "lecture" ? selectedLectureIdx : selectedSolutionIdx) === idx;
                    return (
                      <button
                        key={vid.id || idx}
                        type="button"
                        onClick={() => {
                          if (videoTab === "lecture") setSelectedLectureIdx(idx);
                          else setSelectedSolutionIdx(idx);
                        }}
                        className={`p-2.5 rounded-lg border text-left transition flex items-center justify-between gap-2 cursor-pointer ${
                          isSelected
                            ? "bg-blue-50 border-[#1D4ED8] text-[#1D4ED8]"
                            : "bg-[#F8FAFC] border-slate-200/90 hover:bg-slate-100 text-slate-700"
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <Play
                            className={`w-3 h-3 shrink-0 ${
                              isSelected ? "fill-current" : "text-slate-400"
                            }`}
                          />
                          <span className="text-xs font-semibold truncate">
                            {vid.title || `Phần ${idx + 1}`}
                          </span>
                        </div>
                        {isSelected && (
                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-white text-[#1D4ED8] border border-blue-200 shrink-0">
                            Đang phát
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Thông tin buổi học */}
            <div className="bg-white p-4 sm:p-5 rounded-xl border border-slate-200/90 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="px-2 py-0.5 rounded bg-[#F8FAFC] text-slate-700 border border-slate-200/90 text-[10px] font-semibold uppercase tracking-wider">
                    {lesson?.format || "Zoom"}
                  </span>
                  {lesson?.target_mode && (
                    <span className="px-2 py-0.5 rounded bg-[#F8FAFC] text-slate-700 border border-slate-200/90 text-[10px] font-semibold uppercase tracking-wider">
                      {lesson.target_mode === "online"
                        ? "Lớp Online"
                        : lesson.target_mode === "offline"
                          ? "Lớp Offline"
                          : "Toàn khóa"}
                    </span>
                  )}
                  <span className="text-xs text-slate-500 font-medium flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5 text-slate-400" /> {lesson?.duration || 45} phút
                  </span>
                </div>

                {videoTab !== "ai_board" && currentPlayingVideo?.url && (
                  <a
                    href={currentPlayingVideo.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[#1D4ED8] hover:text-blue-800 transition"
                  >
                    <span>Mở link gốc</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>

              <h2 className="text-sm sm:text-base font-bold text-slate-900 tracking-tight">
                {lesson?.title}
              </h2>

              {lesson?.description ? (
                <p className="text-xs text-slate-600 leading-relaxed font-normal whitespace-pre-wrap">
                  {lesson.description}
                </p>
              ) : (
                <p className="text-xs text-slate-400 italic">
                  Bài học thuộc chuyên đề trọng tâm ôn thi Tốt nghiệp THPT và Đánh giá Năng lực TCT.
                </p>
              )}
            </div>
          </div>

          {/* KHỐI DƯỚI: 2 THẺ NGANG (TÀI LIỆU & ĐỀ TẢI VỀ | KẾT QUẢ & LỊCH SỬ LÀM BÀI - BTVN & ĐỀ KT) */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
            {/* THẺ TRÁI: TÀI LIỆU & ĐỀ TẢI VỀ */}
            <div className="bg-white p-4 sm:p-5 rounded-xl border border-slate-200/90 space-y-3.5">
              <div className="flex items-center justify-between pb-2.5 border-b border-slate-100">
                <h3 className="text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
                  <FileText className="w-4 h-4 text-[#1D4ED8]" />
                  <span>Tài liệu &amp; Đề tải về</span>
                </h3>
                <span className="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-slate-100 text-slate-700">
                  {totalLearningDocsCount} file
                </span>
              </div>

              {totalLearningDocsCount === 0 ? (
                <p className="text-center text-slate-400 text-xs py-4 font-normal italic">
                  Chưa có tài liệu học tập hoặc file đề tải về đính kèm.
                </p>
              ) : (
                <div className="space-y-3.5">
                  {/* 1. Bài giảng lý thuyết */}
                  {lectureFiles.length > 0 && (
                    <div className="space-y-1.5">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                        Bài giảng lý thuyết
                      </p>
                      {lectureFiles.map((file: any, idx: number) => (
                        <a
                          key={file.id || idx}
                          href={file.url}
                          target="_blank"
                          rel="noreferrer"
                          className="py-2.5 px-3 bg-[#F8FAFC] hover:bg-blue-50/50 border border-slate-200/90 hover:border-blue-200 rounded-lg transition flex items-center justify-between gap-2 group text-left"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <FileText className="w-3.5 h-3.5 text-[#1D4ED8] shrink-0" />
                            <span className="text-xs font-medium text-slate-700 group-hover:text-[#1D4ED8] truncate">
                              {file.title || `Bài giảng ${idx + 1}`}
                            </span>
                          </div>
                          <ExternalLink className="w-3 h-3 text-slate-400 group-hover:text-[#1D4ED8] shrink-0" />
                        </a>
                      ))}
                    </div>
                  )}

                  {/* 2. Ghi chép viết tay */}
                  {handwrittenNotes.length > 0 && (
                    <div className="space-y-1.5">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                        Ghi chép viết tay
                      </p>
                      {handwrittenNotes.map((note: any, idx: number) => (
                        <a
                          key={note.id || idx}
                          href={note.url}
                          target="_blank"
                          rel="noreferrer"
                          className="py-2.5 px-3 bg-[#F8FAFC] hover:bg-blue-50/50 border border-slate-200/90 hover:border-blue-200 rounded-lg transition flex items-center justify-between gap-2 group text-left"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <BookOpen className="w-3.5 h-3.5 text-slate-500 group-hover:text-[#1D4ED8] shrink-0" />
                            <span className="text-xs font-medium text-slate-700 group-hover:text-[#1D4ED8] truncate">
                              {note.title || `Ghi chép viết tay ${idx + 1}`}
                            </span>
                          </div>
                          <ExternalLink className="w-3 h-3 text-slate-400 group-hover:text-[#1D4ED8] shrink-0" />
                        </a>
                      ))}
                    </div>
                  )}

                  {/* 3. File đề BTVN tải về (PDF / Drive) */}
                  {driveHomeworks.length > 0 && (
                    <div className="space-y-1.5">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                        File đề BTVN tải về
                      </p>
                      {driveHomeworks.map((hw: any, idx: number) => (
                        <a
                          key={hw.id || idx}
                          href={hw.url || "#"}
                          target="_blank"
                          rel="noreferrer"
                          className="p-3 bg-[#F8FAFC] hover:bg-white border border-slate-200/90 hover:border-blue-200 rounded-xl transition flex items-center justify-between gap-2.5 group"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <FileText className="w-4 h-4 text-[#1D4ED8] shrink-0" />
                            <div className="min-w-0">
                              <p className="text-xs font-semibold text-slate-800 group-hover:text-[#1D4ED8] truncate">
                                {hw.title || `File BTVN ${idx + 1}`}
                              </p>
                              <p className="text-[10px] text-slate-400 mt-0.5">
                                File đề BTVN (PDF / Drive)
                              </p>
                            </div>
                          </div>
                          <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#1D4ED8] shrink-0">
                            <span>Mở file</span>
                            <ExternalLink className="w-3 h-3" />
                          </span>
                        </a>
                      ))}
                    </div>
                  )}

                  {/* 4. File đề kiểm tra tải về (PDF / Drive) */}
                  {driveTests.length > 0 && (
                    <div className="space-y-1.5">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                        File đề kiểm tra tải về
                      </p>
                      {driveTests.map((test: any, idx: number) => (
                        <a
                          key={test.id || idx}
                          href={test.url || "#"}
                          target="_blank"
                          rel="noreferrer"
                          className="p-3 bg-[#F8FAFC] hover:bg-white border border-slate-200/90 hover:border-blue-200 rounded-xl transition flex items-center justify-between gap-2.5 group"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <FileText className="w-4 h-4 text-[#1D4ED8] shrink-0" />
                            <div className="min-w-0">
                              <p className="text-xs font-semibold text-slate-800 group-hover:text-[#1D4ED8] truncate">
                                {test.title || "File đề kiểm tra"}
                              </p>
                              <p className="text-[10px] text-slate-400 mt-0.5">
                                File đề kiểm tra (PDF / Drive)
                              </p>
                            </div>
                          </div>
                          <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#1D4ED8] shrink-0">
                            <span>Mở file</span>
                            <ExternalLink className="w-3 h-3" />
                          </span>
                        </a>
                      ))}
                    </div>
                  )}

                  {/* 5. Tài liệu tăng cường */}
                  {extraResources.length > 0 && (
                    <div className="space-y-1.5">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                        Tài liệu tăng cường
                      </p>
                      {extraResources.map((item: any, idx: number) => (
                        <a
                          key={item.id || idx}
                          href={item.url}
                          target="_blank"
                          rel="noreferrer"
                          className="py-2.5 px-3 bg-[#F8FAFC] hover:bg-blue-50/50 border border-slate-200/90 hover:border-blue-200 rounded-lg transition flex items-center justify-between gap-2 group text-left"
                        >
                          <div className="flex items-start gap-2 min-w-0">
                            <Zap className="w-3.5 h-3.5 text-[#1D4ED8] shrink-0 mt-0.5" />
                            <div className="min-w-0">
                              <p className="text-xs font-medium text-slate-800 group-hover:text-[#1D4ED8] truncate">
                                {item.title || `Tài liệu tăng cường ${idx + 1}`}
                              </p>
                              {item.note && (
                                <p className="text-[10px] text-slate-500 mt-0.5 line-clamp-1">
                                  {item.note}
                                </p>
                              )}
                            </div>
                          </div>
                          <ExternalLink className="w-3 h-3 text-slate-400 group-hover:text-[#1D4ED8] shrink-0" />
                        </a>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* THẺ PHẢI: KẾT QUẢ & LỊCH SỬ LÀM BÀI (BTVN & ĐỀ KIỂM TRA ĐỊNH KỲ TRỰC TUYẾN / OMR) */}
            <div className="bg-white p-4 sm:p-5 rounded-xl border border-slate-200/90 space-y-4">
              <div className="flex items-center justify-between pb-2.5 border-b border-slate-100">
                <h3 className="text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
                  <Award className="w-4 h-4 text-[#1D4ED8]" />
                  <span>Kết quả &amp; Lịch sử làm bài</span>
                </h3>
                <span className="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-blue-50 text-[#1D4ED8]">
                  {totalInteractiveQuizCount} đề
                </span>
              </div>

              {totalInteractiveQuizCount === 0 ? (
                <p className="text-center text-slate-400 text-xs py-4 font-normal italic">
                  Chưa có bài tập về nhà hoặc đề kiểm tra định kỳ trực tuyến cho buổi học này.
                </p>
              ) : (
                <div className="space-y-4">
                  {/* Nhóm 1: Bài tập về nhà trực tuyến / OMR */}
                  {quizHomeworks.length > 0 && (
                    <div className="space-y-2.5">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                        <PenTool className="w-3 h-3 text-[#1D4ED8]" />
                        <span>Bài tập về nhà ({quizHomeworks.length})</span>
                      </p>
                      {quizHomeworks.map((hw: any, idx: number) => {
                        const bestHwAttempt = findBestAttemptForQuizItem(hw);
                        const isPaperDone =
                          bestHwAttempt?.submission_type === "paper" ||
                          Boolean(bestHwAttempt?.paper_scan_url) ||
                          Boolean(bestHwAttempt?.omr_raw_data);
                        const hwKey = getQuizLookupKey(hw, "hw", idx);
                        const matchedAiBundle = aiLessonBundles.find((b) => b.key === hwKey);

                        return (
                          <div
                            key={hw.id || idx}
                            className="p-3.5 rounded-xl border border-slate-200/90 bg-[#F8FAFC] hover:bg-white transition-all space-y-2.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <h4 className="font-semibold text-xs text-slate-800 line-clamp-1">
                                {hw.title || `BTVN Phần ${idx + 1}`}
                              </h4>
                              {bestHwAttempt ? (
                                <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-blue-50 text-[#1D4ED8] border border-blue-200 shrink-0 flex items-center gap-1">
                                  <CheckCircle2 className="w-3 h-3" />
                                  {Number(
                                    bestHwAttempt.score ?? bestHwAttempt.points ?? 0
                                  ).toFixed(1)}
                                  đ
                                </span>
                              ) : (
                                <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-100 text-slate-600 shrink-0">
                                  Trắc nghiệm
                                </span>
                              )}
                            </div>

                            <div className="space-y-1.5">
                              <button
                                type="button"
                                onClick={() => handleOpenExamEntry(hw, true)}
                                className="w-full py-2 bg-[#1D4ED8] hover:bg-blue-800 text-white rounded-lg text-xs font-semibold transition flex items-center justify-center gap-1.5 cursor-pointer"
                              >
                                <Play className="w-3 h-3 fill-white" />
                                <span>
                                  {bestHwAttempt ? "Làm lại đề thi ngay" : "Bắt đầu làm BTVN"}
                                </span>
                              </button>

                              <div className="grid grid-cols-2 gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => handlePrintSheetForQuiz(hw, true)}
                                  className="py-1.5 px-2 bg-white hover:bg-[#F8FAFC] text-slate-700 border border-slate-200/90 rounded-lg text-[11px] font-semibold transition flex items-center justify-center gap-1 cursor-pointer"
                                  title="In phiếu trả lời A4 tương ứng với BTVN này"
                                >
                                  <Printer className="w-3 h-3 text-slate-500" />
                                  <span>In phiếu giấy</span>
                                </button>

                                <button
                                  type="button"
                                  onClick={async () => {
                                    const resolved = await resolveFullExamData(hw, true);
                                    setIsEntryHomework(true);
                                    setActivePaperScanExam(resolved);
                                  }}
                                  className="py-1.5 px-2 bg-white hover:bg-[#F8FAFC] text-slate-700 border border-slate-200/90 rounded-lg text-[11px] font-semibold transition flex items-center justify-center gap-1 cursor-pointer"
                                  title="Chụp hoặc tải ảnh phiếu BTVN đã làm trên giấy để chấm điểm"
                                >
                                  <Camera className="w-3 h-3 text-slate-500" />
                                  <span>Quét phiếu làm trên giấy</span>
                                </button>
                              </div>

                              {matchedAiBundle && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleWatchAiQuestion(
                                      matchedAiBundle.lessons[0]?.questionNumber || 1,
                                      matchedAiBundle.key
                                    )
                                  }
                                  className="w-full py-1.5 bg-white hover:bg-blue-50/50 text-[#1D4ED8] border border-blue-200 rounded-lg text-[11px] font-semibold transition flex items-center justify-center gap-1.5 cursor-pointer"
                                >
                                  <PenTool className="w-3 h-3" />
                                  <span>
                                    Xem Bảng giảng AI ({matchedAiBundle.lessons.length} câu)
                                  </span>
                                </button>
                              )}

                              {bestHwAttempt && isPaperDone && (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    const resolved = await resolveFullExamData(hw, true);
                                    setReviewingPaperAttempt({
                                      attempt: bestHwAttempt,
                                      exam: resolved
                                    });
                                  }}
                                  className="w-full py-1.5 bg-blue-50 hover:bg-blue-100 text-[#1D4ED8] border border-blue-200 rounded-lg text-[11px] font-semibold transition flex items-center justify-center gap-1 cursor-pointer"
                                >
                                  <Eye className="w-3 h-3" /> Xem lại phiếu đã chấm (
                                  {Number(bestHwAttempt.score).toFixed(1)}đ)
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Nhóm 2: Đề kiểm tra định kỳ trực tuyến / OMR */}
                  {quizTests.length > 0 && (
                    <div className="space-y-2.5 pt-1 border-t border-slate-100">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5 pt-1">
                        <Award className="w-3 h-3 text-[#1D4ED8]" />
                        <span>Đề kiểm tra định kỳ ({quizTests.length})</span>
                      </p>
                      {quizTests.map((test: any, idx: number) => {
                        const bestTestAttempt = findBestAttemptForQuizItem(test);
                        const isPaperDone =
                          bestTestAttempt?.submission_type === "paper" ||
                          Boolean(bestTestAttempt?.paper_scan_url) ||
                          Boolean(bestTestAttempt?.omr_raw_data);
                        const testKey = getQuizLookupKey(test, "test", idx);
                        const matchedAiBundle = aiLessonBundles.find((b) => b.key === testKey);

                        return (
                          <div
                            key={test.id || idx}
                            className="p-3.5 rounded-xl border border-slate-200/90 bg-[#F8FAFC] hover:bg-white transition-all space-y-2.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <h4 className="font-semibold text-xs text-slate-800 line-clamp-1">
                                {test.title || `Đề kiểm tra ${idx + 1}`}
                              </h4>
                              {bestTestAttempt ? (
                                <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-blue-50 text-[#1D4ED8] border border-blue-200 shrink-0 flex items-center gap-1">
                                  <CheckCircle2 className="w-3 h-3" />
                                  {Number(
                                    bestTestAttempt.score ?? bestTestAttempt.points ?? 0
                                  ).toFixed(1)}
                                  đ
                                </span>
                              ) : (
                                <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-100 text-slate-600 shrink-0">
                                  Đề KT
                                </span>
                              )}
                            </div>

                            <div className="space-y-1.5">
                              <button
                                type="button"
                                onClick={() => handleOpenExamEntry(test, false)}
                                className="w-full py-2 bg-[#1D4ED8] hover:bg-blue-800 text-white rounded-lg text-xs font-semibold transition flex items-center justify-center gap-1.5 cursor-pointer"
                              >
                                <Play className="w-3 h-3 fill-white" />
                                <span>
                                  {bestTestAttempt ? "Làm lại đề thi ngay" : "Vào phòng thi kiểm tra"}
                                </span>
                              </button>

                              <div className="grid grid-cols-2 gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => handlePrintSheetForQuiz(test, false)}
                                  className="py-1.5 px-2 bg-white hover:bg-[#F8FAFC] text-slate-700 border border-slate-200/90 rounded-lg text-[11px] font-semibold transition flex items-center justify-center gap-1 cursor-pointer"
                                  title="In phiếu trả lời A4 tương ứng với Đề kiểm tra này"
                                >
                                  <Printer className="w-3 h-3 text-slate-500" />
                                  <span>In phiếu giấy</span>
                                </button>

                                <button
                                  type="button"
                                  onClick={async () => {
                                    const resolved = await resolveFullExamData(test, false);
                                    setIsEntryHomework(false);
                                    setActivePaperScanExam(resolved);
                                  }}
                                  className="py-1.5 px-2 bg-white hover:bg-[#F8FAFC] text-slate-700 border border-slate-200/90 rounded-lg text-[11px] font-semibold transition flex items-center justify-center gap-1 cursor-pointer"
                                  title="Chụp hoặc tải ảnh phiếu Đề kiểm tra đã làm trên giấy"
                                >
                                  <Camera className="w-3 h-3 text-slate-500" />
                                  <span>Quét phiếu làm trên giấy</span>
                                </button>
                              </div>

                              {matchedAiBundle && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleWatchAiQuestion(
                                      matchedAiBundle.lessons[0]?.questionNumber || 1,
                                      matchedAiBundle.key
                                    )
                                  }
                                  className="w-full py-1.5 bg-white hover:bg-blue-50/50 text-[#1D4ED8] border border-blue-200 rounded-lg text-[11px] font-semibold transition flex items-center justify-center gap-1.5 cursor-pointer"
                                >
                                  <PenTool className="w-3 h-3" />
                                  <span>
                                    Xem Bảng giảng AI ({matchedAiBundle.lessons.length} câu)
                                  </span>
                                </button>
                              )}

                              {bestTestAttempt && isPaperDone && (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    const resolved = await resolveFullExamData(test, false);
                                    setReviewingPaperAttempt({
                                      attempt: bestTestAttempt,
                                      exam: resolved
                                    });
                                  }}
                                  className="w-full py-1.5 bg-blue-50 hover:bg-blue-100 text-[#1D4ED8] border border-blue-200 rounded-lg text-[11px] font-semibold transition flex items-center justify-center gap-1 cursor-pointer"
                                >
                                  <Eye className="w-3 h-3" /> Xem lại phiếu đã chấm (
                                  {Number(bestTestAttempt.score).toFixed(1)}đ)
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </main>

      {/* 3. NGĂN CHAT GIA SƯ AI (BOTTOM-SHEET TRÊN MOBILE, GÓC DƯỚI PHẢI TRÊN DESKTOP) */}
      {isAiDrawerOpen && (
        <div className="fixed inset-x-2 bottom-2 h-[72vh] sm:inset-auto sm:bottom-4 sm:right-4 sm:w-[370px] sm:h-[480px] max-h-[82vh] z-[150] bg-white rounded-2xl border border-slate-200/90 shadow-lg flex flex-col overflow-hidden text-left">
          {/* Header ngăn chat AI */}
          <div className="bg-white border-b border-slate-200/90 px-3.5 py-2.5 flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <Sparkles className="w-4 h-4 text-[#1D4ED8] shrink-0" />
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-slate-900 leading-tight">Gia sư AI</h3>
                <p className="text-[10px] text-slate-500 truncate">
                  Hỗ trợ Ctrl + V dán ảnh hoặc tải ảnh từ máy / điện thoại
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setIsAiDrawerOpen(false)}
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition cursor-pointer shrink-0"
              title="Đóng Gia sư AI"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Thanh gợi ý nhanh */}
          <div className="px-3.5 py-2 shrink-0 border-b border-slate-100 bg-[#F8FAFC]">
            <div className="flex gap-1.5 overflow-x-auto no-scrollbar">
              <button
                type="button"
                onClick={() => aiFileInputRef.current?.click()}
                className="px-2.5 py-1 text-[11px] font-semibold rounded-full bg-white border border-slate-200/90 hover:border-blue-300 hover:bg-blue-50/40 text-[#1D4ED8] whitespace-nowrap shrink-0 transition flex items-center gap-1 cursor-pointer"
              >
                <ImagePlus className="w-3 h-3" />
                <span>Tải ảnh lên</span>
              </button>
              <button
                type="button"
                disabled={isAiLoading}
                onClick={() =>
                  handleSendAiPrompt(
                    "Giải thích chậm và chi tiết giúp em đoạn kiến thức ở phần bài giảng này."
                  )
                }
                className="px-2.5 py-1 text-[11px] font-semibold rounded-full bg-white border border-slate-200/90 hover:border-blue-300 hover:bg-blue-50/40 text-slate-700 hover:text-[#1D4ED8] whitespace-nowrap shrink-0 transition cursor-pointer disabled:opacity-50"
              >
                Giải thích đoạn này
              </button>
              <button
                type="button"
                disabled={isAiLoading}
                onClick={() =>
                  handleSendAiPrompt(
                    "Tóm tắt các công thức trọng tâm và lưu ý dễ sai của bài học này."
                  )
                }
                className="px-2.5 py-1 text-[11px] font-semibold rounded-full bg-white border border-slate-200/90 hover:border-blue-300 hover:bg-blue-50/40 text-slate-700 hover:text-[#1D4ED8] whitespace-nowrap shrink-0 transition cursor-pointer disabled:opacity-50"
              >
                Tóm tắt công thức
              </button>
            </div>
          </div>

          {/* Nội dung hội thoại */}
          <div className="flex-1 overflow-y-auto p-3.5 space-y-3 custom-scrollbar bg-white">
            {aiMessages.length === 0 ? (
              <div className="py-8 text-center space-y-1.5 px-3">
                <p className="text-[13px] font-semibold text-slate-800">
                  Hỏi đáp trực tiếp theo bài giảng
                </p>
                <p className="text-xs text-slate-500 leading-relaxed">
                  Cắt ảnh đoạn bài giảng (Win + Shift + S) rồi nhấn Ctrl + V dán vào đây, hoặc bấm
                  biểu tượng ảnh để tải lên từ máy / điện thoại.
                </p>
              </div>
            ) : (
              aiMessages.map((msg) => (
                <div
                  key={msg.id}
                  className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}
                >
                  <div
                    className={`max-w-[88%] rounded-2xl px-3.5 py-2.5 text-[13px] leading-relaxed space-y-1.5 ${
                      msg.role === "user"
                        ? "bg-[#1D4ED8] text-white"
                        : "bg-[#F8FAFC] border border-slate-200/90 text-slate-800"
                    }`}
                  >
                    {msg.imagePreview && (
                      <img
                        src={msg.imagePreview}
                        alt="Ảnh bài giảng"
                        className="max-h-36 rounded-lg border border-white/20 object-contain"
                      />
                    )}
                    {msg.role === "assistant" ? (
                      <AiMathRenderer content={msg.text} />
                    ) : (
                      <p className="whitespace-pre-wrap">{msg.text}</p>
                    )}
                  </div>
                </div>
              ))
            )}

            {isAiLoading && (
              <div className="flex justify-start">
                <div className="bg-[#F8FAFC] border border-slate-200/90 text-slate-600 rounded-2xl px-3.5 py-2.5 text-xs flex items-center gap-2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#1D4ED8]" />
                  <span>Gia sư AI đang phân tích...</span>
                </div>
              </div>
            )}
            <div ref={aiChatEndRef} />
          </div>

          {/* Ô nhập liệu + Đính kèm ảnh */}
          <div className="p-2.5 bg-white border-t border-slate-200/90 shrink-0 space-y-2">
            {aiDraftImageBase64 && (
              <div className="flex items-center gap-2 bg-[#F8FAFC] border border-slate-200/90 rounded-lg p-1.5">
                <img
                  src={aiDraftImageBase64}
                  alt="Ảnh bài giảng đính kèm"
                  className="w-10 h-10 rounded object-cover border border-slate-200"
                />
                <div className="flex-1 min-w-0">
                  <p className="text-[11px] font-semibold text-slate-700 truncate">
                    Đã đính kèm ảnh bài giảng
                  </p>
                  <p className="text-[10px] text-slate-400">Đã tối ưu dung lượng (1024px)</p>
                </div>
                <button
                  type="button"
                  onClick={() => setAiDraftImageBase64(null)}
                  className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                  title="Xóa ảnh đính kèm"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleSendAiPrompt();
              }}
              className="flex items-center gap-1.5"
            >
              <input
                ref={aiFileInputRef}
                type="file"
                accept="image/*"
                onChange={handleAiFileSelected}
                className="hidden"
              />

              <button
                type="button"
                onClick={() => aiFileInputRef.current?.click()}
                className="p-2 rounded-lg border border-slate-200/90 bg-[#F8FAFC] hover:bg-slate-100 text-slate-600 hover:text-[#1D4ED8] transition cursor-pointer shrink-0"
                title="Tải ảnh lên"
              >
                <ImagePlus className="w-4 h-4" />
              </button>

              <input
                type="text"
                value={aiInputText}
                onChange={(e) => setAiInputText(e.target.value)}
                onPaste={(e) => {
                  const handled = readClipboardImage(e.clipboardData);
                  if (handled) e.preventDefault();
                }}
                placeholder="Hỏi về đoạn bài giảng (Ctrl+V dán ảnh)..."
                className="flex-1 min-w-0 px-3 py-2 rounded-lg border border-slate-200/90 bg-[#F8FAFC] focus:bg-white focus:border-[#1D4ED8] text-xs text-slate-800 outline-none"
              />

              <button
                type="submit"
                disabled={isAiLoading || (!aiInputText.trim() && !aiDraftImageBase64)}
                className="p-2 rounded-lg bg-[#1D4ED8] hover:bg-blue-800 disabled:opacity-40 text-white transition cursor-pointer shrink-0"
                title="Gửi câu hỏi"
              >
                <Send className="w-4 h-4" />
              </button>
            </form>
          </div>
        </div>
      )}

      {/* 4. POPUP CHỌN HÌNH THỨC LÀM BÀI (WEB vs QUÉT PHIẾU GIẤY vs TÔ PHIẾU ONLINE) */}
      <ExamEntryModal
        isOpen={isEntryModalOpen}
        onClose={() => setIsEntryModalOpen(false)}
        exam={selectedQuizForEntry}
        isHomework={isEntryHomework}
        studentSbd={studentAutoSbd}
        studentName={fallbackProfile.full_name || "Học sinh"}
        onSelectWeb={() => {
          if (!selectedQuizForEntry) return;
          const qId = String(
            selectedQuizForEntry.quiz_id ||
              selectedQuizForEntry.exam_id ||
              selectedQuizForEntry.id ||
              ""
          );
          const qTitle =
            selectedQuizForEntry.title ||
            (isEntryHomework ? "Bài tập về nhà" : "Đề kiểm tra");
          const qDuration = Number(
            selectedQuizForEntry.duration_minutes || selectedQuizForEntry.duration || 45
          );

          if (typeof window !== "undefined") {
            try {
              sessionStorage.setItem(
                "tct_active_exam_room",
                JSON.stringify({
                  ...selectedQuizForEntry,
                  id: qId,
                  title: qTitle
                })
              );
            } catch {}
          }

          (onStartQuiz as any)(qId, qTitle, isEntryHomework, qDuration, selectedQuizForEntry);
        }}
        onSelectPaperScan={() => {
          if (!selectedQuizForEntry) return;
          setActivePaperScanExam(selectedQuizForEntry);
        }}
        onSelectDigitalSheet={() => {
          if (!selectedQuizForEntry) return;
          setActiveDigitalExam(selectedQuizForEntry);
        }}
      />

      {/* 5. MODAL CHỤP / TẢI ẢNH QUÉT PHIẾU GIẤY */}
      {activePaperScanExam && (
        <SafePaperScanModal
          isOpen={Boolean(activePaperScanExam)}
          onClose={() => setActivePaperScanExam(null)}
          exam={activePaperScanExam}
          profile={fallbackProfile}
          isHomework={isEntryHomework}
          onScanComplete={handlePaperScanCompleted}
          onSubmitted={handlePaperScanCompleted}
          onScanSuccess={handlePaperScanCompleted}
          onComplete={handlePaperScanCompleted}
        />
      )}
    </div>
  );
}

export default LessonWorkspaceView;
