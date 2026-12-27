"use client";

import React, { useState, useMemo, useEffect, useRef, useCallback } from "react";
import {
  Search,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
  Loader2
} from "lucide-react";
import { supabase } from "@/lib/supabaseClient";
import {
  extractExamQuestionCounts,
  deriveExamCode3Digits,
  formatStudentAutoSBD,
  generatePrintableAnswerSheetPagesSVG,
  openPrintableDynamicAnswerSheet,
  OMR_CANONICAL_WIDTH,
  OMR_CANONICAL_HEIGHT
} from "@/lib/omrEngine";
import { fetchExamForOMR } from "@/lib/omrPersistence";

/* ------------------------------------------------------------------ */
/* Giữ các export kiểu/hằng tương thích ngược (không ảnh hưởng tab khác) */
/* ------------------------------------------------------------------ */

export type AttendanceStatusType = "present" | "makeup_done" | "absent_need_makeup";

export interface MakeupSessionItem {
  date: string;
  shift: string;
  type: "makeup" | "support";
  note?: string;
}

export const SUPPORT_SHIFT_OPTIONS = [
  { id: "sang_1", label: "Sáng 1 (08:00 - 09:30)", group: "Ca Sáng" },
  { id: "sang_2", label: "Sáng 2 (09:30 - 11:00)", group: "Ca Sáng" },
  { id: "chieu_1", label: "Chiều 1 (14:30 - 16:00)", group: "Ca Chiều" },
  { id: "chieu_2", label: "Chiều 2 (16:00 - 17:30)", group: "Ca Chiều" },
  { id: "toi_1", label: "Tối 1 (18:00 - 19:30)", group: "Ca Tối" },
  { id: "toi_2", label: "Tối 2 (19:30 - 21:00)", group: "Ca Tối" },
  { id: "dem_online", label: "Đêm Online (22:00 - 23:00)", group: "Ca Đêm (Online)" }
] as const;

export interface StudentRecordWithSBD {
  id: string;
  sbd: string;
  username: string;
  full_name: string;
  school: string;
  grade?: string;
  mode: "Online" | "Offline";
  modeKey: "online" | "offline";
}

export interface PaperExamManagerTabProps {
  chapters?: any[];
  practiceExams?: any[];
  registeredStudents?: any[];
  allAttempts?: any[];
  setAllAttempts?: React.Dispatch<React.SetStateAction<any[]>> | ((attempts: any[]) => void);
  onOpenBulkScannerModal?: (selectedQuiz?: any) => void;
  showToast?: (msg: string, type?: "success" | "error") => void;
}

interface UnifiedQuizSourceItem {
  id: string;
  title: string;
  sourceType: "homework" | "test" | "practice";
  sourceLabel: string;
  examCode: string;
  part1Count: number;
  part2Count: number;
  part3Count: number;
  totalQuestions: number;
  hasKnownCount: boolean;
  rawQuizObj: any;
}

/**
 * Giữ export passthrough để không lỗi import ở các file cũ.
 * Nguồn SBD duy nhất của hệ thống là cột `profiles.student_code`.
 */
export function ensurePermanentStudentSBDList(rawStudents: any[]): any[] {
  return rawStudents || [];
}

function normalizeStr(str: any): string {
  if (!str) return "";
  return String(str)
    .normalize("NFC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function parseSbdNumber(sbdRaw: any): number {
  if (!sbdRaw) return 0;
  const digits = String(sbdRaw).replace(/\D/g, "");
  if (!digits) return 0;
  const num = parseInt(digits, 10);
  return isNaN(num) ? 0 : num;
}

function escapeHtml(value: any): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatStudentCode6Digits(student: any): string {
  const raw = student?.student_code ?? student?.studentCode ?? student?.sbd ?? "";
  const digits = String(raw).replace(/\D/g, "");
  if (digits) {
    return digits.padStart(6, "0").slice(-6);
  }
  return formatStudentAutoSBD(student);
}

function hasEmbeddedExamQuestions(examObj: any): boolean {
  if (!examObj || typeof examObj !== "object") return false;
  const candidates = [examObj.data, examObj.sections, examObj.questions];
  for (let c of candidates) {
    if (!c) continue;
    if (typeof c === "string") {
      try {
        c = JSON.parse(c);
      } catch {
        continue;
      }
    }
    if (Array.isArray(c) && c.length > 0) return true;
  }
  return false;
}

function hasExplicitMetadataCount(examObj: any): boolean {
  if (!examObj || typeof examObj !== "object") return false;
  const metaVal = Number(
    examObj.total_questions ??
      examObj.totalQuestions ??
      examObj.question_count ??
      examObj.questionCount ??
      examObj.questions_count ??
      examObj.questionsCount ??
      0
  );
  if (Number.isFinite(metaVal) && metaVal > 0) return true;
  const splitSum =
    (Number(examObj.part1Count ?? examObj.part1_count ?? 0) || 0) +
    (Number(examObj.part2Count ?? examObj.part2_count ?? 0) || 0) +
    (Number(examObj.part3Count ?? examObj.part3_count ?? 0) || 0);
  return splitSum > 0;
}

export default function PaperExamManagerTab({
  chapters = [],
  practiceExams = [],
  registeredStudents = [],
  allAttempts: propAttempts = [],
  setAllAttempts,
  onOpenBulkScannerModal,
  showToast
}: PaperExamManagerTabProps) {
  const [sourceFilter, setSourceFilter] = useState<"all" | "class_exam" | "practice">("all");
  const [selectedQuizId, setSelectedQuizId] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState<string>("");

  // Lazy-load cột `data` cho đề đang chọn để hiển thị đúng số câu thật (tránh lỗi mặc định 54 câu)
  const [hydratedQuizMap, setHydratedQuizMap] = useState<Record<string, any>>({});
  const [isHydratingExam, setIsHydratingExam] = useState<boolean>(false);
  const hydratingPromisesRef = useRef<Map<string, Promise<any | null>>>(new Map());

  const [showSheetPreviewModal, setShowSheetPreviewModal] = useState<boolean>(false);
  const [showSbdDirectoryModal, setShowSbdDirectoryModal] = useState<boolean>(false);
  const [sbdModalModeFilter, setSbdModalModeFilter] = useState<"all" | "offline" | "online">("all");
  const [sbdSearchQuery, setSbdSearchQuery] = useState<string>("");

  const [inspectingAttempt, setInspectingAttempt] = useState<any | null>(null);
  const [editScoreInput, setEditScoreInput] = useState<string>("");
  const [isSavingScore, setIsSavingScore] = useState<boolean>(false);
  const [zoomScale, setZoomScale] = useState<number>(1);

  const [isSyncingFromSupabase, setIsSyncingFromSupabase] = useState<boolean>(false);
  const [localAttempts, setLocalAttempts] = useState<any[]>([]);
  const [supabasePaperAttempts, setSupabasePaperAttempts] = useState<any[]>([]);
  const [fetchedProfiles, setFetchedProfiles] = useState<any[]>([]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const savedAtt = localStorage.getItem("edunexus_attempts");
      const delIds = new Set<string>(
        JSON.parse(localStorage.getItem("edunexus_deleted_attempt_ids") || "[]")
      );
      if (savedAtt) {
        const parsed = JSON.parse(savedAtt);
        if (Array.isArray(parsed)) {
          setLocalAttempts(parsed.filter((a: any) => !delIds.has(String(a?.id || ""))));
        }
      }
    } catch {}
  }, [propAttempts]);

  // Nếu prop `registeredStudents` chưa truyền, nạp nhẹ cột `student_code` từ bảng `profiles`
  useEffect(() => {
    if (Array.isArray(registeredStudents) && registeredStudents.length > 0) return;
    let cancelled = false;
    (async () => {
      try {
        const { data } = await supabase
          .from("profiles")
          .select("id, student_code, full_name, username, school, grade, role, learning_mode, study_mode")
          .limit(300);
        if (!cancelled && Array.isArray(data)) {
          setFetchedProfiles(
            data.filter((p: any) => p.role !== "admin" && p.role !== "teacher")
          );
        }
      } catch {}
    })();
    return () => {
      cancelled = true;
    };
  }, [registeredStudents]);

  const effectiveStudents = useMemo(() => {
    if (Array.isArray(registeredStudents) && registeredStudents.length > 0) {
      return registeredStudents;
    }
    return fetchedProfiles;
  }, [registeredStudents, fetchedProfiles]);

  /**
   * 1. NGUỒN SBD DUY NHẤT: đọc trực tiếp từ `profiles.student_code` (6 chữ số)
   */
  const sbdDirectoryList = useMemo<StudentRecordWithSBD[]>(() => {
    const pool: StudentRecordWithSBD[] = [];
    const seen = new Set<string>();

    (effectiveStudents || []).forEach((s: any) => {
      if (!s) return;
      const key = String(s.id || s.username || s.full_name || "").trim();
      if (!key || seen.has(key.toLowerCase())) return;
      seen.add(key.toLowerCase());

      const rawMode = String(s.learning_mode || s.study_mode || "offline").toLowerCase();
      const isOnline = rawMode.includes("on");

      pool.push({
        id: String(s.id || key),
        sbd: formatStudentCode6Digits(s),
        username: String(s.username || ""),
        full_name: String(s.full_name || s.name || s.username || "Học sinh"),
        school: String(s.school || "THPT"),
        grade: String(s.grade || "Lớp 12"),
        mode: isOnline ? "Online" : "Offline",
        modeKey: isOnline ? "online" : "offline"
      });
    });

    pool.sort((a, b) => parseSbdNumber(a.sbd) - parseSbdNumber(b.sbd));
    return pool;
  }, [effectiveStudents]);

  const sbdToStudentMap = useMemo(() => {
    const map = new Map<string, StudentRecordWithSBD>();
    sbdDirectoryList.forEach((item) => {
      map.set(item.sbd, item);
      const numericKey = String(parseSbdNumber(item.sbd));
      if (numericKey !== "0") map.set(numericKey, item);
      map.set(item.id.trim().toLowerCase(), item);
    });
    return map;
  }, [sbdDirectoryList]);

  const filteredSbdDirectory = useMemo(() => {
    const q = normalizeStr(sbdSearchQuery);
    return sbdDirectoryList
      .filter((stu) => {
        if (sbdModalModeFilter !== "all" && stu.modeKey !== sbdModalModeFilter) return false;
        if (!q) return true;
        return (
          normalizeStr(stu.full_name).includes(q) ||
          normalizeStr(stu.sbd).includes(q) ||
          normalizeStr(stu.school).includes(q)
        );
      })
      .map((stu, idx) => ({ ...stu, displayOrder: idx + 1 }));
  }, [sbdDirectoryList, sbdModalModeFilter, sbdSearchQuery]);

  /**
   * 2. NẠP DANH SÁCH BÀI THI GIẤY NHẸ TỪ SUPABASE (KHÔNG SELECT *)
   */
  const isFetchingRef = useRef<boolean>(false);

  const fetchPaperSubmissions = useCallback(
    async (showNotification: boolean = false) => {
      if (isFetchingRef.current) return;
      isFetchingRef.current = true;
      setIsSyncingFromSupabase(true);

      try {
        const delIds =
          typeof window !== "undefined"
            ? new Set<string>(
                JSON.parse(localStorage.getItem("edunexus_deleted_attempt_ids") || "[]")
              )
            : new Set<string>();

        const { data: sbAttempts, error: sbErr } = await supabase
          .from("exam_attempts")
          .select(
            "id, exam_id, student_id, student_name, exam_title, score, total_questions, correct_answers_count, submission_type, created_at"
          )
          .in("submission_type", ["paper", "digital_sheet"])
          .order("created_at", { ascending: false })
          .limit(100);

        if (sbErr) {
          if (showNotification && showToast) {
            showToast(`Không thể đồng bộ dữ liệu: ${sbErr.message || "Lỗi Supabase"}`, "error");
          }
          return;
        }

        if (Array.isArray(sbAttempts)) {
          const freshPaperList = sbAttempts
            .filter((row: any) => !delIds.has(String(row.id || "")))
            .map((row: any) => ({
              ...row,
              quizId: row.exam_id,
              studentId: row.student_id,
              studentDisplayName: row.student_name || "Học sinh",
              examDisplayTitle: row.exam_title || "Bài thi giấy",
              scoreVal: Number(row.score ?? 0),
              correctVal: Number(row.correct_answers_count ?? 0),
              totalQVal: Number(row.total_questions ?? 0),
              dateFormatted: row.created_at
                ? new Date(row.created_at).toLocaleString("vi-VN")
                : ""
            }));

          setSupabasePaperAttempts(freshPaperList);

          if (showNotification && showToast) {
            showToast(`Đã đồng bộ ${freshPaperList.length} bài thi từ hệ thống.`, "success");
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Lỗi đồng bộ dữ liệu.";
        if (showNotification && showToast) showToast(msg, "error");
      } finally {
        isFetchingRef.current = false;
        setIsSyncingFromSupabase(false);
      }
    },
    [showToast]
  );

  const hasFetchedOnceRef = useRef(false);

  useEffect(() => {
    if (!hasFetchedOnceRef.current) {
      hasFetchedOnceRef.current = true;
      fetchPaperSubmissions(false);
    }

    let timer: ReturnType<typeof setTimeout> | null = null;
    const channel = supabase
      .channel("paper-exams-realtime-sync")
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "exam_attempts" },
        () => {
          if (timer) clearTimeout(timer);
          timer = setTimeout(() => {
            fetchPaperSubmissions(false);
          }, 2500);
        }
      )
      .subscribe();

    return () => {
      if (timer) clearTimeout(timer);
      supabase.removeChannel(channel);
    };
  }, [fetchPaperSubmissions]);

  const effectiveAttempts = useMemo(() => {
    const map = new Map<string, any>();
    (Array.isArray(propAttempts) && propAttempts.length > 0 ? propAttempts : localAttempts).forEach(
      (a: any) => {
        if (a && a.id) map.set(String(a.id), a);
      }
    );
    supabasePaperAttempts.forEach((a: any) => {
      if (a && a.id) map.set(String(a.id), a);
    });
    return Array.from(map.values());
  }, [propAttempts, localAttempts, supabasePaperAttempts]);

  /**
   * 3. GOM DANH SÁCH ĐỀ + GHÉP DỮ LIỆU ĐÃ LAZY-LOAD (`hydratedQuizMap`)
   */
  const allUnifiedQuizzes = useMemo<UnifiedQuizSourceItem[]>(() => {
    const list: UnifiedQuizSourceItem[] = [];

    const buildItem = (
      rawObj: any,
      sourceType: "homework" | "test" | "practice",
      sourceLabel: string,
      fallbackTitle: string
    ): UnifiedQuizSourceItem => {
      const id = String(rawObj.id);
      const hydrated = hydratedQuizMap[id];
      const mergedObj = hydrated ? { ...rawObj, ...hydrated } : rawObj;
      const hasKnownCount =
        hasEmbeddedExamQuestions(mergedObj) || hasExplicitMetadataCount(mergedObj);
      const counts = extractExamQuestionCounts(mergedObj);

      return {
        id,
        title: String(mergedObj.title || fallbackTitle),
        sourceType,
        sourceLabel,
        examCode: deriveExamCode3Digits(mergedObj),
        part1Count: counts.part1Count,
        part2Count: counts.part2Count,
        part3Count: counts.part3Count,
        totalQuestions: counts.totalCount,
        hasKnownCount,
        rawQuizObj: mergedObj
      };
    };

    (chapters || []).forEach((chap: any) => {
      (chap?.lessons || []).forEach((les: any) => {
        (les?.homework_files || []).forEach((hw: any) => {
          if (!hw || hw.is_drive_file) return;
          list.push(buildItem(hw, "homework", "BTVN", "Bài tập về nhà"));
        });

        (les?.test_quizzes || []).forEach((tq: any) => {
          if (!tq || tq.is_drive_file) return;
          list.push(buildItem(tq, "test", "Đề KT", "Đề kiểm tra định kỳ"));
        });
      });
    });

    (practiceExams || []).forEach((pe: any) => {
      if (!pe) return;
      list.push(buildItem(pe, "practice", pe.category || "Luyện đề", "Đề luyện thi"));
    });

    return list;
  }, [chapters, practiceExams, hydratedQuizMap]);

  const filteredQuizzes = useMemo(() => {
    return allUnifiedQuizzes.filter((q) => {
      if (sourceFilter === "class_exam") {
        return q.sourceType === "homework" || q.sourceType === "test";
      }
      if (sourceFilter === "practice") {
        return q.sourceType === "practice";
      }
      return true;
    });
  }, [allUnifiedQuizzes, sourceFilter]);

  const activeSelectedQuiz = useMemo<UnifiedQuizSourceItem | null>(() => {
    if (selectedQuizId !== "all") {
      const exact = filteredQuizzes.find((q) => q.id === selectedQuizId);
      if (exact) return exact;
    }
    return filteredQuizzes[0] || null;
  }, [selectedQuizId, filteredQuizzes]);

  const ensureQuizHydrated = useCallback(
    async (quiz: UnifiedQuizSourceItem | null): Promise<any | null> => {
      if (!quiz) return null;
      if (hasEmbeddedExamQuestions(quiz.rawQuizObj)) {
        return quiz.rawQuizObj;
      }
      if (hydratedQuizMap[quiz.id]) {
        return { ...quiz.rawQuizObj, ...hydratedQuizMap[quiz.id] };
      }

      const existingPromise = hydratingPromisesRef.current.get(quiz.id);
      if (existingPromise) {
        return existingPromise;
      }

      setIsHydratingExam(true);

      const loadPromise = (async () => {
        try {
          const fetched = await fetchExamForOMR(supabase, quiz.id, quiz.sourceType, {
            fallbackTitle: quiz.title
          });
          if (fetched) {
            const merged = {
              ...quiz.rawQuizObj,
              ...fetched,
              sourceType: quiz.sourceType
            };
            setHydratedQuizMap((prev) => ({ ...prev, [quiz.id]: merged }));
            return merged;
          }
          return quiz.rawQuizObj;
        } catch (err) {
          const msg =
            err instanceof Error ? err.message : "Không thể tải chi tiết câu hỏi của đề.";
          if (showToast) showToast(msg, "error");
          return quiz.rawQuizObj;
        } finally {
          hydratingPromisesRef.current.delete(quiz.id);
          if (hydratingPromisesRef.current.size === 0) {
            setIsHydratingExam(false);
          }
        }
      })();

      hydratingPromisesRef.current.set(quiz.id, loadPromise);
      return loadPromise;
    },
    [hydratedQuizMap, showToast]
  );

  // Tự động lazy-load `data` khi chọn đề mới chưa có sẵn mảng câu hỏi
  useEffect(() => {
    if (!activeSelectedQuiz) return;
    if (hasEmbeddedExamQuestions(activeSelectedQuiz.rawQuizObj)) return;
    if (hydratedQuizMap[activeSelectedQuiz.id]) return;
    ensureQuizHydrated(activeSelectedQuiz);
  }, [activeSelectedQuiz, hydratedQuizMap, ensureQuizHydrated]);

  /**
   * 4. CÁC HÀNH ĐỘNG CHÍNH: IN PHIẾU A4, XEM MẪU, MỞ CAMERA CHẤM BÀI
   */
  const handleDirectPrintSheet = async () => {
    if (!activeSelectedQuiz) {
      if (showToast) showToast("Vui lòng chọn đề thi trước khi in phiếu.", "error");
      return;
    }
    // Nếu đề đã nạp sẵn mảng câu hỏi, gọi đồng bộ ngay trong user gesture để tránh trình duyệt chặn popup
    if (hasEmbeddedExamQuestions(activeSelectedQuiz.rawQuizObj)) {
      openPrintableDynamicAnswerSheet({
        ...activeSelectedQuiz.rawQuizObj,
        examTitle: activeSelectedQuiz.title,
        examCode: activeSelectedQuiz.examCode
      });
      return;
    }
    const fullExam = await ensureQuizHydrated(activeSelectedQuiz);
    openPrintableDynamicAnswerSheet({
      ...(fullExam || activeSelectedQuiz.rawQuizObj),
      examTitle: activeSelectedQuiz.title,
      examCode: activeSelectedQuiz.examCode
    });
  };

  const handleOpenPreviewModal = async () => {
    if (!activeSelectedQuiz) return;
    await ensureQuizHydrated(activeSelectedQuiz);
    setShowSheetPreviewModal(true);
  };

  const handleOpenScanner = async () => {
    if (!activeSelectedQuiz) {
      if (showToast) showToast("Vui lòng chọn đề thi trước khi chấm phiếu.", "error");
      return;
    }
    const fullExam = await ensureQuizHydrated(activeSelectedQuiz);
    const payload = {
      ...(fullExam || activeSelectedQuiz.rawQuizObj),
      id: activeSelectedQuiz.id,
      title: activeSelectedQuiz.title,
      examCode: activeSelectedQuiz.examCode,
      sourceType: activeSelectedQuiz.sourceType
    };
    if (typeof onOpenBulkScannerModal === "function") {
      onOpenBulkScannerModal(payload);
    } else if (showToast) {
      showToast("Chưa kết nối cửa sổ Camera chấm phiếu.", "error");
    }
  };

  /**
   * 5. DANH SÁCH BÀI THI GIẤY ĐÃ CHẤM
   */
  const paperSubmissionsList = useMemo(() => {
    const quizMapById = new Map<string, UnifiedQuizSourceItem>();
    const quizMapByTitle = new Map<string, UnifiedQuizSourceItem>();
    allUnifiedQuizzes.forEach((q) => {
      quizMapById.set(q.id.trim().toLowerCase(), q);
      quizMapByTitle.set(normalizeStr(q.title), q);
    });

    return (effectiveAttempts || [])
      .filter((att: any) => {
        if (!att) return false;
        const meta = att.answers?.__paper_omr_meta || att.user_answers?.__paper_omr_meta;
        return (
          att.submission_type === "paper" ||
          att.submission_type === "digital_sheet" ||
          Boolean(att.scanned_image_url) ||
          Boolean(att.paper_scan_url) ||
          Boolean(att.omr_raw_data) ||
          Boolean(meta)
        );
      })
      .map((att: any) => {
        const meta = att.answers?.__paper_omr_meta || att.user_answers?.__paper_omr_meta || {};
        const qId = String(att.quizId || att.quiz_id || att.exam_id || "").trim().toLowerCase();
        const qTitle = normalizeStr(
          att.examTitle || att.quizTitle || att.quiz_title || att.title || meta.exam_title || ""
        );
        const matchedQuiz =
          (qId && quizMapById.get(qId)) || (qTitle && quizMapByTitle.get(qTitle)) || null;

        const sourceType: "homework" | "test" | "practice" = matchedQuiz
          ? matchedQuiz.sourceType
          : meta.source_type ||
            (att.isHomework || att.is_homework || att.type === "homework"
              ? "homework"
              : att.type === "test"
                ? "test"
                : "practice");

        const rawDate = att.createdAt || att.created_at || att.submittedAt;
        const validDate = rawDate ? new Date(rawDate) : new Date();

        const stuIdStr = String(att.studentId || att.student_id || "").trim();
        const matchedStu = sbdToStudentMap.get(stuIdStr.toLowerCase());

        const detectedSbd =
          att.omr_raw_data?.detected_sbd ||
          meta.detected_sbd ||
          matchedStu?.sbd ||
          formatStudentAutoSBD(stuIdStr || 1);

        const detectedCode =
          att.omr_raw_data?.detected_exam_code ||
          meta.detected_exam_code ||
          matchedQuiz?.examCode ||
          "101";

        const flaggedList: number[] = Array.isArray(att.flagged_questions)
          ? att.flagged_questions
          : Array.isArray(att.omr_raw_data?.flagged_questions)
            ? att.omr_raw_data.flagged_questions
            : Array.isArray(meta.flagged_questions)
              ? meta.flagged_questions
              : [];

        return {
          ...att,
          resolvedQuiz: matchedQuiz,
          sourceType,
          sourceLabel:
            sourceType === "homework"
              ? "BTVN"
              : sourceType === "test"
                ? "Đề KT"
                : "Luyện đề",
          detectedSbd,
          detectedCode,
          flaggedList,
          paperScanUrl:
            att.scanned_image_url ||
            att.paper_scan_url ||
            meta.scanned_image_url ||
            att.omr_raw_data?.warped_image_data_url ||
            "",
          studentDisplayName:
            matchedStu?.full_name ||
            att.studentName ||
            att.student_name ||
            meta.student_name ||
            "Học sinh",
          examDisplayTitle:
            matchedQuiz?.title ||
            att.examTitle ||
            att.quizTitle ||
            meta.exam_title ||
            "Bài thi giấy",
          scoreVal: Number(att.score ?? att.points ?? 0),
          correctVal: Number(
            att.correct_answers_count ?? att.correctCount ?? att.correct_count ?? 0
          ),
          totalQVal: Number(
            att.totalQuestions ??
              att.total_questions ??
              (matchedQuiz?.hasKnownCount ? matchedQuiz.totalQuestions : 0)
          ),
          dateFormatted: validDate.toLocaleString("vi-VN", {
            hour: "2-digit",
            minute: "2-digit",
            day: "2-digit",
            month: "2-digit",
            year: "numeric"
          })
        };
      })
      .filter((item) => {
        if (sourceFilter === "class_exam" && item.sourceType === "practice") return false;
        if (sourceFilter === "practice" && item.sourceType !== "practice") return false;
        if (
          selectedQuizId !== "all" &&
          String(item.quizId || item.quiz_id || item.exam_id || "") !== selectedQuizId
        ) {
          return false;
        }
        if (searchQuery.trim()) {
          const q = normalizeStr(searchQuery);
          const matchName = normalizeStr(item.studentDisplayName).includes(q);
          const matchExam = normalizeStr(item.examDisplayTitle).includes(q);
          const matchSbd = normalizeStr(item.detectedSbd).includes(q);
          if (!matchName && !matchExam && !matchSbd) return false;
        }
        return true;
      });
  }, [
    effectiveAttempts,
    allUnifiedQuizzes,
    sbdToStudentMap,
    sourceFilter,
    selectedQuizId,
    searchQuery
  ]);

  const handlePrintSbdDirectory = () => {
    if (typeof window === "undefined") return;
    const win = window.open("", "_blank");
    if (!win) return;

    const rowsHtml = filteredSbdDirectory
      .map(
        (stu) => `
          <tr>
            <td style="text-align:center; font-weight:bold;">${stu.displayOrder}</td>
            <td style="text-align:center; font-weight:bold; color:#1D4ED8; font-size:15px; letter-spacing:1px; font-family:monospace;">${escapeHtml(stu.sbd)}</td>
            <td style="font-weight:bold;">${escapeHtml(stu.full_name)}</td>
            <td>${escapeHtml(stu.school)}</td>
            <td style="text-align:center;">${escapeHtml(stu.mode)}</td>
          </tr>
        `
      )
      .join("");

    win.document.open();
    win.document.write(`
      <!DOCTYPE html>
      <html lang="vi">
      <head>
        <meta charset="UTF-8" />
        <title>Bảng tra cứu Số báo danh (SBD) — Tâm Chí Tài</title>
        <style>
          @page { size: A4 portrait; margin: 10mm; }
          body { font-family: 'Times New Roman', Times, serif; padding: 12px; color: #0f172a; }
          h2 { margin: 0 0 6px 0; color: #1D4ED8; text-transform: uppercase; font-size: 18px; text-align: center; }
          p { margin: 0 0 14px 0; font-size: 13px; color: #475569; text-align: center; font-style: italic; }
          table { width: 100%; border-collapse: collapse; font-size: 13.5px; }
          th, td { border: 1px solid #cbd5e1; padding: 8px 12px; text-align: left; }
          th { background: #f8fafc; color: #1e293b; text-transform: uppercase; font-size: 11.5px; }
          tr:nth-child(even) { background: #f8fafc; }
        </style>
      </head>
      <body>
        <h2>BẢNG TRA CỨU SỐ BÁO DANH (SBD) — TÂM CHÍ TÀI (TCT)</h2>
        <p>Số báo danh 6 chữ số đồng bộ từ hồ sơ học viên để tô vào mục 7 trên Phiếu trả lời trắc nghiệm A4.</p>
        <table>
          <thead>
            <tr>
              <th style="width:48px; text-align:center;">STT</th>
              <th style="width:140px; text-align:center;">SỐ BÁO DANH</th>
              <th>Họ và tên học sinh</th>
              <th>Trường THPT</th>
              <th style="width:100px; text-align:center;">Hình thức</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
        <script>window.onload = () => window.print();</script>
      </body>
      </html>
    `);
    win.document.close();
  };

  const handleSaveInspectScore = async () => {
    if (!inspectingAttempt || isSavingScore) return;
    const newScore = Number(String(editScoreInput).replace(",", "."));
    if (isNaN(newScore) || newScore < 0 || newScore > 10) {
      if (showToast) showToast("Vui lòng nhập điểm hợp lệ từ 0 đến 10.", "error");
      return;
    }

    setIsSavingScore(true);
    const targetId = String(inspectingAttempt.id || "");
    const examIdVal = String(
      inspectingAttempt.exam_id || inspectingAttempt.quiz_id || inspectingAttempt.quizId || ""
    ).trim();
    const studentIdVal = String(
      inspectingAttempt.student_id || inspectingAttempt.studentId || ""
    ).trim();
    const isLocalFallbackId = targetId.startsWith("paper_") || targetId.startsWith("local_");
    const nowIso = new Date().toISOString();

    try {
      const updateQuery =
        isLocalFallbackId && examIdVal && studentIdVal
          ? supabase
              .from("exam_attempts")
              .update({ score: newScore, updated_at: nowIso })
              .eq("exam_id", examIdVal)
              .eq("student_id", studentIdVal)
          : supabase
              .from("exam_attempts")
              .update({ score: newScore, updated_at: nowIso })
              .eq("id", targetId);

      const { error: updateErr } = await updateQuery;

      if (updateErr) {
        throw new Error(updateErr.message || "Không thể cập nhật điểm trên Supabase.");
      }

      const updatedList = effectiveAttempts.map((a: any) =>
        String(a?.id || "") === targetId ? { ...a, score: newScore, points: newScore } : a
      );

      if (typeof setAllAttempts === "function") {
        (setAllAttempts as any)(updatedList);
      }
      setLocalAttempts(updatedList);
      setSupabasePaperAttempts((prev) =>
        prev.map((a: any) =>
          String(a?.id || "") === targetId
            ? { ...a, score: newScore, points: newScore, scoreVal: newScore }
            : a
        )
      );
      setInspectingAttempt((prev: any) =>
        prev ? { ...prev, score: newScore, scoreVal: newScore } : null
      );

      if (typeof window !== "undefined") {
        try {
          localStorage.setItem("edunexus_attempts", JSON.stringify(updatedList));
          window.dispatchEvent(new Event("storage"));
        } catch {}
      }

      if (showToast) {
        showToast("Đã cập nhật điểm bài thi giấy.", "success");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Lỗi cập nhật điểm bài thi giấy.";
      if (showToast) showToast(msg, "error");
    } finally {
      setIsSavingScore(false);
    }
  };

  const handleDeletePaperAttempt = async (att: any) => {
    if (!confirm(`Xác nhận xóa bài nộp trên giấy của ${att.studentDisplayName}?`)) return;
    const targetId = String(att.id || "");
    const examIdVal = String(att.exam_id || att.quiz_id || att.quizId || "").trim();
    const studentIdVal = String(att.student_id || att.studentId || "").trim();
    const isLocalFallbackId = targetId.startsWith("paper_") || targetId.startsWith("local_");

    try {
      const deleteQuery =
        isLocalFallbackId && examIdVal && studentIdVal
          ? supabase
              .from("exam_attempts")
              .delete()
              .eq("exam_id", examIdVal)
              .eq("student_id", studentIdVal)
          : supabase.from("exam_attempts").delete().eq("id", targetId);

      const { error: delErr } = await deleteQuery;

      if (delErr) {
        throw new Error(delErr.message || "Không thể xóa bài nộp trên Supabase.");
      }

      const updated = effectiveAttempts.filter((a: any) => String(a?.id || "") !== targetId);

      if (typeof setAllAttempts === "function") {
        (setAllAttempts as any)(updated);
      }
      setLocalAttempts(updated);
      setSupabasePaperAttempts((prev) => prev.filter((a: any) => String(a?.id || "") !== targetId));

      if (typeof window !== "undefined") {
        try {
          const delIds = JSON.parse(localStorage.getItem("edunexus_deleted_attempt_ids") || "[]");
          localStorage.setItem(
            "edunexus_deleted_attempt_ids",
            JSON.stringify(Array.from(new Set([...delIds, targetId])))
          );
          localStorage.setItem("edunexus_attempts", JSON.stringify(updated));
          window.dispatchEvent(new Event("storage"));
        } catch {}
      }

      if (showToast) {
        showToast("Đã xóa bài nộp phiếu giấy.", "success");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Lỗi xóa bài nộp.";
      if (showToast) showToast(msg, "error");
    }
  };

  const previewSvgPages = useMemo(() => {
    if (!showSheetPreviewModal || !activeSelectedQuiz) return [];
    return generatePrintableAnswerSheetPagesSVG({
      ...activeSelectedQuiz.rawQuizObj,
      examTitle: activeSelectedQuiz.title,
      examCode: activeSelectedQuiz.examCode
    });
  }, [showSheetPreviewModal, activeSelectedQuiz]);

  return (
    <div className="space-y-4 max-w-6xl mx-auto text-left font-sans">
      {/* 1. HEADER & BỘ CHỌN ĐỀ TỐI GIẢN */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3.5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-200 pb-3.5">
          <div>
            <h2 className="text-base font-bold text-slate-900 tracking-tight">
              Quản lý &amp; Chấm thi Phiếu giấy (OMR)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Chọn đề, xuất phiếu in A4 và chấm bài qua Camera. SBD đồng bộ trực tiếp từ hồ sơ học viên.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowSbdDirectoryModal(true)}
              className="px-3 py-2 rounded-lg bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 text-xs font-semibold transition cursor-pointer"
            >
              Bảng SBD ({sbdDirectoryList.length})
            </button>

            <div className="inline-flex items-center rounded-lg border border-slate-200 bg-white overflow-hidden">
              <button
                type="button"
                disabled={!activeSelectedQuiz || isHydratingExam}
                onClick={handleDirectPrintSheet}
                className="px-3.5 py-2 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold transition cursor-pointer disabled:opacity-50"
              >
                In phiếu A4
              </button>
              <button
                type="button"
                disabled={!activeSelectedQuiz || isHydratingExam}
                onClick={handleOpenPreviewModal}
                className="px-2.5 py-2 bg-slate-50 hover:bg-slate-100 text-slate-600 border-l border-slate-200 text-[11px] font-medium transition cursor-pointer disabled:opacity-50"
              >
                Xem mẫu
              </button>
            </div>

            <button
              type="button"
              disabled={!activeSelectedQuiz || isHydratingExam}
              onClick={handleOpenScanner}
              className="px-3.5 py-2 rounded-lg bg-[#1D4ED8] hover:bg-blue-800 text-white text-xs font-semibold transition cursor-pointer disabled:opacity-50"
            >
              Mở Camera Chấm bài
            </button>
          </div>
        </div>

        {/* 2. THANH LỌC GỌN: 3 NÚT NGUỒN + 1 Ô CHỌN ĐỀ */}
        <div className="flex flex-col md:flex-row md:items-center gap-2.5">
          <div className="inline-flex items-center gap-1 bg-slate-50 p-1 rounded-lg border border-slate-200 shrink-0">
            {(
              [
                { key: "all", label: "Tất cả" },
                { key: "class_exam", label: "BTVN & Đề KT" },
                { key: "practice", label: "Luyện đề" }
              ] as const
            ).map((item) => {
              const active = sourceFilter === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => {
                    setSourceFilter(item.key);
                    setSelectedQuizId("all");
                  }}
                  className={`px-3 py-1.5 rounded-md text-xs font-semibold transition cursor-pointer ${
                    active
                      ? "bg-[#1D4ED8] text-white"
                      : "text-slate-600 hover:bg-white hover:text-slate-900"
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </div>

          <div className="flex-1 flex items-center gap-2 min-w-0">
            <select
              value={activeSelectedQuiz?.id || "all"}
              onChange={(e) => setSelectedQuizId(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-slate-50 border border-slate-200 text-xs font-semibold text-slate-800 outline-none focus:border-[#1D4ED8] cursor-pointer"
            >
              {filteredQuizzes.length === 0 ? (
                <option value="all">Không có đề thi trong nhóm này</option>
              ) : (
                filteredQuizzes.map((q) => (
                  <option key={q.id} value={q.id}>
                    [{q.sourceLabel} • Mã đề {q.examCode}] {q.title}
                    {q.hasKnownCount ? ` (${q.totalQuestions} câu)` : ""}
                  </option>
                ))
              )}
            </select>

            {isHydratingExam && (
              <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-500 shrink-0">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#1D4ED8]" />
                <span>Đang tải đề</span>
              </span>
            )}
          </div>
        </div>
      </div>

      {/* 3. BẢNG DANH SÁCH BÀI THI GIẤY ĐÃ CHẤM */}
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <h3 className="font-bold text-slate-900 text-sm">
              Bài thi trên giấy đã chấm ({paperSubmissionsList.length})
            </h3>
            <button
              type="button"
              disabled={isSyncingFromSupabase}
              onClick={() => fetchPaperSubmissions(true)}
              className="px-2.5 py-1 rounded-lg bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
            >
              {isSyncingFromSupabase && (
                <Loader2 className="w-3 h-3 animate-spin text-[#1D4ED8]" />
              )}
              <span>Đồng bộ</span>
            </button>
          </div>

          <div className="relative min-w-[220px]">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Tìm học sinh, SBD, tên đề..."
              className="w-full pl-8 pr-7 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-medium outline-none focus:border-[#1D4ED8]"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                aria-label="Xóa tìm kiếm"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-slate-50 text-[11px] uppercase tracking-wider text-slate-500 border-b border-slate-200">
              <tr>
                <th className="py-3 px-3 text-center w-12">STT</th>
                <th className="py-3 px-4">Học sinh</th>
                <th className="py-3 px-3 text-center">SBD</th>
                <th className="py-3 px-4">Tên bài thi</th>
                <th className="py-3 px-3 text-center">Mã đề</th>
                <th className="py-3 px-3 text-center">Câu đúng</th>
                <th className="py-3 px-3 text-center">Điểm số</th>
                <th className="py-3 px-3 text-center">Trạng thái</th>
                <th className="py-3 px-4 text-right">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {paperSubmissionsList.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-12 text-center text-slate-400">
                    Chưa có bài làm trên giấy nào. Chọn đề phía trên rồi bấm{" "}
                    <strong className="text-slate-600">Mở Camera Chấm bài</strong> hoặc{" "}
                    <strong className="text-slate-600">Đồng bộ</strong>.
                  </td>
                </tr>
              ) : (
                paperSubmissionsList.map((item, idx) => {
                  const hasWarning = item.flaggedList && item.flaggedList.length > 0;
                  return (
                    <tr key={item.id || idx} className="hover:bg-slate-50/70 transition-colors">
                      <td className="py-3 px-3 text-center font-semibold text-slate-400">
                        {idx + 1}
                      </td>
                      <td className="py-3 px-4 font-semibold text-slate-800">
                        <div>{item.studentDisplayName}</div>
                        <span className="text-[10px] text-slate-400 font-normal">
                          {item.dateFormatted}
                        </span>
                      </td>
                      <td className="py-3 px-3 text-center">
                        <span className="px-2 py-0.5 rounded bg-slate-50 text-[#1D4ED8] font-mono font-bold text-[11px] border border-slate-200">
                          {item.detectedSbd}
                        </span>
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-semibold text-slate-800">{item.examDisplayTitle}</div>
                        <span className="inline-block mt-0.5 px-1.5 py-0.5 rounded text-[10px] font-medium bg-slate-100 text-slate-600">
                          {item.sourceLabel}
                        </span>
                      </td>
                      <td className="py-3 px-3 text-center font-semibold text-slate-700">
                        {item.detectedCode}
                      </td>
                      <td className="py-3 px-3 text-center font-semibold text-slate-700 tabular-nums">
                        {item.correctVal}/{item.totalQVal || "--"}
                      </td>
                      <td className="py-3 px-3 text-center">
                        <span className="px-2.5 py-1 rounded-md bg-blue-50 text-[#1D4ED8] border border-blue-200 font-bold text-xs tabular-nums">
                          {item.scoreVal.toFixed(2)}đ
                        </span>
                      </td>
                      <td className="py-3 px-3 text-center">
                        {hasWarning ? (
                          <span
                            className="inline-block px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-300 text-[10px] font-semibold"
                            title={`Câu cần đối soát: ${item.flaggedList.join(", ")}`}
                          >
                            Kiểm tra ({item.flaggedList.length})
                          </span>
                        ) : (
                          <span className="inline-block px-2 py-0.5 rounded bg-slate-50 text-slate-600 border border-slate-200 text-[10px] font-semibold">
                            Hợp lệ
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={async () => {
                              setZoomScale(1);
                              setEditScoreInput(item.scoreVal.toFixed(2));
                              setInspectingAttempt(item);

                              if (!item.paperScanUrl || !item.answers) {
                                try {
                                  const { data } = await supabase
                                    .from("exam_attempts")
                                    .select("scanned_image_url, answers")
                                    .eq("id", item.id)
                                    .maybeSingle();

                                  if (data) {
                                    const meta = data.answers?.__paper_omr_meta || {};
                                    setInspectingAttempt((prev: any) =>
                                      prev && prev.id === item.id
                                        ? {
                                            ...prev,
                                            paperScanUrl:
                                              data.scanned_image_url ||
                                              meta.scanned_image_url ||
                                              prev.paperScanUrl,
                                            detectedSbd: meta.detected_sbd || prev.detectedSbd,
                                            detectedCode:
                                              meta.detected_exam_code || prev.detectedCode,
                                            flaggedList: Array.isArray(meta.flagged_questions)
                                              ? meta.flagged_questions
                                              : prev.flaggedList,
                                            answers: data.answers || prev.answers
                                          }
                                        : prev
                                    );
                                  }
                                } catch {}
                              }
                            }}
                            className="px-2.5 py-1 rounded-md bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 text-[11px] font-semibold transition cursor-pointer"
                          >
                            Xem &amp; Sửa
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeletePaperAttempt(item)}
                            className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition cursor-pointer"
                            title="Xóa bài nộp này"
                            aria-label="Xóa bài nộp"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* MODAL 1: XEM MẪU PHIẾU TRẢ LỜI A4 */}
      {showSheetPreviewModal && activeSelectedQuiz && (
        <div
          onClick={() => setShowSheetPreviewModal(false)}
          className="fixed inset-0 z-[500] bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5 cursor-pointer"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-xl max-w-4xl w-full max-h-[94vh] border border-slate-200 flex flex-col overflow-hidden cursor-default"
          >
            <div className="px-5 py-3.5 bg-white border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 shrink-0">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  {activeSelectedQuiz.title} — Mã đề: {activeSelectedQuiz.examCode} (
                  {activeSelectedQuiz.totalQuestions} câu)
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Khổ chuẩn A4 ({previewSvgPages.length} trang)
                </p>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleDirectPrintSheet}
                  className="px-3.5 py-1.5 rounded-lg bg-[#1D4ED8] hover:bg-blue-800 text-white text-xs font-semibold transition cursor-pointer"
                >
                  In / Lưu PDF A4
                </button>
                <button
                  type="button"
                  onClick={() => setShowSheetPreviewModal(false)}
                  className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-500 hover:text-slate-800 transition cursor-pointer"
                  aria-label="Đóng xem mẫu"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-4 sm:p-6 bg-slate-50 space-y-6 custom-scrollbar flex flex-col items-center">
              {previewSvgPages.map((svgMarkup, idx) => (
                <div
                  key={idx}
                  className="w-full max-w-[760px] bg-white rounded-lg border border-slate-200 overflow-hidden"
                >
                  <div className="px-4 py-1.5 bg-slate-50 border-b border-slate-200 text-slate-600 text-[11px] font-semibold flex justify-between">
                    <span>
                      Trang {idx + 1} / {previewSvgPages.length}
                    </span>
                    <span>Khổ chuẩn A4</span>
                  </div>
                  <div className="w-full" dangerouslySetInnerHTML={{ __html: svgMarkup }} />
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* MODAL 2: BẢNG TRA CỨU & IN SBD (CHỈ TRA CỨU + IN BẢNG SBD) */}
      {showSbdDirectoryModal && (
        <div
          onClick={() => setShowSbdDirectoryModal(false)}
          className="fixed inset-0 z-[500] bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 cursor-pointer"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-xl max-w-4xl w-full max-h-[90vh] border border-slate-200 flex flex-col overflow-hidden cursor-default"
          >
            <div className="p-4 sm:p-5 border-b border-slate-200 bg-white space-y-3 shrink-0">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    Bảng tra cứu Số báo danh ({filteredSbdDirectory.length} học viên)
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Đồng bộ trực tiếp từ mã số học viên trong hồ sơ.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handlePrintSbdDirectory}
                    className="px-3.5 py-2 rounded-lg bg-[#1D4ED8] hover:bg-blue-800 text-white text-xs font-semibold transition cursor-pointer"
                  >
                    In bảng SBD
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowSbdDirectoryModal(false)}
                    className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-500 hover:text-slate-800 cursor-pointer"
                    aria-label="Đóng bảng SBD"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="inline-flex items-center gap-1 bg-slate-50 p-1 rounded-lg border border-slate-200 w-fit">
                  {(
                    [
                      { key: "all", label: `Tất cả (${sbdDirectoryList.length})` },
                      {
                        key: "offline",
                        label: `Offline (${sbdDirectoryList.filter((x) => x.modeKey === "offline").length})`
                      },
                      {
                        key: "online",
                        label: `Online (${sbdDirectoryList.filter((x) => x.modeKey === "online").length})`
                      }
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.key}
                      type="button"
                      onClick={() => setSbdModalModeFilter(tab.key)}
                      className={`px-3 py-1 rounded-md text-xs font-semibold transition cursor-pointer ${
                        sbdModalModeFilter === tab.key
                          ? "bg-[#1D4ED8] text-white"
                          : "text-slate-600 hover:bg-white hover:text-slate-900"
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                <div className="relative sm:w-64">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={sbdSearchQuery}
                    onChange={(e) => setSbdSearchQuery(e.target.value)}
                    placeholder="Tìm theo tên, SBD, trường..."
                    className="w-full pl-8 pr-7 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-medium outline-none focus:border-[#1D4ED8]"
                  />
                  {sbdSearchQuery && (
                    <button
                      type="button"
                      onClick={() => setSbdSearchQuery("")}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                      aria-label="Xóa bộ lọc SBD"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-4 custom-scrollbar">
              <table className="w-full text-left text-xs border border-slate-200 rounded-lg overflow-hidden border-collapse">
                <thead className="bg-slate-50 text-[11px] font-bold uppercase text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="py-2.5 px-3 text-center w-12">STT</th>
                    <th className="py-2.5 px-3 text-center w-32">SBD (6 số)</th>
                    <th className="py-2.5 px-3">Họ và tên</th>
                    <th className="py-2.5 px-3">Trường THPT</th>
                    <th className="py-2.5 px-3 text-center w-24">Hình thức</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredSbdDirectory.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-10 text-center text-slate-400">
                        Không có học viên nào khớp bộ lọc.
                      </td>
                    </tr>
                  ) : (
                    filteredSbdDirectory.map((stu) => (
                      <tr key={stu.id} className="hover:bg-slate-50">
                        <td className="py-2.5 px-3 text-center font-semibold text-slate-400">
                          {stu.displayOrder}
                        </td>
                        <td className="py-2.5 px-3 text-center">
                          <span className="px-2 py-0.5 rounded bg-slate-50 text-[#1D4ED8] border border-slate-200 font-mono font-bold text-xs">
                            {stu.sbd}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 font-semibold text-slate-800">
                          {stu.full_name}
                        </td>
                        <td className="py-2.5 px-3 text-slate-600">{stu.school}</td>
                        <td className="py-2.5 px-3 text-center">
                          <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-slate-100 text-slate-600">
                            {stu.mode}
                          </span>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 3: XEM PHIẾU ĐÃ CHẤM & SỬA ĐIỂM */}
      {inspectingAttempt && (
        <div
          onClick={() => setInspectingAttempt(null)}
          className="fixed inset-0 z-[550] bg-slate-950/65 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5 cursor-pointer"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-xl max-w-4xl w-full max-h-[94vh] border border-slate-200 flex flex-col overflow-hidden cursor-default"
          >
            <div className="px-5 py-3.5 bg-white border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 shrink-0">
              <div>
                <span className="text-[11px] text-slate-500 font-medium block">
                  SBD: {inspectingAttempt.detectedSbd} • Mã đề: {inspectingAttempt.detectedCode}
                </span>
                <h4 className="text-sm font-bold text-slate-900 mt-0.5">
                  {inspectingAttempt.studentDisplayName} — {inspectingAttempt.examDisplayTitle}
                </h4>
              </div>

              <div className="flex items-center gap-2">
                <div className="inline-flex items-center gap-1.5 bg-slate-50 px-2.5 py-1 rounded-lg border border-slate-200">
                  <span className="text-xs font-medium text-slate-600">Điểm:</span>
                  <input
                    type="number"
                    step="0.1"
                    min="0"
                    max="10"
                    value={editScoreInput}
                    onChange={(e) => setEditScoreInput(e.target.value)}
                    className="w-16 bg-white text-slate-900 font-bold text-xs text-center py-1 rounded border border-slate-200 outline-none focus:border-[#1D4ED8]"
                  />
                  <button
                    type="button"
                    disabled={isSavingScore}
                    onClick={handleSaveInspectScore}
                    className="px-3 py-1 rounded-md bg-[#1D4ED8] hover:bg-blue-800 text-white text-xs font-semibold transition cursor-pointer disabled:opacity-50"
                  >
                    {isSavingScore ? "Đang lưu..." : "Lưu"}
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => setZoomScale((z) => Math.max(0.8, Number((z - 0.25).toFixed(2))))}
                  className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 cursor-pointer"
                  aria-label="Thu nhỏ"
                >
                  <ZoomOut className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setZoomScale((z) => Math.min(2.2, Number((z + 0.25).toFixed(2))))}
                  className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 cursor-pointer"
                  aria-label="Phóng to"
                >
                  <ZoomIn className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setInspectingAttempt(null)}
                  className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-500 hover:text-slate-800 transition cursor-pointer"
                  aria-label="Đóng cửa sổ"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-auto p-5 custom-scrollbar flex items-start justify-center bg-slate-50">
              {inspectingAttempt.paperScanUrl ? (
                <div
                  style={{
                    width: `${Math.round(560 * zoomScale)}px`,
                    aspectRatio: `${OMR_CANONICAL_WIDTH} / ${OMR_CANONICAL_HEIGHT}`,
                    transition: "width 0.18s ease-out"
                  }}
                  className="relative rounded-lg overflow-hidden border border-slate-200 bg-white shrink-0"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={inspectingAttempt.paperScanUrl}
                    alt="Phiếu thi gốc của học sinh"
                    className="w-full h-full object-fill block"
                  />
                  {inspectingAttempt.omr_raw_data?.bubble_coordinates && (
                    <svg
                      viewBox={`0 0 ${
                        inspectingAttempt.omr_raw_data.canonical_width || OMR_CANONICAL_WIDTH
                      } ${
                        inspectingAttempt.omr_raw_data.canonical_height || OMR_CANONICAL_HEIGHT
                      }`}
                      preserveAspectRatio="none"
                      className="absolute inset-0 w-full h-full pointer-events-none"
                    >
                      {inspectingAttempt.omr_raw_data.bubble_coordinates
                        .filter((b: any) => b.status !== "unfilled")
                        .map((b: any) => {
                          const strokeColor =
                            b.status === "correct"
                              ? "#10B981"
                              : b.status === "wrong"
                                ? "#EF4444"
                                : b.status === "expected_missed"
                                  ? "#1D4ED8"
                                  : "#D97706";

                          return (
                            <circle
                              key={b.id}
                              cx={b.x}
                              cy={b.y}
                              r={b.r + 2.5}
                              fill={
                                b.status === "correct"
                                  ? "rgba(16,185,129,0.22)"
                                  : b.status === "wrong"
                                    ? "rgba(239,68,68,0.22)"
                                    : "none"
                              }
                              stroke={strokeColor}
                              strokeWidth={2}
                              strokeDasharray={
                                b.status === "expected_missed" ? "4 2" : undefined
                              }
                            />
                          );
                        })}
                    </svg>
                  )}
                </div>
              ) : (
                <div className="py-12 text-center text-slate-400 text-xs">
                  Không tìm thấy ảnh quét của lượt nộp này.
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
