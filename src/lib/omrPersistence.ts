import type { OMRGradingSummary, OMRResultData } from "@/types";

export type OmrExamSourceType = "homework" | "test" | "practice";

export interface FetchExamForOMROptions {
  /** Bỏ qua cache bộ nhớ và nạp mới trực tiếp từ Supabase. */
  forceRefresh?: boolean;
  /** Tiêu đề dự phòng nếu bản ghi DB chưa điền title. */
  fallbackTitle?: string;
}

export interface SavePaperAttemptPayload {
  examId: string;
  examTitle: string;
  sourceType?: OmrExamSourceType;
  studentId: string;
  studentName: string;
  studentSbd?: string;
  school?: string;
  score: number;
  totalQuestions: number;
  correctCount: number;
  /** Bảng đáp án đã chuẩn hóa từ `gradeOMRSubmission` (hoặc bài tô trực tuyến). */
  normalizedAnswers?: Record<string, any>;
  /** Kết quả chấm OMR chi tiết (nếu có). */
  gradedSummary?: OMRGradingSummary;
  /** Dữ liệu nhận diện OMR thô (dùng để trích SBD, mã đề, câu cần soát, ảnh đã nắn phẳng). */
  omrRawData?: OMRResultData;
  /** Ảnh phiếu đã nắn phẳng dạng `data:image/...` hoặc URL Storage đã tải sẵn. */
  scannedImageDataUrl?: string | null;
  submissionType?: "paper" | "digital_sheet";
  assignedMonth?: number;
  assignedWeek?: number;
  detectedExamCode?: string;
  flaggedQuestions?: number[];
  recognitionConfidence?: number;
}

export interface SavePaperAttemptResult {
  attempt: any;
  dbRow: any;
  scannedImageUrl: string | null;
}

const EXAM_CACHE = new Map<string, any>();
const ATTEMPTS_LOCAL_KEY = "edunexus_attempts";
const REALTIME_BROADCAST_CHANNEL = "admin-realtime-global-sync";
const STORAGE_BUCKET = "exam-media";

function safeJsonParse<T = any>(raw: unknown): T | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "string") return raw as T;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    return null;
  }
}

function sanitizePathSegment(value: string, fallback: string): string {
  const cleaned = String(value || "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "_");
  return cleaned || fallback;
}

function dataUrlToBinaryPayload(dataUrl: string): {
  bytes: Uint8Array;
  contentType: string;
  extension: string;
} {
  const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([\s\S]+)$/);
  if (!match) {
    throw new Error("Định dạng ảnh phiếu không hợp lệ (cần chuỗi data:image/...;base64).");
  }

  const contentType = match[1].toLowerCase() === "image/png" ? "image/png" : "image/jpeg";
  const extension = contentType === "image/png" ? "png" : "jpg";
  const base64 = match[2].replace(/\s+/g, "");

  let bytes: Uint8Array;
  if (typeof atob === "function") {
    const binaryStr = atob(base64);
    bytes = new Uint8Array(binaryStr.length);
    for (let i = 0; i < binaryStr.length; i++) {
      bytes[i] = binaryStr.charCodeAt(i);
    }
  } else if (typeof Buffer !== "undefined") {
    const buf = Buffer.from(base64, "base64");
    bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  } else {
    throw new Error("Môi trường hiện tại không hỗ trợ giải mã ảnh base64.");
  }

  return { bytes, contentType, extension };
}

/**
 * Xóa cache đề thi trong bộ nhớ (xóa 1 đề theo `examId` hoặc toàn bộ nếu bỏ trống).
 */
export function clearExamForOMRCache(examId?: string): void {
  if (!examId) {
    EXAM_CACHE.clear();
    return;
  }
  const cleanId = String(examId).trim();
  for (const key of Array.from(EXAM_CACHE.keys())) {
    if (key === cleanId || key.endsWith(`:${cleanId}`)) {
      EXAM_CACHE.delete(key);
    }
  }
}

/**
 * 1. Nạp đầy đủ object đề thi cho quy trình In phiếu / Chấm OMR (lazy-load cột `data` khi cần).
 * - `sourceType === "practice"` -> truy vấn bảng `practice_exams` (`id, title, data, media_map, duration_minutes`).
 * - `sourceType === "homework" | "test"` -> truy vấn bảng `homeworks` (`id, lesson_id, title, data, sections, media_map, duration_minutes`).
 * - Có cache trong bộ nhớ theo `examId` để tránh tốn Supabase Egress khi chấm nhiều phiếu cùng đề.
 */
export async function fetchExamForOMR(
  supabaseClient: any,
  examId: string,
  sourceType: OmrExamSourceType = "practice",
  options?: FetchExamForOMROptions
): Promise<any | null> {
  const cleanId = String(examId || "").trim();
  if (!cleanId) {
    throw new Error("Thiếu mã đề thi (examId) để nạp dữ liệu OMR.");
  }

  const cacheKey = `${sourceType}:${cleanId}`;
  if (!options?.forceRefresh) {
    const cached = EXAM_CACHE.get(cacheKey) || EXAM_CACHE.get(cleanId);
    if (cached) return cached;
  }

  if (!supabaseClient || typeof supabaseClient.from !== "function") {
    throw new Error("Supabase client chưa được khởi tạo.");
  }

  let record: any = null;

  if (sourceType === "practice") {
    const { data, error } = await supabaseClient
      .from("practice_exams")
      .select("id, title, data, media_map, duration_minutes")
      .eq("id", cleanId)
      .maybeSingle();

    if (error) {
      throw new Error(`Không thể nạp đề luyện thi (${cleanId}): ${error.message || "Lỗi Supabase"}`);
    }
    record = data || null;
  } else {
    const selectCols = "id, lesson_id, title, data, sections, media_map, duration_minutes";
    const { data: byId, error: byIdErr } = await supabaseClient
      .from("homeworks")
      .select(selectCols)
      .eq("id", cleanId)
      .maybeSingle();

    if (byIdErr) {
      throw new Error(`Không thể nạp đề bài tập (${cleanId}): ${byIdErr.message || "Lỗi Supabase"}`);
    }

    if (byId) {
      record = byId;
    } else {
      const { data: byLessonId, error: byLessonErr } = await supabaseClient
        .from("homeworks")
        .select(selectCols)
        .eq("lesson_id", cleanId)
        .limit(1)
        .maybeSingle();

      if (byLessonErr) {
        throw new Error(
          `Không thể nạp đề bài tập theo lesson_id (${cleanId}): ${byLessonErr.message || "Lỗi Supabase"}`
        );
      }
      record = byLessonId || null;
    }
  }

  if (!record) return null;

  const parsedData = safeJsonParse<any>(record.data);
  const parsedSections = safeJsonParse<any>(record.sections);
  const parsedMediaMap = safeJsonParse<Record<string, string>>(record.media_map) || {};

  const resolvedQuestionsContainer =
    Array.isArray(parsedData) && parsedData.length > 0
      ? parsedData
      : Array.isArray(parsedSections) && parsedSections.length > 0
        ? parsedSections
        : parsedData ?? parsedSections ?? [];

  const normalizedExam = {
    ...record,
    title: String(record.title || options?.fallbackTitle || "Đề thi").trim(),
    data: resolvedQuestionsContainer,
    sections:
      Array.isArray(parsedSections) && parsedSections.length > 0
        ? parsedSections
        : resolvedQuestionsContainer,
    media_map: parsedMediaMap,
    sourceType,
    is_homework: sourceType === "homework"
  };

  EXAM_CACHE.set(cacheKey, normalizedExam);
  EXAM_CACHE.set(cleanId, normalizedExam);
  return normalizedExam;
}

/**
 * Upload ảnh phiếu đã nắn phẳng dạng `data:image` lên Supabase Storage bucket `exam-media`
 * tại đường dẫn `paper_scans/{examId}/{sbd}_{timestamp}.jpg`.
 */
async function uploadPaperScanImageIfNeeded(
  supabaseClient: any,
  examId: string,
  sbd: string,
  imageInput?: string | null
): Promise<string | null> {
  const raw = String(imageInput || "").trim();
  if (!raw) return null;

  if (/^https?:\/\//i.test(raw)) {
    return raw;
  }

  if (!raw.startsWith("data:image/")) {
    return null;
  }

  if (!supabaseClient?.storage?.from) {
    throw new Error("Supabase Storage chưa sẵn sàng để tải ảnh phiếu lên.");
  }

  const { bytes, contentType } = dataUrlToBinaryPayload(raw);
  const safeExamId = sanitizePathSegment(examId, "exam");
  const safeSbd = sanitizePathSegment(sbd.replace(/\D/g, "") || sbd, "000000");
  const storagePath = `paper_scans/${safeExamId}/${safeSbd}_${Date.now()}.jpg`;

  const uploadBody =
    typeof Blob !== "undefined" ? new Blob([new Uint8Array(bytes)], { type: contentType }) : bytes;

  const { error: uploadErr } = await supabaseClient.storage
    .from(STORAGE_BUCKET)
    .upload(storagePath, uploadBody, {
      contentType,
      upsert: true,
      cacheControl: "31536000"
    });

  if (uploadErr) {
    throw new Error(`Tải ảnh phiếu lên kho lưu trữ thất bại: ${uploadErr.message || "Lỗi Storage"}`);
  }

  const { data: pubData } = supabaseClient.storage
    .from(STORAGE_BUCKET)
    .getPublicUrl(storagePath);

  return pubData?.publicUrl ? String(pubData.publicUrl) : null;
}

function syncAttemptToLocalStorage(attemptRecord: any): void {
  if (typeof window === "undefined") return;
  try {
    const raw = localStorage.getItem(ATTEMPTS_LOCAL_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    const list: any[] = Array.isArray(parsed) ? parsed : [];

    const targetId = String(attemptRecord.id || "").trim();
    const targetExamId = String(attemptRecord.exam_id || attemptRecord.quiz_id || "").trim();
    const targetStuId = String(attemptRecord.student_id || attemptRecord.studentId || "").trim();

    const filtered = list.filter((item: any) => {
      if (!item) return false;
      const itemId = String(item.id || "").trim();
      if (targetId && itemId === targetId) return false;
      const itemExamId = String(item.exam_id || item.quiz_id || item.quizId || "").trim();
      const itemStuId = String(item.student_id || item.studentId || "").trim();
      if (
        targetExamId &&
        targetStuId &&
        itemExamId === targetExamId &&
        itemStuId === targetStuId &&
        (item.submission_type === "paper" || item.submission_type === "digital_sheet")
      ) {
        return false;
      }
      return true;
    });

    const nextList = [attemptRecord, ...filtered].slice(0, 300);
    localStorage.setItem(ATTEMPTS_LOCAL_KEY, JSON.stringify(nextList));
    window.dispatchEvent(new Event("storage"));
  } catch (err) {
    console.warn("[omrPersistence] Không thể đồng bộ localStorage:", err);
  }
}

async function broadcastPaperAttemptSync(
  supabaseClient: any,
  meta: {
    id: string;
    exam_id: string;
    student_id: string;
    student_name: string;
    score: number;
    submission_type: string;
    updated_at: string;
  }
): Promise<void> {
  if (!supabaseClient || typeof supabaseClient.channel !== "function") return;
  try {
    const channel = supabaseClient.channel(REALTIME_BROADCAST_CHANNEL);
    if (typeof channel?.send === "function") {
      await channel.send({
        type: "broadcast",
        event: "paper_attempt_saved",
        payload: meta
      });
    }
    if (typeof supabaseClient.removeChannel === "function") {
      supabaseClient.removeChannel(channel);
    }
  } catch {
    // Broadcast realtime là tín hiệu phụ; bỏ qua nếu mạng tạm không giữ WebSocket.
  }
}

/**
 * 2. Lưu kết quả chấm thi phiếu giấy thống nhất về 1 nguồn duy nhất:
 * - Upload ảnh phiếu đã nắn phẳng (nếu là `data:image`) lên bucket `exam-media` (`paper_scans/{examId}/{sbd}_{timestamp}.jpg`).
 * - Chỉ `upsert` vào đúng 1 bảng duy nhất là `exam_attempts` (bỏ hoàn toàn ghi thừa sang các bảng khác).
 * - Nếu Supabase trả `error`, ném lỗi rõ ràng để UI hiện toast báo lỗi, tuyệt đối không nuốt lỗi im lặng.
 * - Đồng bộ nhẹ `localStorage` (`edunexus_attempts`) và gửi broadcast `admin-realtime-global-sync`.
 */
export async function savePaperAttempt(
  supabaseClient: any,
  payload: SavePaperAttemptPayload
): Promise<SavePaperAttemptResult> {
  if (!supabaseClient || typeof supabaseClient.from !== "function") {
    throw new Error("Supabase client chưa được khởi tạo.");
  }

  const examId = String(payload.examId || "").trim();
  const studentId = String(payload.studentId || "").trim();
  if (!examId) throw new Error("Thiếu mã đề thi (examId) khi lưu bài thi giấy.");
  if (!studentId) throw new Error("Thiếu mã học sinh (studentId) khi lưu bài thi giấy.");

  const nowIso = new Date().toISOString();
  const submissionType = payload.submissionType || "paper";
  const detectedSbd = String(
    payload.studentSbd || payload.omrRawData?.detected_sbd || "000000"
  ).trim();
  const detectedExamCode = String(
    payload.detectedExamCode || payload.omrRawData?.detected_exam_code || ""
  ).trim();
  const flaggedQuestions = Array.isArray(payload.flaggedQuestions)
    ? payload.flaggedQuestions
    : Array.isArray(payload.omrRawData?.flagged_questions)
      ? payload.omrRawData.flagged_questions
      : [];

  const rawImageCandidate =
    payload.scannedImageDataUrl ?? payload.omrRawData?.warped_image_data_url ?? null;

  // 1. Upload ảnh đã nắn phẳng lên bucket exam-media nếu là data:image
  const scannedImageUrl = await uploadPaperScanImageIfNeeded(
    supabaseClient,
    examId,
    detectedSbd,
    rawImageCandidate
  );

  // 2. Gom gói answers nhẹ (tuyệt đối không nhét base64 vào cột JSONB)
  const baseNormalizedAnswers =
    payload.normalizedAnswers || payload.gradedSummary?.normalizedAnswers || {};
  const enrichedAnswers: Record<string, any> = {
    ...baseNormalizedAnswers,
    __paper_omr_meta: {
      submission_type: submissionType,
      detected_sbd: detectedSbd,
      detected_exam_code: detectedExamCode,
      student_name: payload.studentName,
      school: payload.school || "THPT",
      exam_title: payload.examTitle,
      source_type: payload.sourceType || "practice",
      scanned_image_url: scannedImageUrl,
      flagged_questions: flaggedQuestions,
      recognition_confidence:
        payload.recognitionConfidence ?? payload.omrRawData?.confidence ?? null
    }
  };

  // 3. Chỉ upsert đúng các cột thực tồn tại trên 1 bảng duy nhất: `exam_attempts`
  const dbPayload: Record<string, any> = {
    exam_id: examId,
    student_id: studentId,
    student_name: payload.studentName,
    exam_title: payload.examTitle,
    score: Number(payload.score) || 0,
    total_questions: Number(payload.totalQuestions) || 0,
    correct_answers_count: Number(payload.correctCount) || 0,
    answers: enrichedAnswers,
    submission_type: submissionType,
    scanned_image_url: scannedImageUrl,
    created_at: nowIso,
    updated_at: nowIso
  };

  if (typeof payload.assignedMonth === "number" && Number.isFinite(payload.assignedMonth)) {
    dbPayload.assigned_month = payload.assignedMonth;
  }
  if (typeof payload.assignedWeek === "number" && Number.isFinite(payload.assignedWeek)) {
    dbPayload.assigned_week = payload.assignedWeek;
  }

  const { data: upsertedRow, error: upsertError } = await supabaseClient
    .from("exam_attempts")
    .upsert(dbPayload, { onConflict: "exam_id, student_id" })
    .select("id, exam_id, student_id, score, total_questions, correct_answers_count, submission_type, scanned_image_url, created_at")
    .maybeSingle();

  if (upsertError) {
    throw new Error(
      `Lưu bài thi giấy lên hệ thống thất bại: ${upsertError.message || "Lỗi Supabase"}`
    );
  }

  const resolvedId = String(upsertedRow?.id || `paper_${examId}_${studentId}`);
  const lightweightOmrData = payload.omrRawData
    ? {
        ...payload.omrRawData,
        warped_image_data_url: scannedImageUrl || undefined
      }
    : undefined;

  const localAttemptRecord: Record<string, any> = {
    id: resolvedId,
    exam_id: examId,
    quiz_id: examId,
    quizId: examId,
    exam_title: payload.examTitle,
    examTitle: payload.examTitle,
    quiz_title: payload.examTitle,
    quizTitle: payload.examTitle,
    student_id: studentId,
    studentId: studentId,
    student_name: payload.studentName,
    studentName: payload.studentName,
    full_name: payload.studentName,
    school: payload.school || "THPT",
    score: Number(payload.score) || 0,
    points: Number(payload.score) || 0,
    total_questions: Number(payload.totalQuestions) || 0,
    totalQuestions: Number(payload.totalQuestions) || 0,
    correct_answers_count: Number(payload.correctCount) || 0,
    correct_count: Number(payload.correctCount) || 0,
    correctCount: Number(payload.correctCount) || 0,
    is_homework: payload.sourceType === "homework",
    isHomework: payload.sourceType === "homework",
    type: payload.sourceType || "practice",
    submission_type: submissionType,
    scanned_image_url: scannedImageUrl,
    paper_scan_url: scannedImageUrl,
    omr_raw_data: lightweightOmrData,
    recognition_confidence:
      payload.recognitionConfidence ?? payload.omrRawData?.confidence ?? undefined,
    flagged_questions: flaggedQuestions,
    answers: enrichedAnswers,
    assigned_month: payload.assignedMonth,
    assigned_week: payload.assignedWeek,
    created_at: upsertedRow?.created_at || nowIso,
    createdAt: upsertedRow?.created_at || nowIso
  };

  // 4. Đồng bộ nhẹ localStorage & gửi broadcast realtime
  syncAttemptToLocalStorage(localAttemptRecord);
  await broadcastPaperAttemptSync(supabaseClient, {
    id: resolvedId,
    exam_id: examId,
    student_id: studentId,
    student_name: payload.studentName,
    score: Number(payload.score) || 0,
    submission_type: submissionType,
    updated_at: nowIso
  });

  return {
    attempt: localAttemptRecord,
    dbRow: upsertedRow || dbPayload,
    scannedImageUrl
  };
}
