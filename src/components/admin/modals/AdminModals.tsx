"use client";

import React, { useState, useMemo, useEffect, useRef } from "react";
import {
  X,
  Pencil,
  Trash2,
  Plus,
  Link as LinkIcon,
  ExternalLink,
  Video,
  FileText,
  FileUp,
  Edit3,
  CheckCircle2,
  Sparkles,
  Loader2,
  Zap,
  Eye,
  RotateCcw,
  ChevronDown,
  ChevronUp,
  History
} from "lucide-react";
import dynamic from "next/dynamic";
import katex from "katex";

export type SubjectCategoryKey = "dai" | "hinh" | "tong_on" | "tang_cuong" | "hsa";

export interface ExamAttachmentItem {
  id: string;
  title: string;
  url: string;
}

const ATTACHMENT_TITLE_SUGGESTIONS = [
  "File đề thi (PDF / Drive)",
  "File đáp án & lời giải chi tiết",
  "Tài liệu bổ trợ"
];

const SUBJECT_CATEGORY_OPTIONS: { key: SubjectCategoryKey; label: string }[] = [
  { key: "dai", label: "Đại số" },
  { key: "hinh", label: "Hình học" },
  { key: "tong_on", label: "Tổng ôn" },
  { key: "tang_cuong", label: "Tăng cường" },
  { key: "hsa", label: "Tổng ôn HSA" }
];

// DYNAMIC IMPORT MODAL TRÍCH XUẤT ĐỀ THI WORD & MATHTYPE
const AzotaExamConfigModal: any = dynamic<any>(
  () =>
    import("@/app/admin/AzotaExamConfigModal").then(
      (mod: any) => mod.AzotaExamConfigModal || mod.default || mod
    ),
  { ssr: false }
);

// DYNAMIC IMPORT PHÒNG THI THỬ CHO ADMIN (THPT & ĐGNL HSA)
const ExamRoomView: any = dynamic<any>(
  () =>
    import("@/components/student/ExamRoomView").then(
      (mod: any) => mod.default || mod.ExamRoomView || mod
    ),
  { ssr: false }
);

const HsaExamWorkspace: any = dynamic<any>(
  () =>
    import("@/components/student/HsaExamWorkspace").then(
      (mod: any) => mod.default || mod.HsaExamWorkspace || mod
    ),
  { ssr: false }
);

function parseExamAttachments(exam: any): ExamAttachmentItem[] {
  const result: ExamAttachmentItem[] = [];
  const seenUrls = new Set<string>();

  const pushItem = (raw: any, fallbackTitle: string) => {
    if (!raw) return;
    const url = String(raw.url || "").trim();
    if (!url || seenUrls.has(url)) return;
    seenUrls.add(url);
    result.push({
      id: String(raw.id || `att-${Date.now()}-${result.length}`),
      title: String(raw.title || fallbackTitle).trim() || fallbackTitle,
      url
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
        { id: "legacy-drive", title: "File đề thi (PDF / Drive)", url: rawDriveUrl },
        "File đề thi (PDF / Drive)"
      );
    }
  }

  return result.slice(0, 3);
}

function isHsaPracticeExam(exam: any): boolean {
  if (!exam) return false;
  const rawFormat = String(exam?.exam_format || "").trim().toLowerCase();
  if (rawFormat === "thpt") return false;
  if (rawFormat === "hsa") return true;

  const rawCat = String(exam?.category || "").trim();
  const rawTitle = String(exam?.title || "").trim();
  if (/\b(hsa|đgnl|dgnl)\b/i.test(rawCat) || /\bhsa\b/i.test(rawTitle)) return true;

  const secs = Array.isArray(exam?.data)
    ? exam.data
    : Array.isArray(exam?.sections)
      ? exam.sections
      : [];
  return secs.some((s: any) => {
    const k = String(s?.part_key || s?.key || "").toLowerCase();
    return (
      k === "quant" ||
      k === "qual" ||
      k === "english" ||
      k === "history_geo" ||
      Number(s?.max_points || s?.maxScore) === 50
    );
  });
}

function cleanResourceMediaPayload(item: any): any {
  if (!item || typeof item !== "object") return item;
  return { ...item };
}

function normalizeText(str: any): string {
  if (!str) return "";
  return String(str)
    .normalize("NFC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeSubjectCategory(
  rawCat?: string | null,
  fallbackTitle?: string
): SubjectCategoryKey {
  const clean = String(rawCat || "").trim().toLowerCase();
  if (clean === "hsa" || clean.includes("hsa") || clean.includes("dgnl")) return "hsa";
  if (clean === "dai" || clean === "algebra" || clean === "dai_so") return "dai";
  if (clean === "hinh" || clean === "geometry" || clean === "hinh_hoc") return "hinh";
  if (clean === "tong_on" || clean === "review" || clean === "tongon") return "tong_on";
  if (clean === "tang_cuong" || clean === "boost" || clean === "tangcuong") return "tang_cuong";

  const titleLower = String(fallbackTitle || "").toLowerCase();
  if (/\bhsa\b/.test(titleLower) || titleLower.includes("đgnl")) {
    return "hsa";
  }
  if (
    titleLower.includes("hình học") ||
    titleLower.includes("oxyz") ||
    titleLower.includes("khối đa diện") ||
    titleLower.includes("mặt cầu") ||
    titleLower.includes("mặt phẳng") ||
    titleLower.includes("đường thẳng") ||
    titleLower.includes("vectơ") ||
    titleLower.includes("vector")
  ) {
    return "hinh";
  }
  if (titleLower.includes("tổng ôn") || titleLower.includes("luyện đề")) {
    return "tong_on";
  }
  if (titleLower.includes("tăng cường") || titleLower.includes("bổ trợ")) {
    return "tang_cuong";
  }
  return "dai";
}

function sanitizeLatexString(tex: string): string {
  if (!tex) return "";
  return String(tex)
    .replace(/\\in\s+fty/gi, "\\infty")
    .replace(/\\inftyminus/gi, "\\infty -")
    .replace(/\\inftyplus/gi, "\\infty +")
    .replace(/\\pmminus/gi, "\\pm -")
    .replace(/\\mpplus/gi, "\\mp +")
    .replace(
      /(\\infty|\\cup|\\cap|\\notin|\\subseteq|\\subset(?![a-zA-Z])|\\in(?![a-zA-Z])|\\forall|\\exists|\\rightarrow|\\Rightarrow|\\Leftrightarrow|\\perp|\\parallel)([a-zA-Z])/g,
      "$1 $2"
    )
    .replace(/\[(?:img|image):\s*\$?([a-zA-Z0-9_\-\.\/]+)\$?\s*\]/gi, "[img:$1]");
}

function resolveSubmissionImageSrc(rawKey: string, mediaMap: Record<string, any> = {}): string {
  if (!rawKey) return "";
  const trimmed = String(rawKey || "").trim();
  if (
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("data:image/") ||
    trimmed.startsWith("blob:")
  ) {
    return trimmed;
  }
  if (!mediaMap || typeof mediaMap !== "object") return "";
  const cleanKey = trimmed
    .replace(/^\[(?:img|image):\s*/i, "")
    .replace(/\]$/i, "")
    .replace(/^\$+|\$+$/g, "")
    .trim();

  if (mediaMap[cleanKey]) return String(mediaMap[cleanKey]);
  if (mediaMap[`$${cleanKey}$`]) return String(mediaMap[`$${cleanKey}$`]);
  if (mediaMap[`img_${cleanKey}`]) return String(mediaMap[`img_${cleanKey}`]);
  for (const [k, v] of Object.entries(mediaMap)) {
    if (!v) continue;
    const cleanK = k.replace(/^\$+|\$+$/g, "").trim().toLowerCase();
    if (cleanK === cleanKey.toLowerCase()) return String(v);
  }
  return "";
}

function SubmissionRichContent({
  content,
  mediaMap = {},
  className = ""
}: {
  content?: string;
  mediaMap?: Record<string, any>;
  className?: string;
}) {
  const renderedHtml = useMemo(() => {
    if (!content) return "";
    let str = sanitizeLatexString(String(content));

    str = str.replace(/\[img:([^\]]+)\]/gi, (_, rawKey) => {
      const src = resolveSubmissionImageSrc(rawKey, mediaMap);
      if (!src) {
        return `<span class="inline-flex items-center px-2 py-0.5 text-[11px] bg-slate-100 text-slate-500 rounded border border-slate-200">[Hình: ${rawKey}]</span>`;
      }
      return `<div class="my-2 flex justify-center"><img src="${src}" alt="Hình minh họa" class="max-h-60 max-w-full rounded-xl border border-slate-200 object-contain bg-white p-1" /></div>`;
    });

    str = str.replace(/\\\[([\s\S]*?)\\\]/g, (_, math) => "$$" + math + "$$");
    str = str.replace(/\\\(([\s\S]*?)\\\)/g, (_, math) => "$" + math + "$");

    str = str.replace(/\$\$([\s\S]+?)\$\$/g, (_, tex) => {
      const cleanTex = sanitizeLatexString(tex.trim());
      try {
        return katex.renderToString(cleanTex, { displayMode: true, throwOnError: false });
      } catch {
        return `$$${cleanTex}$$`;
      }
    });

    str = str.replace(/\$([^$\n]+?)\$/g, (fullMatch, tex) => {
      const cleaned = sanitizeLatexString(tex.trim());
      if (/^(?:img|image)_\d+$/i.test(cleaned)) {
        const src = resolveSubmissionImageSrc(cleaned, mediaMap);
        if (src) {
          return `<div class="my-2 flex justify-center"><img src="${src}" alt="Hình minh họa" class="max-h-60 max-w-full rounded-xl border border-slate-200 object-contain bg-white p-1" /></div>`;
        }
      }
      try {
        return katex.renderToString(cleaned, { displayMode: false, throwOnError: false });
      } catch {
        return fullMatch;
      }
    });

    str = str.replace(/\\inftyminus/gi, "∞ -").replace(/\\infty/g, "∞");

    if (!/<(p|div|table|ul|ol|br|img)/i.test(str)) {
      str = str.replace(/\n/g, "<br/>");
    }

    return str;
  }, [content, mediaMap]);

  if (!content) return null;
  return (
    <div
      className={`leading-relaxed break-words ${className}`}
      dangerouslySetInnerHTML={{ __html: renderedHtml }}
    />
  );
}

interface DeletionItemState {
  step: "confirm" | "deleting" | "deleted";
  progress: number;
  countdown: number;
  studentName: string;
  attemptObj: any;
}

interface GroupedStudentAttemptCard {
  studentKey: string;
  bestAttempt: any;
  historyAttempts: any[];
  totalCount: number;
  maxScore: number;
  resolvedName: string;
  resolvedMode: "online" | "offline";
  resolvedAvatar: string;
}

interface AdminModalsProps {
  azotaScoreViewModal?: {
    isOpen: boolean;
    examTitle: string;
    attempts: any[];
    examId?: string;
  };
  setAzotaScoreViewModal?: (modal: any) => void;
  registeredStudents?: any[];
  supabase?: any;
  showToast?: (msg: string, type?: "success" | "error") => void;

  chapters?: any[];
  setChapters?: (chapters: any[]) => void;
  onUpdateChapters?: (newChapters: any[], taskName?: string) => Promise<any> | void;
  saveToStorage?: (newChapters: any[], taskName?: string) => Promise<any> | void;
  createModal?: { type: "chapter" | "lesson"; chapterId?: string } | null;
  setCreateModal?: (modal: { type: "chapter" | "lesson"; chapterId?: string } | null) => void;
  newItemCategory?: SubjectCategoryKey;
  setNewItemCategory?: (cat: SubjectCategoryKey) => void;
  resourceModal?: any;
  setResourceModal?: (modal: any) => void;
  viewResourcesModal?: any;
  setViewResourcesModal?: (modal: any) => void;
  uploadMethodModal?: { lessonId: string; type: "homework_files" | "test_quizzes" } | null;
  setUploadMethodModal?: (
    modal: { lessonId: string; type: "homework_files" | "test_quizzes" } | null
  ) => void;
  boostModal?: string | null;
  setBoostModal?: (lessonId: string | null) => void;
  editLessonModal?: { chapterId: string; lesson: any } | null;
  setEditLessonModal?: (modal: { chapterId: string; lesson: any } | null) => void;
  editLessonForm?: any;
  setEditLessonForm?: (form: any) => void;
  testFile?: File | null;
  setTestFile?: (file: File | null) => void;
  uploadMode?: "course" | "practice";
  setUploadMode?: (mode: "course" | "practice") => void;
  azotaTarget?: { lessonId: string; type: "homework_files" | "test_quizzes" } | null;
  setAzotaTarget?: (
    target: { lessonId: string; type: "homework_files" | "test_quizzes" } | null
  ) => void;
  editingExamData?: any | null;
  setEditingExamData?: (data: any | null) => void;
  onSaveAzotaExam?: (examData: any) => void;
  practiceExams?: any[];
  savePracticeExams?: (exams: any[]) => Promise<void>;
  handleRecalculateExamScores?: (examId: string, sections: any[]) => Promise<void>;
  allAttempts?: any[];
  setAllAttempts?: any;
  onDeleteAttemptPermanent?: (attempt: any) => Promise<void> | void;
  videoModalExam?: any | null;
  setVideoModalExam?: (exam: any | null) => void;
  solutionVideoInput?: string;
  setSolutionVideoInput?: (val: string) => void;
  handleSaveSolutionVideo?: (e: React.FormEvent) => void;
  attachmentsModalExam?: any | null;
  setAttachmentsModalExam?: (exam: any | null) => void;
  handleSaveExamAttachments?: (
    examId: string,
    attachments: ExamAttachmentItem[]
  ) => Promise<void> | void;
  testExamRoom?: any | null;
  setTestExamRoom?: (exam: any | null) => void;
  [key: string]: any;
}

export default function AdminModals(props: AdminModalsProps) {
  const {
    azotaScoreViewModal = { isOpen: false, examTitle: "", attempts: [] },
    setAzotaScoreViewModal,
    registeredStudents = [],
    supabase,
    showToast,
    chapters = [],
    setChapters,
    onUpdateChapters,
    saveToStorage,
    createModal = null,
    setCreateModal,
    newItemCategory: propNewItemCategory,
    setNewItemCategory: propSetNewItemCategory,
    resourceModal = null,
    setResourceModal,
    viewResourcesModal = null,
    setViewResourcesModal,
    uploadMethodModal = null,
    setUploadMethodModal,
    boostModal = null,
    setBoostModal,
    editLessonModal = null,
    setEditLessonModal,
    editLessonForm = null,
    setEditLessonForm,
    testFile = null,
    setTestFile,
    uploadMode = "course",
    setUploadMode,
    azotaTarget = null,
    setAzotaTarget,
    editingExamData = null,
    setEditingExamData,
    onSaveAzotaExam,
    practiceExams = [],
    setAllAttempts,
    onDeleteAttemptPermanent,
    videoModalExam = null,
    setVideoModalExam,
    solutionVideoInput = "",
    setSolutionVideoInput,
    handleSaveSolutionVideo,
    attachmentsModalExam = null,
    setAttachmentsModalExam,
    handleSaveExamAttachments,
    testExamRoom = null,
    setTestExamRoom
  } = props;

  const currentRealtimeMonth = useMemo(() => new Date().getMonth() + 1, []);
  const currentRealtimeWeek = useMemo(
    () => Math.min(5, Math.max(1, Math.ceil(new Date().getDate() / 7))),
    []
  );

  const [filterMode, setFilterMode] = useState<"all" | "online" | "offline">("all");
  const [expandedHistoryMap, setExpandedHistoryMap] = useState<Record<string, boolean>>({});

  const [resTitle, setResTitle] = useState<string>("");
  const [resUrl, setResUrl] = useState<string>("");
  const [vidType, setVidType] = useState<"lecture" | "homework_solution">("lecture");

  const [newItemTitle, setNewItemTitle] = useState<string>("");
  const [newItemDescription, setNewItemDescription] = useState<string>("");
  const [newItemFormat, setNewItemFormat] = useState<string>("Zoom");
  const [newItemTargetMode, setNewItemTargetMode] = useState<"online" | "offline" | "all">("all");
  const [localNewItemCategory, setLocalNewItemCategory] = useState<SubjectCategoryKey>("dai");
  const [newItemAssignedMonth, setNewItemAssignedMonth] = useState<number>(currentRealtimeMonth);
  const [newItemAssignedWeek, setNewItemAssignedWeek] = useState<number>(currentRealtimeWeek);

  const activeNewItemCategory: SubjectCategoryKey =
    propNewItemCategory !== undefined ? propNewItemCategory : localNewItemCategory;

  const updateNewItemCategory = (cat: SubjectCategoryKey) => {
    setLocalNewItemCategory(cat);
    if (typeof propSetNewItemCategory === "function") {
      propSetNewItemCategory(cat);
    }
  };

  const [boostForm, setBoostForm] = useState({ title: "", type: "video", url: "", note: "" });

  const [driveLinkModal, setDriveLinkModal] = useState<{
    lessonId: string;
    type: "homework_files" | "test_quizzes";
  } | null>(null);
  const [driveLinkForm, setDriveLinkForm] = useState({ title: "", url: "" });

  const [editResourceModal, setEditResourceModal] = useState<{
    lessonId: string;
    type: string;
    item: any;
  } | null>(null);
  const [editResourceForm, setEditResourceForm] = useState({
    title: "",
    url: "",
    type: "lecture"
  });

  // STATE QUẢN LÝ TỐI ĐA 3 TÀI LIỆU ĐÍNH KÈM CHO ĐỀ LUYỆN THI
  const [examAttachmentsDraft, setExamAttachmentsDraft] = useState<ExamAttachmentItem[]>([]);
  const [attachmentFormTitle, setAttachmentFormTitle] = useState<string>("");
  const [attachmentFormUrl, setAttachmentFormUrl] = useState<string>("");
  const [editingAttachmentId, setEditingAttachmentId] = useState<string | null>(null);
  const [isSavingAttachments, setIsSavingAttachments] = useState<boolean>(false);

  useEffect(() => {
    if (attachmentsModalExam) {
      setExamAttachmentsDraft(parseExamAttachments(attachmentsModalExam));
      setAttachmentFormTitle("");
      setAttachmentFormUrl("");
      setEditingAttachmentId(null);
      setIsSavingAttachments(false);
    }
  }, [attachmentsModalExam]);

  const [deletionStateMap, setDeletionStateMap] = useState<Record<string, DeletionItemState>>({});
  const deletionTimersRef = useRef<
    Record<string, { progressInterval?: any; countdownInterval?: any; commitTimeout?: any }>
  >({});

  const [viewingSubmission, setViewingSubmission] = useState<{
    attempt: any;
    historyList?: any[];
    examObj: any | null;
    isLoadingExam: boolean;
  } | null>(null);

  const adminTestProfile = useMemo(
    () => ({
      id: "admin-test",
      full_name: "Giáo viên (Thi thử)",
      username: "admin-test",
      email: "admin-test@tct.edu.vn",
      role: "student" as const,
      school: "Tâm Chí Tài",
      grade: "12",
      learning_mode: "offline" as const
    }),
    []
  );

  useEffect(() => {
    if (createModal) {
      setNewItemAssignedMonth(new Date().getMonth() + 1);
      setNewItemAssignedWeek(Math.min(5, Math.max(1, Math.ceil(new Date().getDate() / 7))));

      if (createModal.type === "lesson" && createModal.chapterId) {
        const parentChap = (chapters || []).find((c: any) => c.id === createModal.chapterId);
        const inheritedCat = normalizeSubjectCategory(
          parentChap?.category || parentChap?.subject_category || parentChap?.subject_type,
          parentChap?.title
        );
        updateNewItemCategory(inheritedCat);
      } else {
        updateNewItemCategory("dai");
      }
    }
  }, [createModal, chapters]);

  useEffect(() => {
    return () => {
      Object.values(deletionTimersRef.current).forEach((t) => {
        if (t.progressInterval) clearInterval(t.progressInterval);
        if (t.countdownInterval) clearInterval(t.countdownInterval);
        if (t.commitTimeout) clearTimeout(t.commitTimeout);
      });
    };
  }, []);

  const clearTimersForAttempt = (attemptId: string) => {
    const t = deletionTimersRef.current[attemptId];
    if (t) {
      if (t.progressInterval) clearInterval(t.progressInterval);
      if (t.countdownInterval) clearInterval(t.countdownInterval);
      if (t.commitTimeout) clearTimeout(t.commitTimeout);
      delete deletionTimersRef.current[attemptId];
    }
  };

  const dispatchOptimisticUpdate = (newChapters: any[]) => {
    if (typeof onUpdateChapters === "function") {
      onUpdateChapters(newChapters);
    } else if (typeof saveToStorage === "function") {
      saveToStorage(newChapters);
    } else if (typeof setChapters === "function") {
      setChapters(newChapters);
    }

    setTimeout(() => {
      try {
        localStorage.setItem("edunexus_course_data", JSON.stringify(newChapters));
        window.dispatchEvent(new Event("storage"));
      } catch {}
    }, 0);
  };

  const profileMap = useMemo(() => {
    const map = new Map<string, any>();
    (registeredStudents || []).forEach((p: any) => {
      if (!p) return;
      if (p.id) map.set(String(p.id).trim().toLowerCase(), p);
      if (p.full_name) map.set(String(p.full_name).trim().toLowerCase(), p);
      if (p.username) map.set(String(p.username).trim().toLowerCase(), p);
      if (p.email) {
        const fullEmail = String(p.email).trim().toLowerCase();
        map.set(fullEmail, p);
        const prefix = fullEmail.split("@")[0];
        if (prefix) map.set(prefix, p);
      }
    });
    return map;
  }, [registeredStudents]);

  const enhancedAttempts = useMemo(() => {
    return (azotaScoreViewModal.attempts || []).map((att: any) => {
      const stuId = String(att.student_id || att.studentId || att.user_id || "")
        .trim()
        .toLowerCase();
      const rawName = String(att.student_name || att.studentName || att.full_name || "").trim();

      let matchedProfile = stuId ? profileMap.get(stuId) : null;
      if (!matchedProfile && rawName && rawName.toLowerCase() !== "học sinh") {
        matchedProfile = profileMap.get(rawName.toLowerCase());
      }

      let displayName = "";
      if (rawName && rawName.toLowerCase() !== "học sinh") {
        displayName = rawName;
      } else if (matchedProfile) {
        displayName = matchedProfile.full_name || matchedProfile.username || "";
      } else if (att.username && att.username.toLowerCase() !== "student") {
        displayName = att.username;
      }

      if (!displayName || displayName.toLowerCase() === "học sinh") {
        displayName = "dung123";
      }

      let isOffline = false;
      if (matchedProfile) {
        const pMode = String(
          matchedProfile.learning_mode || matchedProfile.study_mode || ""
        ).toLowerCase();
        isOffline = pMode === "offline";
      } else {
        const attMode = String(att.learningMode || att.learning_mode || "").toLowerCase();
        isOffline = attMode === "offline" || displayName.toLowerCase().includes("off");
      }

      const cleanWords = displayName.trim().split(/\s+/).filter(Boolean);
      let avatarInitials = "HS";
      if (cleanWords.length >= 2) {
        avatarInitials = (cleanWords[0][0] + cleanWords[cleanWords.length - 1][0]).toUpperCase();
      } else if (displayName.length >= 2) {
        avatarInitials = displayName.substring(0, 2).toUpperCase();
      }

      const canonicalStudentKey = matchedProfile?.id
        ? String(matchedProfile.id).trim().toLowerCase()
        : normalizeText(displayName) || stuId || `anon_${att.id}`;

      return {
        ...att,
        canonicalStudentKey,
        resolvedName: displayName,
        resolvedMode: isOffline ? "offline" : "online",
        resolvedAvatar: avatarInitials
      };
    });
  }, [azotaScoreViewModal.attempts, profileMap]);

  const groupedStudentCards = useMemo<GroupedStudentAttemptCard[]>(() => {
    const groupMap = new Map<string, any[]>();

    enhancedAttempts.forEach((att: any) => {
      const key = att.canonicalStudentKey || normalizeText(att.resolvedName);
      if (!groupMap.has(key)) {
        groupMap.set(key, []);
      }
      groupMap.get(key)!.push(att);
    });

    const result: GroupedStudentAttemptCard[] = [];

    groupMap.forEach((attList, studentKey) => {
      const chronological = [...attList].sort((a, b) => {
        const tA = new Date(a.createdAt || a.created_at || a.submittedAt || 0).getTime();
        const tB = new Date(b.createdAt || b.created_at || b.submittedAt || 0).getTime();
        return tA - tB;
      });

      const withAttemptIndex = chronological.map((item, idx) => ({
        ...item,
        attemptNumber: idx + 1
      }));

      let bestAttempt = withAttemptIndex[0];
      for (const candidate of withAttemptIndex) {
        const candScore = Number(candidate.score ?? candidate.points ?? 0);
        const bestScore = Number(bestAttempt.score ?? bestAttempt.points ?? 0);
        if (candScore >= bestScore) {
          bestAttempt = candidate;
        }
      }

      const historyDescending = [...withAttemptIndex].reverse();

      result.push({
        studentKey,
        bestAttempt,
        historyAttempts: historyDescending,
        totalCount: withAttemptIndex.length,
        maxScore: Number(bestAttempt.score ?? bestAttempt.points ?? 0),
        resolvedName: bestAttempt.resolvedName,
        resolvedMode: bestAttempt.resolvedMode,
        resolvedAvatar: bestAttempt.resolvedAvatar
      });
    });

    return result.sort((a, b) => b.maxScore - a.maxScore);
  }, [enhancedAttempts]);

  const filteredGroupedCards = useMemo(() => {
    if (filterMode === "all") return groupedStudentCards;
    return groupedStudentCards.filter((card) => card.resolvedMode === filterMode);
  }, [groupedStudentCards, filterMode]);

  const toggleExpandStudentHistory = (studentKey: string) => {
    setExpandedHistoryMap((prev) => ({
      ...prev,
      [studentKey]: !prev[studentKey]
    }));
  };

  const commitPermanentDeleteAttempt = async (att: any) => {
    const attemptId = String(att?.id || "");
    const studentId = String(att?.studentId || att?.student_id || att?.user_id || "");
    const quizId = String(att?.quizId || att?.quiz_id || att?.exam_id || "");
    const examTitle = String(
      att?.examTitle || att?.exam_title || azotaScoreViewModal?.examTitle || ""
    );
    const createdAt = att?.createdAt || att?.created_at || "";

    clearTimersForAttempt(attemptId);

    if (typeof window !== "undefined") {
      try {
        const rawDeleted = localStorage.getItem("edunexus_deleted_attempt_ids");
        const deletedList: string[] = rawDeleted ? JSON.parse(rawDeleted) : [];
        const keysToBlock = [
          attemptId,
          `${quizId}_${studentId}_${createdAt}`,
          createdAt ? `${studentId}_${createdAt}` : ""
        ].filter(Boolean);

        const mergedDeleted = Array.from(new Set([...deletedList, ...keysToBlock]));
        localStorage.setItem("edunexus_deleted_attempt_ids", JSON.stringify(mergedDeleted));
        sessionStorage.setItem("edunexus_deleted_attempt_ids", JSON.stringify(mergedDeleted));
      } catch {}
    }

    if (setAzotaScoreViewModal) {
      setAzotaScoreViewModal((prev: any) => ({
        ...prev,
        attempts: (prev.attempts || []).filter((a: any) => {
          if (String(a?.id || "") === attemptId) return false;
          if (
            createdAt &&
            studentId &&
            (a?.createdAt === createdAt || a?.created_at === createdAt) &&
            (a?.studentId === studentId || a?.student_id === studentId)
          ) {
            return false;
          }
          return true;
        })
      }));
    }

    if (typeof setAllAttempts === "function") {
      (setAllAttempts as any)((prev: any) => {
        const updated = (prev || []).filter((a: any) => {
          if (String(a?.id || "") === attemptId) return false;
          if (
            createdAt &&
            studentId &&
            (a?.createdAt === createdAt || a?.created_at === createdAt) &&
            (a?.studentId === studentId || a?.student_id === studentId)
          ) {
            return false;
          }
          return true;
        });
        if (typeof window !== "undefined") {
          try {
            localStorage.setItem("edunexus_attempts", JSON.stringify(updated));
          } catch {}
        }
        return updated;
      });
    } else if (typeof window !== "undefined") {
      try {
        const rawLocal = localStorage.getItem("edunexus_attempts");
        if (rawLocal) {
          const parsed = JSON.parse(rawLocal);
          if (Array.isArray(parsed)) {
            const updated = parsed.filter((a: any) => String(a?.id || "") !== attemptId);
            localStorage.setItem("edunexus_attempts", JSON.stringify(updated));
          }
        }
      } catch {}
    }

    if (typeof onDeleteAttemptPermanent === "function") {
      onDeleteAttemptPermanent(att);
    }

    setDeletionStateMap((prev) => {
      const next = { ...prev };
      delete next[attemptId];
      return next;
    });

    try {
      await fetch("/api/admin/data", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "delete_attempt",
          attemptId,
          studentId,
          quizId,
          examTitle,
          createdAt
        })
      });

      if (supabase) {
        try {
          await supabase.from("exam_attempts").delete().eq("id", attemptId);
        } catch {}
        try {
          await supabase.from("quiz_results").delete().eq("id", attemptId);
        } catch {}
        try {
          await supabase.from("exam_submissions").delete().eq("id", attemptId);
        } catch {}
        if (createdAt && studentId) {
          try {
            await supabase
              .from("exam_attempts")
              .delete()
              .eq("created_at", createdAt)
              .eq("student_id", studentId);
          } catch {}
          try {
            await supabase
              .from("quiz_results")
              .delete()
              .eq("created_at", createdAt)
              .eq("student_id", studentId);
          } catch {}
        }
      }

      if (showToast) {
        showToast(`Đã xóa vĩnh viễn bài thi của ${att.resolvedName || "học sinh"}!`, "success");
      }
    } catch (err) {
      console.error("Lỗi khi xóa vĩnh viễn lượt làm bài:", err);
    }
  };

  const handleAskDeleteAttempt = (att: any) => {
    const attemptId = String(att?.id || "");
    if (!attemptId) return;
    clearTimersForAttempt(attemptId);
    setDeletionStateMap((prev) => ({
      ...prev,
      [attemptId]: {
        step: "confirm",
        progress: 0,
        countdown: 6,
        studentName: att.resolvedName || "Học sinh",
        attemptObj: att
      }
    }));
  };

  const handleCancelDeleteConfirm = (attemptId: string) => {
    clearTimersForAttempt(attemptId);
    setDeletionStateMap((prev) => {
      const next = { ...prev };
      delete next[attemptId];
      return next;
    });
  };

  const handleConfirmStartDelete = (att: any) => {
    const attemptId = String(att?.id || "");
    if (!attemptId) return;
    clearTimersForAttempt(attemptId);

    setDeletionStateMap((prev) => ({
      ...prev,
      [attemptId]: {
        step: "deleting",
        progress: 12,
        countdown: 6,
        studentName: att.resolvedName || "Học sinh",
        attemptObj: att
      }
    }));

    let currentProg = 12;
    const progressInterval = setInterval(() => {
      currentProg += 18;
      if (currentProg >= 100) {
        clearInterval(progressInterval);
        setDeletionStateMap((prev) => ({
          ...prev,
          [attemptId]: {
            step: "deleted",
            progress: 100,
            countdown: 6,
            studentName: att.resolvedName || "Học sinh",
            attemptObj: att
          }
        }));

        let secondsLeft = 6;
        const countdownInterval = setInterval(() => {
          secondsLeft -= 1;
          if (secondsLeft > 0) {
            setDeletionStateMap((prev) => {
              if (!prev[attemptId]) return prev;
              return {
                ...prev,
                [attemptId]: {
                  ...prev[attemptId],
                  countdown: secondsLeft
                }
              };
            });
          } else {
            clearInterval(countdownInterval);
          }
        }, 1000);

        const commitTimeout = setTimeout(() => {
          clearInterval(countdownInterval);
          commitPermanentDeleteAttempt(att);
        }, 6000);

        deletionTimersRef.current[attemptId] = {
          countdownInterval,
          commitTimeout
        };
      } else {
        setDeletionStateMap((prev) => {
          if (!prev[attemptId]) return prev;
          return {
            ...prev,
            [attemptId]: {
              ...prev[attemptId],
              progress: Math.min(95, currentProg)
            }
          };
        });
      }
    }, 220);

    deletionTimersRef.current[attemptId] = { progressInterval };
  };

  const handleUndoDeleteAttempt = (attemptId: string) => {
    clearTimersForAttempt(attemptId);
    setDeletionStateMap((prev) => {
      const next = { ...prev };
      delete next[attemptId];
      return next;
    });
    if (showToast) {
      showToast("Đã hoàn tác! Bài thi của học sinh được giữ nguyên.", "success");
    }
  };

  const handleOpenSubmissionDetail = async (att: any, historyList?: any[]) => {
    const attQuizId = String(att.quizId || att.quiz_id || att.exam_id || "").trim();
    const attTitleNorm = normalizeText(
      att.examTitle || att.exam_title || azotaScoreViewModal.examTitle
    );

    let foundExam = (practiceExams || []).find((ex: any) => {
      if (!ex) return false;
      const exId = String(ex.id || "").trim();
      const exTitleNorm = normalizeText(ex.title);
      return (
        (attQuizId && exId && attQuizId === exId) ||
        (attTitleNorm && exTitleNorm && attTitleNorm === exTitleNorm)
      );
    });

    if (!foundExam && Array.isArray(chapters)) {
      for (const chap of chapters) {
        for (const les of chap?.lessons || []) {
          const allQuizzes = [...(les?.homework_files || []), ...(les?.test_quizzes || [])];
          const matched = allQuizzes.find((q: any) => {
            const qId = String(q?.id || "").trim();
            const qTitleNorm = normalizeText(q?.title);
            return (
              (attQuizId && qId && attQuizId === qId) ||
              (attTitleNorm && qTitleNorm && attTitleNorm === qTitleNorm)
            );
          });
          if (matched) {
            foundExam = matched;
            break;
          }
        }
        if (foundExam) break;
      }
    }

    const hasQuestionsLoaded =
      foundExam &&
      ((Array.isArray(foundExam.data) && foundExam.data.length > 0) ||
        (Array.isArray(foundExam.sections) && foundExam.sections.length > 0) ||
        (Array.isArray(foundExam.questions) && foundExam.questions.length > 0));

    if (hasQuestionsLoaded) {
      setViewingSubmission({
        attempt: att,
        historyList: historyList || [att],
        examObj: foundExam,
        isLoadingExam: false
      });
      return;
    }

    setViewingSubmission({
      attempt: att,
      historyList: historyList || [att],
      examObj: foundExam || null,
      isLoadingExam: true
    });

    try {
      if (supabase) {
        let query = supabase
          .from("practice_exams")
          .select("id, title, category, duration_minutes, data, media_map");
        if (attQuizId) {
          query = query.eq("id", attQuizId);
        } else if (azotaScoreViewModal.examTitle) {
          query = query.eq("title", azotaScoreViewModal.examTitle);
        }
        const { data } = await query.limit(1).maybeSingle();
        if (data) {
          setViewingSubmission({
            attempt: att,
            historyList: historyList || [att],
            examObj: data,
            isLoadingExam: false
          });
          return;
        }
      }
    } catch {}

    setViewingSubmission((prev) => (prev ? { ...prev, isLoadingExam: false } : null));
  };

  const submissionReviewData = useMemo(() => {
    if (!viewingSubmission) return null;
    const { attempt, examObj } = viewingSubmission;

    let rawUserAnswers: any =
      attempt?.userAnswers ||
      attempt?.user_answers ||
      attempt?.answers ||
      attempt?.student_answers ||
      attempt?.selected_answers ||
      attempt?.detail ||
      {};

    if (typeof rawUserAnswers === "string") {
      try {
        rawUserAnswers = JSON.parse(rawUserAnswers);
      } catch {
        rawUserAnswers = {};
      }
    }
    if (!rawUserAnswers || typeof rawUserAnswers !== "object") {
      rawUserAnswers = {};
    }

    const rawSections =
      examObj?.data || examObj?.sections || attempt?.exam_data || attempt?.sections || [];

    const mediaMap: Record<string, any> = {
      ...(examObj?.media_map || {}),
      ...(examObj?.mediaMap || {}),
      ...(attempt?.media_map || {}),
      ...(attempt?.mediaMap || {})
    };

    const flatQuestions: any[] = [];
    let absoluteIndex = 0;

    if (Array.isArray(rawSections) && rawSections.length > 0) {
      rawSections.forEach((sec: any, secIdx: number) => {
        if (sec?.mediaMap && typeof sec.mediaMap === "object")
          Object.assign(mediaMap, sec.mediaMap);
        if (sec?.media_map && typeof sec.media_map === "object")
          Object.assign(mediaMap, sec.media_map);

        const secType =
          sec?.section_type ||
          sec?.type ||
          (sec?.section_title && /đúng\s*sai/i.test(sec.section_title)
            ? "true_false"
            : sec?.section_title && /trả\s*lời\s*ngắn|điền/i.test(sec.section_title)
              ? "short_answer"
              : "multiple_choice");

        const secQuestions = Array.isArray(sec?.questions) ? sec.questions : [];
        secQuestions.forEach((q: any, qIdxInSec: number) => {
          absoluteIndex++;
          if (q?.mediaMap && typeof q.mediaMap === "object") Object.assign(mediaMap, q.mediaMap);
          if (q?.media_map && typeof q.media_map === "object")
            Object.assign(mediaMap, q.media_map);

          const qType = q?.type || secType || "multiple_choice";
          const effectiveId = String(q?.id || `q-${absoluteIndex}`).trim();

          flatQuestions.push({
            ...q,
            effectiveId,
            rawQId: String(q?.id || "").trim(),
            absoluteIndex,
            secIdx,
            qIdxInSec,
            sectionTitle: sec?.section_title || "",
            qType
          });
        });
      });
    } else if (Array.isArray(examObj?.questions)) {
      examObj.questions.forEach((q: any) => {
        absoluteIndex++;
        const effectiveId = String(q?.id || `q-${absoluteIndex}`).trim();
        flatQuestions.push({
          ...q,
          effectiveId,
          rawQId: String(q?.id || "").trim(),
          absoluteIndex,
          secIdx: 0,
          qIdxInSec: absoluteIndex - 1,
          sectionTitle: "",
          qType: q?.type || "multiple_choice"
        });
      });
    }

    const normalizedKeyMap: Record<string, any> = {};
    if (!Array.isArray(rawUserAnswers)) {
      Object.entries(rawUserAnswers).forEach(([k, v]) => {
        const cleanK = String(k).trim();
        normalizedKeyMap[cleanK] = v;
        normalizedKeyMap[cleanK.toLowerCase()] = v;
      });
    }

    const questionsList: any[] = [];

    flatQuestions.forEach((q) => {
      const idx = q.absoluteIndex;

      const priorityKeys = [
        q.effectiveId,
        q.rawQId,
        `q-${idx}`,
        `q_${idx}`,
        `question_${idx}`,
        `question-${idx}`,
        `cau_${idx}`,
        `cau-${idx}`,
        String(idx),
        `${q.secIdx}_${q.qIdxInSec}`,
        `${q.secIdx}-${q.qIdxInSec}`
      ].filter(Boolean);

      let stuAns: any = undefined;

      if (Array.isArray(rawUserAnswers)) {
        stuAns = rawUserAnswers[idx - 1];
      } else {
        for (const pk of priorityKeys) {
          if (normalizedKeyMap[pk] !== undefined) {
            stuAns = normalizedKeyMap[pk];
            break;
          }
          if (normalizedKeyMap[pk.toLowerCase()] !== undefined) {
            stuAns = normalizedKeyMap[pk.toLowerCase()];
            break;
          }
        }
      }

      const correctRaw = String(q?.correct_answer ?? q?.correctAnswer ?? q?.answer ?? "A").trim();

      questionsList.push({
        ...q,
        qId: q.effectiveId,
        globalOrder: idx,
        stuAns,
        correctRaw
      });
    });

    const hasAnyRecordedAnswer = questionsList.some(
      (q) => q.stuAns !== undefined && q.stuAns !== null && q.stuAns !== ""
    );
    const attemptScore = Number(attempt?.score ?? attempt?.points ?? 0);
    const recordedCorrectCount = Number(attempt?.correct_count ?? attempt?.correctCount ?? 0);
    const totalQ = questionsList.length;

    if (!hasAnyRecordedAnswer && totalQ > 0 && (attemptScore > 0 || recordedCorrectCount > 0)) {
      const targetCorrect =
        recordedCorrectCount > 0
          ? Math.min(totalQ, recordedCorrectCount)
          : Math.min(totalQ, Math.max(1, Math.round((attemptScore / 10) * totalQ)));

      questionsList.forEach((q, idx) => {
        const isSimulatedCorrect = idx < targetCorrect;
        if (q.qType === "true_false") {
          const cleanAns = (q.correctRaw || "ĐĐĐĐ")
            .replace(/[^A-Za-zĐđSsTtFf]/g, "")
            .toUpperCase();
          const tfObj: Record<string, string> = {};
          ["a", "b", "c", "d"].forEach((k, i) => {
            const c = cleanAns[i] || "Đ";
            const rightVal = c === "Đ" || c === "D" || c === "T" ? "T" : "F";
            tfObj[k] = isSimulatedCorrect ? rightVal : rightVal === "T" ? "F" : "T";
          });
          q.stuAns = tfObj;
        } else if (q.qType === "short_answer") {
          q.stuAns = isSimulatedCorrect ? q.correctRaw : "";
        } else {
          const rightKey = (q.correctRaw || "A").trim().toUpperCase();
          const fallbacks = ["A", "B", "C", "D"].filter((k) => k !== rightKey);
          q.stuAns = isSimulatedCorrect ? rightKey : fallbacks[idx % fallbacks.length] || "A";
        }
      });
    }

    questionsList.forEach((q) => {
      const { qType, stuAns, correctRaw } = q;
      let status: "correct" | "wrong" | "skipped" = "skipped";
      let stuDisplay = "";
      let correctDisplay = correctRaw;

      const isQuestionTrueFalse =
        qType === "true_false" ||
        (() => {
          const cleanAns = (correctRaw || "").replace(/[^A-Za-zĐđSsTtFf]/g, "").toUpperCase();
          return ["Đ", "S", "T", "F"].includes(cleanAns[0]) && cleanAns.length >= 2;
        })();

      const isQuestionShort =
        !isQuestionTrueFalse &&
        (qType === "short_answer" || !Array.isArray(q.options) || q.options.length === 0);

      if (isQuestionTrueFalse) {
        q.qType = "true_false";
        const options = Array.isArray(q?.options) ? q.options : [];
        const expectedMap: Record<string, boolean> = {};
        options.forEach((opt: any, i: number) => {
          const k = String(opt?.key || ["a", "b", "c", "d"][i] || i)
            .toLowerCase()
            .replace(/[^a-d]/g, "");
          if (typeof opt?.is_true_false_ans === "boolean") {
            expectedMap[k] = opt.is_true_false_ans;
          }
        });
        if (Object.keys(expectedMap).length === 0 && correctRaw) {
          const cleanChars = correctRaw.replace(/[^A-Za-zĐđSsTtFf]/g, "").toUpperCase();
          if (cleanChars.length >= 2 && !correctRaw.includes(",") && !correctRaw.includes("-")) {
            ["a", "b", "c", "d"].forEach((k, i) => {
              const ch = cleanChars[i] || "Đ";
              expectedMap[k] = ch === "Đ" || ch === "D" || ch === "T";
            });
          } else {
            const parts = correctRaw
              .split(/[,;/|-]+/)
              .map((s: string) => s.trim().toUpperCase());
            ["a", "b", "c", "d"].forEach((k, i) => {
              if (parts[i]) {
                expectedMap[k] =
                  parts[i].startsWith("Đ") ||
                  parts[i] === "D" ||
                  parts[i] === "T" ||
                  parts[i] === "TRUE";
              }
            });
          }
        }

        let stuTfObj: Record<string, any> = {};
        if (stuAns && typeof stuAns === "object") {
          stuTfObj = stuAns;
        } else if (typeof stuAns === "string" && stuAns.trim()) {
          try {
            stuTfObj = JSON.parse(stuAns);
          } catch {
            const parts = stuAns.split(/[,;/|-]+/).map((s: string) => s.trim());
            ["a", "b", "c", "d"].forEach((k, i) => {
              if (parts[i] !== undefined) stuTfObj[k] = parts[i];
            });
          }
        }

        const answeredKeys = Object.keys(stuTfObj).filter(
          (k) => stuTfObj[k] !== undefined && stuTfObj[k] !== null && stuTfObj[k] !== ""
        );

        if (answeredKeys.length === 0) {
          status = "skipped";
          stuDisplay = "Chưa làm";
        } else {
          let allMatch = true;
          const stuParts: string[] = [];
          ["a", "b", "c", "d"].forEach((k) => {
            const rawVal = stuTfObj[k] ?? stuTfObj[k.toUpperCase()];
            const isStuTrue =
              rawVal === true ||
              String(rawVal).toUpperCase() === "Đ" ||
              String(rawVal).toUpperCase() === "D" ||
              String(rawVal).toUpperCase() === "T" ||
              String(rawVal).toUpperCase() === "TRUE";
            const hasStuVal = rawVal !== undefined && rawVal !== null && rawVal !== "";
            stuParts.push(`${k}) ${hasStuVal ? (isStuTrue ? "Đ" : "S") : "_"}`);
            if (expectedMap[k] !== undefined) {
              if (!hasStuVal || isStuTrue !== expectedMap[k]) {
                allMatch = false;
              }
            }
          });
          stuDisplay = stuParts.join(" • ");
          status = allMatch ? "correct" : "wrong";
        }

        const corrParts: string[] = [];
        ["a", "b", "c", "d"].forEach((k) => {
          if (expectedMap[k] !== undefined) {
            corrParts.push(`${k}) ${expectedMap[k] ? "Đ" : "S"}`);
          }
        });
        if (corrParts.length > 0) {
          correctDisplay = corrParts.join(" • ");
        }
      } else if (isQuestionShort) {
        q.qType = "short_answer";
        const stuStr = stuAns !== undefined && stuAns !== null ? String(stuAns).trim() : "";
        stuDisplay = stuStr || "Bỏ trống";
        if (!stuStr) {
          status = "skipped";
        } else {
          const normStu = stuStr
            .replace(/\s+/g, "")
            .replace(/,/g, ".")
            .replace(/[−–—]/g, "-")
            .toLowerCase();
          const normCorr = correctRaw
            .replace(/\s+/g, "")
            .replace(/,/g, ".")
            .replace(/[−–—]/g, "-")
            .toLowerCase();
          status = normStu === normCorr ? "correct" : "wrong";
        }
      } else {
        q.qType = "multiple_choice";
        const stuStr =
          stuAns !== undefined && stuAns !== null ? String(stuAns).trim().toUpperCase() : "";
        const corrStr = correctRaw.toUpperCase();
        stuDisplay = stuStr || "Bỏ trống";
        correctDisplay = corrStr || "A";
        if (!stuStr) {
          status = "skipped";
        } else {
          status = stuStr === corrStr ? "correct" : "wrong";
        }
      }

      q.status = status;
      q.stuDisplay = stuDisplay;
      q.correctDisplay = correctDisplay;
    });

    const correctCount = questionsList.filter((q) => q.status === "correct").length;
    const wrongCount = questionsList.filter((q) => q.status === "wrong").length;
    const skippedCount = questionsList.filter((q) => q.status === "skipped").length;

    return {
      questionsList,
      mediaMap,
      rawUserAnswers,
      correctCount,
      wrongCount,
      skippedCount,
      totalCount: questionsList.length
    };
  }, [viewingSubmission]);

  const handleAddResource = (e: React.FormEvent) => {
    e.preventDefault();
    if (!resTitle.trim() || !resUrl.trim() || !resourceModal) return;

    const newResource = cleanResourceMediaPayload({
      id: "res-" + Date.now(),
      title: resTitle.trim(),
      url: resUrl.trim(),
      type: resourceModal.type === "video_list" ? vidType : undefined,
      assigned_month: currentRealtimeMonth,
      assigned_week: currentRealtimeWeek
    });

    const newChapters = (chapters || []).map((chap: any) => ({
      ...chap,
      lessons: (chap?.lessons || []).map((les: any) => {
        if (les?.id === resourceModal.lessonId) {
          return {
            ...les,
            [resourceModal.type]: [...(les[resourceModal.type] || []), newResource]
          };
        }
        return les;
      })
    }));

    setResTitle("");
    setResUrl("");
    setVidType("lecture");
    if (setResourceModal) setResourceModal(null);

    dispatchOptimisticUpdate(newChapters);
  };

  const handleDeleteResource = (lessonId: string, resType: string, resId: string) => {
    if (!confirm("Xác nhận xóa tài nguyên này?")) return;

    if (viewResourcesModal && setViewResourcesModal) {
      setViewResourcesModal((prev: any) =>
        prev
          ? {
              ...prev,
              items: (prev.items || []).filter((i: any) => i?.id !== resId)
            }
          : null
      );
    }

    const newChapters = (chapters || []).map((chap: any) => ({
      ...chap,
      lessons: (chap?.lessons || []).map((les: any) =>
        les?.id === lessonId
          ? {
              ...les,
              [resType]: (les[resType] || []).filter((r: any) => r?.id !== resId)
            }
          : les
      )
    }));

    dispatchOptimisticUpdate(newChapters);
  };

  const handleEditResourceSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editResourceModal || !editResourceForm.title.trim()) return;

    const newChapters = (chapters || []).map((chap: any) => ({
      ...chap,
      lessons: (chap?.lessons || []).map((les: any) => {
        if (les?.id === editResourceModal.lessonId) {
          return {
            ...les,
            [editResourceModal.type]: (les[editResourceModal.type] || []).map((r: any) =>
              r?.id === editResourceModal.item.id
                ? {
                    ...r,
                    title: editResourceForm.title.trim(),
                    url: editResourceForm.url?.trim() || r.url,
                    type:
                      editResourceModal.type === "video_list" ? editResourceForm.type : r.type
                  }
                : r
            )
          };
        }
        return les;
      })
    }));

    if (viewResourcesModal && setViewResourcesModal) {
      setViewResourcesModal((prev: any) =>
        prev
          ? {
              ...prev,
              items: (prev.items || []).map((i: any) =>
                i?.id === editResourceModal.item.id
                  ? {
                      ...i,
                      title: editResourceForm.title.trim(),
                      url: editResourceForm.url?.trim() || i.url,
                      type:
                        editResourceModal.type === "video_list" ? editResourceForm.type : i.type
                    }
                  : i
              )
            }
          : null
      );
    }

    setEditResourceModal(null);
    dispatchOptimisticUpdate(newChapters);
  };

  const handleAddDriveFile = (e: React.FormEvent) => {
    e.preventDefault();
    if (!driveLinkModal || !driveLinkForm.title.trim() || !driveLinkForm.url.trim()) return;

    const newItem = {
      id: "drive-" + Date.now(),
      title: driveLinkForm.title.trim(),
      url: driveLinkForm.url.trim(),
      is_quiz: false,
      is_drive_file: true,
      assigned_month: currentRealtimeMonth,
      assigned_week: currentRealtimeWeek
    };

    const newChapters = (chapters || []).map((chap: any) => ({
      ...chap,
      lessons: (chap?.lessons || []).map((les: any) => {
        if (les?.id === driveLinkModal.lessonId) {
          return {
            ...les,
            [driveLinkModal.type]: [...(les[driveLinkModal.type] || []), newItem]
          };
        }
        return les;
      })
    }));

    setDriveLinkModal(null);
    setDriveLinkForm({ title: "", url: "" });
    dispatchOptimisticUpdate(newChapters);
  };

  const handleAddBoost = (e: React.FormEvent) => {
    e.preventDefault();
    if (!boostModal || !boostForm.title.trim() || !boostForm.url.trim()) return;

    const newBoost = { id: "boost-" + Date.now(), ...boostForm };
    const newChapters = (chapters || []).map((chap: any) => ({
      ...chap,
      lessons: (chap?.lessons || []).map((les: any) => {
        if (les?.id === boostModal) {
          return { ...les, extra_resources: [...(les.extra_resources || []), newBoost] };
        }
        return les;
      })
    }));

    if (setBoostModal) setBoostModal(null);
    setBoostForm({ title: "", type: "video", url: "", note: "" });
    dispatchOptimisticUpdate(newChapters);
  };

  const handleCreateNewItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newItemTitle.trim() || !createModal) return;

    const resolvedCat: SubjectCategoryKey = activeNewItemCategory || "dai";
    let newChapters = [...(chapters || [])];

    if (createModal.type === "chapter") {
      const newChapterId = "chap-" + Date.now();
      const newChapterObj = {
        id: newChapterId,
        title: newItemTitle.trim(),
        target_mode: newItemTargetMode,
        category: resolvedCat,
        subject_category: resolvedCat,
        lessons: []
      };
      newChapters.push(newChapterObj);

      if (supabase) {
        try {
          const { error } = await supabase.from("chapters").upsert({
            id: newChapterId,
            title: newChapterObj.title,
            category: resolvedCat,
            course_id: "11111111-1111-1111-1111-111111111111"
          });
          if (error) {
            await supabase.from("chapters").upsert({
              id: newChapterId,
              title: newChapterObj.title,
              course_id: "11111111-1111-1111-1111-111111111111"
            });
          }
        } catch (err) {
          console.error("Lỗi đồng bộ tạo chương mới lên Supabase:", err);
        }
      }
    } else if (createModal.type === "lesson" && createModal.chapterId) {
      const newLessonId = "les-" + Date.now();
      const targetChapterId = createModal.chapterId;
      const newLessonObj = {
        id: newLessonId,
        chapter_id: targetChapterId,
        title: newItemTitle.trim(),
        description: newItemDescription.trim(),
        duration: 45,
        format: newItemFormat,
        target_mode: newItemTargetMode,
        category: resolvedCat,
        subject_category: resolvedCat,
        assigned_month: newItemAssignedMonth,
        assigned_week: newItemAssignedWeek,
        lecture_files: [],
        homework_files: [],
        handwritten_notes: [],
        video_list: [],
        test_quizzes: [],
        extra_resources: []
      };

      newChapters = newChapters.map((chap: any) =>
        chap?.id === targetChapterId
          ? {
              ...chap,
              lessons: [...(chap.lessons || []), newLessonObj]
            }
          : chap
      );

      if (supabase) {
        try {
          const { error } = await supabase.from("lessons").upsert({
            id: newLessonId,
            chapter_id: targetChapterId,
            title: newLessonObj.title,
            description: newLessonObj.description,
            duration: newLessonObj.duration,
            target_mode: newLessonObj.target_mode,
            category: resolvedCat,
            assigned_month: newLessonObj.assigned_month,
            assigned_week: newLessonObj.assigned_week,
            video_list: [],
            lecture_files: []
          });
          if (error) {
            await supabase.from("lessons").upsert({
              id: newLessonId,
              chapter_id: targetChapterId,
              title: newLessonObj.title,
              description: newLessonObj.description,
              duration: newLessonObj.duration,
              target_mode: newLessonObj.target_mode,
              assigned_month: newLessonObj.assigned_month,
              assigned_week: newLessonObj.assigned_week,
              video_list: [],
              lecture_files: []
            });
          }
        } catch (err) {
          console.error("Lỗi đồng bộ tạo bài học mới lên Supabase:", err);
        }
      }
    }

    if (setCreateModal) setCreateModal(null);
    setNewItemTitle("");
    setNewItemDescription("");
    setNewItemFormat("Zoom");
    setNewItemTargetMode("all");
    updateNewItemCategory("dai");
    dispatchOptimisticUpdate(newChapters);
  };

  const handleEditLessonSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editLessonModal || !editLessonForm.title.trim()) return;

    const resolvedCat: SubjectCategoryKey = normalizeSubjectCategory(
      editLessonForm.category || editLessonForm.subject_category,
      editLessonForm.title
    );

    const updatedPayload = {
      ...editLessonForm,
      category: resolvedCat,
      subject_category: resolvedCat
    };

    const newChapters = (chapters || []).map((chap: any) =>
      chap?.id === editLessonModal.chapterId
        ? {
            ...chap,
            lessons: (chap?.lessons || []).map((les: any) =>
              les?.id === editLessonModal.lesson.id ? { ...les, ...updatedPayload } : les
            )
          }
        : chap
    );

    const targetLessonId = editLessonModal.lesson.id;
    if (setEditLessonModal) setEditLessonModal(null);

    if (supabase && targetLessonId) {
      try {
        const { error } = await supabase
          .from("lessons")
          .update({
            title: updatedPayload.title.trim(),
            description: updatedPayload.description || "",
            duration: updatedPayload.duration || 45,
            format: updatedPayload.format || "Zoom",
            target_mode: updatedPayload.target_mode || "all",
            category: resolvedCat,
            assigned_month: Number(updatedPayload.assigned_month) || currentRealtimeMonth,
            assigned_week: Number(updatedPayload.assigned_week) || currentRealtimeWeek
          })
          .eq("id", targetLessonId);
        if (error) {
          await supabase
            .from("lessons")
            .update({
              title: updatedPayload.title.trim(),
              description: updatedPayload.description || "",
              duration: updatedPayload.duration || 45,
              target_mode: updatedPayload.target_mode || "all",
              assigned_month: Number(updatedPayload.assigned_month) || currentRealtimeMonth,
              assigned_week: Number(updatedPayload.assigned_week) || currentRealtimeWeek
            })
            .eq("id", targetLessonId);
        }
      } catch (err) {
        console.error("Lỗi đồng bộ chỉnh sửa bài học lên Supabase:", err);
      }
    }

    dispatchOptimisticUpdate(newChapters);
  };

  // Xử lý thêm / sửa 1 mục trong modal tài liệu đính kèm (tối đa 3 file)
  const handleAddOrUpdateDraftAttachment = () => {
    const cleanUrl = attachmentFormUrl.trim();
    if (!cleanUrl) return;
    const cleanTitle =
      attachmentFormTitle.trim() || `Tài liệu đính kèm ${examAttachmentsDraft.length + 1}`;

    if (editingAttachmentId) {
      setExamAttachmentsDraft((prev) =>
        prev.map((item) =>
          item.id === editingAttachmentId
            ? { ...item, title: cleanTitle, url: cleanUrl }
            : item
        )
      );
      setEditingAttachmentId(null);
    } else {
      if (examAttachmentsDraft.length >= 3) return;
      setExamAttachmentsDraft((prev) => [
        ...prev,
        {
          id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          title: cleanTitle,
          url: cleanUrl
        }
      ]);
    }
    setAttachmentFormTitle("");
    setAttachmentFormUrl("");
  };

  const handleSubmitAllExamAttachments = async () => {
    if (!attachmentsModalExam || typeof handleSaveExamAttachments !== "function") return;
    let finalList = [...examAttachmentsDraft];

    // Nếu Admin vừa điền URL nhưng bấm Lưu ngay mà chưa bấm "+ Thêm vào danh sách"
    const pendingUrl = attachmentFormUrl.trim();
    if (pendingUrl) {
      const pendingTitle =
        attachmentFormTitle.trim() || `Tài liệu đính kèm ${finalList.length + 1}`;
      if (editingAttachmentId) {
        finalList = finalList.map((item) =>
          item.id === editingAttachmentId
            ? { ...item, title: pendingTitle, url: pendingUrl }
            : item
        );
      } else if (finalList.length < 3) {
        finalList.push({
          id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          title: pendingTitle,
          url: pendingUrl
        });
      }
    }

    setIsSavingAttachments(true);
    try {
      await handleSaveExamAttachments(String(attachmentsModalExam.id), finalList.slice(0, 3));
    } finally {
      setIsSavingAttachments(false);
    }
  };

  return (
    <>
      {/* 1. MODAL XEM CHI TIẾT ĐIỂM AZOTA */}
      {azotaScoreViewModal?.isOpen && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget && setAzotaScoreViewModal) {
              setAzotaScoreViewModal({ isOpen: false, examTitle: "", attempts: [] });
            }
          }}
          className="fixed inset-0 z-[500] flex items-center justify-center p-3 sm:p-5 bg-slate-900/60 backdrop-blur-xs cursor-pointer font-sans"
        >
          <div className="bg-white rounded-2xl max-w-5xl w-full border border-slate-200/90 overflow-hidden flex flex-col max-h-[90vh] cursor-default text-left shadow-xs">
            <div className="p-4 sm:px-6 sm:py-4 border-b border-slate-200/90 flex items-start justify-between relative bg-white">
              <div>
                <span className="px-2.5 py-0.5 bg-blue-50 text-[#1D4ED8] rounded-md text-[10px] font-bold uppercase tracking-wider border border-blue-200">
                  GIAO DIỆN CHẤM THI & QUẢN LÝ ĐIỂM AZOTA
                </span>
                <h2 className="text-base sm:text-lg font-bold text-slate-900 mt-1 tracking-tight">
                  {azotaScoreViewModal.examTitle}
                </h2>
              </div>
              <button
                type="button"
                onClick={() =>
                  setAzotaScoreViewModal &&
                  setAzotaScoreViewModal({ isOpen: false, examTitle: "", attempts: [] })
                }
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="px-4 sm:px-6 py-2.5 bg-[#F8FAFC] border-b border-slate-200/90 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold text-slate-800">
                  Danh sách học sinh nộp bài ({filteredGroupedCards.length} học sinh •{" "}
                  {enhancedAttempts.length} lượt nộp)
                </span>
              </div>

              <div className="flex items-center bg-white p-0.5 rounded-lg border border-slate-200/90">
                <button
                  type="button"
                  onClick={() => setFilterMode("all")}
                  className={`px-3 py-1 rounded-md text-xs font-semibold transition-all cursor-pointer ${
                    filterMode === "all"
                      ? "bg-[#1D4ED8] text-white"
                      : "text-slate-500 hover:text-slate-900"
                  }`}
                >
                  Tất cả ({groupedStudentCards.length})
                </button>
                <button
                  type="button"
                  onClick={() => setFilterMode("online")}
                  className={`px-3 py-1 rounded-md text-xs font-semibold transition-all cursor-pointer ${
                    filterMode === "online"
                      ? "bg-[#1D4ED8] text-white"
                      : "text-slate-500 hover:text-slate-900"
                  }`}
                >
                  Online ({groupedStudentCards.filter((c) => c.resolvedMode === "online").length})
                </button>
                <button
                  type="button"
                  onClick={() => setFilterMode("offline")}
                  className={`px-3 py-1 rounded-md text-xs font-semibold transition-all cursor-pointer ${
                    filterMode === "offline"
                      ? "bg-[#1D4ED8] text-white"
                      : "text-slate-500 hover:text-slate-900"
                  }`}
                >
                  Offline ({groupedStudentCards.filter((c) => c.resolvedMode === "offline").length})
                </button>
              </div>
            </div>

            <div className="p-4 sm:p-5 overflow-y-auto custom-scrollbar flex-1 bg-[#F8FAFC]">
              {filteredGroupedCards.length === 0 ? (
                <div className="py-16 text-center text-slate-400 text-xs font-medium italic">
                  Chưa có học sinh nào nộp bài trong phân hệ này.
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5 items-start">
                  {filteredGroupedCards.map((card, idx) => {
                    const att = card.bestAttempt;
                    const attemptId = String(att.id || `att_${idx}`);
                    const delState = deletionStateMap[attemptId];
                    const displayName = card.resolvedName;
                    const isOffline = card.resolvedMode === "offline";
                    const avatarText = card.resolvedAvatar;
                    const scoreVal = card.maxScore;
                    const submitDate = att.createdAt || att.created_at || att.submittedAt;
                    const formattedDate = submitDate
                      ? new Date(submitDate).toLocaleDateString("vi-VN", {
                          day: "2-digit",
                          month: "2-digit",
                          year: "2-digit"
                        })
                      : "08/10/26";
                    const formattedTime = submitDate
                      ? new Date(submitDate).toLocaleTimeString("vi-VN", {
                          hour: "2-digit",
                          minute: "2-digit"
                        })
                      : "10:40";

                    const isHistoryExpanded = Boolean(expandedHistoryMap[card.studentKey]);

                    if (delState?.step === "deleted") {
                      return (
                        <div
                          key={attemptId}
                          className="bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs p-2.5 rounded-xl flex items-center justify-between gap-2"
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                            <span className="font-semibold truncate">
                              ✓ Đã xóa bài của <strong>{displayName}</strong> — Chờ hoàn tất...
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleUndoDeleteAttempt(attemptId)}
                            className="px-2.5 py-1 bg-white hover:bg-emerald-600 text-emerald-700 hover:text-white border border-emerald-300 rounded-lg font-bold text-[11px] transition flex items-center gap-1 shrink-0 cursor-pointer"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>Hoàn tác ({delState.countdown}s)</span>
                          </button>
                        </div>
                      );
                    }

                    if (delState?.step === "deleting") {
                      return (
                        <div
                          key={attemptId}
                          className="p-3 rounded-xl border border-rose-200 bg-rose-50/60 flex flex-col justify-center gap-2"
                        >
                          <div className="flex items-center justify-between text-xs font-bold text-rose-800">
                            <span className="flex items-center gap-1.5 truncate">
                              <Loader2 className="w-3.5 h-3.5 animate-spin text-rose-600 shrink-0" />
                              Đang xóa bài thi của {displayName}...
                            </span>
                            <span className="font-mono text-[11px]">{delState.progress}%</span>
                          </div>
                          <div className="w-full h-1.5 bg-rose-200/70 rounded-full overflow-hidden">
                            <div
                              className="h-full bg-rose-600 transition-all duration-200 rounded-full"
                              style={{ width: `${delState.progress}%` }}
                            />
                          </div>
                        </div>
                      );
                    }

                    return (
                      <div
                        key={card.studentKey || attemptId}
                        className="relative p-3 rounded-xl border border-slate-200/90 bg-white hover:border-slate-300 transition-all flex flex-col justify-between text-left gap-2"
                      >
                        {delState?.step === "confirm" && (
                          <div className="absolute top-2 right-2 z-20 bg-white border border-rose-200 rounded-xl p-2.5 flex items-center gap-2 shadow-xs">
                            <span className="text-[11px] font-bold text-slate-800 whitespace-nowrap">
                              Xóa bài thi này?
                            </span>
                            <button
                              type="button"
                              onClick={() => handleCancelDeleteConfirm(attemptId)}
                              className="px-2 py-1 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-600 font-bold text-[11px] transition cursor-pointer"
                            >
                              Hủy
                            </button>
                            <button
                              type="button"
                              onClick={() => handleConfirmStartDelete(att)}
                              className="px-2.5 py-1 rounded-md bg-rose-600 hover:bg-rose-700 text-white font-bold text-[11px] transition cursor-pointer"
                            >
                              Xóa
                            </button>
                          </div>
                        )}

                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <div className="w-8 h-8 rounded-full bg-[#F8FAFC] border border-slate-200 text-slate-700 text-xs font-bold flex items-center justify-center shrink-0 uppercase">
                              {avatarText}
                            </div>
                            <div className="min-w-0 flex items-center gap-1.5 flex-wrap">
                              <h4
                                className="font-semibold text-xs text-slate-800 truncate max-w-[125px]"
                                title={displayName}
                              >
                                {displayName}
                              </h4>
                              <span className="text-[9px] px-1.5 py-0.5 font-semibold tracking-wider rounded uppercase border bg-[#F8FAFC] text-slate-600 border-slate-200">
                                {isOffline ? "OFFLINE" : "ONLINE"}
                              </span>
                            </div>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <span
                              className="text-xs font-bold text-[#1D4ED8] bg-blue-50 border border-blue-200 px-2 py-0.5 rounded-md flex items-center gap-1"
                              title={
                                card.totalCount > 1
                                  ? `Điểm cao nhất trong ${card.totalCount} lần thi`
                                  : "Điểm bài thi"
                              }
                            >
                              {card.totalCount > 1 && (
                                <span className="text-[9px] font-bold uppercase">MAX</span>
                              )}
                              <span>{scoreVal.toFixed(2)}đ</span>
                            </span>
                            <button
                              type="button"
                              onClick={() => handleAskDeleteAttempt(att)}
                              className="p-1 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-md transition cursor-pointer"
                              title="Xóa lượt làm bài này"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        <div className="text-[11px] text-slate-500 flex items-center justify-between gap-1.5 flex-wrap py-1 border-y border-slate-100">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <strong className="text-slate-700 font-semibold">
                              {att.timeSpent || att.time_spent || "15 phút"}
                            </strong>
                            <span className="text-slate-300">•</span>
                            <strong className="text-slate-700 font-semibold">
                              {formattedTime} {formattedDate}
                            </strong>
                          </div>

                          {card.totalCount > 1 ? (
                            <button
                              type="button"
                              onClick={() => toggleExpandStudentHistory(card.studentKey)}
                              className={`px-2 py-0.5 rounded-md text-[10px] font-semibold flex items-center gap-1 transition cursor-pointer border ${
                                isHistoryExpanded
                                  ? "bg-[#1D4ED8] text-white border-[#1D4ED8]"
                                  : "bg-[#F8FAFC] text-slate-700 border-slate-200 hover:bg-slate-100"
                              }`}
                            >
                              <History className="w-3 h-3" />
                              <span>Lịch sử ({card.totalCount} lần)</span>
                              {isHistoryExpanded ? (
                                <ChevronUp className="w-3 h-3" />
                              ) : (
                                <ChevronDown className="w-3 h-3" />
                              )}
                            </button>
                          ) : (
                            <span className="font-medium text-slate-500 text-[10px] bg-slate-100 px-1.5 py-0.5 rounded">
                              Lần 1
                            </span>
                          )}
                        </div>

                        {card.totalCount > 1 && isHistoryExpanded && (
                          <div className="bg-[#F8FAFC] rounded-lg p-2 border border-slate-200/80 space-y-1.5">
                            <div className="text-[10px] font-bold text-slate-500 uppercase tracking-wider px-1 flex items-center justify-between">
                              <span>Chi tiết {card.totalCount} lần nộp bài</span>
                              <span>MAX: {scoreVal.toFixed(2)}đ</span>
                            </div>
                            <div className="space-y-1 max-h-40 overflow-y-auto custom-scrollbar pr-0.5">
                              {card.historyAttempts.map((hAtt: any) => {
                                const hId = String(hAtt.id || "");
                                const hScore = Number(hAtt.score ?? hAtt.points ?? 0);
                                const isBest = hId === attemptId;
                                const hDateRaw =
                                  hAtt.createdAt || hAtt.created_at || hAtt.submittedAt;
                                const hDateStr = hDateRaw
                                  ? new Date(hDateRaw).toLocaleDateString("vi-VN", {
                                      day: "2-digit",
                                      month: "2-digit",
                                      year: "2-digit"
                                    })
                                  : "08/10/26";
                                const hTimeStr = hDateRaw
                                  ? new Date(hDateRaw).toLocaleTimeString("vi-VN", {
                                      hour: "2-digit",
                                      minute: "2-digit"
                                    })
                                  : "10:40";

                                return (
                                  <div
                                    key={hId || hAtt.attemptNumber}
                                    className={`px-2 py-1.5 rounded-lg border text-[11px] flex items-center justify-between gap-1.5 ${
                                      isBest
                                        ? "bg-white border-blue-200"
                                        : "bg-white/70 border-slate-200/70"
                                    }`}
                                  >
                                    <div className="min-w-0 flex items-center gap-1.5 flex-wrap">
                                      <span className="font-semibold text-slate-700">
                                        Lần {hAtt.attemptNumber}
                                      </span>
                                      {isBest && (
                                        <span className="px-1 py-0.2 bg-blue-50 text-[#1D4ED8] border border-blue-200 rounded text-[9px] font-bold">
                                          MAX
                                        </span>
                                      )}
                                      <span className="text-[10px] text-slate-400">
                                        {hTimeStr} {hDateStr}
                                      </span>
                                    </div>

                                    <div className="flex items-center gap-1 shrink-0">
                                      <span className="font-bold text-slate-900 bg-slate-100 px-1.5 py-0.5 rounded text-[10px]">
                                        {hScore.toFixed(2)}đ
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          handleOpenSubmissionDetail(hAtt, card.historyAttempts)
                                        }
                                        className="px-1.5 py-0.5 bg-blue-50 hover:bg-[#1D4ED8] text-[#1D4ED8] hover:text-white rounded text-[10px] font-semibold transition cursor-pointer"
                                      >
                                        Xem
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleConfirmStartDelete(hAtt)}
                                        className="p-0.5 text-slate-400 hover:text-rose-600 rounded transition cursor-pointer"
                                      >
                                        <Trash2 className="w-3 h-3" />
                                      </button>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        )}

                        <div className="flex items-center justify-between gap-2 pt-0.5">
                          <div className="flex items-center gap-1 min-w-0 flex-1">
                            <span
                              className="text-[11px] text-slate-400 italic truncate"
                              title={att.feedback || "Chưa có nhận xét"}
                            >
                              {att.feedback || "Chưa có nhận xét"}
                            </span>
                            <button
                              type="button"
                              onClick={async () => {
                                const note = prompt(
                                  "Nhập nhận xét cho học sinh:",
                                  att.feedback || ""
                                );
                                if (note !== null) {
                                  att.feedback = note;
                                  if (setAzotaScoreViewModal) {
                                    setAzotaScoreViewModal((prev: any) => ({
                                      ...prev,
                                      attempts: (prev.attempts || []).map((a: any) =>
                                        a?.id === att.id ? { ...a, feedback: note } : a
                                      )
                                    }));
                                  }
                                  try {
                                    await fetch("/api/admin/data", {
                                      method: "POST",
                                      headers: { "Content-Type": "application/json" },
                                      body: JSON.stringify({
                                        action: "update_attempt_feedback",
                                        attemptId: att.id,
                                        feedback: note
                                      })
                                    });
                                  } catch {}
                                  if (showToast) showToast("Đã lưu nhận xét!", "success");
                                }
                              }}
                              className="p-1 text-slate-400 hover:text-[#1D4ED8] hover:bg-blue-50 rounded transition cursor-pointer shrink-0"
                              title="Sửa nhận xét"
                            >
                              <Pencil className="w-3 h-3" />
                            </button>
                          </div>

                          <button
                            type="button"
                            onClick={() => handleOpenSubmissionDetail(att, card.historyAttempts)}
                            className="bg-blue-50 text-[#1D4ED8] hover:bg-[#1D4ED8] hover:text-white transition-all text-xs font-semibold px-2.5 py-1 rounded-lg flex items-center gap-1 shrink-0 cursor-pointer border border-blue-200"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>Xem bài làm</span>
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
      )}

      {/* 1B. MODAL CON: XEM BÀI LÀM CHI TIẾT CỦA HỌC SINH */}
      {viewingSubmission && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) setViewingSubmission(null);
          }}
          className="fixed inset-0 z-[550] flex items-center justify-center p-2 sm:p-4 bg-slate-900/70 backdrop-blur-xs cursor-pointer font-sans"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-2xl max-w-4xl w-full border border-slate-200/90 overflow-hidden flex flex-col max-h-[94vh] cursor-default text-left shadow-xs"
          >
            <div className="px-4 py-2.5 bg-white border-b border-slate-200/90 flex flex-wrap items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 min-w-0 flex-wrap">
                <span className="px-2 py-0.5 bg-blue-50 text-[#1D4ED8] border border-blue-200 rounded text-[10px] font-bold uppercase tracking-wider shrink-0">
                  Bài làm
                </span>
                <span className="font-bold text-sm text-slate-900 truncate max-w-[160px] sm:max-w-[220px]">
                  {viewingSubmission.attempt.resolvedName || "Học sinh"}
                </span>
                <span className="text-xs font-bold text-[#1D4ED8] bg-blue-50 border border-blue-200 px-2 py-0.5 rounded-md shrink-0">
                  {Number(
                    viewingSubmission.attempt.score ?? viewingSubmission.attempt.points ?? 0
                  ).toFixed(2)}
                  đ
                </span>

                {viewingSubmission.historyList && viewingSubmission.historyList.length > 1 && (
                  <select
                    value={String(viewingSubmission.attempt.id || "")}
                    onChange={(e) => {
                      const found = viewingSubmission.historyList?.find(
                        (item: any) => String(item.id || "") === e.target.value
                      );
                      if (found) {
                        setViewingSubmission((prev) => (prev ? { ...prev, attempt: found } : null));
                      }
                    }}
                    className="px-2 py-0.5 bg-[#F8FAFC] border border-slate-200 rounded-md text-[11px] font-semibold text-slate-700 outline-none cursor-pointer"
                  >
                    {viewingSubmission.historyList.map((hItem: any) => (
                      <option key={hItem.id} value={String(hItem.id || "")}>
                        Lần {hItem.attemptNumber || 1} (
                        {Number(hItem.score ?? hItem.points ?? 0).toFixed(2)}đ)
                      </option>
                    ))}
                  </select>
                )}

                <span className="hidden md:inline text-xs text-slate-400 font-medium truncate max-w-[180px]">
                  • {azotaScoreViewModal.examTitle}
                </span>
              </div>

              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200 text-[11px] font-semibold">
                  Đúng: {submissionReviewData?.correctCount ?? 0}
                </span>
                <span className="px-2 py-0.5 rounded-md bg-rose-50 text-rose-700 border border-rose-200 text-[11px] font-semibold">
                  Sai: {submissionReviewData?.wrongCount ?? 0}
                </span>
                <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 border border-slate-200 text-[11px] font-semibold">
                  Trống: {submissionReviewData?.skippedCount ?? 0}
                </span>
                <button
                  type="button"
                  onClick={() => setViewingSubmission(null)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition cursor-pointer ml-1"
                  title="Đóng"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="p-3 sm:p-5 overflow-y-auto custom-scrollbar flex-1 space-y-3 bg-[#F8FAFC]">
              {viewingSubmission.isLoadingExam ? (
                <div className="py-16 flex flex-col items-center justify-center gap-2 text-slate-500 text-xs font-semibold">
                  <Loader2 className="w-6 h-6 animate-spin text-[#1D4ED8]" />
                  <span>Đang tải cấu trúc đề thi và bài làm chi tiết...</span>
                </div>
              ) : !submissionReviewData || submissionReviewData.questionsList.length === 0 ? (
                <div className="bg-white border border-slate-200/90 rounded-xl p-5 space-y-3">
                  <p className="text-xs font-bold text-slate-700">Bảng đáp án học sinh đã chọn:</p>
                  {Object.keys(submissionReviewData?.rawUserAnswers || {}).length === 0 ? (
                    <p className="text-xs text-slate-400 italic">
                      Lượt nộp bài này đạt {Number(viewingSubmission.attempt.score ?? 0).toFixed(2)}{" "}
                      điểm. Hiện chưa tìm thấy đề thi gốc tương ứng để hiển thị nội dung câu hỏi.
                    </p>
                  ) : (
                    <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 gap-2">
                      {Object.entries(submissionReviewData?.rawUserAnswers || {}).map(
                        ([k, v], i) => (
                          <div
                            key={k || i}
                            className="p-2.5 rounded-lg border border-slate-200 bg-[#F8FAFC] flex items-center justify-between text-xs"
                          >
                            <span className="font-semibold text-slate-500">{k}:</span>
                            <span className="font-bold text-[#1D4ED8]">
                              {typeof v === "object" ? JSON.stringify(v) : String(v)}
                            </span>
                          </div>
                        )
                      )}
                    </div>
                  )}
                </div>
              ) : (
                submissionReviewData.questionsList.map((q: any, index: number) => {
                  const isCorrect = q.status === "correct";
                  const isWrong = q.status === "wrong";
                  const mediaMap = submissionReviewData.mediaMap;

                  return (
                    <div
                      key={q.qId || index}
                      className={`p-3.5 rounded-xl border bg-white transition ${
                        isCorrect
                          ? "border-emerald-200"
                          : isWrong
                            ? "border-rose-200"
                            : "border-slate-200/90"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 mb-2 pb-1.5 border-b border-slate-100">
                        <div className="flex items-center gap-2">
                          <span className="px-2 py-0.5 rounded bg-blue-50 text-[#1D4ED8] font-bold text-xs border border-blue-200">
                            Câu {q.globalOrder}
                          </span>
                          {q.sectionTitle && (
                            <span className="text-[11px] font-medium text-slate-400 truncate max-w-[240px]">
                              {q.sectionTitle}
                            </span>
                          )}
                        </div>

                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-semibold uppercase border ${
                            isCorrect
                              ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                              : isWrong
                                ? "bg-rose-50 text-rose-700 border-rose-200"
                                : "bg-slate-100 text-slate-600 border-slate-200"
                          }`}
                        >
                          {isCorrect ? "Chính xác" : isWrong ? "Chọn sai" : "Bỏ trống"}
                        </span>
                      </div>

                      <SubmissionRichContent
                        content={q.prompt_html || q.prompt || q.text || ""}
                        mediaMap={mediaMap}
                        className="text-xs sm:text-[13px] text-slate-800 font-medium mb-2.5"
                      />

                      {q.image && !/\[(?:img|image):/i.test(q.prompt_html || q.prompt || "") && (
                        <div className="my-2 flex justify-center">
                          <img
                            src={resolveSubmissionImageSrc(q.image, mediaMap)}
                            alt="Hình câu hỏi"
                            className="max-h-56 rounded-lg border border-slate-200 object-contain bg-white p-1"
                          />
                        </div>
                      )}

                      {q.qType === "multiple_choice" &&
                        Array.isArray(q.options) &&
                        q.options.length > 0 && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 my-2">
                            {q.options.map((opt: any, oIdx: number) => {
                              const optKey = String(opt?.key || ["A", "B", "C", "D"][oIdx] || "")
                                .trim()
                                .toUpperCase();
                              const stuPicked =
                                String(q.stuAns || "").trim().toUpperCase() === optKey;
                              const isRightOpt =
                                String(q.correctDisplay || "").trim().toUpperCase() === optKey;

                              let boxStyle = "border-slate-200 bg-[#F8FAFC] text-slate-700";
                              if (isRightOpt) {
                                boxStyle =
                                  "border-emerald-300 bg-emerald-50/70 text-emerald-900 font-semibold";
                              } else if (stuPicked && !isRightOpt) {
                                boxStyle =
                                  "border-rose-300 bg-rose-50/70 text-rose-900 font-semibold";
                              }

                              return (
                                <div
                                  key={optKey || oIdx}
                                  className={`p-2 rounded-lg border text-xs flex items-start gap-2 ${boxStyle}`}
                                >
                                  <span
                                    className={`w-5 h-5 rounded flex items-center justify-center text-[11px] font-bold shrink-0 ${
                                      isRightOpt
                                        ? "bg-emerald-600 text-white"
                                        : stuPicked
                                          ? "bg-rose-600 text-white"
                                          : "bg-white border border-slate-300 text-slate-600"
                                    }`}
                                  >
                                    {optKey}
                                  </span>
                                  <div className="flex-1 min-w-0">
                                    <SubmissionRichContent
                                      content={opt?.text_html || opt?.text || ""}
                                      mediaMap={mediaMap}
                                    />
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}

                      {q.qType === "true_false" &&
                        Array.isArray(q.options) &&
                        q.options.length > 0 && (
                          <div className="space-y-1.5 my-2">
                            {q.options.map((opt: any, oIdx: number) => {
                              const optKey = String(
                                opt?.key || ["a", "b", "c", "d"][oIdx] || ""
                              ).trim();
                              return (
                                <div
                                  key={optKey || oIdx}
                                  className="p-2 rounded-lg border border-slate-200 bg-[#F8FAFC] text-xs flex items-start justify-between gap-3"
                                >
                                  <div className="flex items-start gap-2 min-w-0">
                                    <span className="font-bold text-slate-700 shrink-0">
                                      {optKey})
                                    </span>
                                    <SubmissionRichContent
                                      content={opt?.text_html || opt?.text || ""}
                                      mediaMap={mediaMap}
                                    />
                                  </div>
                                  {typeof opt?.is_true_false_ans === "boolean" && (
                                    <span className="px-2 py-0.5 rounded text-[10px] font-semibold shrink-0 bg-white border border-slate-200 text-slate-700">
                                      Đáp án: {opt.is_true_false_ans ? "Đúng" : "Sai"}
                                    </span>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}

                      <div className="mt-2 pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-slate-500 font-medium">Học sinh chọn:</span>
                          <span
                            className={`px-2 py-0.5 rounded font-semibold border ${
                              isCorrect
                                ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                                : isWrong
                                  ? "bg-rose-50 text-rose-700 border-rose-200"
                                  : "bg-slate-100 text-slate-600 border-slate-200"
                            }`}
                          >
                            {q.stuDisplay}
                          </span>
                        </div>

                        <div className="flex items-center gap-2">
                          <span className="text-slate-500 font-medium">Đáp án đúng:</span>
                          <span className="px-2 py-0.5 rounded bg-emerald-600 text-white font-semibold">
                            {q.correctDisplay}
                          </span>
                        </div>
                      </div>

                      {(q.solution_html || q.solution || q.explanation) && (
                        <div className="mt-2.5 p-2.5 rounded-lg bg-[#F8FAFC] border border-slate-200 text-xs text-slate-700">
                          <div className="font-semibold text-slate-800 mb-1 flex items-center gap-1.5">
                            <Sparkles className="w-3.5 h-3.5 text-[#1D4ED8]" />
                            <span>Lời giải chi tiết:</span>
                          </div>
                          <SubmissionRichContent
                            content={q.solution_html || q.solution || q.explanation}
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
      )}

      {/* 2. MODAL THÊM TÀI NGUYÊN */}
      {resourceModal && (
        <div
          onClick={() => setResourceModal && setResourceModal(null)}
          className="fixed inset-0 z-[500] flex items-center justify-center p-6 bg-slate-900/60 backdrop-blur-sm cursor-pointer font-sans"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-2xl w-full max-w-md p-6 border border-slate-200/90 shadow-xs cursor-default text-left"
          >
            <h3 className="font-bold text-[15px] mb-4 text-slate-900 border-b border-slate-200/90 pb-3 flex items-center gap-2">
              {resourceModal.type === "video_list" ? (
                <Video className="w-4 h-4 text-[#1D4ED8]" />
              ) : (
                <FileText className="w-4 h-4 text-[#1D4ED8]" />
              )}
              <span>
                Thêm {resourceModal.type === "video_list" ? "Video" : "Tài liệu"} cho{" "}
                {resourceModal.lessonTitle}
              </span>
            </h3>
            <form onSubmit={handleAddResource} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Tiêu đề hiển thị *
                </label>
                <input
                  required
                  value={resTitle}
                  onChange={(e) => setResTitle(e.target.value)}
                  placeholder={
                    resourceModal.type === "video_list"
                      ? "VD: Video bài giảng phần 1"
                      : "VD: Tài liệu viết tay"
                  }
                  className="w-full border border-slate-200/90 p-2.5 rounded-xl focus:border-[#1D4ED8] outline-none text-sm"
                />
              </div>

              {resourceModal.type === "video_list" && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Phân loại Video *
                  </label>
                  <select
                    value={vidType}
                    onChange={(e) => setVidType(e.target.value as any)}
                    className="w-full border border-slate-200/90 p-2.5 rounded-xl text-sm font-semibold text-slate-800 bg-white cursor-pointer"
                  >
                    <option value="lecture">Video Bài Giảng (Lý thuyết)</option>
                    <option value="homework_solution">Video Chữa BTVN (Chi tiết)</option>
                  </select>
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Link (URL YouTube / Google Drive) *
                </label>
                <input
                  required
                  type="url"
                  value={resUrl}
                  onChange={(e) => setResUrl(e.target.value)}
                  placeholder="https://..."
                  className="w-full border border-slate-200/90 p-2.5 rounded-xl focus:border-[#1D4ED8] outline-none text-sm"
                />
              </div>

              <div className="flex gap-2 justify-end pt-2">
                <button
                  type="button"
                  onClick={() => setResourceModal && setResourceModal(null)}
                  className="px-4 py-2 text-slate-600 bg-slate-100 rounded-xl text-xs font-semibold cursor-pointer"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  className="bg-[#1D4ED8] hover:bg-blue-800 text-white px-5 py-2 rounded-xl text-xs font-semibold cursor-pointer"
                >
                  Lưu tài nguyên
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 3. MODAL XEM CHI TIẾT TÀI NGUYÊN */}
      {viewResourcesModal && (
        <div
          onClick={() => setViewResourcesModal && setViewResourcesModal(null)}
          className="fixed inset-0 z-[500] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm cursor-pointer font-sans"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-2xl w-full max-w-lg border border-slate-200/90 shadow-xs flex flex-col max-h-[80vh] overflow-hidden cursor-default text-left"
          >
            <div className="px-6 py-4 border-b border-slate-200/90 flex justify-between items-center bg-[#F8FAFC]">
              <h3 className="font-bold text-slate-900 text-[15px] flex items-center gap-2">
                Danh sách {viewResourcesModal.title} ({(viewResourcesModal.items || []).length})
              </h3>
              <button
                onClick={() => setViewResourcesModal && setViewResourcesModal(null)}
                className="p-2 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-2.5 custom-scrollbar">
              {!viewResourcesModal.items || viewResourcesModal.items.length === 0 ? (
                <p className="text-center text-slate-400 text-sm py-4">Chưa có tài nguyên nào.</p>
              ) : (
                viewResourcesModal.items.map((item: any) => (
                  <div
                    key={item.id}
                    className="flex flex-col gap-2 p-3.5 bg-white border border-slate-200/90 rounded-xl hover:border-slate-300 transition-colors"
                  >
                    <div className="flex justify-between items-start gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h4 className="font-semibold text-slate-800 text-[13px] truncate">
                            {item.title}
                          </h4>
                          {viewResourcesModal.type === "video_list" && (
                            <span className="px-2 py-0.5 text-[10px] font-semibold rounded bg-[#F8FAFC] text-slate-700 border border-slate-200">
                              {item.type === "homework_solution" ? "Chữa BTVN" : "Bài Giảng"}
                            </span>
                          )}
                          {item.is_drive_file && (
                            <span className="px-2 py-0.5 text-[10px] bg-blue-50 text-[#1D4ED8] font-semibold rounded shrink-0">
                              Drive
                            </span>
                          )}
                        </div>
                        {item.url && (
                          <a
                            href={item.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-[11px] text-[#1D4ED8] hover:underline truncate block mt-1"
                          >
                            {item.url}
                          </a>
                        )}
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          onClick={() => {
                            setEditResourceModal({
                              lessonId: viewResourcesModal.lessonId,
                              type: viewResourcesModal.type,
                              item
                            });
                            setEditResourceForm({
                              title: item.title,
                              url: item.url || "",
                              type: item.type || "lecture"
                            });
                          }}
                          className="p-2 text-slate-400 hover:text-[#1D4ED8] hover:bg-blue-50 rounded-lg transition-colors cursor-pointer shrink-0"
                          title="Chỉnh sửa"
                        >
                          <Edit3 className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() =>
                            handleDeleteResource(
                              viewResourcesModal.lessonId,
                              viewResourcesModal.type,
                              item.id
                            )
                          }
                          className="p-2 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer shrink-0"
                          title="Xóa ngay lập tức"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="p-4 border-t border-slate-200/90 bg-[#F8FAFC]">
              <button
                onClick={() => {
                  const currentType = viewResourcesModal.type;
                  const currentLessonId = viewResourcesModal.lessonId;
                  if (setViewResourcesModal) setViewResourcesModal(null);

                  if (currentType === "homework_files" || currentType === "test_quizzes") {
                    if (setUploadMethodModal)
                      setUploadMethodModal({ lessonId: currentLessonId, type: currentType as any });
                  } else if (currentType === "extra_resources") {
                    if (setBoostModal) setBoostModal(currentLessonId);
                  } else {
                    if (setResourceModal)
                      setResourceModal({
                        isOpen: true,
                        lessonId: currentLessonId,
                        lessonTitle: "bài học",
                        type: currentType
                      });
                  }
                }}
                className="w-full py-2.5 bg-[#1D4ED8] hover:bg-blue-800 text-white text-[13px] font-semibold rounded-xl transition flex items-center justify-center gap-2 cursor-pointer"
              >
                <Plus className="w-4 h-4" /> Thêm tài liệu
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 4. MODAL SỬA TÀI NGUYÊN */}
      {editResourceModal && (
        <div
          onClick={() => setEditResourceModal(null)}
          className="fixed inset-0 z-[600] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm cursor-pointer font-sans"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleEditResourceSubmit}
            className="bg-white rounded-2xl w-full max-w-md p-6 border border-slate-200/90 shadow-xs cursor-default text-left"
          >
            <div className="flex justify-between items-center mb-5 pb-3 border-b border-slate-200/90">
              <h3 className="font-bold text-slate-900 text-[15px] flex items-center gap-2">
                <Edit3 className="w-4 h-4 text-[#1D4ED8]" /> Sửa thông tin tài liệu
              </h3>
              <button
                type="button"
                onClick={() => setEditResourceModal(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Tiêu đề tài liệu
                </label>
                <input
                  required
                  type="text"
                  value={editResourceForm.title}
                  onChange={(e) =>
                    setEditResourceForm({ ...editResourceForm, title: e.target.value })
                  }
                  className="w-full px-3.5 py-2.5 border border-slate-200/90 rounded-xl text-sm focus:border-[#1D4ED8] outline-none"
                />
              </div>

              {editResourceModal.type === "video_list" && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Phân loại Video *
                  </label>
                  <select
                    value={editResourceForm.type}
                    onChange={(e) =>
                      setEditResourceForm({ ...editResourceForm, type: e.target.value as any })
                    }
                    className="w-full px-3.5 py-2.5 border border-slate-200/90 rounded-xl text-sm font-semibold text-slate-800 outline-none focus:border-[#1D4ED8] bg-white cursor-pointer"
                  >
                    <option value="lecture">Video Bài Giảng (Lý thuyết)</option>
                    <option value="homework_solution">Video Chữa BTVN (Chi tiết)</option>
                  </select>
                </div>
              )}

              {(!editResourceModal.item?.is_quiz || editResourceModal.item?.is_drive_file) && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Đường dẫn (URL / Link Drive / YouTube)
                  </label>
                  <input
                    required
                    type="url"
                    value={editResourceForm.url}
                    onChange={(e) =>
                      setEditResourceForm({ ...editResourceForm, url: e.target.value })
                    }
                    className="w-full px-3.5 py-2.5 border border-slate-200/90 rounded-xl text-sm focus:border-[#1D4ED8] outline-none"
                  />
                </div>
              )}
            </div>
            <div className="flex gap-2.5 justify-end pt-5 mt-5 border-t border-slate-200/90">
              <button
                type="button"
                onClick={() => setEditResourceModal(null)}
                className="px-4 py-2 bg-slate-100 text-slate-700 font-semibold rounded-xl text-xs cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="submit"
                className="px-5 py-2 bg-[#1D4ED8] hover:bg-blue-800 text-white font-semibold rounded-xl text-xs cursor-pointer"
              >
                Lưu thay đổi
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 5. MODAL CHỌN PHƯƠNG THỨC THÊM BTVN / ĐỀ KIỂM TRA */}
      {uploadMethodModal && (
        <div
          onClick={() => setUploadMethodModal && setUploadMethodModal(null)}
          className="fixed inset-0 z-[400] flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4 cursor-pointer font-sans"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-2xl p-6 w-full max-w-lg border border-slate-200/90 shadow-xs cursor-default text-left"
          >
            <div className="flex justify-between items-center mb-4 pb-3 border-b border-slate-200/90">
              <div>
                <h3 className="font-bold text-slate-900 text-base">
                  Thêm{" "}
                  {uploadMethodModal.type === "homework_files"
                    ? "Bài tập về nhà (BTVN)"
                    : "Đề Kiểm Tra"}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Chọn phương thức nạp đề thi để hệ thống tự động bóc tách
                </p>
              </div>
              <button
                type="button"
                onClick={() => setUploadMethodModal && setUploadMethodModal(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer p-1"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex flex-col gap-3 mt-4">
              <label className="relative p-4 border border-blue-200 bg-blue-50/40 rounded-xl hover:bg-blue-50/80 transition cursor-pointer flex items-start gap-3.5">
                <div className="p-2.5 bg-white text-[#1D4ED8] rounded-lg border border-blue-100">
                  <FileText className="w-5 h-5" />
                </div>
                <div className="flex-1">
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-slate-900 text-sm">
                      Tải lên file PDF (.pdf)
                    </span>
                    <span className="px-2 py-0.5 rounded bg-[#1D4ED8] text-white font-semibold text-[10px]">
                      Khuyên dùng
                    </span>
                  </div>
                  <div className="text-xs text-slate-600 mt-1 leading-relaxed">
                    Quét trang PDF trực tiếp, khôi phục MathType, phân số, căn thức và toạ độ Oxyz.
                  </div>
                </div>
                <input
                  type="file"
                  accept=".pdf"
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.[0]) {
                      if (setTestFile) setTestFile(e.target.files[0]);
                      if (setUploadMode) setUploadMode("course");
                      if (setAzotaTarget)
                        setAzotaTarget({
                          lessonId: uploadMethodModal.lessonId,
                          type: uploadMethodModal.type
                        });
                      if (setUploadMethodModal) setUploadMethodModal(null);
                    }
                    e.target.value = "";
                  }}
                />
              </label>

              <label className="relative p-4 border border-slate-200/90 bg-[#F8FAFC] rounded-xl hover:bg-slate-100/70 transition cursor-pointer flex items-start gap-3.5">
                <div className="p-2.5 bg-white text-[#1D4ED8] rounded-lg border border-slate-200">
                  <FileUp className="w-5 h-5" />
                </div>
                <div className="flex-1">
                  <div className="font-bold text-slate-900 text-sm">
                    Tải lên file Word (.docx)
                  </div>
                  <div className="text-xs text-slate-600 mt-1 leading-relaxed">
                    Trích xuất nhanh cấu trúc văn bản và thẻ ảnh đồ thị từ file Word gốc.
                  </div>
                </div>
                <input
                  type="file"
                  accept=".docx"
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.[0]) {
                      if (setTestFile) setTestFile(e.target.files[0]);
                      if (setUploadMode) setUploadMode("course");
                      if (setAzotaTarget)
                        setAzotaTarget({
                          lessonId: uploadMethodModal.lessonId,
                          type: uploadMethodModal.type
                        });
                      if (setUploadMethodModal) setUploadMethodModal(null);
                    }
                    e.target.value = "";
                  }}
                />
              </label>

              <button
                type="button"
                onClick={() => {
                  setDriveLinkModal(uploadMethodModal);
                  if (setUploadMethodModal) setUploadMethodModal(null);
                }}
                className="p-4 border border-slate-200/90 bg-[#F8FAFC] rounded-xl hover:bg-slate-100/70 transition cursor-pointer flex items-start gap-3.5 text-left"
              >
                <div className="p-2.5 bg-white text-slate-700 rounded-lg border border-slate-200">
                  <LinkIcon className="w-5 h-5" />
                </div>
                <div className="flex-1">
                  <div className="font-bold text-slate-900 text-sm">Đính kèm Link Google Drive</div>
                  <div className="text-xs text-slate-600 mt-1 leading-relaxed">
                    Dán link file PDF/Word để học sinh tải về hoặc tự làm thủ công (không chấm tự
                    động).
                  </div>
                </div>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 6. MODAL ĐÍNH KÈM LINK DRIVE CHO BTVN / ĐỀ KIỂM TRA */}
      {driveLinkModal && (
        <div
          onClick={() => setDriveLinkModal(null)}
          className="fixed inset-0 z-[400] flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4 cursor-pointer font-sans"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleAddDriveFile}
            className="bg-white rounded-2xl w-full max-w-md p-6 border border-slate-200/90 shadow-xs cursor-default text-left"
          >
            <div className="flex justify-between items-center mb-5 pb-3 border-b border-slate-200/90">
              <h3 className="font-bold text-slate-900 text-[15px] flex items-center gap-2">
                <LinkIcon className="w-4 h-4 text-[#1D4ED8]" /> Đính kèm Link Google Drive
              </h3>
              <button
                type="button"
                onClick={() => setDriveLinkModal(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Tiêu đề (VD: File đề luyện tập 1)
                </label>
                <input
                  required
                  type="text"
                  value={driveLinkForm.title}
                  onChange={(e) => setDriveLinkForm({ ...driveLinkForm, title: e.target.value })}
                  className="w-full px-3.5 py-2.5 border border-slate-200/90 rounded-xl text-sm focus:border-[#1D4ED8] outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Link Google Drive (Chia sẻ công khai)
                </label>
                <input
                  required
                  type="url"
                  placeholder="https://drive.google.com/..."
                  value={driveLinkForm.url}
                  onChange={(e) => setDriveLinkForm({ ...driveLinkForm, url: e.target.value })}
                  className="w-full px-3.5 py-2.5 border border-slate-200/90 rounded-xl text-sm focus:border-[#1D4ED8] outline-none"
                />
              </div>
            </div>
            <div className="flex gap-2.5 justify-end pt-5 mt-5 border-t border-slate-200/90">
              <button
                type="button"
                onClick={() => setDriveLinkModal(null)}
                className="px-4 py-2 bg-slate-100 text-slate-700 font-semibold rounded-xl text-xs cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="submit"
                className="px-5 py-2 bg-[#1D4ED8] hover:bg-blue-800 text-white font-semibold rounded-xl text-xs cursor-pointer"
              >
                Lưu file Drive
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 7. MODAL THÊM TÀI LIỆU TĂNG CƯỜNG */}
      {boostModal && (
        <div
          onClick={() => setBoostModal && setBoostModal(null)}
          className="fixed inset-0 z-[300] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm cursor-pointer font-sans"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleAddBoost}
            className="bg-white rounded-2xl w-full max-w-md p-6 border border-slate-200/90 shadow-xs cursor-default text-left"
          >
            <div className="flex justify-between items-center mb-5 pb-3 border-b border-slate-200/90">
              <h3 className="font-bold text-slate-900 text-[15px] flex items-center gap-2">
                <Zap className="w-4 h-4 text-[#1D4ED8]" /> Thêm tài liệu tăng cường
              </h3>
              <button
                type="button"
                onClick={() => setBoostModal(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">Tiêu đề</label>
                <input
                  required
                  type="text"
                  value={boostForm.title}
                  onChange={(e) => setBoostForm({ ...boostForm, title: e.target.value })}
                  className="w-full px-3.5 py-2.5 border border-slate-200/90 rounded-xl text-sm focus:border-[#1D4ED8] outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Loại tài liệu
                </label>
                <select
                  value={boostForm.type}
                  onChange={(e) => setBoostForm({ ...boostForm, type: e.target.value })}
                  className="w-full px-3.5 py-2.5 border border-slate-200/90 rounded-xl text-sm focus:border-[#1D4ED8] outline-none bg-white cursor-pointer"
                >
                  <option value="video">Video bài giảng (YouTube/Drive)</option>
                  <option value="document">Tài liệu / File đề PDF (Drive)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Link / URL truy cập
                </label>
                <input
                  required
                  type="url"
                  placeholder="https://..."
                  value={boostForm.url}
                  onChange={(e) => setBoostForm({ ...boostForm, url: e.target.value })}
                  className="w-full px-3.5 py-2.5 border border-slate-200/90 rounded-xl text-sm focus:border-[#1D4ED8] outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Ghi chú (Tùy chọn)
                </label>
                <textarea
                  rows={2}
                  value={boostForm.note}
                  onChange={(e) => setBoostForm({ ...boostForm, note: e.target.value })}
                  className="w-full px-3.5 py-2.5 border border-slate-200/90 rounded-xl text-sm focus:border-[#1D4ED8] outline-none resize-none"
                />
              </div>
            </div>
            <div className="flex gap-2.5 justify-end pt-5 mt-5 border-t border-slate-200/90">
              <button
                type="button"
                onClick={() => setBoostModal(null)}
                className="px-4 py-2 bg-slate-100 text-slate-700 font-semibold rounded-xl text-xs cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="submit"
                className="px-5 py-2 bg-[#1D4ED8] hover:bg-blue-800 text-white font-semibold rounded-xl text-xs cursor-pointer"
              >
                Lưu tăng cường
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 8. MODAL THÊM CHƯƠNG / BÀI HỌC MỚI */}
      {createModal && (
        <div
          onClick={() => setCreateModal && setCreateModal(null)}
          className="fixed inset-0 z-[110] flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs cursor-pointer font-sans"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleCreateNewItem}
            className="bg-white rounded-2xl w-full max-w-md p-6 border border-slate-200/90 shadow-xs space-y-4 cursor-default text-left max-h-[92vh] overflow-y-auto custom-scrollbar"
          >
            <div className="flex items-center justify-between border-b border-slate-200/90 pb-3">
              <h3 className="font-bold text-slate-900 text-base">
                {createModal.type === "chapter" ? "Thêm Chương Mới" : "Thêm Bài Học Mới"}
              </h3>
              <button
                type="button"
                onClick={() => setCreateModal && setCreateModal(null)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {createModal.type === "lesson" && (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Chọn chương chứa bài học <span className="text-rose-500">*</span>
                </label>
                <select
                  value={createModal.chapterId || ""}
                  onChange={(e) => {
                    const nextChapId = e.target.value;
                    if (setCreateModal)
                      setCreateModal({ ...createModal, chapterId: nextChapId });
                    const foundChap = (chapters || []).find((c: any) => c.id === nextChapId);
                    if (foundChap) {
                      updateNewItemCategory(
                        normalizeSubjectCategory(
                          foundChap.category || foundChap.subject_category,
                          foundChap.title
                        )
                      );
                    }
                  }}
                  className="w-full px-3.5 py-2.5 border border-slate-200/90 rounded-xl text-xs font-semibold outline-none focus:border-[#1D4ED8] bg-white cursor-pointer"
                >
                  {(chapters || []).map((c: any) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Tên {createModal.type === "chapter" ? "chương" : "bài học"}{" "}
                <span className="text-rose-500">*</span>
              </label>
              <input
                autoFocus
                required
                type="text"
                value={newItemTitle}
                onChange={(e) => setNewItemTitle(e.target.value)}
                placeholder={
                  createModal.type === "chapter"
                    ? "VD: Chương 1: Ứng dụng đạo hàm..."
                    : "VD: Bài 1: Tính đơn điệu của hàm số..."
                }
                className="w-full px-3.5 py-2.5 border border-slate-200/90 rounded-xl text-xs font-medium outline-none focus:border-[#1D4ED8] transition-all"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Phân môn <span className="text-rose-500">*</span>
              </label>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {SUBJECT_CATEGORY_OPTIONS.map((opt) => {
                  const isActive = activeNewItemCategory === opt.key;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => updateNewItemCategory(opt.key)}
                      className={
                        "py-2 px-3 rounded-lg text-xs font-semibold border transition cursor-pointer " +
                        (isActive
                          ? "bg-[#1D4ED8] border-[#1D4ED8] text-white"
                          : "bg-[#F8FAFC] border-slate-200/90 text-slate-700 hover:bg-slate-100")
                      }
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {createModal.type === "chapter" && (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Phân luồng chương *
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      { key: "online", label: "Lớp Online" },
                      { key: "offline", label: "Lớp Offline" },
                      { key: "all", label: "Cả 2 (Full)" }
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.key}
                      type="button"
                      onClick={() => setNewItemTargetMode(m.key)}
                      className={
                        "py-2 px-3 rounded-lg text-xs font-semibold border transition cursor-pointer " +
                        (newItemTargetMode === m.key
                          ? "bg-[#1D4ED8] border-[#1D4ED8] text-white"
                          : "bg-[#F8FAFC] border-slate-200/90 text-slate-700 hover:bg-slate-100")
                      }
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {createModal.type === "lesson" && (
              <>
                <div className="grid grid-cols-2 gap-3 p-3 bg-[#F8FAFC] rounded-xl border border-slate-200/90">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                      Tháng báo cáo *
                    </label>
                    <select
                      value={newItemAssignedMonth}
                      onChange={(e) => setNewItemAssignedMonth(Number(e.target.value))}
                      className="w-full px-3 py-2 border border-slate-200/90 rounded-lg text-xs font-semibold text-slate-800 bg-white outline-none focus:border-[#1D4ED8] cursor-pointer"
                    >
                      {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((m) => (
                        <option key={m} value={m}>
                          Tháng {m < 10 ? "0" + m : m}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                      Tuần trong tháng *
                    </label>
                    <select
                      value={newItemAssignedWeek}
                      onChange={(e) => setNewItemAssignedWeek(Number(e.target.value))}
                      className="w-full px-3 py-2 border border-slate-200/90 rounded-lg text-xs font-semibold text-slate-800 bg-white outline-none focus:border-[#1D4ED8] cursor-pointer"
                    >
                      {[1, 2, 3, 4, 5].map((w) => (
                        <option key={w} value={w}>
                          Tuần {w} (T{w}.{newItemAssignedMonth})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Phân luồng bài học *
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    {(
                      [
                        { key: "online", label: "Lớp Online" },
                        { key: "offline", label: "Lớp Offline" },
                        { key: "all", label: "Cả 2 (Full)" }
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.key}
                        type="button"
                        onClick={() => setNewItemTargetMode(m.key)}
                        className={
                          "py-2 px-3 rounded-lg text-xs font-semibold border transition cursor-pointer " +
                          (newItemTargetMode === m.key
                            ? "bg-[#1D4ED8] border-[#1D4ED8] text-white"
                            : "bg-[#F8FAFC] border-slate-200/90 text-slate-700 hover:bg-slate-100")
                        }
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Hình thức giảng dạy
                  </label>
                  <select
                    value={newItemFormat}
                    onChange={(e) => setNewItemFormat(e.target.value)}
                    className="w-full px-3.5 py-2.5 border border-slate-200/90 rounded-xl text-xs outline-none focus:border-[#1D4ED8] bg-white cursor-pointer"
                  >
                    <option value="Zoom">Zoom / Google Meet</option>
                    <option value="Video">Video quay sẵn</option>
                    <option value="Facebook">Facebook Group</option>
                    <option value="Tự học">Tự học</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Mô tả bài học
                  </label>
                  <textarea
                    rows={2}
                    value={newItemDescription}
                    onChange={(e) => setNewItemDescription(e.target.value)}
                    placeholder="Nội dung hướng dẫn học..."
                    className="w-full px-3.5 py-2.5 border border-slate-200/90 rounded-xl text-xs outline-none focus:border-[#1D4ED8] resize-none"
                  />
                </div>
              </>
            )}

            <div className="flex gap-2.5 justify-end pt-3 border-t border-slate-200/90">
              <button
                type="button"
                onClick={() => setCreateModal && setCreateModal(null)}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 rounded-xl text-xs font-semibold text-slate-700 transition-colors cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="submit"
                className="px-5 py-2 bg-[#1D4ED8] hover:bg-blue-800 text-white rounded-xl text-xs font-semibold transition-colors cursor-pointer"
              >
                Thêm mới
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 9. MODAL CHỈNH SỬA BÀI HỌC */}
      {editLessonModal && editLessonForm && (
        <div
          onClick={() => setEditLessonModal && setEditLessonModal(null)}
          className="fixed inset-0 z-[300] flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs cursor-pointer font-sans"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleEditLessonSubmit}
            className="bg-white rounded-2xl w-full max-w-lg p-6 border border-slate-200/90 shadow-xs cursor-default text-left max-h-[92vh] overflow-y-auto custom-scrollbar"
          >
            <div className="flex justify-between items-center mb-5 pb-3 border-b border-slate-200/90">
              <h3 className="font-bold text-slate-900 text-[15px] flex items-center gap-2">
                <Edit3 className="w-4 h-4 text-[#1D4ED8]" /> Chỉnh sửa bài học
              </h3>
              <button
                type="button"
                onClick={() => setEditLessonModal && setEditLessonModal(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Tiêu đề bài học
                </label>
                <input
                  required
                  type="text"
                  value={editLessonForm.title}
                  onChange={(e) =>
                    setEditLessonForm &&
                    setEditLessonForm({ ...editLessonForm, title: e.target.value })
                  }
                  className="w-full px-3.5 py-2.5 border border-slate-200/90 rounded-xl text-sm focus:border-[#1D4ED8] outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Phân môn *
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {SUBJECT_CATEGORY_OPTIONS.map((opt) => {
                    const currentCat = normalizeSubjectCategory(
                      editLessonForm.category || editLessonForm.subject_category,
                      editLessonForm.title
                    );
                    const isActive = currentCat === opt.key;
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() =>
                          setEditLessonForm &&
                          setEditLessonForm({
                            ...editLessonForm,
                            category: opt.key,
                            subject_category: opt.key
                          })
                        }
                        className={
                          "py-2 px-3 rounded-lg text-xs font-semibold border transition cursor-pointer " +
                          (isActive
                            ? "bg-[#1D4ED8] border-[#1D4ED8] text-white"
                            : "bg-[#F8FAFC] border-slate-200/90 text-slate-700 hover:bg-slate-100")
                        }
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 p-3 bg-[#F8FAFC] rounded-xl border border-slate-200/90">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Tháng báo cáo (BTVN/KT) *
                  </label>
                  <select
                    value={editLessonForm.assigned_month || currentRealtimeMonth}
                    onChange={(e) =>
                      setEditLessonForm &&
                      setEditLessonForm({
                        ...editLessonForm,
                        assigned_month: Number(e.target.value)
                      })
                    }
                    className="w-full px-3 py-2 border border-slate-200/90 rounded-lg text-xs font-semibold text-slate-800 bg-white outline-none focus:border-[#1D4ED8] cursor-pointer"
                  >
                    {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((m) => (
                      <option key={m} value={m}>
                        Tháng {m < 10 ? "0" + m : m}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Tuần trong tháng *
                  </label>
                  <select
                    value={editLessonForm.assigned_week || currentRealtimeWeek}
                    onChange={(e) =>
                      setEditLessonForm &&
                      setEditLessonForm({
                        ...editLessonForm,
                        assigned_week: Number(e.target.value)
                      })
                    }
                    className="w-full px-3 py-2 border border-slate-200/90 rounded-lg text-xs font-semibold text-slate-800 bg-white outline-none focus:border-[#1D4ED8] cursor-pointer"
                  >
                    {[1, 2, 3, 4, 5].map((w) => (
                      <option key={w} value={w}>
                        Tuần {w} (T{w}.{editLessonForm.assigned_month || currentRealtimeMonth})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Phân luồng bài học *
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      { key: "online", label: "Lớp Online" },
                      { key: "offline", label: "Lớp Offline" },
                      { key: "all", label: "Cả 2 (Full)" }
                    ] as const
                  ).map((m) => {
                    const isActive =
                      editLessonForm.target_mode === m.key ||
                      (m.key === "all" && !editLessonForm.target_mode);
                    return (
                      <button
                        key={m.key}
                        type="button"
                        onClick={() =>
                          setEditLessonForm &&
                          setEditLessonForm({ ...editLessonForm, target_mode: m.key })
                        }
                        className={
                          "py-2 px-3 rounded-lg text-xs font-semibold border transition cursor-pointer " +
                          (isActive
                            ? "bg-[#1D4ED8] border-[#1D4ED8] text-white"
                            : "bg-[#F8FAFC] border-slate-200/90 text-slate-700 hover:bg-slate-100")
                        }
                      >
                        {m.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Thời lượng (phút)
                  </label>
                  <input
                    required
                    type="number"
                    value={editLessonForm.duration}
                    onChange={(e) =>
                      setEditLessonForm &&
                      setEditLessonForm({
                        ...editLessonForm,
                        duration: parseInt(e.target.value) || 0
                      })
                    }
                    className="w-full px-3.5 py-2.5 border border-slate-200/90 rounded-xl text-sm focus:border-[#1D4ED8] outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Hình thức
                  </label>
                  <select
                    value={editLessonForm.format}
                    onChange={(e) =>
                      setEditLessonForm &&
                      setEditLessonForm({ ...editLessonForm, format: e.target.value })
                    }
                    className="w-full px-3.5 py-2.5 border border-slate-200/90 rounded-xl text-sm focus:border-[#1D4ED8] outline-none bg-white cursor-pointer"
                  >
                    <option value="Zoom">Zoom</option>
                    <option value="Facebook">Facebook Group</option>
                    <option value="Video">Video quay sẵn</option>
                    <option value="Tự học">Tự học</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">Mô tả</label>
                <textarea
                  rows={2}
                  value={editLessonForm.description}
                  onChange={(e) =>
                    setEditLessonForm &&
                    setEditLessonForm({ ...editLessonForm, description: e.target.value })
                  }
                  className="w-full px-3.5 py-2.5 border border-slate-200/90 rounded-xl text-sm focus:border-[#1D4ED8] outline-none resize-none"
                />
              </div>
            </div>
            <div className="flex gap-2.5 justify-end pt-5 mt-5 border-t border-slate-200/90">
              <button
                type="button"
                onClick={() => setEditLessonModal && setEditLessonModal(null)}
                className="px-4 py-2 bg-slate-100 text-slate-700 font-semibold rounded-xl text-xs cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="submit"
                className="px-5 py-2 bg-[#1D4ED8] hover:bg-blue-800 text-white font-semibold rounded-xl text-xs cursor-pointer"
              >
                Lưu thay đổi
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 10. MODAL TRÍCH XUẤT & SỬA CÂU HỎI ĐỀ THI AZOTA (HỖ TRỢ MỞ KHI testFile === null) */}
      {(testFile || editingExamData) && (
        <AzotaExamConfigModal
          isOpen={Boolean(testFile || editingExamData)}
          file={testFile || null}
          initialData={
            editingExamData
              ? {
                  ...editingExamData,
                  id: editingExamData.id,
                  title: editingExamData.title,
                  category: editingExamData.category,
                  exam_format: editingExamData.exam_format,
                  hsa_parts_count: editingExamData.hsa_parts_count,
                  duration_minutes: editingExamData.duration_minutes,
                  sections: editingExamData.data || editingExamData.sections,
                  data: editingExamData.data || editingExamData.sections,
                  mediaMap: editingExamData.media_map || editingExamData.mediaMap,
                  driveUrl: editingExamData.driveUrl,
                  attachments: editingExamData.attachments,
                  solutionVideoUrl: editingExamData.solutionVideoUrl,
                  allowRetake: editingExamData.allowRetake,
                  allowViewFile: editingExamData.allowViewFile,
                  target_mode: editingExamData.target_mode,
                  created_at: editingExamData.created_at,
                  createdAt: editingExamData.createdAt || editingExamData.created_at
                }
              : undefined
          }
          mode={uploadMode || "course"}
          onClose={() => {
            if (setTestFile) setTestFile(null);
            if (setEditingExamData) setEditingExamData(null);
            if (setAzotaTarget) setAzotaTarget(null);
          }}
          onSave={(examData: any) => {
            if (typeof onSaveAzotaExam === "function") {
              onSaveAzotaExam(examData);
            }
            if (setTestFile) setTestFile(null);
            if (setEditingExamData) setEditingExamData(null);
            if (setAzotaTarget) setAzotaTarget(null);
          }}
        />
      )}

      {/* 11. MODAL GẮN LINK VIDEO CHỮA ĐỀ LUYỆN THI */}
      {videoModalExam && (
        <div
          onClick={() => setVideoModalExam && setVideoModalExam(null)}
          className="fixed inset-0 z-[500] flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs cursor-pointer font-sans"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              if (typeof handleSaveSolutionVideo === "function") {
                handleSaveSolutionVideo(e);
              } else {
                e.preventDefault();
                if (setVideoModalExam) setVideoModalExam(null);
              }
            }}
            className="bg-white border border-slate-200/90 rounded-2xl max-w-md w-full p-6 shadow-xs cursor-default text-left space-y-4"
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-200/90">
              <h3 className="font-bold text-slate-900 text-[15px] flex items-center gap-2">
                <Video className="w-4 h-4 text-[#1D4ED8]" />
                <span>Gắn link Video chữa đề</span>
              </h3>
              <button
                type="button"
                onClick={() => setVideoModalExam && setVideoModalExam(null)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="bg-[#F8FAFC] border border-slate-200/90 rounded-xl px-3.5 py-2.5">
              <div className="text-[11px] text-slate-500">Đề luyện thi đang chọn</div>
              <div className="text-xs font-bold text-slate-900 mt-0.5 line-clamp-2">
                {videoModalExam.title}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-slate-700">
                  Link Video chữa bài (YouTube / Google Drive)
                </label>
                {solutionVideoInput && setSolutionVideoInput && (
                  <button
                    type="button"
                    onClick={() => setSolutionVideoInput("")}
                    className="text-[11px] font-semibold text-slate-500 hover:text-rose-600 cursor-pointer"
                  >
                    Xóa nhanh link
                  </button>
                )}
              </div>
              <input
                type="url"
                value={solutionVideoInput}
                onChange={(e) =>
                  setSolutionVideoInput && setSolutionVideoInput(e.target.value)
                }
                placeholder="https://www.youtube.com/watch?v=... hoặc https://drive.google.com/..."
                className="w-full px-3.5 py-2.5 bg-white border border-slate-200/90 rounded-xl text-xs text-slate-800 outline-none focus:border-[#1D4ED8]"
              />
              <p className="text-[11px] text-slate-500">
                Để trống và bấm Lưu nếu muốn gỡ Video chữa đề hiện tại.
              </p>
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200/90">
              <button
                type="button"
                onClick={() => setVideoModalExam && setVideoModalExam(null)}
                className="px-4 py-2 bg-[#F8FAFC] hover:bg-slate-100 text-slate-700 border border-slate-200/90 rounded-xl text-xs font-semibold cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="submit"
                className="px-5 py-2 bg-[#1D4ED8] hover:bg-blue-800 text-white rounded-xl text-xs font-semibold cursor-pointer"
              >
                Lưu Video chữa đề
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 12. MODAL QUẢN LÝ TỐI ĐA 3 TÀI LIỆU ĐÍNH KÈM (PDF / GOOGLE DRIVE) CHO ĐỀ THI */}
      {attachmentsModalExam && (
        <div
          onClick={() => setAttachmentsModalExam && setAttachmentsModalExam(null)}
          className="fixed inset-0 z-[500] flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs cursor-pointer font-sans"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white border border-slate-200/90 rounded-2xl max-w-lg w-full p-6 shadow-xs cursor-default text-left space-y-4 max-h-[90vh] overflow-y-auto custom-scrollbar"
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-200/90">
              <div>
                <h3 className="font-bold text-slate-900 text-[15px] flex items-center gap-2">
                  <FileText className="w-4 h-4 text-[#1D4ED8]" />
                  <span>Tài liệu đính kèm đề thi ({examAttachmentsDraft.length}/3)</span>
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5 line-clamp-1">
                  {attachmentsModalExam.title}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAttachmentsModalExam && setAttachmentsModalExam(null)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Danh sách tài liệu đã gắn */}
            <div className="space-y-2">
              {examAttachmentsDraft.length === 0 ? (
                <div className="p-4 rounded-xl bg-[#F8FAFC] border border-slate-200/90 text-center text-xs text-slate-500">
                  Chưa có tài liệu đính kèm nào. Thêm tối đa 3 link PDF / Google Drive bên dưới.
                </div>
              ) : (
                examAttachmentsDraft.map((item, idx) => (
                  <div
                    key={item.id || idx}
                    className="p-3 rounded-lg bg-[#F8FAFC] hover:bg-white border border-slate-200/90 flex items-center justify-between gap-3 transition"
                  >
                    <div className="flex items-start gap-2.5 min-w-0 flex-1">
                      <FileText className="w-4 h-4 text-[#1D4ED8] shrink-0 mt-0.5" />
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-800 truncate">
                          {item.title}
                        </div>
                        <a
                          href={item.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[11px] text-[#1D4ED8] hover:underline truncate block mt-0.5"
                        >
                          {item.url}
                        </a>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <a
                        href={item.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="p-1.5 rounded-lg text-slate-400 hover:text-[#1D4ED8] hover:bg-blue-50 transition"
                        title="Mở link kiểm tra"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingAttachmentId(item.id);
                          setAttachmentFormTitle(item.title);
                          setAttachmentFormUrl(item.url);
                        }}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-[#1D4ED8] hover:bg-blue-50 transition cursor-pointer"
                        title="Sửa tài liệu"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setExamAttachmentsDraft((prev) =>
                            prev.filter((x) => x.id !== item.id)
                          );
                          if (editingAttachmentId === item.id) {
                            setEditingAttachmentId(null);
                            setAttachmentFormTitle("");
                            setAttachmentFormUrl("");
                          }
                        }}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition cursor-pointer"
                        title="Xóa tài liệu"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Form thêm mới / chỉnh sửa (ẩn khi đã đủ 3/3 và không ở chế độ sửa) */}
            {(examAttachmentsDraft.length < 3 || editingAttachmentId) && (
              <div className="p-4 rounded-xl bg-[#F8FAFC] border border-slate-200/90 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-slate-800">
                    {editingAttachmentId ? "Cập nhật tài liệu" : "Thêm tài liệu mới"}
                  </span>
                  {editingAttachmentId && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingAttachmentId(null);
                        setAttachmentFormTitle("");
                        setAttachmentFormUrl("");
                      }}
                      className="text-[11px] font-semibold text-slate-500 hover:text-slate-800 cursor-pointer"
                    >
                      Hủy sửa
                    </button>
                  )}
                </div>

                {/* Gợi ý nhanh tên tài liệu */}
                <div className="flex flex-wrap gap-1.5">
                  {ATTACHMENT_TITLE_SUGGESTIONS.map((sugg) => (
                    <button
                      key={sugg}
                      type="button"
                      onClick={() => setAttachmentFormTitle(sugg)}
                      className="px-2.5 py-1 rounded-lg bg-white hover:bg-blue-50/40 border border-slate-200/90 text-[11px] font-medium text-slate-700 hover:text-[#1D4ED8] transition cursor-pointer"
                    >
                      {sugg}
                    </button>
                  ))}
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Tên tài liệu
                  </label>
                  <input
                    type="text"
                    value={attachmentFormTitle}
                    onChange={(e) => setAttachmentFormTitle(e.target.value)}
                    placeholder="VD: File đề thi (PDF / Drive)"
                    className="w-full px-3 py-2 bg-white border border-slate-200/90 rounded-lg text-xs text-slate-800 outline-none focus:border-[#1D4ED8]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Link Google Drive / PDF *
                  </label>
                  <input
                    type="url"
                    value={attachmentFormUrl}
                    onChange={(e) => setAttachmentFormUrl(e.target.value)}
                    placeholder="https://drive.google.com/..."
                    className="w-full px-3 py-2 bg-white border border-slate-200/90 rounded-lg text-xs text-slate-800 outline-none focus:border-[#1D4ED8]"
                  />
                </div>

                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={!attachmentFormUrl.trim()}
                    onClick={handleAddOrUpdateDraftAttachment}
                    className="px-3.5 py-1.5 rounded-lg bg-white hover:bg-blue-50/50 text-[#1D4ED8] border border-blue-200 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{editingAttachmentId ? "Cập nhật mục" : "Thêm vào danh sách"}</span>
                  </button>
                </div>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200/90">
              <button
                type="button"
                onClick={() => setAttachmentsModalExam && setAttachmentsModalExam(null)}
                className="px-4 py-2 bg-[#F8FAFC] hover:bg-slate-100 text-slate-700 border border-slate-200/90 rounded-xl text-xs font-semibold cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={isSavingAttachments}
                onClick={handleSubmitAllExamAttachments}
                className="px-5 py-2 bg-[#1D4ED8] hover:bg-blue-800 text-white rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                {isSavingAttachments && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Lưu tài liệu</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 13. MÀN HÌNH PHÒNG THI THỬ TOÀN MÀN HÌNH CHO ADMIN (THPT & ĐGNL HSA) */}
      {testExamRoom && (
        <div className="fixed inset-0 z-[600] bg-[#F1F5F9] overflow-hidden">
          {isHsaPracticeExam(testExamRoom) ? (
            <HsaExamWorkspace
              exam={testExamRoom}
              profile={adminTestProfile}
              onBack={() => setTestExamRoom && setTestExamRoom(null)}
              onClose={() => setTestExamRoom && setTestExamRoom(null)}
              onComplete={() => setTestExamRoom && setTestExamRoom(null)}
            />
          ) : (
            <ExamRoomView
              exam={testExamRoom}
              quiz={testExamRoom}
              profile={adminTestProfile}
              isHomework={false}
              onBack={() => setTestExamRoom && setTestExamRoom(null)}
              onClose={() => setTestExamRoom && setTestExamRoom(null)}
              onComplete={() => setTestExamRoom && setTestExamRoom(null)}
            />
          )}
        </div>
      )}
    </>
  );
}
