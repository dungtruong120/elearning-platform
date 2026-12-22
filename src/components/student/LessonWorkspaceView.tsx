"use client";

import React, { useState, useMemo, useEffect, useRef, useCallback } from "react";
import { motion } from "framer-motion";
import {
  ArrowLeft,
  Trophy,
  Clock,
  FileText,
  ExternalLink,
  History,
  Play,
  Eye,
  Camera,
  Download,
  Lock
} from "lucide-react";
import { Profile, ExamAttempt } from "@/types";
import { SeasonalHeaderAccent } from "@/components/common/SeasonalTheme";
import { formatEmbedUrl } from "@/lib/utils";
import { PaperScanModal } from "@/components/student/paper/PaperScanModal";
import { PaperReviewView } from "@/components/student/paper/PaperReviewView";
import HomeworkVideoPlayer from "@/components/student/HomeworkVideoPlayer";
import type { AiQuestionLesson } from "@/types/ai-lesson";
import {
  openPrintableDynamicAnswerSheet,
  formatStudentAutoSBD,
  gradeOMRSubmission
} from "@/lib/omrEngine";

interface PracticeExamWorkspaceProps {
  exam: any;
  profile: Profile;
  attempts: any[];
  onBack: () => void;
  onRetake: () => void;
  onViewFile: () => void;
  onReviewAttempt?: (attempt: any) => void;
}

interface ResolvedAttachmentItem {
  id: string;
  title: string;
  url: string;
  subtitle: string;
}

function isAnswerKeyAttachment(title: string): boolean {
  if (!title) return false;
  const lower = String(title).normalize("NFC").toLowerCase();
  const noAccent = lower
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "d");

  return (
    lower.includes("đáp án") ||
    lower.includes("lời giải") ||
    noAccent.includes("dap an") ||
    noAccent.includes("loi giai")
  );
}

function resolveExamAttachments(exam: any): ResolvedAttachmentItem[] {
  const result: ResolvedAttachmentItem[] = [];
  const seenUrls = new Set<string>();

  const pushItem = (raw: any, fallbackTitle: string) => {
    if (!raw) return;
    const url = String(raw.url || "").trim();
    if (!url || seenUrls.has(url)) return;
    seenUrls.add(url);
    result.push({
      id: String(raw.id || `doc-${result.length}`),
      title: String(raw.title || fallbackTitle).trim() || fallbackTitle,
      url,
      subtitle: /drive\.google\.com/i.test(url)
        ? "Tài liệu Google Drive"
        : /\.pdf(\?|$)/i.test(url)
          ? "Tài liệu PDF"
          : "Tài liệu đính kèm (PDF / Drive)"
    });
  };

  let rawAttachments: any = exam?.attachments;
  if (typeof rawAttachments === "string" && rawAttachments.trim().startsWith("[")) {
    try {
      rawAttachments = JSON.parse(rawAttachments);
    } catch {
      rawAttachments = [];
    }
  }
  if (Array.isArray(rawAttachments)) {
    rawAttachments.forEach((item: any, idx: number) =>
      pushItem(item, `Tài liệu đính kèm ${idx + 1}`)
    );
  }

  const rawDriveUrl = String(exam?.driveUrl || "").trim();
  if (rawDriveUrl) {
    if (rawDriveUrl.startsWith("[")) {
      try {
        const parsed = JSON.parse(rawDriveUrl);
        if (Array.isArray(parsed)) {
          parsed.forEach((item: any, idx: number) =>
            pushItem(item, `Tài liệu đính kèm ${idx + 1}`)
          );
        }
      } catch {}
    } else if (/^https?:\/\//i.test(rawDriveUrl)) {
      pushItem(
        {
          id: "legacy-drive",
          title: `File đề thi: ${exam?.title || "Tài liệu PDF / Drive"}`,
          url: rawDriveUrl
        },
        "File đề thi (PDF / Drive)"
      );
    }
  }

  return result;
}

/** Parse an toàn chuỗi JSON hoặc giữ nguyên object/array. */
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

/** Bóc tách toàn bộ danh sách câu hỏi phẳng từ exam.data / exam.sections / exam.questions (hỗ trợ cả JSONB lồng object). */
function extractFlatQuestionsFromExam(exam: any): any[] {
  if (!exam || typeof exam !== "object") return [];

  const sources: unknown[] = [exam?.data, exam?.sections, exam?.questions];
  const flat: any[] = [];
  const seenRefs = new Set<any>();

  const collectFromContainer = (container: any) => {
    const parsed = safeParseJson<any>(container);
    if (!parsed) return;

    if (Array.isArray(parsed)) {
      parsed.forEach((entry: any) => {
        if (!entry || typeof entry !== "object") return;
        if (Array.isArray(entry.questions)) {
          entry.questions.forEach((q: any) => {
            if (q && typeof q === "object" && !seenRefs.has(q)) {
              seenRefs.add(q);
              flat.push(q);
            }
          });
        } else if (Array.isArray(entry.sections)) {
          collectFromContainer(entry.sections);
        } else if (!seenRefs.has(entry)) {
          seenRefs.add(entry);
          flat.push(entry);
        }
      });
      return;
    }

    if (typeof parsed === "object") {
      if (Array.isArray(parsed.sections)) collectFromContainer(parsed.sections);
      if (Array.isArray(parsed.questions)) collectFromContainer(parsed.questions);
    }
  };

  for (const src of sources) {
    collectFromContainer(src);
    if (flat.length > 0) break;
  }

  return flat;
}

/** Gom đầy đủ mediaMap từ cấp đề thi, exam.data (nếu dạng object) và từng section (tương thích đề HSA nhiều phần). */
function resolveExamMediaMap(exam: any): Record<string, string> {
  const merged: Record<string, string> = {};
  const assignMap = (raw: unknown) => {
    const parsed = safeParseJson<Record<string, string>>(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      Object.assign(merged, parsed);
    }
  };

  assignMap(exam?.media_map);
  assignMap(exam?.mediaMap);

  const parsedData = safeParseJson<any>(exam?.data);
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

  const parsedSections = safeParseJson<any>(exam?.sections);
  if (Array.isArray(parsedSections)) {
    parsedSections.forEach((sec: any) => {
      assignMap(sec?.media_map);
      assignMap(sec?.mediaMap);
    });
  }

  return merged;
}

/** Chuẩn hóa đáp án để so sánh (chuỗi hoa, bỏ khoảng trắng; mảng/đối tượng -> JSON). */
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

/**
 * Tính danh sách số thứ tự câu làm sai từ bài làm tốt nhất (hỗ trợ cả bài giấy OMR lẫn bài thi trực tuyến).
 * Trả về undefined nếu chưa có đủ dữ liệu.
 */
function computeWrongQuestionNumbers(exam: any, attempt: any): number[] | undefined {
  if (!attempt) return undefined;

  // 1. Ưu tiên bóc chính xác từ dữ liệu chấm OMR nếu lượt làm bài là nộp phiếu giấy
  if (attempt?.omr_raw_data && exam) {
    try {
      const graded = gradeOMRSubmission(attempt.omr_raw_data, exam);
      if (Array.isArray(graded?.questionDetails) && graded.questionDetails.length > 0) {
        return graded.questionDetails
          .filter((d) => d.status !== "correct")
          .map((d) => Number(d.questionOrder))
          .filter((n) => !isNaN(n) && n > 0);
      }
    } catch {}
  }

  // 2. So khớp trực tiếp đối với bài làm trực tuyến
  const questions = extractFlatQuestionsFromExam(exam);
  if (questions.length === 0) return undefined;

  let answers: any = attempt?.answers ?? attempt?.studentAnswers ?? attempt?.student_answers;
  if (typeof answers === "string") {
    try {
      answers = JSON.parse(answers);
    } catch {
      answers = undefined;
    }
  }
  if (!answers || typeof answers !== "object") return undefined;

  const wrong: number[] = [];
  let comparable = 0;

  questions.forEach((q: any, idx: number) => {
    const number =
      Number(q?.ai_lesson?.questionNumber ?? q?.questionNumber ?? q?.question_number ?? q?.number) ||
      idx + 1;
    const correctRaw =
      q?.correctAnswer ?? q?.correct_answer ?? q?.answer ?? q?.correct ?? q?.key;
    const correct = normalizeAnswerValue(correctRaw);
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

/**
 * Bóc tách toàn bộ bài giảng AI thật của đề thi từ:
 * 1) `sections[].questions[].ai_lesson` / `aiLesson` (hoặc `exam.data` / `exam.questions`)
 * 2) `exam.aiLessons` / `exam.ai_lessons` (hỗ trợ cả mảng lẫn object map theo questionId)
 * Trả về `undefined` khi đề thi chưa có bất kỳ bài giảng AI nào (để chỉ lúc đó mới fallback DEMO_AI_LESSONS).
 */
function resolveAiLessons(exam: any): AiQuestionLesson[] | undefined {
  const flatQuestions = extractFlatQuestionsFromExam(exam);
  const extracted: { order: number; lesson: AiQuestionLesson }[] = [];
  const seenQuestionIds = new Set<string>();

  const normalizeLessonRecord = (
    rawCandidate: unknown,
    fallbackNumber: number,
    fallbackId?: string,
    questionObj?: any
  ): AiQuestionLesson | null => {
    const rawLesson = safeParseJson<any>(rawCandidate);
    if (!rawLesson || typeof rawLesson !== "object") return null;
    if (!Array.isArray(rawLesson.steps) || rawLesson.steps.length === 0) return null;

    const qNum =
      Number(
        rawLesson.questionNumber ??
          rawLesson.question_number ??
          questionObj?.questionNumber ??
          questionObj?.question_number ??
          questionObj?.number
      ) || fallbackNumber;

    const qId = String(
      rawLesson.questionId ?? rawLesson.question_id ?? questionObj?.id ?? fallbackId ?? `q-${qNum}`
    ).trim();

    const fallbackPrompt = String(
      questionObj?.prompt_html ??
        questionObj?.content ??
        questionObj?.question_html ??
        questionObj?.question ??
        questionObj?.promptHtml ??
        questionObj?.prompt ??
        questionObj?.text ??
        ""
    ).trim();

    return {
      ...rawLesson,
      questionId: qId,
      questionNumber: qNum,
      questionLabel: String(rawLesson.questionLabel || rawLesson.question_label || `Câu ${qNum}`).trim(),
      promptHtml: String(rawLesson.promptHtml || rawLesson.prompt_html || fallbackPrompt),
      totalDurationMs:
        Number(rawLesson.totalDurationMs ?? rawLesson.total_duration_ms) ||
        Math.max(
          3000,
          ...rawLesson.steps.map((st: any) => Number(st?.endMs ?? st?.end_ms) || 0)
        )
    } as AiQuestionLesson;
  };

  flatQuestions.forEach((q: any, idx: number) => {
    const rawLesson = q?.ai_lesson ?? q?.aiLesson;
    const normalized = normalizeLessonRecord(rawLesson, idx + 1, q?.id, q);
    if (!normalized) return;

    const sortOrder =
      typeof q?.order_index === "number"
        ? q.order_index
        : typeof q?.orderIndex === "number"
          ? q.orderIndex
          : normalized.questionNumber;

    if (!seenQuestionIds.has(normalized.questionId)) {
      seenQuestionIds.add(normalized.questionId);
      extracted.push({ order: sortOrder, lesson: normalized });
    }
  });

  if (extracted.length > 0) {
    extracted.sort((a, b) => a.order - b.order);
    return extracted.map((x) => x.lesson);
  }

  const parsedTop = safeParseJson<any>(exam?.aiLessons ?? exam?.ai_lessons);
  if (Array.isArray(parsedTop) && parsedTop.length > 0) {
    const list: AiQuestionLesson[] = [];
    parsedTop.forEach((item, idx) => {
      const normalized = normalizeLessonRecord(item, idx + 1);
      if (normalized && !seenQuestionIds.has(normalized.questionId)) {
        seenQuestionIds.add(normalized.questionId);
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
      if (normalized && !seenQuestionIds.has(normalized.questionId)) {
        seenQuestionIds.add(normalized.questionId);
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

export default function PracticeExamWorkspace({
  exam,
  profile,
  attempts = [],
  onBack,
  onRetake,
  onViewFile,
  onReviewAttempt
}: PracticeExamWorkspaceProps) {
  const [localAttempts, setLocalAttempts] = useState<any[]>(attempts);
  const [isPaperScanModalOpen, setIsPaperScanModalOpen] = useState<boolean>(false);
  const [paperReviewAttempt, setPaperReviewAttempt] = useState<ExamAttempt | null>(null);

  // State kết nối Deep-Link từ PaperReviewView / thanh câu sai nhảy thẳng vào HomeworkVideoPlayer
  const [targetAiQuestionNumber, setTargetAiQuestionNumber] = useState<number | null>(null);
  const [playerJumpKey, setPlayerJumpKey] = useState<number>(0);
  const playerSectionRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setLocalAttempts(attempts);
  }, [attempts]);

  const getSafeTimestamp = (att: any): number => {
    const raw = att?.submittedAt || att?.createdAt || att?.created_at;
    if (!raw) return 0;
    const t = new Date(raw).getTime();
    return isNaN(t) ? 0 : t;
  };

  const sortedAttempts = useMemo(() => {
    return [...localAttempts].sort((a, b) => getSafeTimestamp(b) - getSafeTimestamp(a));
  }, [localAttempts]);

  const maxScore = useMemo(() => {
    if (localAttempts.length === 0) return 0;
    return Math.max(...localAttempts.map((a) => Number(a?.score ?? a?.points ?? 0)));
  }, [localAttempts]);

  const bestAttempt = useMemo(() => {
    if (sortedAttempts.length === 0) return null;
    let best = sortedAttempts[0];
    for (const att of sortedAttempts) {
      const sc = Number(att?.score ?? att?.points ?? 0);
      const bestSc = Number(best?.score ?? best?.points ?? 0);
      if (sc > bestSc) {
        best = att;
      }
    }
    return best;
  }, [sortedAttempts]);

  const wrongQuestionNumbers = useMemo(
    () => computeWrongQuestionNumbers(exam, bestAttempt),
    [exam, bestAttempt]
  );

  const aiLessons = useMemo(() => resolveAiLessons(exam), [exam]);
  const hasRealAiLessons = Boolean(aiLessons && aiLessons.length > 0);
  const isUsingDemoAiLessons = !hasRealAiLessons;
  const mediaMap = useMemo<Record<string, string>>(() => resolveExamMediaMap(exam), [exam]);

  const wrongQuestionsWithAi = useMemo(() => {
    if (!aiLessons || aiLessons.length === 0 || !wrongQuestionNumbers || wrongQuestionNumbers.length === 0) {
      return [] as AiQuestionLesson[];
    }
    const wrongSet = new Set(wrongQuestionNumbers);
    return aiLessons.filter((l) => wrongSet.has(l.questionNumber));
  }, [aiLessons, wrongQuestionNumbers]);

  const formatAttemptDuration = (att: any) => {
    if (att?.submission_type === "paper") return "Trên giấy";
    const sec = Number(att?.completionTime || att?.durationSeconds || att?.duration_seconds || 0);
    if (sec && !isNaN(sec) && sec > 0) {
      const m = Math.floor(sec / 60);
      const s = sec % 60;
      if (m === 0) return s + "s";
      return m + "p " + s + "s";
    }
    if (att?.timeSpent || att?.time_spent) {
      return String(att.timeSpent || att.time_spent);
    }
    return "15p";
  };

  const formatAttemptDate = (att: any) => {
    const ts = getSafeTimestamp(att);
    if (!ts) return "Mới nộp";
    return new Date(ts).toLocaleDateString("vi-VN", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric"
    });
  };

  const handleTriggerReview = (att: any) => {
    if (!att) return;
    if (att.submission_type === "paper" || att.paper_scan_url || att.omr_raw_data) {
      setPaperReviewAttempt(att);
    } else if (onReviewAttempt) {
      onReviewAttempt(att);
    } else {
      setPaperReviewAttempt(att);
    }
  };

  const attachmentsList = useMemo(() => resolveExamAttachments(exam), [exam]);
  const hasCompletedAtLeastOnce = localAttempts.length > 0;
  const videoUrl = String(
    exam?.solutionVideoUrl ||
      exam?.solution_video_url ||
      exam?.videoUrl ||
      exam?.video_url ||
      exam?.youtubeUrl ||
      exam?.youtube_url ||
      ""
  ).trim();
  const embedSrc = formatEmbedUrl(videoUrl);
  const canViewFile = exam.allowViewFile !== false;
  const durationMinutes = exam.duration_minutes || 90;

  const [playerMode, setPlayerMode] = useState<"ai_board" | "youtube">(
    hasRealAiLessons ? "ai_board" : embedSrc ? "youtube" : "ai_board"
  );

  useEffect(() => {
    setPlayerMode(hasRealAiLessons ? "ai_board" : embedSrc ? "youtube" : "ai_board");
  }, [exam?.id, embedSrc, hasRealAiLessons]);

  const handleWatchAiQuestion = useCallback((qNum: number) => {
    setPaperReviewAttempt(null);
    setPlayerMode("ai_board");
    setTargetAiQuestionNumber(qNum);
    setPlayerJumpKey((k) => k + 1);
  }, []);

  // Tự động cuộn mượt lên khung trình phát mỗi khi học sinh bấm nhảy câu
  useEffect(() => {
    if (playerJumpKey > 0 && !paperReviewAttempt) {
      const timer = setTimeout(() => {
        playerSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 80);
      return () => clearTimeout(timer);
    }
  }, [playerJumpKey, paperReviewAttempt]);

  if (paperReviewAttempt) {
    return (
      <PaperReviewView
        attempt={paperReviewAttempt}
        exam={exam}
        profile={profile}
        onBack={() => setPaperReviewAttempt(null)}
        onWatchAiQuestion={handleWatchAiQuestion}
      />
    );
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -8 }}
      transition={{ duration: 0.2, ease: "easeOut" }}
      className="fixed inset-0 z-[100] bg-[#F1F5F9] font-sans antialiased text-slate-800 flex flex-col overflow-hidden text-left"
    >
      {/* 1. HEADER 3 CỘT CÂN ĐỐI & TIÊU ĐỀ ĐỀ THI NỔI BẬT Ở CHÍNH GIỮA */}
      <header className="h-16 bg-white border-b border-slate-200/90 flex items-center justify-between gap-3 px-4 sm:px-6 shrink-0 z-10">
        <div className="shrink-0">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-200/90 bg-[#F8FAFC] hover:bg-white transition text-xs font-semibold text-slate-700 cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4 text-slate-500" />
            <span className="hidden sm:inline">Quay lại kho đề</span>
            <span className="sm:hidden">Quay lại</span>
          </button>
        </div>

        <div className="flex-1 text-center px-2 min-w-0">
          <div className="flex items-center justify-center gap-1.5 min-w-0">
            <SeasonalHeaderAccent />
            <h1
              className="text-base sm:text-lg font-bold text-slate-900 tracking-tight truncate"
              title={exam.title}
            >
              {exam.title}
            </h1>
          </div>
          <p className="text-[11px] text-slate-500 font-normal truncate mt-0.5">
            Kho Luyện đề • {exam.category || "Luyện đề"} • {durationMinutes} phút
          </p>
        </div>
        <div className="shrink-0 flex items-center gap-2.5">
          <span className="text-xs font-semibold text-slate-700 hidden md:block max-w-[140px] truncate">
            {profile?.full_name || "Học sinh"}
          </span>
          <div className="w-8 h-8 rounded-full bg-[#1D4ED8] text-white flex items-center justify-center text-xs font-bold">
            {profile?.full_name ? profile.full_name.charAt(0).toUpperCase() : "U"}
          </div>
        </div>
      </header>

      {/* 2. KHU VỰC NỘI DUNG CHÍNH — THEATER MODE (PLAYER FULL-WIDTH PHÍA TRÊN + 2 THẺ NGANG PHÍA DƯỚI) */}
      <main className="flex-1 overflow-y-auto custom-scrollbar p-4 sm:p-6">
        <div className="max-w-7xl mx-auto space-y-5">
          {/* KHỐI TRÊN (THEATER MODE FULL-WIDTH): BẢNG GIẢNG AI / VIDEO CHỮA ĐỀ */}
          <div ref={playerSectionRef} className="w-full space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              {embedSrc && (
                <div
                  className="inline-flex p-1 rounded-xl bg-white border border-slate-200/90 gap-1"
                  role="tablist"
                  aria-label="Chế độ chữa đề"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={playerMode === "ai_board"}
                    onClick={() => setPlayerMode("ai_board")}
                    className={
                      "px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer " +
                      (playerMode === "ai_board"
                        ? "bg-[#1D4ED8] text-white"
                        : "text-slate-600 hover:bg-[#F8FAFC]")
                    }
                  >
                    Bảng giảng AI từng bước
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={playerMode === "youtube"}
                    onClick={() => setPlayerMode("youtube")}
                    className={
                      "px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer " +
                      (playerMode === "youtube"
                        ? "bg-[#1D4ED8] text-white"
                        : "text-slate-600 hover:bg-[#F8FAFC]")
                    }
                  >
                    Video YouTube chữa đề
                  </button>
                </div>
              )}

              {!(embedSrc && playerMode === "youtube") &&
                (isUsingDemoAiLessons ? (
                  <span className="inline-flex items-center px-2.5 py-1 rounded-lg bg-white border border-slate-200/90 text-[11px] font-medium text-slate-600">
                    Bản xem thử minh họa (3 câu Toán 12 mẫu)
                  </span>
                ) : (
                  <span className="inline-flex items-center px-2.5 py-1 rounded-lg bg-blue-50 border border-blue-200 text-[11px] font-semibold text-[#1D4ED8]">
                    {"Bài giảng AI của đề: " + (aiLessons?.length ?? 0) + " câu"}
                  </span>
                ))}
            </div>

            {embedSrc && playerMode === "youtube" ? (
              <div className="bg-slate-100/80 border border-slate-200/90 rounded-xl overflow-hidden aspect-video max-h-[600px] w-full mx-auto">
                <iframe
                  src={embedSrc}
                  className="w-full h-full border-0"
                  allowFullScreen
                  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                  title={"Video chữa bài: " + exam.title}
                />
              </div>
            ) : (
              <div className="w-full">
                <HomeworkVideoPlayer
                  examTitle={exam.title}
                  lessons={hasRealAiLessons ? aiLessons : undefined}
                  wrongQuestionNumbers={wrongQuestionNumbers}
                  mediaMap={mediaMap}
                  initialQuestionNumber={targetAiQuestionNumber ?? undefined}
                  jumpSignal={playerJumpKey}
                />
              </div>
            )}

            {/* Thanh nhảy nhanh các câu làm sai đã có bài giảng AI */}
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
                      className={
                        "inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition cursor-pointer " +
                        (targetAiQuestionNumber === qLesson.questionNumber &&
                        playerMode === "ai_board"
                          ? "bg-[#1D4ED8] text-white border-[#1D4ED8]"
                          : "bg-[#F8FAFC] hover:bg-blue-50 text-slate-700 hover:text-[#1D4ED8] border-slate-200/90")
                      }
                    >
                      <Play className="w-3 h-3 fill-current" />
                      <span>{qLesson.questionLabel}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="bg-white p-5 rounded-xl border border-slate-200/90 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-lg bg-blue-50 text-[#1D4ED8] border border-blue-200">
                    {exam.category || "Luyện đề"}
                  </span>
                  <span className="text-xs text-slate-500 flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5 text-slate-400" />
                    <span>{durationMinutes} phút làm bài</span>
                  </span>
                </div>

                {bestAttempt && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleTriggerReview(bestAttempt);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-50 text-[#1D4ED8] hover:bg-blue-100/70 border border-blue-200 text-xs font-semibold transition cursor-pointer"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    <span>Đối chiếu bài làm</span>
                  </button>
                )}
              </div>

              <h2 className="text-base font-bold text-slate-900 tracking-tight">
                {"Hướng dẫn chữa chi tiết: " + exam.title}
              </h2>
              <p className="text-xs text-slate-500 leading-relaxed">
                Theo dõi bài giảng chữa chi tiết để tổng hợp lại phương pháp giải các câu hỏi sai.
                Bạn có thể tải file đề về tự làm hoặc nộp phiếu giấy bằng tính năng Quét phiếu OMR.
              </p>
            </div>
          </div>

          {/* KHỐI DƯỚI: 2 THẺ TÀI LIỆU & LỊCH SỬ LÀM BÀI DÀN NGANG 2 CỘT */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
            {/* KHỐI 1: TÀI LIỆU & ĐỀ TẢI VỀ */}
            <div className="bg-white p-5 rounded-xl border border-slate-200/90 space-y-3">
              <div className="flex items-center justify-between pb-2.5 border-b border-slate-100">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-800 flex items-center gap-2">
                  <FileText className="w-4 h-4 text-[#1D4ED8]" />
                  <span>Tài liệu &amp; Đề tải về</span>
                </h3>
                <span className="text-[11px] text-slate-500">
                  {attachmentsList.length > 0 ? `${attachmentsList.length} file` : "Mẫu in A4"}
                </span>
              </div>

              <div className="space-y-2">
                {attachmentsList.length > 0 ? (
                  attachmentsList.map((doc) => {
                    const isAnswerKeyFile = isAnswerKeyAttachment(doc.title);

                    if (isAnswerKeyFile && !hasCompletedAtLeastOnce) {
                      return (
                        <div
                          key={doc.id}
                          className="w-full p-3 bg-[#F8FAFC] border border-slate-200/90 rounded-lg opacity-85 flex items-center justify-between gap-3 select-none"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <Lock className="w-4 h-4 text-slate-400 shrink-0" />
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-slate-500 truncate">
                                {doc.title}
                              </div>
                              <div className="text-[11px] text-slate-400 font-normal">
                                Hoàn thành ít nhất 1 lượt làm bài để mở khóa đáp án
                              </div>
                            </div>
                          </div>
                          <span className="text-[11px] font-semibold text-slate-400 shrink-0">
                            Đang khóa
                          </span>
                        </div>
                      );
                    }

                    return (
                      <a
                        key={doc.id}
                        href={doc.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="w-full p-3 bg-[#F8FAFC] hover:bg-white border border-slate-200/90 rounded-lg transition flex items-center justify-between gap-3 group"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <FileText className="w-4 h-4 text-[#1D4ED8] shrink-0" />
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-slate-800 truncate group-hover:text-[#1D4ED8] transition-colors">
                              {doc.title}
                            </div>
                            <div className="text-[11px] text-slate-500 font-normal truncate">
                              {doc.subtitle}
                            </div>
                          </div>
                        </div>
                        <span className="text-xs font-semibold text-[#1D4ED8] shrink-0 inline-flex items-center gap-1 group-hover:underline">
                          <span>Mở file</span>
                          <ExternalLink className="w-3.5 h-3.5" />
                        </span>
                      </a>
                    );
                  })
                ) : (
                  canViewFile && (
                    <button
                      type="button"
                      onClick={onViewFile}
                      className="w-full p-3 bg-[#F8FAFC] hover:bg-white border border-slate-200/90 rounded-lg transition flex items-center justify-between gap-3 group cursor-pointer text-left"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <FileText className="w-4 h-4 text-[#1D4ED8] shrink-0" />
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-slate-800 truncate group-hover:text-[#1D4ED8] transition-colors">
                            {"File đề: " + exam.title}
                          </div>
                          <div className="text-[11px] text-slate-500 font-normal">
                            Xem nội dung đề trực tuyến
                          </div>
                        </div>
                      </div>
                      <span className="text-xs font-semibold text-[#1D4ED8] shrink-0 inline-flex items-center gap-1 group-hover:underline">
                        <span>Mở file</span>
                        <ExternalLink className="w-3.5 h-3.5" />
                      </span>
                    </button>
                  )
                )}

                {/* Tải phiếu trả lời trắc nghiệm A4 động chuẩn hệ thống OMR */}
                <button
                  type="button"
                  onClick={() =>
                    openPrintableDynamicAnswerSheet({
                      ...exam,
                      examTitle: exam.title,
                      studentSbd: formatStudentAutoSBD(profile),
                      studentName: profile?.full_name || ""
                    })
                  }
                  className="w-full p-3 bg-[#F8FAFC] hover:bg-white border border-slate-200/90 rounded-lg transition flex items-center justify-between gap-3 group cursor-pointer text-left"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Download className="w-4 h-4 text-[#1D4ED8] shrink-0" />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-800 truncate group-hover:text-[#1D4ED8] transition-colors">
                        Phiếu trả lời trắc nghiệm A4 chuẩn Bộ GD&amp;ĐT
                      </div>
                      <div className="text-[11px] text-slate-500 font-normal">
                        Mẫu phiếu in tự động điền SBD tương thích quét OMR
                      </div>
                    </div>
                  </div>
                  <span className="text-xs font-semibold text-[#1D4ED8] shrink-0 group-hover:underline">
                    Tải phiếu
                  </span>
                </button>
              </div>
            </div>

            {/* KHỐI 2: KẾT QUẢ & LỊCH SỬ LÀM BÀI */}
            <div className="bg-white p-5 rounded-xl border border-slate-200/90 space-y-4">
              <div className="flex items-center justify-between pb-2.5 border-b border-slate-100">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-800 flex items-center gap-2">
                  <Trophy className="w-4 h-4 text-[#1D4ED8]" />
                  <span>Kết quả &amp; Lịch sử làm bài</span>
                </h3>
                <span className="text-[11px] text-slate-500">{localAttempts.length} lần thi</span>
              </div>

              <div className="flex items-center gap-3.5 bg-[#F8FAFC] p-3.5 rounded-xl border border-slate-200/90">
                <div className="w-12 h-12 rounded-xl bg-blue-50 border border-blue-200 flex items-center justify-center text-[#1D4ED8] font-bold text-xl shrink-0">
                  {localAttempts.length > 0 ? maxScore.toFixed(1) : "--"}
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-bold text-slate-900">
                    {localAttempts.length > 0 ? "Điểm cao nhất của bạn" : "Chưa có lượt thi nào"}
                  </div>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    {"Thang điểm 10 • Thời gian " + durationMinutes + " phút"}
                  </p>
                </div>
              </div>

              <div className="space-y-2">
                <button
                  type="button"
                  onClick={onRetake}
                  className="w-full py-2.5 px-4 bg-[#1D4ED8] hover:bg-blue-800 text-white rounded-xl text-xs font-semibold transition flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5 fill-white" />
                  <span>Làm lại đề thi ngay</span>
                </button>

                <button
                  type="button"
                  onClick={() => setIsPaperScanModalOpen(true)}
                  className="w-full py-2.5 px-4 bg-white hover:bg-[#F8FAFC] text-slate-700 border border-slate-200/90 rounded-xl text-xs font-semibold transition flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Camera className="w-4 h-4 text-[#1D4ED8]" />
                  <span>Quét phiếu làm trên giấy</span>
                </button>

                {localAttempts.length > 0 && bestAttempt && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleTriggerReview(bestAttempt);
                    }}
                    className="w-full py-2.5 px-4 bg-[#F8FAFC] hover:bg-blue-50/40 text-[#1D4ED8] border border-slate-200/90 rounded-xl text-xs font-semibold transition flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <Eye className="w-4 h-4 text-[#1D4ED8]" />
                    <span>Xem lại bài làm của bạn</span>
                  </button>
                )}
              </div>

              <div className="pt-3.5 border-t border-slate-100 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-slate-800 flex items-center gap-1.5">
                    <History className="w-3.5 h-3.5 text-[#1D4ED8]" />
                    <span>{"Lịch sử làm bài (" + localAttempts.length + ")"}</span>
                  </span>
                </div>

                {sortedAttempts.length === 0 ? (
                  <div className="py-4 text-center text-xs text-slate-500">
                    Bạn chưa hoàn thành lượt thi nào cho đề này.
                  </div>
                ) : (
                  <div className="space-y-2 max-h-[260px] overflow-y-auto custom-scrollbar pr-0.5">
                    {sortedAttempts.map((att, idx) => {
                      const attScore = Number(att?.score ?? att?.points ?? 0);
                      const isBest = attScore === maxScore && maxScore > 0;
                      const correctVal =
                        att?.correctAnswers ?? att?.correctCount ?? att?.correct_count;
                      const totalQVal = att?.totalQuestions ?? att?.total_questions;
                      const isPaperAttempt =
                        att?.submission_type === "paper" ||
                        Boolean(att?.paper_scan_url) ||
                        Boolean(att?.omr_raw_data);

                      return (
                        <div
                          key={"attempt-" + (att.id || att.attemptId || "item") + "-" + idx}
                          className="p-3 rounded-lg border border-slate-200/90 bg-[#F8FAFC] hover:bg-white transition flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="text-xs font-semibold text-slate-800">
                                {"Lần " + (sortedAttempts.length - idx)}
                              </span>
                              <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-white text-slate-600 border border-slate-200/90">
                                {isPaperAttempt ? "Giấy" : "Web"}
                              </span>
                              {isBest && (
                                <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-blue-50 text-[#1D4ED8] border border-blue-200">
                                  Cao nhất
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5 text-[11px] text-slate-500 mt-1 flex-wrap">
                              <span>{formatAttemptDate(att)}</span>
                              <span>•</span>
                              <span>{formatAttemptDuration(att)}</span>
                              {correctVal !== undefined && totalQVal !== undefined && (
                                <>
                                  <span>•</span>
                                  <span>{correctVal + "/" + totalQVal + " câu"}</span>
                                </>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <div className="text-right">
                              <span
                                className={
                                  "text-sm font-bold " +
                                  (isBest ? "text-[#1D4ED8]" : "text-slate-800")
                                }
                              >
                                {attScore.toFixed(1)}
                              </span>
                              <span className="text-[10px] text-slate-500 block font-normal">
                                điểm
                              </span>
                            </div>

                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleTriggerReview(att);
                              }}
                              className="text-[#1D4ED8] hover:bg-blue-50 px-2 py-1 rounded-lg transition text-xs font-semibold flex items-center gap-1 border border-slate-200/90 bg-white cursor-pointer"
                              title={
                                isPaperAttempt
                                  ? "Xem ảnh chấm bài trên giấy"
                                  : "Xem lại bài làm trực tuyến"
                              }
                            >
                              <Eye className="w-3.5 h-3.5" />
                              <span>Xem</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </main>

      {/* MODAL CAMERA QUÉT PHIẾU BÀI LÀM TRÊN GIẤY */}
      <PaperScanModal
        isOpen={isPaperScanModalOpen}
        onClose={() => setIsPaperScanModalOpen(false)}
        exam={exam}
        profile={profile}
        isHomework={false}
        onScanComplete={async (attemptRecord) => {
          setIsPaperScanModalOpen(false);

          try {
            const res = await fetch("/api/student/scan-paper", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                attemptId: attemptRecord.id,
                examId: exam.id,
                examTitle: exam.title,
                studentId: profile?.id || profile?.username || "student",
                studentName: profile?.full_name || profile?.username || "Học sinh",
                school: profile?.school || "THPT",
                score: attemptRecord.score,
                totalQuestions: attemptRecord.totalQuestions,
                correctCount: attemptRecord.correctCount,
                answers: attemptRecord.answers,
                omrData: attemptRecord.omr_raw_data,
                imageBase64: attemptRecord.paper_scan_url
              })
            });

            if (res.ok) {
              const data = await res.json();
              if (data?.paperScanUrl) {
                attemptRecord.paper_scan_url = data.paperScanUrl;
              }
            }
          } catch {}

          setLocalAttempts((prev) => [attemptRecord, ...prev]);
          setPaperReviewAttempt(attemptRecord);
        }}
      />
    </motion.div>
  );
}
