"use client";

import React, { useState, useMemo, useRef, useEffect, useCallback } from "react";
import {
  Camera,
  X,
  Loader2,
  Trash2,
  ZoomIn,
  ZoomOut,
  SwitchCamera,
  Flashlight,
  ChevronUp,
  ChevronDown,
  Volume2,
  VolumeX,
  Play
} from "lucide-react";
import { supabase as defaultSupabaseClient } from "@/lib/supabaseClient";
import {
  scanOMRSheetFromCanvas,
  gradeOMRSubmission,
  detectRealtimeCornerBoxes,
  deriveExamCode3Digits,
  CustomFourCornersInput,
  OMR_CANONICAL_WIDTH,
  OMR_CANONICAL_HEIGHT
} from "@/lib/omrEngine";
import {
  fetchExamForOMR,
  savePaperAttempt,
  type OmrExamSourceType
} from "@/lib/omrPersistence";

export interface StudentSBDRecord {
  id?: string;
  studentId?: string;
  username?: string;
  full_name?: string;
  studentName?: string;
  sbd: string;
  stt?: number;
  school?: string;
  grade?: string;
  learningMode?: string;
  [key: string]: any;
}

export interface AdminBulkOMRScannerModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialSelectedQuiz?: any;
  defaultSelectedExam?: any;
  chapters?: any[];
  practiceExams?: any[];
  registeredStudents?: any[];
  studentsList?: StudentSBDRecord[];
  supabase?: any;
  onSavedBatchAttempts?: (newAttempts: any[]) => void;
  onSavedSuccess?: () => void;
  showToast?: (msg: string, type?: "success" | "error") => void;
}

type ItemSyncStatus = "saving" | "saved" | "error";

interface ScannedSheetItem {
  tempId: string;
  fileName: string;
  originalImageUrl: string;
  originalWidth: number;
  originalHeight: number;
  cornerPoints: CustomFourCornersInput;
  warpMatrixApplied: boolean;
  detectedSbd: string;
  detectedExamCode: string;
  isSbdMatchedInList: boolean;
  matchedStudentId: string;
  matchedStudentName: string;
  matchedSchool: string;
  matchedQuizId: string;
  matchedQuizTitle: string;
  sourceType: OmrExamSourceType;
  assignedMonth?: number;
  assignedWeek?: number;
  score: number;
  part1Score: number;
  part2Score: number;
  part3Score: number;
  correctCount: number;
  wrongCount: number;
  skippedCount: number;
  totalQuestions: number;
  confidence: number;
  flaggedQuestions: number[];
  skippedQuestionsList: number[];
  geometryWarning?: string;
  warpedImageUrl: string;
  uploadedImageUrl?: string | null;
  omrRawData: any;
  normalizedAnswers: Record<string, any>;
  questionDetails: any[];
  rawQuizObj: any;
  syncedToCloud?: boolean;
  syncStatus: ItemSyncStatus;
  syncError?: string;
}

function normalizeSbd6Digits(rawSbd: any): string {
  if (rawSbd === null || rawSbd === undefined) return "";
  const digitsOnly = String(rawSbd).trim().replace(/\D/g, "");
  if (!digitsOnly) return "";
  return digitsOnly.padStart(6, "0").slice(-6);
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

function playScanSuccessBeep() {
  if (typeof window === "undefined") return;
  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = "sine";
    osc.frequency.setValueAtTime(1046.5, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(1318.5, ctx.currentTime + 0.08);

    gain.gain.setValueAtTime(0.16, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.14);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start();
    osc.stop(ctx.currentTime + 0.15);
    setTimeout(() => {
      try {
        ctx.close();
      } catch {}
    }, 200);
  } catch {}
}

function extractFlatQuestionsFromQuiz(rawQuizObj: any): any[] {
  const flatQuestions: any[] = [];
  if (!rawQuizObj) return flatQuestions;

  let sections = rawQuizObj.sections || rawQuizObj.data || [];
  if (typeof sections === "string") {
    try {
      sections = JSON.parse(sections);
    } catch {
      sections = [];
    }
  }

  if (Array.isArray(sections)) {
    sections.forEach((sec: any) => {
      if (Array.isArray(sec?.questions)) {
        flatQuestions.push(...sec.questions);
      } else if (sec && (sec.question || sec.text || sec.content || sec.type)) {
        flatQuestions.push(sec);
      }
    });
  }
  if (flatQuestions.length === 0 && Array.isArray(rawQuizObj.questions)) {
    flatQuestions.push(...rawQuizObj.questions);
  }
  return flatQuestions;
}

/**
 * Bổ sung vòng tròn nét đứt màu vàng (`expected_missed`) cho mọi câu làm sai hoặc bỏ trống
 * ở cả 3 phần (Phần I, Phần II, Phần III). Tọa độ Phần III giữ nguyên từ `omrEngine.ts` (đã khóa mốc cục bộ).
 */
function enrichOMRBubbleCoordinates(
  rawCoords: any[],
  questionDetails: any[],
  rawQuizObj: any
): any[] {
  if (!Array.isArray(rawCoords) || rawCoords.length === 0) return [];

  const flatQuestions = extractFlatQuestionsFromQuiz(rawQuizObj);
  const p1Details = (questionDetails || []).filter((q: any) => Number(q.part) === 1);
  const p2Details = (questionDetails || []).filter((q: any) => Number(q.part) === 2);
  const p3Details = (questionDetails || []).filter((q: any) => Number(q.part) === 3);

  const p1Count = p1Details.length || 12;
  const p2Count = p2Details.length || 4;

  const enriched = rawCoords.map((b: any) => (b ? { ...b } : b));

  // Phần I: Trắc nghiệm 4 lựa chọn A, B, C, D
  p1Details.forEach((qd: any, idx: number) => {
    const localNum = Number(qd.localNum || idx + 1);
    const qOrder = Number(qd.questionOrder || localNum);
    const qObj = flatQuestions[qOrder - 1];
    const correctKey = String(
      qd.correctAnswerDisplay || qObj?.correctAnswer || qObj?.answer || ""
    )
      .trim()
      .toUpperCase();

    if (!["A", "B", "C", "D"].includes(correctKey)) return;

    if (qd.status !== "correct") {
      enriched.forEach((b: any) => {
        if (
          b &&
          b.section === "part1" &&
          Number(b.questionNumber) === localNum &&
          String(b.optionKey || "").toUpperCase() === correctKey &&
          b.status !== "correct"
        ) {
          b.status = "expected_missed";
        }
      });
    }
  });

  // Phần II: Trắc nghiệm Đúng / Sai a, b, c, d
  p2Details.forEach((qd: any, idx: number) => {
    const localNum = Number(qd.localNum || idx + 1);
    const qOrder = Number(qd.questionOrder || p1Count + localNum);
    const qObj = flatQuestions[qOrder - 1];
    const corDisplay = String(qd.correctAnswerDisplay || "");
    const subKeys: ("a" | "b" | "c" | "d")[] = ["a", "b", "c", "d"];

    subKeys.forEach((sk, sIdx) => {
      let expectedOptionKey: "T" | "F" | null = null;

      if (Array.isArray(qObj?.statements) && qObj.statements[sIdx] !== undefined) {
        const st = qObj.statements[sIdx];
        const isTrue = Boolean(st?.isTrue ?? st?.correct ?? st?.answer);
        expectedOptionKey = isTrue ? "T" : "F";
      } else if (corDisplay) {
        const regex = new RegExp(`${sk}\\)\\s*([ĐSđsTFtf])`, "i");
        const match = corDisplay.match(regex);
        if (match && match[1]) {
          const ch = match[1].toUpperCase();
          expectedOptionKey = ch === "Đ" || ch === "T" ? "T" : "F";
        }
      }

      if (!expectedOptionKey) return;

      const subBubbles = enriched.filter(
        (b: any) =>
          b &&
          b.section === "part2" &&
          Number(b.questionNumber) === localNum &&
          b.subKey === sk
      );

      const alreadyCorrect = subBubbles.some(
        (b: any) =>
          String(b.optionKey).toUpperCase() === expectedOptionKey &&
          b.status === "correct"
      );

      if (!alreadyCorrect) {
        subBubbles.forEach((b: any) => {
          if (
            String(b.optionKey).toUpperCase() === expectedOptionKey &&
            b.status !== "correct"
          ) {
            b.status = "expected_missed";
          }
        });
      }
    });
  });

  // Phần III: Trả lời ngắn
  p3Details.forEach((qd: any, idx: number) => {
    const localNum = Number(qd.localNum || idx + 1);
    const qOrder = Number(qd.questionOrder || p1Count + p2Count + localNum);
    const qObj = flatQuestions[qOrder - 1];
    const rawCorrectStr = String(
      qd.correctAnswerDisplay ??
        qObj?.correctAnswer ??
        qObj?.shortAnswer ??
        qObj?.answer ??
        ""
    ).trim();

    if (!rawCorrectStr || rawCorrectStr === "--" || qd.status === "correct") return;

    const normalizedChars = rawCorrectStr.replace(/\./g, ",").split("");

    normalizedChars.forEach((charKey, colIdx) => {
      const colBubbles = enriched.filter(
        (b: any) =>
          b &&
          b.section === "part3" &&
          Number(b.questionNumber) === localNum &&
          Number(b.colIndex ?? b.col ?? b.subKey ?? 0) === colIdx
      );

      colBubbles.forEach((b: any) => {
        const bKey = String(b.optionKey || "").trim();
        const isMatchKey =
          bKey === charKey ||
          (charKey === "," && (bKey === "," || bKey === ".")) ||
          (charKey === "-" && bKey === "-");

        if (isMatchKey && b.status !== "correct") {
          b.status = "expected_missed";
        }
      });
    });
  });

  return enriched;
}

/**
 * Đọc File ảnh từ máy và vẽ lên Canvas (giới hạn cạnh dài tối đa 2400px để tránh quá tải RAM di động).
 */
async function loadImageFileToCanvas(file: File): Promise<{
  canvas: HTMLCanvasElement;
  dataUrl: string;
}> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error(`Không thể đọc ảnh "${file.name}".`));
      el.src = objectUrl;
    });

    const natW = img.naturalWidth || img.width || OMR_CANONICAL_WIDTH;
    const natH = img.naturalHeight || img.height || OMR_CANONICAL_HEIGHT;
    const maxDim = 2400;
    const scale = Math.min(1, maxDim / Math.max(natW, natH));
    const targetW = Math.max(1, Math.round(natW * scale));
    const targetH = Math.max(1, Math.round(natH * scale));

    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Trình duyệt không khởi tạo được khung vẽ ảnh.");
    }
    ctx.drawImage(img, 0, 0, targetW, targetH);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.9);
    return { canvas, dataUrl };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function AdminBulkOMRScannerModal({
  isOpen,
  onClose,
  initialSelectedQuiz,
  defaultSelectedExam,
  chapters = [],
  practiceExams = [],
  registeredStudents = [],
  studentsList = [],
  supabase: propSupabase,
  onSavedBatchAttempts,
  onSavedSuccess,
  showToast
}: AdminBulkOMRScannerModalProps) {
  const effectiveSupabase = propSupabase || defaultSupabaseClient;
  const effectiveInitialQuiz = initialSelectedQuiz || defaultSelectedExam || null;

  const [facingMode, setFacingMode] = useState<"environment" | "user">("environment");
  const [torchOn, setTorchOn] = useState<boolean>(false);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);
  const [autoCaptureEnabled, setAutoCaptureEnabled] = useState<boolean>(true);
  const [shutterFlash, setShutterFlash] = useState<boolean>(false);
  const [mobileViewTab, setMobileViewTab] = useState<"camera" | "inspect">("camera");
  const [isCameraPausedForInspect, setIsCameraPausedForInspect] = useState<boolean>(false);
  const [isBottomSheetExpanded, setIsBottomSheetExpanded] = useState<boolean>(false);

  const [isUploadingFiles, setIsUploadingFiles] = useState<boolean>(false);
  const [uploadProgressText, setUploadProgressText] = useState<string>("");

  const [hydratedExamMap, setHydratedExamMap] = useState<Record<string, any>>(() => {
    if (effectiveInitialQuiz?.id && hasEmbeddedExamQuestions(effectiveInitialQuiz)) {
      return { [String(effectiveInitialQuiz.id)]: effectiveInitialQuiz };
    }
    return {};
  });
  const [fetchedProfiles, setFetchedProfiles] = useState<any[]>([]);

  const [realtimeCornersStatus, setRealtimeCornersStatus] = useState<{
    isMatched: boolean;
    confidence: number;
    topLeft: boolean;
    topRight: boolean;
    bottomRight: boolean;
    bottomLeft: boolean;
  }>({
    isMatched: false,
    confidence: 0,
    topLeft: false,
    topRight: false,
    bottomRight: false,
    bottomLeft: false
  });

  const [cameraStatusText, setCameraStatusText] = useState<string>(
    "Căn 4 mốc vuông đen vào 4 góc khung ngắm"
  );

  const [selectedQuizId, setSelectedQuizId] = useState<string>(
    effectiveInitialQuiz?.id ? String(effectiveInitialQuiz.id) : "auto"
  );

  const [scannedItems, setScannedItems] = useState<ScannedSheetItem[]>([]);
  const [activeInspectId, setActiveInspectId] = useState<string | null>(null);
  const [zoomScale, setZoomScale] = useState<number>(1);
  const [showQuickAdjustPanel, setShowQuickAdjustPanel] = useState<boolean>(true);

  const [isManualCornerMode, setIsManualCornerMode] = useState<boolean>(false);
  const [editingCorners, setEditingCorners] = useState<CustomFourCornersInput | null>(null);
  const [draggingCornerKey, setDraggingCornerKey] = useState<
    "topLeft" | "topRight" | "bottomRight" | "bottomLeft" | null
  >(null);
  const [isRewarpingManual, setIsRewarpingManual] = useState<boolean>(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const guideFrameRef = useRef<HTMLDivElement | null>(null);
  const fileUploadInputRef = useRef<HTMLInputElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const lastAutoCaptureTimeRef = useRef<number>(0);
  const matchedHoldStartTimeRef = useRef<number | null>(null);
  const prevRealtimeCornersRef = useRef<CustomFourCornersInput | null>(null);
  const manualSvgRef = useRef<SVGSVGElement | null>(null);

  useEffect(() => {
    if (effectiveInitialQuiz?.id) {
      const initId = String(effectiveInitialQuiz.id);
      setSelectedQuizId(initId);
      if (hasEmbeddedExamQuestions(effectiveInitialQuiz)) {
        setHydratedExamMap((prev) => ({ ...prev, [initId]: effectiveInitialQuiz }));
      }
    }
  }, [effectiveInitialQuiz]);

  // Nếu không có danh sách học sinh từ prop, nạp nhẹ cột `student_code` từ bảng `profiles`
  useEffect(() => {
    if (!isOpen) return;
    const hasPropStudents =
      (Array.isArray(studentsList) && studentsList.length > 0) ||
      (Array.isArray(registeredStudents) && registeredStudents.length > 0);
    if (hasPropStudents || !effectiveSupabase) return;

    let cancelled = false;
    (async () => {
      try {
        const { data } = await effectiveSupabase
          .from("profiles")
          .select("id, student_code, full_name, school, role")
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
  }, [isOpen, studentsList, registeredStudents, effectiveSupabase]);

  // 1. TỔNG HỢP DANH MỤC ĐỀ THI + GHÉP BẢN ĐÃ LAZY-LOAD (`hydratedExamMap`)
  const allQuizzesPool = useMemo(() => {
    const list: {
      id: string;
      title: string;
      examCode: string;
      sourceType: OmrExamSourceType;
      assignedMonth?: number;
      assignedWeek?: number;
      rawObj: any;
    }[] = [];
    const seenIds = new Set<string>();

    const pushEntry = (
      raw: any,
      sourceType: OmrExamSourceType,
      fallbackTitle: string,
      lMonth?: number,
      lWeek?: number
    ) => {
      if (!raw || raw.is_drive_file || !raw.id) return;
      const id = String(raw.id);
      if (seenIds.has(id)) return;
      seenIds.add(id);

      const hydrated = hydratedExamMap[id];
      const merged = hydrated ? { ...raw, ...hydrated } : raw;

      list.push({
        id,
        title: String(merged.title || fallbackTitle),
        examCode: deriveExamCode3Digits(merged),
        sourceType,
        assignedMonth: Number(merged.assigned_month) || lMonth,
        assignedWeek: Number(merged.assigned_week) || lWeek,
        rawObj: merged
      });
    };

    (chapters || []).forEach((chap: any) => {
      (chap?.lessons || []).forEach((les: any) => {
        const lMonth = Number(les?.assigned_month) || 10;
        const lWeek = Number(les?.assigned_week) || 1;
        (les?.homework_files || []).forEach((hw: any) =>
          pushEntry(hw, "homework", "BTVN", lMonth, lWeek)
        );
        (les?.test_quizzes || []).forEach((tq: any) =>
          pushEntry(tq, "test", "Đề kiểm tra", lMonth, lWeek)
        );
      });
    });

    (practiceExams || []).forEach((pe: any) => {
      pushEntry(pe, "practice", "Luyện đề");
    });

    if (effectiveInitialQuiz?.id && !seenIds.has(String(effectiveInitialQuiz.id))) {
      const initSource: OmrExamSourceType =
        effectiveInitialQuiz.sourceType === "homework" ||
        effectiveInitialQuiz.sourceType === "test"
          ? effectiveInitialQuiz.sourceType
          : effectiveInitialQuiz.is_homework
            ? "homework"
            : "practice";
      pushEntry(effectiveInitialQuiz, initSource, "Đề thi");
    }

    return list;
  }, [chapters, practiceExams, hydratedExamMap, effectiveInitialQuiz]);

  // Tự động lazy-load đề đang chọn trong dropdown nếu chưa có mảng câu hỏi
  const ensureQuizEntryHydrated = useCallback(
    async (quizEntry: (typeof allQuizzesPool)[0] | undefined): Promise<any | null> => {
      if (!quizEntry) return null;
      if (hasEmbeddedExamQuestions(quizEntry.rawObj)) return quizEntry.rawObj;
      if (hydratedExamMap[quizEntry.id]) {
        return { ...quizEntry.rawObj, ...hydratedExamMap[quizEntry.id] };
      }

      try {
        const full = await fetchExamForOMR(
          effectiveSupabase,
          quizEntry.id,
          quizEntry.sourceType,
          { fallbackTitle: quizEntry.title }
        );
        if (full) {
          const merged = { ...quizEntry.rawObj, ...full };
          setHydratedExamMap((prev) => ({ ...prev, [quizEntry.id]: merged }));
          return merged;
        }
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : "Không thể tải dữ liệu câu hỏi của đề thi.";
        showToast?.(msg, "error");
      }
      return quizEntry.rawObj;
    },
    [effectiveSupabase, hydratedExamMap, showToast]
  );

  useEffect(() => {
    if (!isOpen || selectedQuizId === "auto") return;
    const entry = allQuizzesPool.find((q) => q.id === selectedQuizId);
    if (entry && !hasEmbeddedExamQuestions(entry.rawObj)) {
      ensureQuizEntryHydrated(entry);
    }
  }, [isOpen, selectedQuizId, allQuizzesPool, ensureQuizEntryHydrated]);

  /**
   * 2. NGUỒN SBD DUY NHẤT: Đọc trực tiếp từ `student_code` (6 chữ số)
   */
  const studentDirectory = useMemo(() => {
    const sourceArr =
      Array.isArray(studentsList) && studentsList.length > 0
        ? studentsList
        : Array.isArray(registeredStudents) && registeredStudents.length > 0
          ? registeredStudents
          : fetchedProfiles;

    return (sourceArr || []).filter(Boolean).map((stu: any, idx: number) => {
      const id = String(stu.id || stu.studentId || `stu_${idx + 1}`).trim();
      const rawSbd = normalizeSbd6Digits(stu.student_code ?? stu.studentCode ?? stu.sbd ?? "");
      const validSbd = /^\d{6}$/.test(rawSbd) && rawSbd !== "000000" ? rawSbd : "";

      return {
        id,
        full_name: String(stu.full_name || stu.studentName || stu.name || "Học sinh").trim(),
        school: String(stu.school || "THPT").trim(),
        sbd: validSbd
      };
    });
  }, [studentsList, registeredStudents, fetchedProfiles]);

  const sbdLookupMap = useMemo(() => {
    const map = new Map<string, (typeof studentDirectory)[0]>();
    studentDirectory.forEach((s) => {
      if (/^\d{6}$/.test(s.sbd) && s.sbd !== "000000") {
        map.set(s.sbd, s);
      }
    });
    return map;
  }, [studentDirectory]);

  /**
   * 3. LƯU NGẦM QUA SERVICE DÙNG CHUNG `savePaperAttempt` (KHÔNG NUỐT LỖI IM LẶNG)
   */
  const autoSyncSingleItemInBackground = useCallback(
    async (item: ScannedSheetItem) => {
      setScannedItems((prev) =>
        prev.map((x) =>
          x.tempId === item.tempId
            ? { ...x, syncStatus: "saving", syncError: undefined }
            : x
        )
      );

      const fixedDetectedSbd =
        item.detectedSbd && item.detectedSbd !== "Chưa tô"
          ? normalizeSbd6Digits(item.detectedSbd) || item.detectedSbd
          : "000000";

      try {
        const result = await savePaperAttempt(effectiveSupabase, {
          examId: item.matchedQuizId,
          examTitle: item.matchedQuizTitle,
          sourceType: item.sourceType,
          studentId: item.matchedStudentId,
          studentName: item.matchedStudentName,
          studentSbd: fixedDetectedSbd,
          school: item.matchedSchool,
          score: Number(item.score),
          totalQuestions: Number(item.totalQuestions),
          correctCount: Number(item.correctCount),
          normalizedAnswers: item.normalizedAnswers,
          omrRawData: {
            ...item.omrRawData,
            detected_sbd: fixedDetectedSbd,
            detected_exam_code: item.detectedExamCode
          },
          scannedImageDataUrl: item.uploadedImageUrl || item.warpedImageUrl || null,
          submissionType: "paper",
          assignedMonth: item.assignedMonth,
          assignedWeek: item.assignedWeek,
          detectedExamCode: item.detectedExamCode,
          flaggedQuestions: item.flaggedQuestions,
          recognitionConfidence: item.confidence
        });

        setScannedItems((prev) =>
          prev.map((x) =>
            x.tempId === item.tempId
              ? {
                  ...x,
                  syncedToCloud: true,
                  syncStatus: "saved",
                  syncError: undefined,
                  uploadedImageUrl: result.scannedImageUrl || x.uploadedImageUrl
                }
              : x
          )
        );

        onSavedBatchAttempts?.([result.attempt]);
        onSavedSuccess?.();
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : "Lưu bài thi giấy thất bại. Vui lòng thử lại.";
        setScannedItems((prev) =>
          prev.map((x) =>
            x.tempId === item.tempId
              ? {
                  ...x,
                  syncedToCloud: false,
                  syncStatus: "error",
                  syncError: msg
                }
              : x
          )
        );
        showToast?.(msg, "error");
      }
    },
    [effectiveSupabase, onSavedBatchAttempts, onSavedSuccess, showToast]
  );

  // 4. QUẢN LÝ CAMERA
  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setTorchOn(false);
    setIsCameraPausedForInspect(false);
  }, []);

  const startCamera = useCallback(async () => {
    stopCamera();
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setCameraStatusText("Trình duyệt không hỗ trợ mở Camera. Bạn có thể dùng nút Tải ảnh phiếu.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: facingMode },
          width: { ideal: 1920 },
          height: { ideal: 1440 }
        },
        audio: false
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        try {
          await videoRef.current.play();
        } catch {}
      }
      setIsCameraPausedForInspect(false);
      setCameraStatusText("Căn 4 mốc vuông đen vào 4 góc khung ngắm");
    } catch {
      setCameraStatusText("Chưa có quyền Camera. Cấp quyền hoặc dùng nút Tải ảnh phiếu.");
    }
  }, [facingMode, stopCamera]);

  const pauseCameraForInspection = useCallback(() => {
    try {
      videoRef.current?.pause();
    } catch {}
    setIsCameraPausedForInspect(true);
    setMobileViewTab("inspect");
  }, []);

  const handleResumeNextScan = useCallback(async () => {
    matchedHoldStartTimeRef.current = null;
    prevRealtimeCornersRef.current = null;
    lastAutoCaptureTimeRef.current = Date.now();
    setIsManualCornerMode(false);
    setIsCameraPausedForInspect(false);
    setMobileViewTab("camera");
    setCameraStatusText("Căn 4 mốc vuông đen vào 4 góc khung ngắm");

    if (videoRef.current && streamRef.current) {
      try {
        await videoRef.current.play();
      } catch {
        await startCamera();
      }
    } else {
      await startCamera();
    }
  }, [startCamera]);

  const handleToggleTorch = async () => {
    if (!streamRef.current) return;
    const track = streamRef.current.getVideoTracks()[0];
    if (!track) return;
    try {
      const nextTorch = !torchOn;
      await track.applyConstraints({
        advanced: [{ torch: nextTorch } as any]
      });
      setTorchOn(nextTorch);
    } catch {
      showToast?.("Thiết bị này không hỗ trợ bật đèn Flash.", "error");
    }
  };

  useEffect(() => {
    if (isOpen) {
      setMobileViewTab("camera");
      startCamera();
    } else {
      stopCamera();
    }
    return () => stopCamera();
  }, [isOpen, startCamera, stopCamera]);

  /**
   * 5. CẮT KHUNG NGẮM A4 TỪ CAMERA
   */
  const extractA4GuideFrameCanvas = useCallback(
    (video: HTMLVideoElement, targetWidth: number = 1200): HTMLCanvasElement | null => {
      const vW = video.videoWidth;
      const vH = video.videoHeight;
      if (!vW || !vH) return null;

      const videoElRect = video.getBoundingClientRect();
      const guideElRect = guideFrameRef.current?.getBoundingClientRect();

      const outCanvas = document.createElement("canvas");
      const targetHeight = Math.round(targetWidth * 1.4142);
      outCanvas.width = targetWidth;
      outCanvas.height = targetHeight;
      const ctx = outCanvas.getContext("2d");
      if (!ctx) return null;

      if (
        guideElRect &&
        videoElRect.width > 0 &&
        videoElRect.height > 0 &&
        guideElRect.width > 0 &&
        guideElRect.height > 0
      ) {
        const videoAspect = vW / vH;
        const containerAspect = videoElRect.width / videoElRect.height;

        let renderW = videoElRect.width;
        let renderH = videoElRect.height;
        let offsetX = 0;
        let offsetY = 0;

        if (videoAspect > containerAspect) {
          renderH = videoElRect.height;
          renderW = renderH * videoAspect;
          offsetX = (renderW - videoElRect.width) / 2;
        } else {
          renderW = videoElRect.width;
          renderH = renderW / videoAspect;
          offsetY = (renderH - videoElRect.height) / 2;
        }

        const relLeft = guideElRect.left - videoElRect.left + offsetX;
        const relTop = guideElRect.top - videoElRect.top + offsetY;

        const padW = guideElRect.width * 0.12;
        const padH = guideElRect.height * 0.12;

        const sx = Math.max(0, ((relLeft - padW) / renderW) * vW);
        const sy = Math.max(0, ((relTop - padH) / renderH) * vH);
        const sWidth = Math.min(vW - sx, ((guideElRect.width + padW * 2) / renderW) * vW);
        const sHeight = Math.min(vH - sy, ((guideElRect.height + padH * 2) / renderH) * vH);

        ctx.drawImage(video, sx, sy, sWidth, sHeight, 0, 0, targetWidth, targetHeight);
        return outCanvas;
      }

      ctx.drawImage(video, 0, 0, vW, vH, 0, 0, targetWidth, targetHeight);
      return outCanvas;
    },
    []
  );

  const processSingleCanvas = useCallback(
    (
      canvas: HTMLCanvasElement,
      labelName: string,
      originalDataUrl?: string,
      customCorners?: CustomFourCornersInput | null,
      overrideQuizObj?: any
    ): ScannedSheetItem | null => {
      let targetQuizEntry =
        selectedQuizId !== "auto"
          ? allQuizzesPool.find((q) => q.id === selectedQuizId) || allQuizzesPool[0]
          : allQuizzesPool[0];

      const effectiveRawObj = overrideQuizObj || targetQuizEntry?.rawObj;

      const preliminaryOmr = scanOMRSheetFromCanvas(
        canvas,
        effectiveRawObj,
        1,
        customCorners
      );

      let matchedNewQuiz = false;
      if (selectedQuizId === "auto" && preliminaryOmr.detected_exam_code !== "Chưa tô") {
        const byCode = allQuizzesPool.find(
          (q) => q.examCode === preliminaryOmr.detected_exam_code
        );
        if (byCode && byCode.id !== targetQuizEntry?.id) {
          targetQuizEntry = byCode;
          matchedNewQuiz = true;
        }
      }

      const finalRawObj =
        matchedNewQuiz && targetQuizEntry ? targetQuizEntry.rawObj : effectiveRawObj;

      const finalOmr =
        targetQuizEntry && selectedQuizId === "auto" && matchedNewQuiz
          ? scanOMRSheetFromCanvas(canvas, finalRawObj, 1, customCorners)
          : preliminaryOmr;

      const graded = gradeOMRSubmission(finalOmr, finalRawObj);

      const rawDetectedSbd = String(finalOmr.detected_sbd || "").trim();
      const formattedSbd6 =
        rawDetectedSbd && rawDetectedSbd !== "Chưa tô"
          ? normalizeSbd6Digits(rawDetectedSbd)
          : "";
      const matchedStu =
        formattedSbd6 && formattedSbd6.length === 6
          ? sbdLookupMap.get(formattedSbd6) || null
          : null;

      const fallbackCorners: CustomFourCornersInput = finalOmr.corner_points || {
        topLeft: { x: Math.round(canvas.width * 0.04), y: Math.round(canvas.height * 0.03) },
        topRight: { x: Math.round(canvas.width * 0.96), y: Math.round(canvas.height * 0.03) },
        bottomRight: {
          x: Math.round(canvas.width * 0.96),
          y: Math.round(canvas.height * 0.97)
        },
        bottomLeft: { x: Math.round(canvas.width * 0.04), y: Math.round(canvas.height * 0.97) }
      };

      const skippedList = (graded.questionDetails || [])
        .filter((q: any) => q.status === "skipped")
        .map((q: any) => Number(q.questionOrder));

      const displaySbd = formattedSbd6 || rawDetectedSbd || "Chưa tô";

      const enrichedBubbles = enrichOMRBubbleCoordinates(
        graded.updatedOmrData.bubble_coordinates || [],
        graded.questionDetails || [],
        finalRawObj
      );

      return {
        tempId: `scan-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        fileName: labelName,
        originalImageUrl: originalDataUrl || canvas.toDataURL("image/jpeg", 0.9),
        originalWidth: canvas.width,
        originalHeight: canvas.height,
        cornerPoints: fallbackCorners,
        warpMatrixApplied: Boolean(finalOmr.warp_matrix_applied),
        detectedSbd: displaySbd,
        detectedExamCode: finalOmr.detected_exam_code || targetQuizEntry?.examCode || "101",
        isSbdMatchedInList: Boolean(matchedStu),
        matchedStudentId: matchedStu?.id || `unmatched_sbd_${displaySbd}_${Date.now()}`,
        matchedStudentName: matchedStu
          ? matchedStu.full_name
          : `Chưa khớp danh sách (SBD: ${displaySbd})`,
        matchedSchool: matchedStu?.school || "THPT",
        matchedQuizId: targetQuizEntry?.id || "quiz-paper",
        matchedQuizTitle: targetQuizEntry?.title || "Đề thi trên giấy",
        sourceType: targetQuizEntry?.sourceType || "practice",
        assignedMonth: targetQuizEntry?.assignedMonth,
        assignedWeek: targetQuizEntry?.assignedWeek,
        score: graded.score,
        part1Score: graded.part1Score,
        part2Score: graded.part2Score,
        part3Score: graded.part3Score,
        correctCount: graded.correctCount,
        wrongCount: graded.wrongCount,
        skippedCount: graded.skippedCount,
        totalQuestions: graded.totalQuestions,
        confidence: graded.updatedOmrData.confidence,
        flaggedQuestions: graded.updatedOmrData.flagged_questions || [],
        skippedQuestionsList: skippedList,
        geometryWarning: graded.updatedOmrData.geometry_warning,
        warpedImageUrl: graded.updatedOmrData.warped_image_data_url || "",
        uploadedImageUrl: null,
        omrRawData: {
          ...graded.updatedOmrData,
          sbd: displaySbd,
          detected_sbd: displaySbd,
          bubble_coordinates: enrichedBubbles
        },
        normalizedAnswers: graded.normalizedAnswers,
        questionDetails: graded.questionDetails || [],
        rawQuizObj: finalRawObj || null,
        syncedToCloud: false,
        syncStatus: "saving"
      };
    },
    [selectedQuizId, allQuizzesPool, sbdLookupMap]
  );

  const handleFinalizeCapturedItem = useCallback(
    (resultItem: ScannedSheetItem, options?: { silent?: boolean }) => {
      if (!options?.silent && soundEnabled) {
        playScanSuccessBeep();
      }
      if (!options?.silent && typeof navigator !== "undefined" && navigator.vibrate) {
        try {
          navigator.vibrate([60]);
        } catch {}
      }

      setScannedItems((prev) => [resultItem, ...prev]);
      setActiveInspectId(resultItem.tempId);
      setIsManualCornerMode(!resultItem.warpMatrixApplied);
      setEditingCorners(resultItem.cornerPoints);
      setCameraStatusText("Đã chấm xong. Đang mở chế độ đối soát.");

      pauseCameraForInspection();

      // Nếu chế độ Auto khớp đề chưa nạp mảng câu hỏi, lazy-load rồi chấm lại trước khi lưu
      if (!hasEmbeddedExamQuestions(resultItem.rawQuizObj)) {
        const matchedEntry = allQuizzesPool.find((q) => q.id === resultItem.matchedQuizId);
        if (matchedEntry) {
          void (async () => {
            const fullQuizObj = await ensureQuizEntryHydrated(matchedEntry);
            if (fullQuizObj && hasEmbeddedExamQuestions(fullQuizObj)) {
              const regraded = gradeOMRSubmission(resultItem.omrRawData, fullQuizObj);
              const nextSkippedList = (regraded.questionDetails || [])
                .filter((q: any) => q.status === "skipped")
                .map((q: any) => Number(q.questionOrder));
              const enrichedBubbles = enrichOMRBubbleCoordinates(
                regraded.updatedOmrData.bubble_coordinates || [],
                regraded.questionDetails || [],
                fullQuizObj
              );
              const regradedItem: ScannedSheetItem = {
                ...resultItem,
                score: regraded.score,
                part1Score: regraded.part1Score,
                part2Score: regraded.part2Score,
                part3Score: regraded.part3Score,
                correctCount: regraded.correctCount,
                wrongCount: regraded.wrongCount,
                skippedCount: regraded.skippedCount,
                totalQuestions: regraded.totalQuestions,
                skippedQuestionsList: nextSkippedList,
                omrRawData: {
                  ...regraded.updatedOmrData,
                  sbd: resultItem.detectedSbd,
                  detected_sbd: resultItem.detectedSbd,
                  bubble_coordinates: enrichedBubbles
                },
                normalizedAnswers: regraded.normalizedAnswers,
                questionDetails: regraded.questionDetails || [],
                rawQuizObj: fullQuizObj
              };
              setScannedItems((prev) =>
                prev.map((x) => (x.tempId === resultItem.tempId ? regradedItem : x))
              );
              await autoSyncSingleItemInBackground(regradedItem);
              return;
            }
            await autoSyncSingleItemInBackground(resultItem);
          })();
          return;
        }
      }

      autoSyncSingleItemInBackground(resultItem);
    },
    [
      soundEnabled,
      pauseCameraForInspection,
      autoSyncSingleItemInBackground,
      allQuizzesPool,
      ensureQuizEntryHydrated
    ]
  );

  /**
   * 6. TẢI 1 HOẶC NHIỀU ẢNH PHIẾU TỪ MÁY → CHẠY CÙNG PIPELINE `processSingleCanvas` → `handleFinalizeCapturedItem`
   */
  const handleUploadSheetFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = Array.from(e.target.files || []);
    e.target.value = "";
    if (fileList.length === 0 || isUploadingFiles) return;

    const imageFiles = fileList.filter(
      (f) => f.type.startsWith("image/") || /\.(jpe?g|png|webp|bmp|heic)$/i.test(f.name)
    );
    if (imageFiles.length === 0) {
      showToast?.("Vui lòng chọn tệp ảnh hợp lệ (JPG, PNG, WEBP).", "error");
      return;
    }

    setIsUploadingFiles(true);
    let processedCount = 0;

    try {
      const selectedEntry =
        selectedQuizId !== "auto"
          ? allQuizzesPool.find((q) => q.id === selectedQuizId) || allQuizzesPool[0]
          : allQuizzesPool[0];
      const hydratedQuizObj = await ensureQuizEntryHydrated(selectedEntry);

      for (let i = 0; i < imageFiles.length; i++) {
        const file = imageFiles[i];
        setUploadProgressText(`Đang chấm ${i + 1}/${imageFiles.length}...`);

        try {
          const { canvas, dataUrl } = await loadImageFileToCanvas(file);
          const resultItem = processSingleCanvas(
            canvas,
            file.name,
            dataUrl,
            null,
            hydratedQuizObj || undefined
          );
          if (resultItem) {
            processedCount++;
            handleFinalizeCapturedItem(resultItem, {
              silent: i < imageFiles.length - 1
            });
          }
        } catch (fileErr) {
          const msg =
            fileErr instanceof Error
              ? fileErr.message
              : `Không thể xử lý ảnh "${file.name}".`;
          showToast?.(msg, "error");
        }
      }

      if (processedCount > 1) {
        setIsBottomSheetExpanded(true);
        showToast?.(`Đã chấm xong ${processedCount}/${imageFiles.length} ảnh phiếu.`, "success");
      }
    } finally {
      setIsUploadingFiles(false);
      setUploadProgressText("");
    }
  };

  // 7. VÒNG LẶP QUÉT REALTIME 4 GÓC CHỐNG RUNG
  useEffect(() => {
    if (!isOpen || mobileViewTab !== "camera" || isCameraPausedForInspect || isUploadingFiles) {
      return;
    }

    const interval = setInterval(() => {
      const video = videoRef.current;
      if (!video || video.readyState < 2 || video.paused) return;

      const now = Date.now();
      if (now - lastAutoCaptureTimeRef.current < 1000) return;

      const checkCanvas = extractA4GuideFrameCanvas(video, 440);
      if (!checkCanvas) return;

      const rtResult = detectRealtimeCornerBoxes(checkCanvas);

      setRealtimeCornersStatus({
        isMatched: rtResult.isMatched,
        confidence: rtResult.confidence,
        topLeft: rtResult.cornerStatus.topLeft,
        topRight: rtResult.cornerStatus.topRight,
        bottomRight: rtResult.cornerStatus.bottomRight,
        bottomLeft: rtResult.cornerStatus.bottomLeft
      });

      if (!autoCaptureEnabled) return;

      if (rtResult.isMatched && rtResult.detectedCorners) {
        const curC = rtResult.detectedCorners;
        const prevC = prevRealtimeCornersRef.current;
        prevRealtimeCornersRef.current = curC;

        let isSteady = true;
        if (prevC) {
          const maxCornerMove = Math.max(
            Math.hypot(curC.topLeft.x - prevC.topLeft.x, curC.topLeft.y - prevC.topLeft.y),
            Math.hypot(curC.topRight.x - prevC.topRight.x, curC.topRight.y - prevC.topRight.y),
            Math.hypot(
              curC.bottomRight.x - prevC.bottomRight.x,
              curC.bottomRight.y - prevC.bottomRight.y
            ),
            Math.hypot(
              curC.bottomLeft.x - prevC.bottomLeft.x,
              curC.bottomLeft.y - prevC.bottomLeft.y
            )
          );
          if (maxCornerMove > 6.5) isSteady = false;
        }

        if (!isSteady) {
          matchedHoldStartTimeRef.current = now;
          setCameraStatusText("Đã khớp 4 góc — Giữ yên máy để chụp nét...");
          return;
        }

        if (!matchedHoldStartTimeRef.current) {
          matchedHoldStartTimeRef.current = now;
          setCameraStatusText("Đã khớp 4 góc — Đang chụp tự động...");
        } else if (now - matchedHoldStartTimeRef.current >= 180) {
          lastAutoCaptureTimeRef.current = now;
          matchedHoldStartTimeRef.current = null;
          prevRealtimeCornersRef.current = null;

          setShutterFlash(true);
          setTimeout(() => setShutterFlash(false), 180);

          const fullA4Canvas = extractA4GuideFrameCanvas(video, 1200);
          if (fullA4Canvas) {
            const scaleX = fullA4Canvas.width / checkCanvas.width;
            const scaleY = fullA4Canvas.height / checkCanvas.height;
            const scaledCorners: CustomFourCornersInput = {
              topLeft: {
                x: Math.round(rtResult.detectedCorners.topLeft.x * scaleX),
                y: Math.round(rtResult.detectedCorners.topLeft.y * scaleY)
              },
              topRight: {
                x: Math.round(rtResult.detectedCorners.topRight.x * scaleX),
                y: Math.round(rtResult.detectedCorners.topRight.y * scaleY)
              },
              bottomRight: {
                x: Math.round(rtResult.detectedCorners.bottomRight.x * scaleX),
                y: Math.round(rtResult.detectedCorners.bottomRight.y * scaleY)
              },
              bottomLeft: {
                x: Math.round(rtResult.detectedCorners.bottomLeft.x * scaleX),
                y: Math.round(rtResult.detectedCorners.bottomLeft.y * scaleY)
              }
            };

            const resultItem = processSingleCanvas(
              fullA4Canvas,
              `Camera_${new Date().toLocaleTimeString("vi-VN")}`,
              undefined,
              scaledCorners
            );

            if (resultItem) {
              handleFinalizeCapturedItem(resultItem);
            }
          }
        }
      } else {
        matchedHoldStartTimeRef.current = null;
        prevRealtimeCornersRef.current = null;
        const matchedCount =
          (rtResult.cornerStatus.topLeft ? 1 : 0) +
          (rtResult.cornerStatus.topRight ? 1 : 0) +
          (rtResult.cornerStatus.bottomRight ? 1 : 0) +
          (rtResult.cornerStatus.bottomLeft ? 1 : 0);
        setCameraStatusText(
          matchedCount > 0
            ? `Đã khớp ${matchedCount}/4 góc phiếu`
            : "Căn 4 mốc vuông đen vào 4 góc khung ngắm"
        );
      }
    }, 100);

    return () => clearInterval(interval);
  }, [
    isOpen,
    mobileViewTab,
    isCameraPausedForInspect,
    isUploadingFiles,
    autoCaptureEnabled,
    extractA4GuideFrameCanvas,
    processSingleCanvas,
    handleFinalizeCapturedItem
  ]);

  const handleManualCameraCapture = async () => {
    const video = videoRef.current;
    if (!video) return;

    setShutterFlash(true);
    setTimeout(() => setShutterFlash(false), 180);

    const fullA4Canvas = extractA4GuideFrameCanvas(video, 1200);
    if (!fullA4Canvas) return;

    const selectedEntry =
      selectedQuizId !== "auto"
        ? allQuizzesPool.find((q) => q.id === selectedQuizId) || allQuizzesPool[0]
        : allQuizzesPool[0];
    const hydratedQuizObj = await ensureQuizEntryHydrated(selectedEntry);

    const resultItem = processSingleCanvas(
      fullA4Canvas,
      `Camera_${new Date().toLocaleTimeString("vi-VN")}`,
      undefined,
      null,
      hydratedQuizObj || undefined
    );
    if (resultItem) {
      lastAutoCaptureTimeRef.current = Date.now();
      handleFinalizeCapturedItem(resultItem);
    }
  };

  const handleUpdateScannedItem = (tempId: string, updates: Partial<ScannedSheetItem>) => {
    setScannedItems((prev) =>
      prev.map((it) => (it.tempId === tempId ? { ...it, ...updates } : it))
    );
  };

  const activeInspectItem =
    scannedItems.find((i) => i.tempId === activeInspectId) || scannedItems[0] || null;

  useEffect(() => {
    if (activeInspectItem) {
      setEditingCorners(activeInspectItem.cornerPoints);
    }
  }, [activeInspectItem?.tempId]);

  const activeInspectBubbles = useMemo(() => {
    if (!activeInspectItem?.omrRawData?.bubble_coordinates) return [];
    return enrichOMRBubbleCoordinates(
      activeInspectItem.omrRawData.bubble_coordinates,
      activeInspectItem.questionDetails || [],
      activeInspectItem.rawQuizObj
    );
  }, [activeInspectItem]);

  const handleCornerSvgPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!draggingCornerKey || !manualSvgRef.current || !activeInspectItem || !editingCorners) {
      return;
    }
    const rect = manualSvgRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const relX = (e.clientX - rect.left) / rect.width;
    const relY = (e.clientY - rect.top) / rect.height;

    const newX = Math.max(
      0,
      Math.min(
        activeInspectItem.originalWidth,
        Math.round(relX * activeInspectItem.originalWidth)
      )
    );
    const newY = Math.max(
      0,
      Math.min(
        activeInspectItem.originalHeight,
        Math.round(relY * activeInspectItem.originalHeight)
      )
    );

    setEditingCorners((prev) =>
      prev
        ? {
            ...prev,
            [draggingCornerKey]: { x: newX, y: newY }
          }
        : null
    );
  };

  const handleApplyManualCornersAndRescan = async () => {
    if (!activeInspectItem || !editingCorners || isRewarpingManual) return;
    setIsRewarpingManual(true);

    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const im = new Image();
        im.onload = () => resolve(im);
        im.onerror = reject;
        im.src = activeInspectItem.originalImageUrl;
      });

      const canvas = document.createElement("canvas");
      canvas.width =
        activeInspectItem.originalWidth || img.naturalWidth || OMR_CANONICAL_WIDTH;
      canvas.height =
        activeInspectItem.originalHeight || img.naturalHeight || OMR_CANONICAL_HEIGHT;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const rescanned = processSingleCanvas(
          canvas,
          activeInspectItem.fileName,
          activeInspectItem.originalImageUrl,
          editingCorners,
          activeInspectItem.rawQuizObj || undefined
        );

        if (rescanned) {
          const updatedItem: ScannedSheetItem = {
            ...rescanned,
            tempId: activeInspectItem.tempId,
            cornerPoints: rescanned.cornerPoints || editingCorners,
            warpMatrixApplied: true,
            geometryWarning: undefined,
            uploadedImageUrl: null
          };
          handleUpdateScannedItem(activeInspectItem.tempId, updatedItem);
          setIsManualCornerMode(false);
          await autoSyncSingleItemInBackground(updatedItem);
          showToast?.(
            `Đã nắn phẳng và cập nhật điểm. SBD: ${rescanned.detectedSbd} (${rescanned.score.toFixed(2)}đ).`,
            "success"
          );
        }
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Không thể quét lại theo 4 góc thủ công.";
      showToast?.(msg, "error");
    } finally {
      setIsRewarpingManual(false);
    }
  };

  const handleManualSbdEdit = (item: ScannedSheetItem, newSbdRaw: string) => {
    const cleanInput = newSbdRaw.replace(/[^0-9]/g, "").slice(0, 6);
    const paddedSbd = cleanInput.length === 6 ? cleanInput : cleanInput.padStart(6, "0");
    const matchedStu =
      (cleanInput.length === 6 ? sbdLookupMap.get(cleanInput) : undefined) ||
      (cleanInput.length > 0 ? sbdLookupMap.get(paddedSbd) : undefined) ||
      null;

    const effectiveSbd = matchedStu ? matchedStu.sbd : cleanInput;

    const updatedCoords = (item.omrRawData?.bubble_coordinates || []).map((b: any) => {
      if (b.section !== "sbd") return b;
      const colMatch = String(b.id || "").match(/sbd-col(\d+)-(\d+)/);
      if (!colMatch) return b;
      const colIdx = Number(colMatch[1]);
      const digitStr = colMatch[2];
      const isNowSelected = effectiveSbd[colIdx] === digitStr;
      return {
        ...b,
        isSelected: isNowSelected,
        status: isNowSelected ? "detected" : "unfilled"
      };
    });

    const nextItem: ScannedSheetItem = {
      ...item,
      detectedSbd: effectiveSbd || "Chưa tô",
      isSbdMatchedInList: Boolean(matchedStu),
      matchedStudentId: matchedStu?.id || `unmatched_sbd_${effectiveSbd || Date.now()}`,
      matchedStudentName: matchedStu
        ? matchedStu.full_name
        : `Chưa khớp danh sách (SBD: ${effectiveSbd || "Chưa tô"})`,
      matchedSchool: matchedStu?.school || item.matchedSchool,
      omrRawData: {
        ...item.omrRawData,
        sbd: effectiveSbd,
        detected_sbd: effectiveSbd,
        bubble_coordinates: updatedCoords
      }
    };

    handleUpdateScannedItem(item.tempId, nextItem);
    if (matchedStu || effectiveSbd.length === 6) {
      autoSyncSingleItemInBackground(nextItem);
    }
  };

  const handleAssignStudentDirectly = (item: ScannedSheetItem, studentId: string) => {
    const stu = studentDirectory.find((s) => s.id === studentId);
    if (!stu) return;

    const fixedStuSbd = stu.sbd ? normalizeSbd6Digits(stu.sbd) : item.detectedSbd;

    const nextItem: ScannedSheetItem = {
      ...item,
      detectedSbd: fixedStuSbd,
      isSbdMatchedInList: true,
      matchedStudentId: stu.id,
      matchedStudentName: stu.full_name,
      matchedSchool: stu.school || "THPT",
      omrRawData: {
        ...item.omrRawData,
        sbd: fixedStuSbd,
        detected_sbd: fixedStuSbd
      }
    };

    handleUpdateScannedItem(item.tempId, nextItem);
    autoSyncSingleItemInBackground(nextItem);
  };

  const handleQuickAdjustAnswer = (
    item: ScannedSheetItem,
    part: 1 | 2 | 3,
    localQuestionNum: number,
    newVal: any,
    subKey?: "a" | "b" | "c" | "d"
  ) => {
    const nextOmr = {
      ...item.omrRawData,
      part1_answers: { ...(item.omrRawData?.part1_answers || {}) },
      part2_answers: { ...(item.omrRawData?.part2_answers || {}) },
      part3_answers: { ...(item.omrRawData?.part3_answers || {}) },
      bubble_coordinates: (item.omrRawData?.bubble_coordinates || []).map((b: any) => ({
        ...b
      }))
    };

    if (part === 1) {
      const currentPicked = nextOmr.part1_answers[localQuestionNum] || "";
      const nextPicked = currentPicked === newVal ? "" : String(newVal);
      nextOmr.part1_answers[localQuestionNum] = nextPicked;
      nextOmr.bubble_coordinates.forEach((b: any) => {
        if (b.section === "part1" && b.questionNumber === localQuestionNum) {
          b.isSelected = b.optionKey === nextPicked;
          b.status = b.isSelected ? "detected" : "unfilled";
        }
      });
    } else if (part === 2 && subKey) {
      const curQMap = {
        a: null,
        b: null,
        c: null,
        d: null,
        ...(nextOmr.part2_answers[localQuestionNum] || {})
      };
      curQMap[subKey] = curQMap[subKey] === newVal ? null : Boolean(newVal);
      nextOmr.part2_answers[localQuestionNum] = curQMap;
      nextOmr.bubble_coordinates.forEach((b: any) => {
        if (
          b.section === "part2" &&
          b.questionNumber === localQuestionNum &&
          b.subKey === subKey
        ) {
          const isTrueBubble = b.optionKey === "T";
          b.isSelected = curQMap[subKey] !== null && isTrueBubble === curQMap[subKey];
          b.status = b.isSelected ? "detected" : "unfilled";
        }
      });
    } else if (part === 3) {
      const cleanStr = String(newVal || "").trim();
      nextOmr.part3_answers[localQuestionNum] = cleanStr;
      const chars = cleanStr.replace(/\./g, ",").split("");
      nextOmr.bubble_coordinates.forEach((b: any) => {
        if (b.section === "part3" && b.questionNumber === localQuestionNum) {
          const colIdx = Number(b.subKey ?? b.colIndex ?? 0);
          const targetChar = chars[colIdx];
          b.isSelected =
            targetChar !== undefined &&
            (b.optionKey === targetChar ||
              (targetChar === "," && (b.optionKey === "," || b.optionKey === ".")));
          b.status = b.isSelected ? "detected" : "unfilled";
        }
      });
    }

    const regraded = gradeOMRSubmission(nextOmr, item.rawQuizObj);
    const nextSkippedList = (regraded.questionDetails || [])
      .filter((q: any) => q.status === "skipped")
      .map((q: any) => Number(q.questionOrder));

    const enrichedBubbles = enrichOMRBubbleCoordinates(
      regraded.updatedOmrData.bubble_coordinates || [],
      regraded.questionDetails || [],
      item.rawQuizObj
    );

    const updatedItem: ScannedSheetItem = {
      ...item,
      score: regraded.score,
      part1Score: regraded.part1Score,
      part2Score: regraded.part2Score,
      part3Score: regraded.part3Score,
      correctCount: regraded.correctCount,
      wrongCount: regraded.wrongCount,
      skippedCount: regraded.skippedCount,
      skippedQuestionsList: nextSkippedList,
      omrRawData: {
        ...regraded.updatedOmrData,
        sbd: item.detectedSbd,
        detected_sbd: item.detectedSbd,
        bubble_coordinates: enrichedBubbles
      },
      normalizedAnswers: regraded.normalizedAnswers,
      questionDetails: regraded.questionDetails || []
    };

    handleUpdateScannedItem(item.tempId, updatedItem);
    autoSyncSingleItemInBackground(updatedItem);
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[550] bg-slate-50 flex flex-col font-sans text-left text-slate-800 select-none overflow-hidden">
      {/* Input ẩn dùng chung cho nút Tải ảnh phiếu (chọn 1 hoặc nhiều ảnh) */}
      <input
        ref={fileUploadInputRef}
        type="file"
        accept="image/*"
        multiple
        onChange={handleUploadSheetFiles}
        className="hidden"
      />

      {/* 1. THANH TOP BAR PHẲNG, TỐI GIẢN */}
      <div className="px-3 sm:px-5 py-2.5 bg-white border-b border-slate-200 text-slate-800 flex items-center justify-between gap-2 shrink-0 z-30">
        <div className="flex items-center gap-2 min-w-0">
          <span className="hidden sm:inline-block px-2 py-0.5 rounded bg-[#1D4ED8] text-white font-bold text-[10px] uppercase tracking-wider shrink-0">
            TCT OMR
          </span>
          <select
            value={selectedQuizId}
            onChange={(e) => setSelectedQuizId(e.target.value)}
            className="px-3 py-1.5 rounded-lg bg-slate-50 hover:bg-slate-100 border border-slate-200 text-xs font-semibold text-slate-800 outline-none focus:border-[#1D4ED8] cursor-pointer max-w-[210px] sm:max-w-[380px] truncate"
          >
            <option value="auto">Tự nhận diện theo Mã đề (3 số)</option>
            {allQuizzesPool.map((q) => (
              <option key={q.id} value={q.id}>
                [Mã {q.examCode}] {q.title}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex lg:hidden bg-slate-50 p-0.5 rounded-lg border border-slate-200">
            <button
              type="button"
              onClick={handleResumeNextScan}
              className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition cursor-pointer ${
                mobileViewTab === "camera"
                  ? "bg-[#1D4ED8] text-white"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              Camera
            </button>
            <button
              type="button"
              onClick={() => setMobileViewTab("inspect")}
              className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition cursor-pointer ${
                mobileViewTab === "inspect"
                  ? "bg-[#1D4ED8] text-white"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              Soi phiếu ({scannedItems.length})
            </button>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-lg bg-[#1D4ED8] hover:bg-blue-800 text-white text-xs font-semibold transition cursor-pointer"
          >
            Xong
          </button>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg bg-white hover:bg-slate-50 text-slate-500 hover:text-slate-800 border border-slate-200 transition cursor-pointer"
            title="Đóng cửa sổ chấm bài"
            aria-label="Đóng cửa sổ chấm bài"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* 2. KHÔNG GIAN CHÍNH (2 CỘT: TRÁI LÀ CAMERA + TẢI ẢNH, PHẢI LÀ BÀN SOI PHIẾU) */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-0 relative overflow-hidden">
        {/* CỘT TRÁI: CAMERA QUÉT PHIẾU CHUẨN A4 */}
        <div
          className={`lg:col-span-6 relative flex flex-col min-h-0 bg-slate-50 border-r border-slate-200 overflow-hidden ${
            mobileViewTab === "inspect" ? "hidden lg:flex" : "flex"
          }`}
        >
          {/* Vùng Viewport Camera */}
          <div className="relative flex-1 w-full min-h-0 flex items-center justify-center overflow-hidden bg-slate-900 px-3 py-2 sm:px-6 sm:py-4">
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className="absolute inset-0 w-full h-full object-cover"
            />

            {shutterFlash && (
              <div className="absolute inset-0 bg-white/90 z-40 pointer-events-none" />
            )}

            {/* Lớp phủ khi Camera tạm dừng để đối soát */}
            {isCameraPausedForInspect && (
              <div className="absolute inset-0 z-30 bg-white/95 flex flex-col items-center justify-center p-6 text-center space-y-4">
                <div className="space-y-1 max-w-sm">
                  <h4 className="text-sm font-bold text-slate-900">
                    Camera đang tạm dừng để đối soát phiếu
                  </h4>
                  <p className="text-xs text-slate-500">
                    Kiểm tra kết quả ở bàn soi phiếu bên phải, tải thêm ảnh từ máy hoặc bật lại Camera để quét tờ tiếp theo.
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={handleResumeNextScan}
                    className="px-4 py-2.5 rounded-lg bg-[#1D4ED8] hover:bg-blue-800 text-white text-xs font-semibold cursor-pointer transition"
                  >
                    Quét tiếp bài tiếp theo
                  </button>
                  <button
                    type="button"
                    disabled={isUploadingFiles}
                    onClick={() => fileUploadInputRef.current?.click()}
                    className="px-4 py-2.5 rounded-lg bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 text-xs font-semibold cursor-pointer transition disabled:opacity-50"
                  >
                    {isUploadingFiles ? uploadProgressText || "Đang xử lý..." : "Tải ảnh phiếu"}
                  </button>
                </div>
              </div>
            )}

            {/* Thanh trạng thái trên đỉnh khung ngắm */}
            <div className="absolute top-2.5 inset-x-3 flex justify-center z-20 pointer-events-none">
              <span
                className={`px-3 py-1 rounded-full text-[11px] font-semibold border ${
                  realtimeCornersStatus.isMatched
                    ? "bg-[#1D4ED8] text-white border-[#1D4ED8]"
                    : "bg-white/95 text-slate-800 border-slate-200"
                }`}
              >
                {isUploadingFiles ? uploadProgressText || "Đang chấm ảnh..." : cameraStatusText}
              </span>
            </div>

            {/* KHUNG NGẮM DỌC TỶ LỆ CHUẨN A4 */}
            <div
              ref={guideFrameRef}
              className="relative z-10 h-full max-h-[68vh] sm:max-h-[72vh] aspect-[1/1.414] max-w-[88vw] rounded-lg shadow-[0_0_0_9999px_rgba(15,23,42,0.45)] pointer-events-none flex flex-col justify-between"
            >
              <div
                className={`absolute inset-0 rounded-lg border-2 transition-colors ${
                  realtimeCornersStatus.isMatched
                    ? "border-emerald-400"
                    : "border-white/80 border-dashed"
                }`}
              />

              {/* 2 Ô góc trên */}
              <div className="flex justify-between p-1.5">
                {[
                  { key: "TL", matched: realtimeCornersStatus.topLeft },
                  { key: "TR", matched: realtimeCornersStatus.topRight }
                ].map((c) => (
                  <div
                    key={c.key}
                    className={`w-10 h-10 sm:w-11 sm:h-11 rounded-md border-2 flex items-center justify-center transition-all ${
                      c.matched
                        ? "border-emerald-400 bg-emerald-500/35"
                        : "border-white/80 border-dashed bg-black/30"
                    }`}
                  >
                    <span className="text-[10px] font-bold text-white">{c.key}</span>
                  </div>
                ))}
              </div>

              {/* 2 Ô góc dưới */}
              <div className="flex justify-between p-1.5">
                {[
                  { key: "BL", matched: realtimeCornersStatus.bottomLeft },
                  { key: "BR", matched: realtimeCornersStatus.bottomRight }
                ].map((c) => (
                  <div
                    key={c.key}
                    className={`w-10 h-10 sm:w-11 sm:h-11 rounded-md border-2 flex items-center justify-center transition-all ${
                      c.matched
                        ? "border-emerald-400 bg-emerald-500/35"
                        : "border-white/80 border-dashed bg-black/30"
                    }`}
                  >
                    <span className="text-[10px] font-bold text-white">{c.key}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* 3. THANH CÔNG CỤ CAMERA + TẢI ẢNH PHIẾU (NỀN TRẮNG PHẲNG) */}
          <div className="bg-white border-t border-slate-200 px-3 sm:px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 shrink-0 z-20">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleToggleTorch}
                className={`p-2 rounded-lg border transition cursor-pointer ${
                  torchOn
                    ? "bg-[#1D4ED8] text-white border-[#1D4ED8]"
                    : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
                }`}
                title="Bật / Tắt đèn Flash"
                aria-label="Bật hoặc tắt đèn Flash"
              >
                <Flashlight className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={() => setSoundEnabled((prev) => !prev)}
                className={`p-2 rounded-lg border transition cursor-pointer ${
                  soundEnabled
                    ? "bg-slate-50 text-[#1D4ED8] border-slate-200"
                    : "bg-white text-slate-400 border-slate-200"
                }`}
                title={soundEnabled ? "Âm báo: Đang bật" : "Âm báo: Đang tắt"}
                aria-label="Bật hoặc tắt âm báo"
              >
                {soundEnabled ? (
                  <Volume2 className="w-4 h-4" />
                ) : (
                  <VolumeX className="w-4 h-4" />
                )}
              </button>

              <button
                type="button"
                disabled={isUploadingFiles}
                onClick={() => fileUploadInputRef.current?.click()}
                className="px-3 py-2 rounded-lg bg-white hover:bg-slate-50 text-slate-800 border border-slate-200 text-xs font-semibold transition cursor-pointer disabled:opacity-50 inline-flex items-center gap-1.5"
              >
                {isUploadingFiles && (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#1D4ED8]" />
                )}
                <span>{isUploadingFiles ? uploadProgressText || "Đang xử lý..." : "Tải ảnh phiếu"}</span>
              </button>
            </div>

            {/* Nút chụp tròn lớn */}
            <button
              type="button"
              disabled={isUploadingFiles}
              onClick={
                isCameraPausedForInspect ? handleResumeNextScan : handleManualCameraCapture
              }
              className="w-12 h-12 rounded-full bg-[#1D4ED8] hover:bg-blue-800 text-white flex items-center justify-center transition cursor-pointer disabled:opacity-50"
              title={isCameraPausedForInspect ? "Mở lại Camera quét tiếp" : "Chụp và chấm ngay"}
              aria-label={
                isCameraPausedForInspect ? "Mở lại Camera quét tiếp" : "Chụp và chấm ngay"
              }
            >
              {isCameraPausedForInspect ? (
                <Play className="w-5 h-5" />
              ) : (
                <Camera className="w-5 h-5" />
              )}
            </button>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setAutoCaptureEnabled((p) => !p)}
                className={`px-2.5 py-2 rounded-lg text-[11px] font-semibold border transition cursor-pointer ${
                  autoCaptureEnabled
                    ? "bg-blue-50 text-[#1D4ED8] border-blue-200"
                    : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
                }`}
              >
                {autoCaptureEnabled ? "Tự chụp: Bật" : "Tự chụp: Tắt"}
              </button>

              <button
                type="button"
                onClick={() =>
                  setFacingMode((m) => (m === "environment" ? "user" : "environment"))
                }
                className="p-2 rounded-lg bg-white text-slate-600 border border-slate-200 hover:bg-slate-50 cursor-pointer"
                title="Đổi Camera Trước / Sau"
                aria-label="Đổi Camera trước hoặc sau"
              >
                <SwitchCamera className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* 4. KHAY DANH SÁCH CÁC PHIẾU ĐÃ QUÉT TRONG PHIÊN */}
          <div className="bg-white border-t border-slate-200 text-slate-800 shrink-0 z-30">
            <div
              onClick={() => setIsBottomSheetExpanded((prev) => !prev)}
              className="px-4 py-2 flex items-center justify-between cursor-pointer hover:bg-slate-50 transition"
            >
              <span className="text-xs font-semibold text-slate-700">
                Đã chấm trong phiên: {scannedItems.length} bài
              </span>

              <div className="flex items-center gap-2 text-slate-500">
                <span className="text-[11px]">
                  {isBottomSheetExpanded ? "Thu gọn" : "Xem danh sách"}
                </span>
                {isBottomSheetExpanded ? (
                  <ChevronDown className="w-4 h-4" />
                ) : (
                  <ChevronUp className="w-4 h-4" />
                )}
              </div>
            </div>

            {isBottomSheetExpanded && (
              <div className="max-h-[34vh] overflow-y-auto divide-y divide-slate-100 bg-slate-50 border-t border-slate-200 custom-scrollbar">
                {scannedItems.length === 0 ? (
                  <div className="py-6 text-center text-slate-400 text-xs">
                    Chưa có bài nào được chấm trong phiên này.
                  </div>
                ) : (
                  scannedItems.map((item, idx) => (
                    <div
                      key={item.tempId}
                      onClick={() => {
                        setActiveInspectId(item.tempId);
                        pauseCameraForInspection();
                      }}
                      className={`p-3 flex items-center justify-between gap-2 hover:bg-white cursor-pointer ${
                        activeInspectItem?.tempId === item.tempId ? "bg-white" : ""
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200">
                            #{scannedItems.length - idx}
                          </span>
                          <span className="font-mono font-bold text-xs text-[#1D4ED8]">
                            SBD: {item.detectedSbd}
                          </span>
                          <span className="font-semibold text-xs text-slate-800 truncate">
                            {item.matchedStudentName}
                          </span>
                          <span className="text-[11px] text-slate-500">
                            ({item.correctCount}/{item.totalQuestions} câu)
                          </span>
                          {item.syncStatus === "saved" && (
                            <span className="text-[10px] font-semibold text-slate-600 bg-slate-100 border border-slate-200 px-1.5 py-0.5 rounded">
                              Đã lưu
                            </span>
                          )}
                          {item.syncStatus === "saving" && (
                            <span className="text-[10px] font-medium text-slate-500">
                              Đang lưu...
                            </span>
                          )}
                          {item.syncStatus === "error" && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                autoSyncSingleItemInBackground(item);
                              }}
                              className="text-[10px] font-semibold text-red-700 bg-red-50 border border-red-200 px-1.5 py-0.5 rounded cursor-pointer"
                            >
                              Lỗi lưu — Thử lại
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <span className="px-2 py-0.5 rounded bg-blue-50 text-[#1D4ED8] font-bold text-xs border border-blue-200 tabular-nums">
                          {item.score.toFixed(2)}đ
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setScannedItems((prev) =>
                              prev.filter((x) => x.tempId !== item.tempId)
                            );
                          }}
                          className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                          title="Xóa khỏi danh sách phiên"
                          aria-label="Xóa khỏi danh sách phiên"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </div>

        {/* CỘT PHẢI: BÀN SOI PHIẾU & ĐỐI SOÁT */}
        <div
          className={`lg:col-span-6 bg-slate-50 flex flex-col min-h-0 overflow-hidden ${
            mobileViewTab === "camera" ? "hidden lg:flex" : "flex"
          }`}
        >
          {/* Thanh công cụ nắn 4 góc & thu phóng */}
          <div className="px-3.5 py-2 bg-white border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-700 shrink-0">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!activeInspectItem}
                onClick={() => setIsManualCornerMode((v) => !v)}
                className={`px-2.5 py-1 rounded-md text-[11px] font-semibold border transition cursor-pointer disabled:opacity-50 ${
                  isManualCornerMode
                    ? "bg-[#1D4ED8] text-white border-[#1D4ED8]"
                    : "bg-white hover:bg-slate-50 text-slate-700 border-slate-200"
                }`}
              >
                {isManualCornerMode ? "Đang chỉnh 4 góc" : "Kéo chỉnh 4 góc"}
              </button>

              {isManualCornerMode && (
                <button
                  type="button"
                  disabled={isRewarpingManual}
                  onClick={handleApplyManualCornersAndRescan}
                  className="px-3 py-1 rounded-md bg-[#1D4ED8] hover:bg-blue-800 text-white text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {isRewarpingManual && <Loader2 className="w-3 h-3 animate-spin" />}
                  <span>Nắn phẳng &amp; Quét lại</span>
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() =>
                  setZoomScale((z) => Math.max(0.8, Number((z - 0.2).toFixed(2))))
                }
                className="p-1 rounded bg-white hover:bg-slate-50 text-slate-600 border border-slate-200 cursor-pointer"
                aria-label="Thu nhỏ"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <span className="font-mono font-semibold text-[11px] text-slate-700 w-10 text-center">
                {Math.round(zoomScale * 100)}%
              </span>
              <button
                type="button"
                onClick={() =>
                  setZoomScale((z) => Math.min(2.4, Number((z + 0.2).toFixed(2))))
                }
                className="p-1 rounded bg-white hover:bg-slate-50 text-slate-600 border border-slate-200 cursor-pointer"
                aria-label="Phóng to"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Thông tin SBD, Học sinh, Điểm số & Trạng thái tự lưu */}
          {activeInspectItem && (
            <div className="p-3 bg-white border-b border-slate-200 space-y-2.5 shrink-0">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 flex-wrap">
                  <div className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-slate-50 text-slate-800 border border-slate-200">
                    <span className="font-semibold text-slate-500">SBD:</span>
                    <input
                      type="text"
                      maxLength={6}
                      value={activeInspectItem.detectedSbd}
                      onChange={(e) =>
                        handleManualSbdEdit(activeInspectItem, e.target.value)
                      }
                      className="w-16 font-mono font-bold text-[#1D4ED8] bg-white px-1.5 py-0.5 rounded border border-slate-200 outline-none focus:border-[#1D4ED8] text-center"
                    />
                  </div>

                  <select
                    value={
                      activeInspectItem.isSbdMatchedInList
                        ? activeInspectItem.matchedStudentId
                        : ""
                    }
                    onChange={(e) => {
                      if (e.target.value) {
                        handleAssignStudentDirectly(activeInspectItem, e.target.value);
                      }
                    }}
                    className={`px-2.5 py-1.5 rounded-lg border text-xs font-semibold outline-none cursor-pointer ${
                      activeInspectItem.isSbdMatchedInList
                        ? "border-slate-200 bg-white text-slate-800"
                        : "border-slate-300 bg-slate-50 text-slate-900"
                    }`}
                  >
                    {!activeInspectItem.isSbdMatchedInList && (
                      <option value="">
                        Chưa khớp SBD ({activeInspectItem.detectedSbd}) — Chọn học sinh
                      </option>
                    )}
                    {studentDirectory.map((s) => (
                      <option key={s.id} value={s.id}>
                        [{s.sbd || "Chưa SBD"}] {s.full_name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex items-center gap-2">
                  <span className="px-2.5 py-1 rounded-lg bg-blue-50 text-[#1D4ED8] border border-blue-200 font-bold text-sm tabular-nums">
                    {activeInspectItem.score.toFixed(2)}đ
                  </span>
                  <span className="text-xs font-medium text-slate-600 tabular-nums">
                    ({activeInspectItem.correctCount}/{activeInspectItem.totalQuestions})
                  </span>
                  {activeInspectItem.syncStatus === "saved" && (
                    <span className="px-2 py-0.5 rounded bg-slate-50 border border-slate-200 text-[11px] font-semibold text-slate-600">
                      Đã lưu
                    </span>
                  )}
                  {activeInspectItem.syncStatus === "saving" && (
                    <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                      <Loader2 className="w-3 h-3 animate-spin text-[#1D4ED8]" />
                      <span>Đang lưu</span>
                    </span>
                  )}
                  {activeInspectItem.syncStatus === "error" && (
                    <button
                      type="button"
                      onClick={() => autoSyncSingleItemInBackground(activeInspectItem)}
                      className="px-2 py-0.5 rounded bg-red-50 border border-red-200 text-[11px] font-semibold text-red-700 cursor-pointer"
                      title={activeInspectItem.syncError || "Lỗi lưu bài"}
                    >
                      Lưu lại
                    </button>
                  )}
                </div>
              </div>

              {/* Chú thích vòng tròn OMR */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <div className="flex flex-wrap items-center gap-3 text-[11px] font-medium text-slate-600">
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2.5 h-2.5 rounded-full bg-emerald-500/25 border-2 border-emerald-600 inline-block" />
                    Tô đúng
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2.5 h-2.5 rounded-full bg-red-500/25 border-2 border-red-600 inline-block" />
                    Tô sai
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2.5 h-2.5 rounded-full border-2 border-dashed border-amber-500 inline-block" />
                    Đáp án đúng
                  </span>
                </div>

                <button
                  type="button"
                  onClick={handleResumeNextScan}
                  className="px-3.5 py-1.5 rounded-lg bg-[#1D4ED8] hover:bg-blue-800 text-white font-semibold text-xs transition cursor-pointer"
                >
                  Quét tiếp bài tiếp theo
                </button>
              </div>
            </div>
          )}

          {/* Bàn soi phiếu */}
          <div className="flex-1 overflow-auto p-3 sm:p-4 bg-slate-100 custom-scrollbar flex flex-col items-center justify-start space-y-3">
            {activeInspectItem ? (
              <>
                {isManualCornerMode && editingCorners ? (
                  <div className="w-full space-y-2">
                    <div
                      style={{
                        width: `${Math.round(390 * zoomScale)}px`,
                        maxWidth: "100%",
                        aspectRatio: `${activeInspectItem.originalWidth} / ${activeInspectItem.originalHeight}`
                      }}
                      className="relative mx-auto rounded-lg overflow-hidden border border-[#1D4ED8] bg-white select-none touch-none"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={activeInspectItem.originalImageUrl}
                        alt="Ảnh chụp gốc"
                        className="w-full h-full object-fill block pointer-events-none select-none"
                      />

                      <svg
                        ref={manualSvgRef}
                        viewBox={`0 0 ${activeInspectItem.originalWidth} ${activeInspectItem.originalHeight}`}
                        preserveAspectRatio="none"
                        onPointerMove={handleCornerSvgPointerMove}
                        onPointerUp={() => setDraggingCornerKey(null)}
                        onPointerLeave={() => setDraggingCornerKey(null)}
                        className="absolute inset-0 w-full h-full cursor-crosshair"
                      >
                        <polygon
                          points={`${editingCorners.topLeft.x},${editingCorners.topLeft.y} ${editingCorners.topRight.x},${editingCorners.topRight.y} ${editingCorners.bottomRight.x},${editingCorners.bottomRight.y} ${editingCorners.bottomLeft.x},${editingCorners.bottomLeft.y}`}
                          fill="rgba(29, 78, 216, 0.12)"
                          stroke="#1D4ED8"
                          strokeWidth={Math.max(
                            3,
                            Math.round(activeInspectItem.originalWidth * 0.004)
                          )}
                          strokeDasharray="10 6"
                        />

                        {(
                          [
                            { key: "topLeft", label: "TL", pt: editingCorners.topLeft },
                            { key: "topRight", label: "TR", pt: editingCorners.topRight },
                            {
                              key: "bottomRight",
                              label: "BR",
                              pt: editingCorners.bottomRight
                            },
                            { key: "bottomLeft", label: "BL", pt: editingCorners.bottomLeft }
                          ] as const
                        ).map((corner) => {
                          const pinR = Math.max(
                            18,
                            Math.round(activeInspectItem.originalWidth * 0.028)
                          );
                          return (
                            <g
                              key={corner.key}
                              onPointerDown={(e) => {
                                e.stopPropagation();
                                setDraggingCornerKey(corner.key);
                              }}
                              className="cursor-grab active:cursor-grabbing"
                            >
                              <circle
                                cx={corner.pt.x}
                                cy={corner.pt.y}
                                r={pinR}
                                fill="#1D4ED8"
                                stroke="#FFFFFF"
                                strokeWidth={3}
                              />
                              <text
                                x={corner.pt.x}
                                y={corner.pt.y + 5}
                                fontSize={Math.max(12, Math.round(pinR * 0.75))}
                                fontWeight="bold"
                                textAnchor="middle"
                                fill="#FFFFFF"
                              >
                                {corner.label}
                              </text>
                            </g>
                          );
                        })}
                      </svg>
                    </div>
                  </div>
                ) : (
                  <div
                    style={{
                      width: `${Math.round(390 * zoomScale)}px`,
                      maxWidth: "100%",
                      aspectRatio: `${OMR_CANONICAL_WIDTH} / ${OMR_CANONICAL_HEIGHT}`,
                      transition: "width 0.18s ease-out"
                    }}
                    className="relative rounded-lg overflow-hidden border border-slate-200 bg-white shrink-0"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={activeInspectItem.warpedImageUrl}
                      alt="Phiếu đã chấm"
                      className="w-full h-full object-fill block select-none"
                    />
                    {activeInspectBubbles.length > 0 && (
                      <svg
                        viewBox={`0 0 ${OMR_CANONICAL_WIDTH} ${OMR_CANONICAL_HEIGHT}`}
                        preserveAspectRatio="none"
                        className="absolute inset-0 w-full h-full"
                      >
                        {activeInspectBubbles
                          .filter((b: any) => b && b.status !== "unfilled")
                          .map((b: any, bIdx: number) => {
                            const isSbdOrCode =
                              b.section === "sbd" || b.section === "exam_code";
                            const isExpectedMissed = b.status === "expected_missed";

                            const strokeColor = isSbdOrCode
                              ? "#1D4ED8"
                              : b.status === "correct"
                                ? "#10B981"
                                : b.status === "wrong"
                                  ? "#EF4444"
                                  : isExpectedMissed
                                    ? "#D97706"
                                    : "#1D4ED8";

                            const fillColor = isSbdOrCode
                              ? "rgba(29, 78, 216, 0.18)"
                              : b.status === "correct"
                                ? "rgba(16, 185, 129, 0.22)"
                                : b.status === "wrong"
                                  ? "rgba(239, 68, 68, 0.22)"
                                  : isExpectedMissed
                                    ? "rgba(217, 119, 6, 0.14)"
                                    : "none";

                            return (
                              <g
                                key={b.id || `bubble_${bIdx}`}
                                className="cursor-pointer"
                                onClick={() => {
                                  if (b.section === "part1" && b.questionNumber) {
                                    handleQuickAdjustAnswer(
                                      activeInspectItem,
                                      1,
                                      b.questionNumber,
                                      b.optionKey
                                    );
                                  } else if (
                                    b.section === "part2" &&
                                    b.questionNumber &&
                                    b.subKey
                                  ) {
                                    handleQuickAdjustAnswer(
                                      activeInspectItem,
                                      2,
                                      b.questionNumber,
                                      b.optionKey === "T",
                                      b.subKey
                                    );
                                  }
                                }}
                              >
                                <circle
                                  cx={b.x}
                                  cy={b.y}
                                  r={(b.r || 9) + 2.5}
                                  fill={fillColor}
                                  stroke={strokeColor}
                                  strokeWidth={isExpectedMissed ? 2.4 : 2.1}
                                  strokeDasharray={isExpectedMissed ? "4 2" : undefined}
                                />
                              </g>
                            );
                          })}
                      </svg>
                    )}
                  </div>
                )}

                {/* BẢNG ĐỐI SOÁT & CHỈNH SỬA NHANH ĐÁP ÁN */}
                <div className="w-full bg-white rounded-lg border border-slate-200 p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between text-xs font-bold text-slate-800">
                    <span>
                      Đối soát &amp; Chỉnh sửa đáp án ({activeInspectItem.correctCount}/
                      {activeInspectItem.totalQuestions} câu đúng)
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowQuickAdjustPanel((p) => !p)}
                      className="text-[11px] font-semibold text-[#1D4ED8] hover:underline cursor-pointer"
                    >
                      {showQuickAdjustPanel ? "Thu gọn" : "Mở rộng"}
                    </button>
                  </div>

                  {showQuickAdjustPanel && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-[220px] overflow-y-auto custom-scrollbar pr-1">
                      {(activeInspectItem.questionDetails || []).map((qd: any) => {
                        const isRight = qd.status === "correct";
                        const isSkipped = qd.status === "skipped";
                        const p1Count = (activeInspectItem.questionDetails || []).filter(
                          (x: any) => x.part === 1
                        ).length;
                        const p2Count = (activeInspectItem.questionDetails || []).filter(
                          (x: any) => x.part === 2
                        ).length;

                        return (
                          <div
                            key={qd.questionOrder}
                            className={`p-2 rounded-lg border text-xs flex items-center justify-between gap-2 ${
                              isRight
                                ? "bg-white border-slate-200 text-slate-800"
                                : isSkipped
                                  ? "bg-slate-50 border-slate-200 text-slate-700"
                                  : "bg-red-50/50 border-red-200 text-slate-900"
                            }`}
                          >
                            <div className="min-w-0">
                              <span className="font-bold">Câu {qd.questionOrder} </span>
                              <span className="text-[10px] font-medium text-slate-500">
                                (ĐA: {qd.correctAnswerDisplay})
                              </span>
                            </div>

                            {qd.part === 1 && (
                              <div className="flex items-center gap-1 shrink-0">
                                {["A", "B", "C", "D"].map((optK) => {
                                  const picked = qd.studentAnswerDisplay === optK;
                                  return (
                                    <button
                                      key={optK}
                                      type="button"
                                      onClick={() =>
                                        handleQuickAdjustAnswer(
                                          activeInspectItem,
                                          1,
                                          Number(qd.localNum || qd.questionOrder),
                                          optK
                                        )
                                      }
                                      className={`w-6 h-6 rounded font-semibold text-[10px] border transition cursor-pointer ${
                                        picked
                                          ? isRight
                                            ? "bg-[#1D4ED8] text-white border-[#1D4ED8]"
                                            : "bg-red-600 text-white border-red-600"
                                          : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
                                      }`}
                                    >
                                      {optK}
                                    </button>
                                  );
                                })}
                              </div>
                            )}

                            {qd.part === 2 && (
                              <div className="flex flex-wrap items-center gap-1 justify-end shrink-0">
                                {(["a", "b", "c", "d"] as const).map((sk) => {
                                  const localP2Num = Number(
                                    qd.localNum || Math.max(1, qd.questionOrder - p1Count)
                                  );
                                  const curSubVal =
                                    activeInspectItem.omrRawData?.part2_answers?.[
                                      localP2Num
                                    ]?.[sk];
                                  return (
                                    <button
                                      key={sk}
                                      type="button"
                                      onClick={() => {
                                        const nextVal =
                                          curSubVal === true
                                            ? false
                                            : curSubVal === false
                                              ? null
                                              : true;
                                        handleQuickAdjustAnswer(
                                          activeInspectItem,
                                          2,
                                          localP2Num,
                                          nextVal === null ? curSubVal : nextVal,
                                          sk
                                        );
                                      }}
                                      title={`Bấm để đổi ý ${sk}) Đúng / Sai / Trống`}
                                      className={`px-1.5 py-0.5 rounded font-semibold text-[10px] border transition cursor-pointer ${
                                        curSubVal === true
                                          ? "bg-[#1D4ED8] text-white border-[#1D4ED8]"
                                          : curSubVal === false
                                            ? "bg-slate-700 text-white border-slate-700"
                                            : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
                                      }`}
                                    >
                                      {sk}){curSubVal === true ? "Đ" : curSubVal === false ? "S" : "_"}
                                    </button>
                                  );
                                })}
                              </div>
                            )}

                            {qd.part === 3 && (
                              <input
                                type="text"
                                value={
                                  qd.studentAnswerDisplay === "Bỏ trống"
                                    ? ""
                                    : qd.studentAnswerDisplay
                                }
                                placeholder="Trống"
                                onChange={(e) => {
                                  const localNum = Number(
                                    qd.localNum ||
                                      Math.max(1, qd.questionOrder - p1Count - p2Count)
                                  );
                                  handleQuickAdjustAnswer(
                                    activeInspectItem,
                                    3,
                                    localNum,
                                    e.target.value
                                  );
                                }}
                                className="w-16 px-1.5 py-0.5 rounded border border-slate-200 bg-white text-center font-semibold text-xs text-slate-800 outline-none focus:border-[#1D4ED8]"
                              />
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="my-auto text-center text-slate-500 font-medium text-xs p-8 bg-white rounded-lg border border-slate-200 max-w-sm">
                Kết quả chấm và phiếu đối soát sẽ hiển thị tại đây sau khi chụp Camera hoặc bấm{" "}
                <strong className="text-slate-700">Tải ảnh phiếu</strong>.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export default AdminBulkOMRScannerModal;
