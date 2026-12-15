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
  ArrowDown
} from "lucide-react";
import { supabase as defaultSupabaseClient } from "@/lib/supabaseClient";
import HomeworkVideoPlayer from "@/components/student/HomeworkVideoPlayer";
import type { AiLessonStep, AiQuestionLesson } from "@/types/ai-lesson";

type AiLessonStepWithNote = AiLessonStep & {
  diagramNote?: string;
};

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
  questionIndex: number;
  isFlatRoot: boolean;
  questionId: string;
  questionNumber: number;
  questionLabel: string;
  promptHtml: string;
  options: { key: string; textHtml: string }[];
  correctAnswer: string;
  defaultTeacherSolution: string;
  imageUrl?: string;
  aiLesson?: AiQuestionLesson;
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
  const direct = String(q?.imageUrl ?? q?.image_url ?? q?.image ?? "").trim();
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

  const pushQuestion = (q: any, sectionIndex: number, questionIndex: number, isFlatRoot: boolean) => {
    if (!q || typeof q !== "object") return;
    seq += 1;
    const questionNumber =
      Number(q.ai_lesson?.questionNumber ?? q.questionNumber ?? q.number) || seq;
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
    const correctAnswer = String(
      q.correctAnswer ?? q.correct_answer ?? q.answer ?? q.correct ?? q.key ?? ""
    ).trim();
    const existingLesson =
      q.ai_lesson && Array.isArray(q.ai_lesson.steps) && q.ai_lesson.steps.length > 0
        ? (q.ai_lesson as AiQuestionLesson)
        : undefined;
    const defaultTeacherSolution =
      existingLesson?.teacherSolution ||
      q.teacher_solution ||
      stripHtmlForTeacherBox(q.solution_html ?? q.solution ?? q.explanation ?? "");

    items.push({
      key: `${sectionIndex}:${questionIndex}:${questionId}`,
      sectionIndex,
      questionIndex,
      isFlatRoot,
      questionId,
      questionNumber,
      questionLabel: `Câu ${questionNumber}`,
      promptHtml,
      options: extractOptionsFromQuestion(q),
      correctAnswer,
      defaultTeacherSolution,
      imageUrl: extractImageFromQuestion(q, mediaMap),
      aiLesson: existingLesson
    });
  };

  if (isSections) {
    list.forEach((sec: any, sIdx: number) => {
      if (Array.isArray(sec?.questions)) {
        sec.questions.forEach((q: any, qIdx: number) => pushQuestion(q, sIdx, qIdx, false));
      }
    });
  } else {
    list.forEach((q: any, qIdx: number) => pushQuestion(q, 0, qIdx, true));
  }

  return items;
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

function reindexDraftSteps(steps: AiLessonStepWithNote[]): {
  steps: AiLessonStepWithNote[];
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

  // State cho Trình Sửa Từng Bước (Step Editor)
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [draftSteps, setDraftSteps] = useState<AiLessonStepWithNote[]>([]);
  const [savingStepsMode, setSavingStepsMode] = useState<null | "text_only" | "tts_only">(null);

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
    setSavingStepsMode(null);
    setErrorMap({});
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
          setDraftSteps((lesson.steps as AiLessonStepWithNote[]).map((s) => ({ ...s })));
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
    [teacherNotesMap, persistExamToSupabase, onExamUpdated, editingKey]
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
  /* Các thao tác của Trình Sửa Từng Bước (Step Editor)               */
  /* ---------------------------------------------------------------- */

  const handleToggleStepEditor = (item: FlatQuestionItem) => {
    if (!item.aiLesson) return;
    if (editingKey === item.key) {
      setEditingKey(null);
      setDraftSteps([]);
      return;
    }
    setEditingKey(item.key);
    setDraftSteps(
      (item.aiLesson.steps as AiLessonStepWithNote[]).map((st) => ({
        ...st,
        penAction: st.penAction ? { ...st.penAction } : undefined,
        highlightDiagramIds: st.highlightDiagramIds ? [...st.highlightDiagramIds] : undefined
      }))
    );
  };

  const handleUpdateDraftStep = (
    idx: number,
    patch: Partial<Pick<AiLessonStepWithNote, "boardTitle" | "boardLatex" | "speech" | "diagramNote">>
  ) => {
    setDraftSteps((prev) => prev.map((st, i) => (i === idx ? { ...st, ...patch } : st)));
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
      setDraftSteps((finalLesson.steps as AiLessonStepWithNote[]).map((s) => ({ ...s })));

      await persistExamToSupabase(nextExam);
      if (onExamUpdated) {
        await onExamUpdated(nextExam);
      }

      if (showToast) {
        showToast(
          saveMode === "tts_only"
            ? `Đã lưu và thu âm lại MP3 (giọng Nam Minh) cho ${item.questionLabel}.`
            : `Đã lưu thay đổi nội dung chữ & công thức cho ${item.questionLabel}.`,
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
        message: `Đang tạo ${item.questionLabel} (${i + 1}/${queue.length}): Biên kịch & thu âm giọng Nam Minh...`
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
  const isBusy = batchProgress.running || Boolean(generatingKey) || Boolean(savingStepsMode);

  return (
    <div
      onClick={() => {
        if (!isBusy) onClose();
      }}
      className="fixed inset-0 z-[520] bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-[#F1F5F9] rounded-2xl w-full max-w-5xl max-h-[92vh] border border-slate-200/90 flex flex-col overflow-hidden text-left font-sans"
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
              Giọng đọc Nam Minh SSML biểu cảm (tốc độ +16%, nhấn [[từ khóa]], ngắt |) kết hợp sửa từng bước và thu âm lại nhanh.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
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
                ? Math.round(item.aiLesson.totalDurationMs / 1000)
                : 0;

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
                            <span>{isEditingSteps ? "Đóng sửa bước" : "Sửa từng bước"}</span>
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

                  {/* TRÌNH SỬA TỪNG BƯỚC (STEP EDITOR) */}
                  {isEditingSteps && item.aiLesson && (
                    <div className="bg-[#F8FAFC] border border-slate-200/90 rounded-xl p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-200/80">
                        <div>
                          <h4 className="text-xs font-bold uppercase tracking-wider text-slate-800">
                            {"Sửa từng bước bài giảng — " + item.questionLabel}
                          </h4>
                          <p className="text-[11px] text-slate-500 mt-0.5">
                            Dùng [[từ khóa]] để nhấn giọng và dấu | để ngắt nhịp trong lời thoại, sau đó bấm thu âm lại nhanh (~2 giây).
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

                      <div className="space-y-2.5">
                        {draftSteps.map((st, sIdx) => {
                          const stepSec = Math.max(
                            0,
                            Math.round(((st.endMs || 0) - (st.startMs || 0)) / 100) / 10
                          );

                          return (
                            <div
                              key={`${item.key}-draft-${sIdx}`}
                              className="bg-white border border-slate-200/90 rounded-lg p-3.5 space-y-2.5"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-2">
                                  <span className="px-2 py-0.5 rounded bg-blue-50 text-[#1D4ED8] border border-blue-200 text-[11px] font-bold">
                                    {"Bước " + sIdx}
                                  </span>
                                  {stepSec > 0 && (
                                    <span className="text-[11px] text-slate-400 tabular-nums">
                                      {stepSec.toFixed(1) + "s"}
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

                              <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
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
                                    placeholder="VD: Bước 0: Phân tích đề bài"
                                    className="w-full rounded-lg border border-slate-200/90 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 outline-none focus:border-[#1D4ED8] disabled:bg-[#F8FAFC]"
                                  />
                                </div>

                                <div className="space-y-1">
                                  <label className="block text-[11px] font-semibold text-slate-600">
                                    Chú thích trực quan dưới hình vẽ (diagramNote, tùy chọn)
                                  </label>
                                  <input
                                    type="text"
                                    disabled={Boolean(savingStepsMode)}
                                    value={st.diagramNote ?? ""}
                                    onChange={(e) =>
                                      handleUpdateDraftStep(sIdx, { diagramNote: e.target.value })
                                    }
                                    placeholder="VD: Đường tiệm cận đứng là nét đứt thẳng đứng tại $x = -1$"
                                    className="w-full rounded-lg border border-slate-200/90 bg-white px-3 py-1.5 text-xs text-slate-800 outline-none focus:border-[#1D4ED8] disabled:bg-[#F8FAFC]"
                                  />
                                </div>
                              </div>

                              <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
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
                                    Lời thoại thầy đọc (Edge-TTS Nam Minh, hỗ trợ [[nhấn]] và |)
                                  </label>
                                  <textarea
                                    rows={3}
                                    disabled={Boolean(savingStepsMode)}
                                    value={st.speech ?? ""}
                                    onChange={(e) =>
                                      handleUpdateDraftStep(sIdx, { speech: e.target.value })
                                    }
                                    placeholder="Viết tiếng Việt tự nhiên, dùng [[từ khóa]] để nhấn giọng và | để ngắt nhịp..."
                                    className="w-full rounded-lg border border-slate-200/90 bg-white px-3 py-2 text-xs text-slate-800 leading-relaxed outline-none focus:border-[#1D4ED8] resize-y disabled:bg-[#F8FAFC]"
                                  />
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      <div className="pt-2 border-t border-slate-200/80 flex flex-wrap items-center justify-end gap-2">
                        <button
                          type="button"
                          disabled={Boolean(savingStepsMode)}
                          onClick={() => {
                            setEditingKey(null);
                            setDraftSteps([]);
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
                          <span>Lưu thay đổi (Chỉ cập nhật chữ)</span>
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
                        lessons={[item.aiLesson]}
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
