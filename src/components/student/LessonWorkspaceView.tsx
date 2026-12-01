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
  Pause,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX,
  Maximize,
  Minimize,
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
import {
  openPrintableDynamicAnswerSheet,
  formatStudentAutoSBD,
  resolveCompleteExamObject
} from "@/lib/omrEngine";
import { ExamEntryModal } from "@/components/student/ExamEntryModal";
import { DigitalAnswerSheetView } from "@/components/student/paper/DigitalAnswerSheetView";
import { PaperScanModal } from "@/components/student/paper/PaperScanModal";
import { PaperReviewView } from "@/components/student/paper/PaperReviewView";
import { supabase } from "@/lib/supabaseClient";

const SafePaperScanModal = PaperScanModal as React.ComponentType<any>;

const PLAYBACK_SPEEDS = [0.75, 1, 1.25, 1.5, 2] as const;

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
  timestampLabel?: string;
}

declare global {
  interface Window {
    YT?: any;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let ytApiLoadPromise: Promise<any> | null = null;

function loadYouTubeIframeApi(): Promise<any> {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("YouTube IFrame API chỉ hoạt động trên trình duyệt."));
  }
  if (window.YT && window.YT.Player) {
    return Promise.resolve(window.YT);
  }
  if (ytApiLoadPromise) {
    return ytApiLoadPromise;
  }

  ytApiLoadPromise = new Promise((resolve) => {
    const prevReady = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      if (typeof prevReady === "function") {
        try {
          prevReady();
        } catch {}
      }
      resolve(window.YT);
    };

    const existingScript = document.querySelector(
      'script[src="https://www.youtube.com/iframe_api"]'
    );
    if (!existingScript) {
      const tag = document.createElement("script");
      tag.src = "https://www.youtube.com/iframe_api";
      tag.async = true;
      document.head.appendChild(tag);
    } else {
      const poll = setInterval(() => {
        if (window.YT && window.YT.Player) {
          clearInterval(poll);
          resolve(window.YT);
        }
      }, 100);
    }
  });

  return ytApiLoadPromise;
}

/**
 * Trích xuất videoId (11 ký tự) từ các định dạng link YouTube chuẩn
 */
function extractYouTubeVideoId(url: string): string | null {
  if (!url) return null;
  try {
    const trimmed = url.trim();
    const patterns = [
      /(?:youtube\.com\/watch\?(?:.*&)?v=)([a-zA-Z0-9_-]{11})/,
      /(?:youtu\.be\/)([a-zA-Z0-9_-]{11})/,
      /(?:youtube(?:-nocookie)?\.com\/embed\/)([a-zA-Z0-9_-]{11})/,
      /(?:youtube\.com\/shorts\/)([a-zA-Z0-9_-]{11})/
    ];
    for (const regex of patterns) {
      const match = trimmed.match(regex);
      if (match && match[1]) return match[1];
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Chuẩn hóa link Google Drive hoặc link nhúng không phải YouTube sang URL iframe an toàn
 */
function getFallbackEmbedVideoUrl(url: string): string {
  if (!url) return "";
  try {
    const trimmed = url.trim();
    if (trimmed.includes("drive.google.com/file/d/")) {
      const parts = trimmed.split("/file/d/")[1]?.split("/")[0];
      return `https://drive.google.com/file/d/${parts}/preview`;
    }
    return trimmed;
  } catch {
    return url;
  }
}

function formatSeconds(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "00:00";
  const total = Math.floor(sec);
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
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

  const [videoTab, setVideoTab] = useState<"lecture" | "homework_solution">(() =>
    lectureVideos.length === 0 && homeworkSolutionVideos.length > 0
      ? "homework_solution"
      : "lecture"
  );
  const [isDriveLoading, setIsDriveLoading] = useState<boolean>(true);
  const [selectedLectureIdx, setSelectedLectureIdx] = useState<number>(0);
  const [selectedSolutionIdx, setSelectedSolutionIdx] = useState<number>(0);

  // CUSTOM YOUTUBE PLAYER STATE & REFS
  const playerContainerRef = useRef<HTMLDivElement | null>(null);
  const ytHostRef = useRef<HTMLDivElement | null>(null);
  const ytPlayerRef = useRef<any>(null);
  const seekBarRef = useRef<HTMLDivElement | null>(null);
  const hideControlsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTapRef = useRef<{ time: number; side: "left" | "right" | "center" } | null>(null);
  const singleTapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seekFeedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [isPlayerReady, setIsPlayerReady] = useState<boolean>(false);
  const [isBuffering, setIsBuffering] = useState<boolean>(false);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [currentVideoTime, setCurrentVideoTime] = useState<number>(0);
  const [videoDuration, setVideoDuration] = useState<number>(0);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [showControls, setShowControls] = useState<boolean>(true);
  const [doubleTapFeedback, setDoubleTapFeedback] = useState<"left" | "right" | null>(null);

  // 60FPS POINTER SEEKING STATE
  const [isDraggingSeek, setIsDraggingSeek] = useState<boolean>(false);
  const [dragSeekTime, setDragSeekTime] = useState<number>(0);
  const isDraggingSeekRef = useRef<boolean>(false);
  const dragSeekTimeRef = useRef<number>(0);

  // TRỢ GIẢNG AI (VIDEO_QA) STATE & REFS
  const [isAiDrawerOpen, setIsAiDrawerOpen] = useState<boolean>(false);
  const [aiMessages, setAiMessages] = useState<VideoAiMessage[]>([]);
  const [aiInputText, setAiInputText] = useState<string>("");
  const [aiDraftImageBase64, setAiDraftImageBase64] = useState<string | null>(null);
  const [isAiLoading, setIsAiLoading] = useState<boolean>(false);
  const aiFileInputRef = useRef<HTMLInputElement | null>(null);
  const aiChatEndRef = useRef<HTMLDivElement | null>(null);

  // Tự động chọn tab Chữa BTVN nếu chưa có Video lý thuyết nhưng đã có Video chữa BTVN
  useEffect(() => {
    if (lectureVideos.length === 0 && homeworkSolutionVideos.length > 0) {
      setVideoTab("homework_solution");
    } else {
      setVideoTab("lecture");
    }
    setSelectedLectureIdx(0);
    setSelectedSolutionIdx(0);
    setIsDriveLoading(true);
    setIsPlayerReady(false);
    setIsBuffering(false);
    setCurrentVideoTime(0);
    setVideoDuration(0);
    setIsPlaying(false);
  }, [lesson?.id, lectureVideos.length, homeworkSolutionVideos.length]);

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
      const qId = String(quizItem.id || quizItem.quiz_id || "").trim().toLowerCase();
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

  const activeTabVideos = useMemo(() => {
    return videoTab === "lecture" ? lectureVideos : homeworkSolutionVideos;
  }, [videoTab, lectureVideos, homeworkSolutionVideos]);

  const currentPlayingVideo = useMemo(() => {
    if (videoTab === "lecture") {
      return lectureVideos[selectedLectureIdx] || lectureVideos[0] || null;
    } else {
      return homeworkSolutionVideos[selectedSolutionIdx] || homeworkSolutionVideos[0] || null;
    }
  }, [
    videoTab,
    lectureVideos,
    selectedLectureIdx,
    homeworkSolutionVideos,
    selectedSolutionIdx
  ]);

  const youtubeVideoId = useMemo(() => {
    return currentPlayingVideo?.url ? extractYouTubeVideoId(currentPlayingVideo.url) : null;
  }, [currentPlayingVideo?.url]);

  const fallbackEmbedUrl = useMemo(() => {
    if (!currentPlayingVideo?.url || youtubeVideoId) return "";
    return getFallbackEmbedVideoUrl(currentPlayingVideo.url);
  }, [currentPlayingVideo?.url, youtubeVideoId]);

  // QUẢN LÝ TỰ ẨN THANH ĐIỀU KHIỂN SAU 2.5 GIÂY KHÔNG DI CHUỘT / CHẠM
  const scheduleHideControls = useCallback((currentlyPlaying: boolean) => {
    if (hideControlsTimerRef.current) {
      clearTimeout(hideControlsTimerRef.current);
      hideControlsTimerRef.current = null;
    }
    if (!currentlyPlaying || isDraggingSeekRef.current) {
      setShowControls(true);
      return;
    }
    hideControlsTimerRef.current = setTimeout(() => {
      if (!isDraggingSeekRef.current) {
        setShowControls(false);
      }
    }, 2500);
  }, []);

  const revealControlsTemporarily = useCallback(() => {
    setShowControls(true);
    scheduleHideControls(isPlaying);
  }, [isPlaying, scheduleHideControls]);

  useEffect(() => {
    scheduleHideControls(isPlaying);
    return () => {
      if (hideControlsTimerRef.current) clearTimeout(hideControlsTimerRef.current);
    };
  }, [isPlaying, scheduleHideControls]);

  useEffect(() => {
    return () => {
      if (singleTapTimerRef.current) clearTimeout(singleTapTimerRef.current);
      if (seekFeedbackTimerRef.current) clearTimeout(seekFeedbackTimerRef.current);
    };
  }, []);

  // KHỞI TẠO & ĐỒNG BỘ CUSTOM YOUTUBE IFRAME API PLAYER (TẮT HOÀN TOÀN PHỤ ĐỀ CC)
  useEffect(() => {
    if (!youtubeVideoId) {
      if (ytPlayerRef.current) {
        try {
          ytPlayerRef.current.destroy();
        } catch {}
        ytPlayerRef.current = null;
      }
      if (ytHostRef.current) {
        ytHostRef.current.innerHTML = "";
      }
      setIsPlayerReady(false);
      setIsBuffering(false);
      return;
    }

    let cancelled = false;
    setIsPlayerReady(false);
    setIsBuffering(false);
    setIsPlaying(false);
    setCurrentVideoTime(0);
    setVideoDuration(0);
    setPlaybackRate(1);
    setShowControls(true);

    const disableCaptions = (targetPlayer: any) => {
      try {
        targetPlayer?.setOption?.("captions", "track", {});
        targetPlayer?.setOption?.("cc", "track", {});
        targetPlayer?.unloadModule?.("captions");
        targetPlayer?.unloadModule?.("cc");
      } catch {}
    };

    loadYouTubeIframeApi()
      .then((YT) => {
        if (cancelled || !ytHostRef.current || !YT?.Player) return;

        if (ytPlayerRef.current) {
          try {
            ytPlayerRef.current.destroy();
          } catch {}
          ytPlayerRef.current = null;
        }

        ytHostRef.current.innerHTML = "";
        const mountEl = document.createElement("div");
        mountEl.className = "w-full h-full";
        ytHostRef.current.appendChild(mountEl);

        const player = new YT.Player(mountEl, {
          host: "https://www.youtube-nocookie.com",
          videoId: youtubeVideoId,
          width: "100%",
          height: "100%",
          playerVars: {
            controls: 0,
            modestbranding: 1,
            rel: 0,
            iv_load_policy: 3,
            cc_load_policy: 0,
            disablekb: 1,
            playsinline: 1,
            fs: 0,
            origin: typeof window !== "undefined" ? window.location.origin : undefined
          },
          events: {
            onReady: (event: any) => {
              if (cancelled) return;
              disableCaptions(event.target);
              try {
                const iframe = event.target.getIframe?.();
                if (iframe) {
                  iframe.style.width = "100%";
                  iframe.style.height = "100%";
                  iframe.style.pointerEvents = "none";
                }
                const dur = Number(event.target.getDuration?.() || 0);
                if (dur > 0) setVideoDuration(dur);
                setIsMuted(Boolean(event.target.isMuted?.()));
              } catch {}
              setIsPlayerReady(true);
              setIsBuffering(false);
            },
            onApiChange: (event: any) => {
              if (cancelled) return;
              disableCaptions(event.target);
            },
            onStateChange: (event: any) => {
              if (cancelled) return;
              const state = event.data;
              const YTState = YT.PlayerState || {
                ENDED: 0,
                PLAYING: 1,
                PAUSED: 2,
                BUFFERING: 3
              };
              if (state === YTState.PLAYING) {
                disableCaptions(event.target);
                setIsPlaying(true);
                setIsPlayerReady(true);
                setIsBuffering(false);
                try {
                  const dur = Number(event.target.getDuration?.() || 0);
                  if (dur > 0) setVideoDuration(dur);
                } catch {}
              } else if (state === YTState.PAUSED || state === YTState.ENDED) {
                setIsPlaying(false);
                setIsBuffering(false);
                setShowControls(true);
              } else if (state === YTState.BUFFERING) {
                setIsBuffering(true);
              }
            }
          }
        });

        ytPlayerRef.current = player;
      })
      .catch(() => {
        if (!cancelled) {
          setIsPlayerReady(true);
          setIsBuffering(false);
        }
      });

    return () => {
      cancelled = true;
      if (ytPlayerRef.current) {
        try {
          ytPlayerRef.current.destroy();
        } catch {}
        ytPlayerRef.current = null;
      }
      if (ytHostRef.current) {
        ytHostRef.current.innerHTML = "";
      }
    };
  }, [youtubeVideoId]);

  // CẬP NHẬT THANH TIẾN ĐỘ VIDEO
  useEffect(() => {
    if (!youtubeVideoId) return;
    const timer = setInterval(() => {
      const player = ytPlayerRef.current;
      if (!player || isDraggingSeekRef.current) return;
      try {
        if (typeof player.getCurrentTime === "function") {
          const cur = Number(player.getCurrentTime() || 0);
          setCurrentVideoTime(cur);
        }
        if (typeof player.getDuration === "function") {
          const dur = Number(player.getDuration() || 0);
          if (dur > 0) setVideoDuration(dur);
        }
      } catch {}
    }, 250);

    return () => clearInterval(timer);
  }, [youtubeVideoId]);

  // LẮNG NGHE TRẠNG THÁI FULLSCREEN & MỞ KHÓA XOAY KHI THOÁT FULLSCREEN
  useEffect(() => {
    const handleFsChange = () => {
      const activeFs = Boolean(document.fullscreenElement);
      setIsFullscreen(activeFs);
      if (!activeFs) {
        try {
          (screen.orientation as any)?.unlock?.();
        } catch {}
      }
    };
    document.addEventListener("fullscreenchange", handleFsChange);
    return () => document.removeEventListener("fullscreenchange", handleFsChange);
  }, []);

  const togglePlayPause = useCallback(() => {
    const player = ytPlayerRef.current;
    if (!player) return;
    try {
      if (isPlaying) {
        player.pauseVideo?.();
      } else {
        player.playVideo?.();
      }
      revealControlsTemporarily();
    } catch {}
  }, [isPlaying, revealControlsTemporarily]);

  const seekByDelta = useCallback(
    (deltaSeconds: number) => {
      const player = ytPlayerRef.current;
      if (!player || typeof player.getCurrentTime !== "function") return;
      try {
        const cur = Number(player.getCurrentTime() || 0);
        const dur = Number(player.getDuration?.() || videoDuration || 0);
        const next = Math.max(0, dur > 0 ? Math.min(dur, cur + deltaSeconds) : cur + deltaSeconds);
        player.seekTo?.(next, true);
        setCurrentVideoTime(next);
        revealControlsTemporarily();
      } catch {}
    },
    [videoDuration, revealControlsTemporarily]
  );

  // HỖ TRỢ CHẠM ĐÚP NỬA TRÁI / PHẢI MÀN HÌNH VIDEO ĐỂ TUA -10s / +10s
  const handleVideoSurfaceClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const rect = e.currentTarget.getBoundingClientRect();
      const relX = rect.width > 0 ? (e.clientX - rect.left) / rect.width : 0.5;
      const side: "left" | "right" | "center" =
        relX < 0.35 ? "left" : relX > 0.65 ? "right" : "center";

      if (side === "center") {
        if (singleTapTimerRef.current) {
          clearTimeout(singleTapTimerRef.current);
          singleTapTimerRef.current = null;
        }
        lastTapRef.current = null;
        togglePlayPause();
        return;
      }

      const now = Date.now();
      const prev = lastTapRef.current;
      if (prev && prev.side === side && now - prev.time < 280) {
        if (singleTapTimerRef.current) {
          clearTimeout(singleTapTimerRef.current);
          singleTapTimerRef.current = null;
        }
        lastTapRef.current = null;
        seekByDelta(side === "left" ? -10 : 10);
        setDoubleTapFeedback(side);
        if (seekFeedbackTimerRef.current) clearTimeout(seekFeedbackTimerRef.current);
        seekFeedbackTimerRef.current = setTimeout(() => {
          setDoubleTapFeedback(null);
        }, 550);
        return;
      }

      lastTapRef.current = { time: now, side };
      if (singleTapTimerRef.current) clearTimeout(singleTapTimerRef.current);
      singleTapTimerRef.current = setTimeout(() => {
        lastTapRef.current = null;
        togglePlayPause();
      }, 240);
    },
    [togglePlayPause, seekByDelta]
  );

  // THANH TUA CẢM ỨNG MƯỢT 60FPS (CHỈ GỌI seekTo 1 LẦN KHI NHẢ TAY)
  const calcSeekTimeFromClientX = useCallback(
    (clientX: number) => {
      const bar = seekBarRef.current;
      if (!bar || videoDuration <= 0) return 0;
      const rect = bar.getBoundingClientRect();
      if (rect.width <= 0) return 0;
      const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
      return ratio * videoDuration;
    },
    [videoDuration]
  );

  const handleSeekPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (videoDuration <= 0) return;
      e.stopPropagation();
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {}
      const nextTime = calcSeekTimeFromClientX(e.clientX);
      isDraggingSeekRef.current = true;
      dragSeekTimeRef.current = nextTime;
      setIsDraggingSeek(true);
      setDragSeekTime(nextTime);
      setShowControls(true);
      if (hideControlsTimerRef.current) {
        clearTimeout(hideControlsTimerRef.current);
        hideControlsTimerRef.current = null;
      }
    },
    [videoDuration, calcSeekTimeFromClientX]
  );

  const handleSeekPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!isDraggingSeekRef.current) return;
      e.stopPropagation();
      const nextTime = calcSeekTimeFromClientX(e.clientX);
      dragSeekTimeRef.current = nextTime;
      setDragSeekTime(nextTime);
    },
    [calcSeekTimeFromClientX]
  );

  const finishSeekDrag = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!isDraggingSeekRef.current) return;
      e.stopPropagation();
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {}
      const finalTime =
        e.type === "pointercancel"
          ? dragSeekTimeRef.current
          : calcSeekTimeFromClientX(e.clientX);

      isDraggingSeekRef.current = false;
      setIsDraggingSeek(false);
      setCurrentVideoTime(finalTime);

      const player = ytPlayerRef.current;
      if (player && typeof player.seekTo === "function") {
        try {
          player.seekTo(finalTime, true);
        } catch {}
      }
      scheduleHideControls(isPlaying);
    },
    [calcSeekTimeFromClientX, isPlaying, scheduleHideControls]
  );

  const toggleMute = useCallback(() => {
    const player = ytPlayerRef.current;
    if (!player) return;
    try {
      if (isMuted) {
        player.unMute?.();
        setIsMuted(false);
      } else {
        player.mute?.();
        setIsMuted(true);
      }
      revealControlsTemporarily();
    } catch {}
  }, [isMuted, revealControlsTemporarily]);

  const cyclePlaybackRate = useCallback(() => {
    const idx = PLAYBACK_SPEEDS.indexOf(playbackRate as (typeof PLAYBACK_SPEEDS)[number]);
    const nextRate = PLAYBACK_SPEEDS[(idx + 1) % PLAYBACK_SPEEDS.length];
    setPlaybackRate(nextRate);
    try {
      ytPlayerRef.current?.setPlaybackRate?.(nextRate);
    } catch {}
    revealControlsTemporarily();
  }, [playbackRate, revealControlsTemporarily]);

  const toggleFullscreen = useCallback(async () => {
    const container = playerContainerRef.current;
    if (!container) return;
    try {
      if (!document.fullscreenElement) {
        if (typeof container.requestFullscreen === "function") {
          await container.requestFullscreen();
        }
        try {
          await (screen.orientation as any)?.lock?.("landscape");
        } catch {}
      } else {
        await document.exitFullscreen();
        try {
          (screen.orientation as any)?.unlock?.();
        } catch {}
      }
    } catch {}
    revealControlsTemporarily();
  }, [revealControlsTemporarily]);

  // HỖ TRỢ DÁN ẢNH TRỰC TIẾP (CTRL + V) + TỰ ĐỘNG NÉN <= 1024px (JPEG 0.8)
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

    const timestampStr = formatSeconds(currentVideoTime);
    const attachedImg = aiDraftImageBase64;

    const userMsg: VideoAiMessage = {
      id: "vu-" + Date.now(),
      role: "user",
      text: promptText || "Nhờ Trợ giảng AI giải thích giúp đoạn bài giảng trong ảnh này.",
      imagePreview: attachedImg || undefined,
      timestampLabel: timestampStr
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
          videoTimestamp: timestampStr,
          questionText: `Học sinh đang xem video "${currentPlayingVideo?.title || lesson?.title || "Bài giảng"}" tại phút ${timestampStr}.`,
          messages: recentMessages.map((m) => ({
            role: m.role === "assistant" ? "model" : "user",
            text: m.text
          })),
          imageBase64: attachedImg || undefined,
          imageMimeType: "image/jpeg"
        })
      });

      let replyText = "Trợ giảng AI đang tạm bận, em vui lòng thử gửi lại sau vài giây nhé.";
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
          text: "Không thể kết nối tới Trợ giảng AI lúc này. Em kiểm tra lại mạng và thử lại nhé."
        }
      ]);
    } finally {
      setIsAiLoading(false);
    }
  };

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
    lectureFiles.length + handwrittenNotes.length + extraResources.length;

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
      />
    );
  }

  const totalHomeworkCount = quizHomeworks.length + driveHomeworks.length;
  const totalTestCount = quizTests.length + driveTests.length;
  const displayedTime = isDraggingSeek ? dragSeekTime : currentVideoTime;
  const progressPercent =
    videoDuration > 0 ? Math.min(100, Math.max(0, (displayedTime / videoDuration) * 100)) : 0;
  const controlsVisible = showControls || !isPlaying || isDraggingSeek;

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
          <h1 className="text-base sm:text-lg font-bold text-slate-900 truncate">
            {lesson?.title || "Chi tiết bài học"}
          </h1>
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

      {/* 2. KHÔNG GIAN HỌC TẬP CHÍNH (2 CỘT: TRÁI 8 - PHẢI 4) */}
      <main className="flex-1 overflow-y-auto custom-scrollbar p-3.5 sm:p-5 lg:p-6">
        <div className="max-w-6xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-5 lg:gap-6 items-start">
          {/* CỘT TRÁI (8 CỘT): VIDEO BÀI GIẢNG & THÔNG TIN BUỔI HỌC */}
          <div className="lg:col-span-8 space-y-4 text-left">
            <div className="bg-white p-1 rounded-xl border border-slate-200/90 flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setVideoTab("lecture");
                  setIsDriveLoading(true);
                }}
                className={`flex-1 py-2 px-3 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-2 cursor-pointer ${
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
                onClick={() => {
                  setVideoTab("homework_solution");
                  setIsDriveLoading(true);
                }}
                className={`flex-1 py-2 px-3 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-2 cursor-pointer ${
                  videoTab === "homework_solution"
                    ? "bg-[#1D4ED8] text-white"
                    : "bg-white text-slate-600 hover:bg-[#F8FAFC] hover:text-slate-900"
                }`}
              >
                <PenTool className="w-3.5 h-3.5" />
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

            {/* KHUNG VIDEO: CUSTOM YOUTUBE PLAYER (SCALE 1.24 + CỤM 3 NÚT TRUNG TÂM + TẮT CC) */}
            {youtubeVideoId ? (
              <div className="space-y-2">
                <div
                  ref={playerContainerRef}
                  onMouseMove={revealControlsTemporarily}
                  onMouseEnter={revealControlsTemporarily}
                  onTouchStart={revealControlsTemporarily}
                  className="bg-black rounded-xl overflow-hidden relative select-none aspect-video w-full"
                >
                  {/* Vùng gắn YouTube IFrame API (scale 1.24 cắt sạch 100% tiêu đề/avatar trên & link dưới) */}
                  <div
                    ref={ytHostRef}
                    className="absolute inset-0 w-full h-full pointer-events-none scale-[1.24] origin-center"
                  />

                  {/* Thanh nạp siêu mảnh ở mép trên khi đang buffering sau khi đã onReady */}
                  {isPlayerReady && isBuffering && (
                    <div className="absolute top-0 inset-x-0 h-0.5 bg-[#1D4ED8] animate-pulse z-30 pointer-events-none" />
                  )}

                  {/* Trạng thái chuẩn bị 1 lần duy nhất trước khi onReady (nền đen sạch, không spinner giữa) */}
                  {!isPlayerReady && (
                    <div className="absolute inset-0 z-20 bg-black flex items-center justify-center pointer-events-none">
                      <span className="text-xs font-medium text-white/75 tracking-wide">
                        Đang kết nối bài giảng...
                      </span>
                    </div>
                  )}

                  {/* Lớp phủ tương tác Play/Pause & Chạm đúp nửa trái/phải để tua -10s/+10s */}
                  <div
                    onClick={handleVideoSurfaceClick}
                    className="absolute inset-0 z-10 cursor-pointer flex items-center justify-center"
                  >
                    {/* Cụm 3 nút điều khiển trung tâm: [-10s] [Play/Pause] [+10s] */}
                    {isPlayerReady && (
                      <div
                        onClick={(e) => e.stopPropagation()}
                        className={`flex items-center gap-5 sm:gap-7 z-20 transition-opacity duration-200 ${
                          controlsVisible
                            ? "opacity-100 pointer-events-auto"
                            : "opacity-0 pointer-events-none"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => seekByDelta(-10)}
                          className="w-10 h-10 sm:w-11 sm:h-11 rounded-full bg-black/50 hover:bg-black/70 active:scale-95 text-white border border-white/20 backdrop-blur-xs flex flex-col items-center justify-center transition cursor-pointer"
                          title="Tua lùi 10 giây"
                        >
                          <RotateCcw className="w-4 h-4" />
                          <span className="text-[9px] font-bold leading-none mt-0.5">10s</span>
                        </button>

                        <button
                          type="button"
                          onClick={togglePlayPause}
                          className="w-12 h-12 sm:w-14 sm:h-14 rounded-full bg-[#1D4ED8]/90 hover:bg-[#1D4ED8] active:scale-95 text-white shadow-md flex items-center justify-center transition cursor-pointer"
                          title={isPlaying ? "Tạm dừng" : "Phát tiếp"}
                        >
                          {isPlaying ? (
                            <Pause className="w-5 h-5 sm:w-6 sm:h-6 fill-white" />
                          ) : (
                            <Play className="w-5 h-5 sm:w-6 sm:h-6 fill-white ml-0.5" />
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={() => seekByDelta(10)}
                          className="w-10 h-10 sm:w-11 sm:h-11 rounded-full bg-black/50 hover:bg-black/70 active:scale-95 text-white border border-white/20 backdrop-blur-xs flex flex-col items-center justify-center transition cursor-pointer"
                          title="Tua tiến 10 giây"
                        >
                          <RotateCw className="w-4 h-4" />
                          <span className="text-[9px] font-bold leading-none mt-0.5">10s</span>
                        </button>
                      </div>
                    )}

                    {/* Phản hồi chạm đúp tua nhanh nửa trái / phải */}
                    {doubleTapFeedback === "left" && (
                      <div className="absolute left-6 sm:left-10 px-2.5 py-1 rounded-full bg-black/65 text-white text-xs font-semibold flex items-center gap-1 pointer-events-none">
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>-10s</span>
                      </div>
                    )}
                    {doubleTapFeedback === "right" && (
                      <div className="absolute right-6 sm:right-10 px-2.5 py-1 rounded-full bg-black/65 text-white text-xs font-semibold flex items-center gap-1 pointer-events-none">
                        <span>+10s</span>
                        <RotateCw className="w-3.5 h-3.5" />
                      </div>
                    )}
                  </div>

                  {/* Thanh điều khiển Custom ở đáy (tinh gọn, thoáng rộng để kéo thanh tua) */}
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className={`absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/90 via-black/55 to-transparent px-2.5 sm:px-3.5 pb-2 pt-3 transition-opacity duration-200 ${
                      controlsVisible
                        ? "opacity-100 pointer-events-auto"
                        : "opacity-0 pointer-events-none"
                    }`}
                  >
                    {/* Thanh tua cảm ứng mượt 60fps: vùng chạm py-2.5 + touch-none, vạch mảnh h-1 */}
                    <div
                      ref={seekBarRef}
                      onPointerDown={handleSeekPointerDown}
                      onPointerMove={handleSeekPointerMove}
                      onPointerUp={finishSeekDrag}
                      onPointerCancel={finishSeekDrag}
                      role="slider"
                      aria-label="Tiến độ video"
                      aria-valuemin={0}
                      aria-valuemax={Math.floor(videoDuration)}
                      aria-valuenow={Math.floor(displayedTime)}
                      className="py-2.5 cursor-pointer touch-none flex items-center"
                    >
                      <div className="w-full h-1 bg-white/30 rounded-full relative">
                        <div
                          className="h-full bg-[#1D4ED8] rounded-full"
                          style={{ width: `${progressPercent}%` }}
                        />
                        <div
                          className={`absolute top-1/2 -translate-y-1/2 -translate-x-1/2 rounded-full bg-[#1D4ED8] border-2 border-white transition-transform ${
                            isDraggingSeek ? "w-3.5 h-3.5 scale-110" : "w-2.5 h-2.5"
                          }`}
                          style={{ left: `${progressPercent}%` }}
                        />
                      </div>
                    </div>

                    {/* Hàng nút đáy rút gọn tinh tế */}
                    <div className="flex items-center justify-between gap-2 text-white">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <button
                          type="button"
                          onClick={togglePlayPause}
                          className="p-1.5 rounded-lg hover:bg-white/15 active:bg-white/20 transition cursor-pointer shrink-0"
                          title={isPlaying ? "Tạm dừng" : "Phát tiếp"}
                        >
                          {isPlaying ? (
                            <Pause className="w-4 h-4 fill-white" />
                          ) : (
                            <Play className="w-4 h-4 fill-white" />
                          )}
                        </button>

                        <span className="text-[11px] font-medium tabular-nums text-white/90 truncate">
                          {formatSeconds(displayedTime)} / {formatSeconds(videoDuration)}
                        </span>
                      </div>

                      <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={toggleMute}
                          className="hidden sm:flex p-1.5 rounded-lg hover:bg-white/15 transition cursor-pointer shrink-0"
                          title={isMuted ? "Bật tiếng" : "Tắt tiếng"}
                        >
                          {isMuted ? (
                            <VolumeX className="w-4 h-4" />
                          ) : (
                            <Volume2 className="w-4 h-4" />
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={cyclePlaybackRate}
                          className="px-2 py-1 rounded-md bg-white/15 hover:bg-white/25 text-[11px] font-semibold tabular-nums transition cursor-pointer"
                          title="Đổi tốc độ phát"
                        >
                          {playbackRate}x
                        </button>

                        <button
                          type="button"
                          onClick={() => setIsAiDrawerOpen(true)}
                          className="px-2 py-1 rounded-md bg-[#1D4ED8] hover:bg-blue-700 text-white text-[11px] font-semibold transition flex items-center gap-1 cursor-pointer"
                          title="Mở Trợ giảng AI để gửi ảnh bài giảng và hỏi đáp"
                        >
                          <Sparkles className="w-3.5 h-3.5" />
                          <span>Hỏi AI</span>
                        </button>

                        <button
                          type="button"
                          onClick={toggleFullscreen}
                          className="p-1.5 rounded-lg hover:bg-white/15 active:bg-white/20 transition cursor-pointer"
                          title={isFullscreen ? "Thoát toàn màn hình" : "Toàn màn hình"}
                        >
                          {isFullscreen ? (
                            <Minimize className="w-4 h-4" />
                          ) : (
                            <Maximize className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Thanh trạng thái nhỏ gọn ngay dưới khung video */}
                <div className="flex flex-wrap items-center justify-between gap-2 px-1">
                  <span className="text-[11px] text-slate-500 font-medium">
                    Mốc{" "}
                    <span className="font-semibold text-slate-700 tabular-nums">
                      {formatSeconds(displayedTime)}
                    </span>{" "}
                    • Chạm đúp 2 bên để tua ±10s
                  </span>
                  <button
                    type="button"
                    onClick={() => setIsAiDrawerOpen(true)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white hover:bg-blue-50/50 text-[#1D4ED8] border border-slate-200/90 text-xs font-semibold transition cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Hỏi Gia sư AI</span>
                  </button>
                </div>
              </div>
            ) : fallbackEmbedUrl ? (
              <div className="space-y-2">
                <div className="bg-black rounded-xl overflow-hidden aspect-video w-full relative flex items-center justify-center">
                  {isDriveLoading && (
                    <div className="absolute inset-0 bg-black flex items-center justify-center text-white/75 z-10 pointer-events-none">
                      <span className="text-xs font-medium">Đang kết nối bài giảng...</span>
                    </div>
                  )}
                  <iframe
                    src={fallbackEmbedUrl}
                    className="w-full h-full border-0"
                    allowFullScreen
                    onLoad={() => setIsDriveLoading(false)}
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                    title={currentPlayingVideo?.title || "Video bài học"}
                  />
                </div>

                <div className="flex items-center justify-end px-1">
                  <button
                    type="button"
                    onClick={() => setIsAiDrawerOpen(true)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white hover:bg-blue-50/50 text-[#1D4ED8] border border-slate-200/90 text-xs font-semibold transition cursor-pointer"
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
                <div className="min-w-0">
                  <h3 className="font-semibold text-sm text-slate-800">
                    {videoTab === "lecture"
                      ? "Chưa có video bài giảng lý thuyết"
                      : "Chưa có video chữa chi tiết bài tập về nhà"}
                  </h3>
                  <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                    {videoTab === "lecture"
                      ? "Nội dung video đang được giáo viên cập nhật. Bạn có thể xem tài liệu hoặc làm bài tập ở cột bên phải."
                      : "Video chữa chi tiết BTVN sẽ hiển thị tại đây ngay khi giáo viên đăng tải."}
                  </p>
                </div>
              </div>
            )}

            {activeTabVideos.length > 1 && (
              <div className="bg-white p-3.5 rounded-xl border border-slate-200/90 space-y-2">
                <h4 className="text-[10px] font-bold uppercase text-slate-400 tracking-wider flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5 text-slate-400" /> Danh sách các phần video (
                  {activeTabVideos.length})
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {activeTabVideos.map((vid, idx) => {
                    const isSelected =
                      (videoTab === "lecture" ? selectedLectureIdx : selectedSolutionIdx) === idx;
                    return (
                      <button
                        key={vid.id || idx}
                        type="button"
                        onClick={() => {
                          setIsDriveLoading(true);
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

                {currentPlayingVideo?.url && !youtubeVideoId && (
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

          {/* CỘT PHẢI (4 CỘT): 3 KHỐI TỐI GIẢN (BTVN, ĐỀ KT ĐỊNH KỲ, TÀI LIỆU HỌC TẬP) */}
          <div className="lg:col-span-4 space-y-4 text-left">
            {/* KHỐI 1: BÀI TẬP VỀ NHÀ (TÁCH RÕ 2 LOẠI: ĐỀ TRỰC TUYẾN/OMR & FILE TẢI VỀ) */}
            <div className="bg-white p-3.5 sm:p-4 rounded-xl border border-slate-200/90 space-y-3">
              <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                <h3 className="text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
                  <PenTool className="w-3.5 h-3.5 text-[#1D4ED8]" /> Bài tập về nhà
                </h3>
                <span className="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-blue-50 text-[#1D4ED8]">
                  {totalHomeworkCount}
                </span>
              </div>

              {totalHomeworkCount === 0 ? (
                <p className="text-center text-slate-400 text-xs py-3 font-normal italic">
                  Chưa có bài tập về nhà cho bài học này.
                </p>
              ) : (
                <div className="space-y-3">
                  {/* Loại 1: Đề làm trực tuyến / Phiếu OMR */}
                  {quizHomeworks.length > 0 && (
                    <div className="space-y-2">
                      {driveHomeworks.length > 0 && (
                        <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                          Đề làm trực tuyến / Phiếu OMR
                        </p>
                      )}
                      {quizHomeworks.map((hw: any, idx: number) => {
                        const bestHwAttempt = findBestAttemptForQuizItem(hw);
                        const isPaperDone =
                          bestHwAttempt?.submission_type === "paper" ||
                          Boolean(bestHwAttempt?.paper_scan_url) ||
                          Boolean(bestHwAttempt?.omr_raw_data);

                        return (
                          <div
                            key={hw.id || idx}
                            className="p-3 rounded-xl border border-slate-200/90 bg-[#F8FAFC] hover:bg-white transition-all space-y-2"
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
                                  {bestHwAttempt ? "Làm lại BTVN" : "Bắt đầu làm BTVN"}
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
                                  <span>Quét phiếu giấy</span>
                                </button>
                              </div>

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

                  {/* Loại 2: File đề BTVN tải về (PDF / Drive) */}
                  {driveHomeworks.length > 0 && (
                    <div className="space-y-1.5">
                      {quizHomeworks.length > 0 && (
                        <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                          File đề BTVN tải về
                        </p>
                      )}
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
                </div>
              )}
            </div>

            {/* KHỐI 2: ĐỀ KIỂM TRA ĐỊNH KỲ (TÁCH RÕ 2 NHÓM: ĐỀ TRỰC TUYẾN & FILE TẢI VỀ) */}
            <div className="bg-white p-3.5 sm:p-4 rounded-xl border border-slate-200/90 space-y-3">
              <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                <h3 className="text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
                  <Award className="w-3.5 h-3.5 text-[#1D4ED8]" /> Đề kiểm tra định kỳ
                </h3>
                <span className="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-slate-100 text-slate-700">
                  {totalTestCount}
                </span>
              </div>

              {totalTestCount === 0 ? (
                <p className="text-center text-slate-400 text-xs py-3 font-normal italic">
                  Chưa có đề kiểm tra định kỳ.
                </p>
              ) : (
                <div className="space-y-3">
                  {/* Nhóm 1: Đề kiểm tra làm trực tuyến */}
                  {quizTests.length > 0 && (
                    <div className="space-y-2">
                      {driveTests.length > 0 && (
                        <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                          Đề kiểm tra làm trực tuyến
                        </p>
                      )}
                      {quizTests.map((test: any, idx: number) => {
                        const bestTestAttempt = findBestAttemptForQuizItem(test);
                        const isPaperDone =
                          bestTestAttempt?.submission_type === "paper" ||
                          Boolean(bestTestAttempt?.paper_scan_url) ||
                          Boolean(bestTestAttempt?.omr_raw_data);

                        return (
                          <div
                            key={test.id || idx}
                            className="p-3 rounded-xl border border-slate-200/90 bg-[#F8FAFC] hover:bg-white transition-all space-y-2"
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
                                  {bestTestAttempt ? "Thi lại Đề KT" : "Vào phòng thi kiểm tra"}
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
                                  <span>Quét phiếu giấy</span>
                                </button>
                              </div>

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

                  {/* Nhóm 2: File đề kiểm tra tải về (PDF / Drive) */}
                  {driveTests.length > 0 && (
                    <div className="space-y-1.5">
                      {quizTests.length > 0 && (
                        <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                          File đề kiểm tra tải về
                        </p>
                      )}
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
                </div>
              )}
            </div>

            {/* KHỐI 3: TÀI LIỆU HỌC TẬP (GỘP GỌN BÀI GIẢNG LÝ THUYẾT + GHI CHÉP VIẾT TAY + TÀI LIỆU TĂNG CƯỜNG) */}
            <div className="bg-white p-3.5 sm:p-4 rounded-xl border border-slate-200/90 space-y-3">
              <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                <h3 className="text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
                  <FileText className="w-3.5 h-3.5 text-[#1D4ED8]" /> Tài liệu học tập
                </h3>
                <span className="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-slate-100 text-slate-700">
                  {totalLearningDocsCount}
                </span>
              </div>

              {totalLearningDocsCount === 0 ? (
                <p className="text-center text-slate-400 text-xs py-2 font-normal italic">
                  Chưa có tài liệu học tập đính kèm.
                </p>
              ) : (
                <div className="space-y-3">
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
                          className="py-2 px-2.5 bg-[#F8FAFC] hover:bg-blue-50/50 border border-slate-200/90 hover:border-blue-200 rounded-lg transition flex items-center justify-between gap-2 group text-left"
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
                          className="py-2 px-2.5 bg-[#F8FAFC] hover:bg-blue-50/50 border border-slate-200/90 hover:border-blue-200 rounded-lg transition flex items-center justify-between gap-2 group text-left"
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

                  {/* 3. Tài liệu tăng cường */}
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
                          className="py-2 px-2.5 bg-[#F8FAFC] hover:bg-blue-50/50 border border-slate-200/90 hover:border-blue-200 rounded-lg transition flex items-center justify-between gap-2 group text-left"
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
          </div>
        </div>
      </main>

      {/* 3. NGĂN CHAT TRỢ GIẢNG AI (BOTTOM-SHEET TRÊN MOBILE, GÓC DƯỚI PHẢI TRÊN DESKTOP) */}
      {isAiDrawerOpen && (
        <div className="fixed inset-x-2 bottom-2 h-[72vh] sm:inset-auto sm:bottom-4 sm:right-4 sm:w-[370px] sm:h-[480px] max-h-[85vh] z-[150] bg-white rounded-2xl border border-slate-200/90 shadow-lg flex flex-col overflow-hidden text-left">
          {/* Header ngăn chat AI */}
          <div className="bg-white border-b border-slate-200/90 px-3.5 py-2.5 flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <Sparkles className="w-4 h-4 text-[#1D4ED8] shrink-0" />
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-slate-900 leading-tight">
                  Trợ giảng AI
                </h3>
                <p className="text-[10px] text-slate-500 truncate">
                  Mốc video: {formatSeconds(displayedTime)} • Hỗ trợ dán hoặc tải ảnh
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setIsAiDrawerOpen(false)}
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition cursor-pointer shrink-0"
              title="Đóng Trợ giảng AI"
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
                  <span>Trợ giảng AI đang phân tích...</span>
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
                  <p className="text-[10px] text-slate-400">
                    Mốc {formatSeconds(displayedTime)} • Đã tối ưu dung lượng
                  </p>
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
