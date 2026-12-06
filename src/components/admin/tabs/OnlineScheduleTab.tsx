"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  Calendar,
  Clock,
  BookOpen,
  Link2,
  Trash2,
  Plus,
  Users,
  Globe,
  Layers,
  Loader2,
  ExternalLink,
  CalendarDays
} from "lucide-react";
import { supabase as defaultSupabase } from "@/lib/supabaseClient";

interface OnlineScheduleTabProps {
  onlineSessions?: any[];
  setOnlineSessions?: React.Dispatch<React.SetStateAction<any[]>>;
  chapters?: any[];
  newSessionForm?: any;
  setNewSessionForm?: React.Dispatch<React.SetStateAction<any>>;
  handleCreateOnlineSession?: (e: React.FormEvent) => Promise<void> | void;
  handleDeleteSession?: (sessionId: string, sessionTitle: string) => Promise<void> | void;
  supabase?: any;
  showToast?: (msg: string, type?: "success" | "error") => void;
}

const DEFAULT_SHIFTS = [
  { id: "ca-1", name: "Ca 1", timeSlot: "08:00 - 09:30" },
  { id: "ca-2", name: "Ca 2", timeSlot: "09:45 - 11:15" },
  { id: "ca-3", name: "Ca 3", timeSlot: "13:30 - 15:00" },
  { id: "ca-4", name: "Ca 4", timeSlot: "15:15 - 16:45" },
  { id: "ca-5", name: "Ca 5", timeSlot: "17:30 - 19:00" },
  { id: "ca-6", name: "Ca 6", timeSlot: "19:30 - 21:00" },
  { id: "ca-7", name: "Ca 7", timeSlot: "21:00 - 23:00" }
];

const WEEKDAY_VI = [
  "Chủ Nhật",
  "Thứ Hai",
  "Thứ Ba",
  "Thứ Tư",
  "Thứ Năm",
  "Thứ Sáu",
  "Thứ Bảy"
];

const WEEKDAY_SHORT_VI = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"];

function getTodayIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function formatDisplayDateFromIso(isoDate: string): string {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}/.test(isoDate)) return "";
  const [y, m, d] = isoDate.slice(0, 10).split("-");
  if (!y || !m || !d) return "";
  return `${d}/${m}`;
}

function parseDateFromIsoOrDisplay(isoDate?: string, displayDate?: string): Date | null {
  if (isoDate && /^\d{4}-\d{2}-\d{2}/.test(String(isoDate).trim())) {
    const [y, m, d] = String(isoDate).trim().slice(0, 10).split("-").map(Number);
    if (y && m && d) {
      return new Date(y, m - 1, d);
    }
  }
  if (displayDate && /^\d{1,2}\/\d{1,2}/.test(String(displayDate).trim())) {
    const parts = String(displayDate).trim().split("/").map(Number);
    if (parts.length >= 2 && parts[0] && parts[1]) {
      const y = parts[2] || new Date().getFullYear();
      return new Date(y, parts[1] - 1, parts[0]);
    }
  }
  return null;
}

function formatFullVietnameseDatePreview(isoDate: string): string {
  const parsed = parseDateFromIsoOrDisplay(isoDate);
  if (!parsed) return "Chưa chọn ngày hợp lệ";
  const dow = WEEKDAY_VI[parsed.getDay()];
  const dd = String(parsed.getDate()).padStart(2, "0");
  const mm = String(parsed.getMonth() + 1).padStart(2, "0");
  const yyyy = parsed.getFullYear();
  return `${dow}, ngày ${dd}/${mm}/${yyyy}`;
}

function getWeekBounds(weekOffset: number): { start: Date; end: Date; labelRange: string } {
  const now = new Date();
  const dow = now.getDay();
  const diffToMonday = dow === 0 ? -6 : 1 - dow;
  const monday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + diffToMonday + weekOffset * 7,
    0,
    0,
    0,
    0
  );
  const sunday = new Date(
    monday.getFullYear(),
    monday.getMonth(),
    monday.getDate() + 6,
    23,
    59,
    59,
    999
  );
  const fmt = (dt: Date) =>
    `${String(dt.getDate()).padStart(2, "0")}/${String(dt.getMonth() + 1).padStart(2, "0")}`;
  return {
    start: monday,
    end: sunday,
    labelRange: `${fmt(monday)} — ${fmt(sunday)}`
  };
}

export default function OnlineScheduleTab({
  onlineSessions = [],
  setOnlineSessions,
  chapters = [],
  newSessionForm,
  setNewSessionForm,
  supabase,
  showToast
}: OnlineScheduleTabProps) {
  const sb = supabase || defaultSupabase;
  const safeChapters = Array.isArray(chapters) ? chapters : [];

  const [localSessions, setLocalSessions] = useState<any[]>(
    Array.isArray(onlineSessions) ? onlineSessions : []
  );
  const [selectedLessonId, setSelectedLessonId] = useState<string>("");
  const [title, setTitle] = useState<string>(newSessionForm?.title || "");
  const [isoDate, setIsoDate] = useState<string>(() => {
    const init = String(newSessionForm?.isoDate || "").trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(init) ? init : getTodayIsoDate();
  });
  const [shiftId, setShiftId] = useState<string>(newSessionForm?.shiftId || "ca-6");
  const [shiftName, setShiftName] = useState<string>(newSessionForm?.shiftName || "Ca 6");
  const [timeSlot, setTimeSlot] = useState<string>(
    newSessionForm?.timeSlot || "19:30 - 21:00"
  );
  const [customUrl, setCustomUrl] = useState<string>(
    newSessionForm?.meetingUrl && !String(newSessionForm.meetingUrl).startsWith("lesson://")
      ? String(newSessionForm.meetingUrl)
      : ""
  );
  const [audience, setAudience] = useState<"all" | "offline" | "online">(
    newSessionForm?.audience === "offline" || newSessionForm?.audience === "online"
      ? newSessionForm.audience
      : "all"
  );
  const [weekFilter, setWeekFilter] = useState<"two_weeks" | "this_week" | "next_week" | "all">(
    "two_weeks"
  );
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [inlineFeedback, setInlineFeedback] = useState<{
    message: string;
    type: "success" | "error";
  } | null>(null);

  // ĐỒNG BỘ TỪ PROPS XUỐNG LOCAL STATE AN TOÀN
  useEffect(() => {
    if (Array.isArray(onlineSessions)) {
      setLocalSessions(onlineSessions);
    }
  }, [onlineSessions]);

  // TẢI LỊCH TỪ SUPABASE NẾU CHƯA CÓ HOẶC ĐỒNG BỘ 2 CHIỀU REALTIME
  useEffect(() => {
    let active = true;

    const fetchSessionsLight = async () => {
      try {
        const { data, error } = await sb
          .from("sessions")
          .select(
            "id, title, date, isoDate, shiftId, shiftName, timeSlot, meetingUrl, audience, target_mode, room, created_at"
          )
          .order("isoDate", { ascending: true })
          .limit(60);

        if (!active || error || !Array.isArray(data)) return;
        setLocalSessions(data);
        if (setOnlineSessions) setOnlineSessions(data);
        if (typeof window !== "undefined") {
          try {
            localStorage.setItem("edunexus_online_sessions", JSON.stringify(data));
          } catch {}
        }
      } catch {}
    };

    if (!Array.isArray(onlineSessions) || onlineSessions.length === 0) {
      fetchSessionsLight();
    }

    const channel = sb
      .channel("admin-online-schedule-sync")
      .on("postgres_changes", { event: "*", schema: "public", table: "sessions" }, () => {
        fetchSessionsLight();
      })
      .subscribe();

    return () => {
      active = false;
      try {
        sb.removeChannel(channel);
      } catch {}
    };
  }, [sb]);

  // DANH SÁCH BÀI HỌC PHẲNG ĐỂ TRA CỨU NHANH
  const lessonLookup = useMemo(() => {
    const map = new Map<string, { id: string; title: string; chapterTitle: string }>();
    safeChapters.forEach((chap: any) => {
      const chapTitle = String(chap?.title || "Chương học");
      const lessonsList = Array.isArray(chap?.lessons) ? chap.lessons : [];
      lessonsList.forEach((les: any) => {
        if (les?.id) {
          map.set(String(les.id), {
            id: String(les.id),
            title: String(les.title || "Bài học"),
            chapterTitle: chapTitle
          });
        }
      });
    });
    return map;
  }, [safeChapters]);

  const notify = (msg: string, type: "success" | "error" = "success") => {
    if (showToast) {
      showToast(msg, type);
    } else {
      setInlineFeedback({ message: msg, type });
      setTimeout(() => setInlineFeedback(null), 3500);
    }
  };

  const handleSelectLesson = (lessonId: string) => {
    const prevLesson = selectedLessonId ? lessonLookup.get(selectedLessonId) : null;
    setSelectedLessonId(lessonId);

    if (lessonId) {
      const found = lessonLookup.get(lessonId);
      if (found) {
        setCustomUrl("");
        if (!title.trim() || (prevLesson && title.trim() === prevLesson.title)) {
          setTitle(found.title);
        }
      }
    }
  };

  const handleSelectShift = (sh: { id: string; name: string; timeSlot: string }) => {
    setShiftId(sh.id);
    setShiftName(sh.name);
    setTimeSlot(sh.timeSlot);
  };

  const handleSaveSession = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      notify("Vui lòng nhập tên buổi học hiển thị trên lịch!", "error");
      return;
    }

    const cleanIso = isoDate.trim() || getTodayIsoDate();
    const displayDate = formatDisplayDateFromIso(cleanIso) || "01/01";
    const cleanTimeSlot = timeSlot.trim() || "19:30 - 21:00";

    const selectedLesson = selectedLessonId ? lessonLookup.get(selectedLessonId) : null;
    const finalMeetingUrl = selectedLesson
      ? `lesson://${selectedLesson.id}`
      : customUrl.trim();
    const finalRoom = selectedLesson
      ? selectedLesson.title
      : audience === "offline"
        ? "Lớp trực tiếp TCT"
        : customUrl.trim()
          ? "Zoom / Google Meet"
          : "Phòng học TCT";

    const nowIso = new Date().toISOString();
    const payload = {
      id: "sess-" + Date.now(),
      title: cleanTitle,
      date: displayDate,
      isoDate: cleanIso,
      shiftId: shiftId || "custom",
      shiftName: shiftName || "Ca học",
      timeSlot: cleanTimeSlot,
      meetingUrl: finalMeetingUrl,
      audience: audience,
      target_mode: audience,
      room: finalRoom,
      created_at: nowIso,
      createdAt: nowIso
    };

    setIsSubmitting(true);
    try {
      const { error } = await sb.from("sessions").upsert(payload);
      if (error) {
        notify("Lỗi lưu lịch lên Supabase: " + error.message, "error");
        setIsSubmitting(false);
        return;
      }

      const updatedList = [...localSessions, payload].sort((a, b) =>
        String(a?.isoDate || "").localeCompare(String(b?.isoDate || ""))
      );
      setLocalSessions(updatedList);
      if (setOnlineSessions) setOnlineSessions(updatedList);

      if (typeof window !== "undefined") {
        try {
          localStorage.setItem("edunexus_online_sessions", JSON.stringify(updatedList));
          window.dispatchEvent(new Event("storage"));
        } catch {}
      }

      if (setNewSessionForm) {
        setNewSessionForm((prev: any) => ({
          ...(prev || {}),
          title: "",
          isoDate: cleanIso,
          displayDate,
          timeSlot: cleanTimeSlot,
          meetingUrl: "",
          audience
        }));
      }

      setTitle("");
      setSelectedLessonId("");
      setCustomUrl("");
      notify(`Đã xuất bản lịch học (${displayDate} • ${cleanTimeSlot})!`, "success");
    } catch (err: any) {
      notify("Không thể lưu lịch học: " + (err?.message || "Lỗi kết nối"), "error");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRemoveSession = async (sessionId: string, sessionTitle: string) => {
    if (!confirm(`Xác nhận xóa buổi học "${sessionTitle}" khỏi lịch?`)) return;

    setDeletingId(sessionId);
    try {
      const { error } = await sb.from("sessions").delete().eq("id", sessionId);
      if (error) {
        notify("Lỗi xóa lịch trên Supabase: " + error.message, "error");
        setDeletingId(null);
        return;
      }

      const updatedList = localSessions.filter((s) => String(s?.id) !== String(sessionId));
      setLocalSessions(updatedList);
      if (setOnlineSessions) setOnlineSessions(updatedList);

      if (typeof window !== "undefined") {
        try {
          localStorage.setItem("edunexus_online_sessions", JSON.stringify(updatedList));
          window.dispatchEvent(new Event("storage"));
        } catch {}
      }

      notify(`Đã xóa buổi học "${sessionTitle}".`, "success");
    } catch (err: any) {
      notify("Lỗi khi xóa buổi học: " + (err?.message || "Thử lại"), "error");
    } finally {
      setDeletingId(null);
    }
  };

  // PHÂN NHÓM TUẦN NÀY / TUẦN SAU / KHÁC
  const thisWeekBounds = useMemo(() => getWeekBounds(0), []);
  const nextWeekBounds = useMemo(() => getWeekBounds(1), []);

  const groupedSessions = useMemo(() => {
    const safeList = Array.isArray(localSessions) ? [...localSessions] : [];
    safeList.sort((a, b) => {
      const dA = parseDateFromIsoOrDisplay(a?.isoDate, a?.date)?.getTime() || 0;
      const dB = parseDateFromIsoOrDisplay(b?.isoDate, b?.date)?.getTime() || 0;
      if (dA !== dB) return dA - dB;
      return String(a?.timeSlot || "").localeCompare(String(b?.timeSlot || ""));
    });

    const thisWeek: any[] = [];
    const nextWeek: any[] = [];
    const others: any[] = [];

    safeList.forEach((sess) => {
      const dt = parseDateFromIsoOrDisplay(sess?.isoDate, sess?.date);
      if (!dt) {
        others.push(sess);
        return;
      }
      const ts = dt.getTime();
      if (ts >= thisWeekBounds.start.getTime() && ts <= thisWeekBounds.end.getTime()) {
        thisWeek.push(sess);
      } else if (ts >= nextWeekBounds.start.getTime() && ts <= nextWeekBounds.end.getTime()) {
        nextWeek.push(sess);
      } else {
        others.push(sess);
      }
    });

    return { thisWeek, nextWeek, others, total: safeList.length };
  }, [localSessions, thisWeekBounds, nextWeekBounds]);

  const renderSessionRow = (sess: any, idx: number) => {
    const dt = parseDateFromIsoOrDisplay(sess?.isoDate, sess?.date);
    const dowShort = dt ? WEEKDAY_SHORT_VI[dt.getDay()] : "--";
    const displayDate =
      sess?.date || (sess?.isoDate ? formatDisplayDateFromIso(sess.isoDate) : "--/--");
    const urlStr = String(sess?.meetingUrl || "").trim();
    const isLessonLink = urlStr.startsWith("lesson://");
    const linkedLessonId = isLessonLink ? urlStr.replace("lesson://", "").trim() : "";
    const linkedLesson = linkedLessonId ? lessonLookup.get(linkedLessonId) : null;

    const modeRaw = String(sess?.target_mode || sess?.audience || "all").toLowerCase();
    const isOffline = modeRaw === "offline";
    const isOnline = modeRaw === "online";

    return (
      <div
        key={sess?.id || idx}
        className="p-3 bg-white hover:bg-[#F8FAFC] border border-slate-200/90 rounded-xl transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-3"
      >
        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2.5 min-w-0 flex-1">
          {/* NGÀY & THỨ */}
          <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[#F8FAFC] border border-slate-200/90 text-xs font-semibold text-slate-800 whitespace-nowrap shrink-0 tabular-nums">
            <span className="text-[#1D4ED8]">{dowShort}</span>
            <span className="text-slate-300">•</span>
            <span>{displayDate}</span>
          </span>

          {/* GIỜ HỌC */}
          <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-blue-50/70 border border-blue-200/80 text-[11px] font-semibold text-[#1D4ED8] whitespace-nowrap shrink-0 tabular-nums">
            <Clock className="w-3 h-3" />
            <span>{sess?.timeSlot || "Chưa rõ giờ"}</span>
          </span>

          {/* TÊN BUỔI HỌC + LIÊN KẾT */}
          <div className="min-w-0 flex-1">
            <p className="text-xs sm:text-[13px] font-bold text-slate-900 truncate">
              {sess?.title || "Buổi học"}
            </p>
            <div className="flex flex-wrap items-center gap-1.5 mt-1">
              {isLessonLink ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200 text-[11px] font-semibold max-w-full truncate">
                  <BookOpen className="w-3 h-3 shrink-0" />
                  <span className="truncate">
                    {linkedLesson?.title || sess?.room || "Bài học liên kết"}
                  </span>
                </span>
              ) : urlStr ? (
                <a
                  href={urlStr}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#F8FAFC] hover:bg-blue-50 text-[#1D4ED8] border border-slate-200/90 text-[11px] font-semibold max-w-[220px] truncate"
                >
                  <ExternalLink className="w-3 h-3 shrink-0" />
                  <span className="truncate">{sess?.room || "Link phòng học"}</span>
                </a>
              ) : (
                <span className="text-[11px] text-slate-400">
                  {sess?.room || "Không gắn link"}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* BADGE ĐỐI TƯỢNG + NÚT XÓA */}
        <div className="flex items-center justify-end gap-2 shrink-0">
          {isOffline ? (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#F8FAFC] text-slate-700 border border-slate-200/90 text-[11px] font-semibold whitespace-nowrap">
              <Users className="w-3 h-3 text-slate-500" />
              Offline
            </span>
          ) : isOnline ? (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-blue-50 text-[#1D4ED8] border border-blue-200 text-[11px] font-semibold whitespace-nowrap">
              <Globe className="w-3 h-3" />
              Online
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 border border-slate-200/90 text-[11px] font-semibold whitespace-nowrap">
              <Layers className="w-3 h-3 text-slate-500" />
              Cả 2
            </span>
          )}

          <button
            type="button"
            disabled={deletingId === sess?.id}
            onClick={() => handleRemoveSession(String(sess?.id), String(sess?.title || "Buổi học"))}
            className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 border border-transparent hover:border-rose-200 transition-colors cursor-pointer disabled:opacity-50"
            title="Xóa buổi học"
          >
            {deletingId === sess?.id ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Trash2 className="w-3.5 h-3.5" />
            )}
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="max-w-7xl mx-auto space-y-5 font-sans antialiased text-left">
      {inlineFeedback && (
        <div
          className={
            "px-4 py-2.5 rounded-xl border text-xs font-semibold " +
            (inlineFeedback.type === "success"
              ? "bg-emerald-50 border-emerald-200 text-emerald-800"
              : "bg-rose-50 border-rose-200 text-rose-800")
          }
        >
          {inlineFeedback.message}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* CỘT TRÁI: FORM THIẾT LẬP LỊCH BUỔI HỌC */}
        <form
          onSubmit={handleSaveSession}
          className="lg:col-span-5 bg-white border border-slate-200/90 rounded-xl p-5 space-y-4"
        >
          <div className="pb-3 border-b border-slate-100 flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-blue-50 text-[#1D4ED8] flex items-center justify-center border border-blue-200/70">
                <Calendar className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-sm font-bold text-slate-900">Thiết lập lịch buổi học</h2>
                <p className="text-[11px] text-slate-500">
                  Đồng bộ trực tiếp lên Thời khóa biểu học viên
                </p>
              </div>
            </div>
          </div>

          {/* 1. CHỌN NHANH BÀI HỌC LIÊN KẾT */}
          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-slate-700">
              Chọn nhanh Bài học liên kết (tùy chọn)
            </label>
            <select
              value={selectedLessonId}
              onChange={(e) => handleSelectLesson(e.target.value)}
              className="w-full px-3 py-2 bg-[#F8FAFC] border border-slate-200/90 rounded-lg text-xs font-medium text-slate-800 outline-none focus:bg-white focus:border-[#1D4ED8] transition-colors cursor-pointer"
            >
              <option value="">— Không liên kết bài học (dùng link ngoài hoặc lịch trực tiếp) —</option>
              {safeChapters.map((chap: any, cIdx: number) => {
                const lessonsList = Array.isArray(chap?.lessons) ? chap.lessons : [];
                if (lessonsList.length === 0) return null;
                return (
                  <optgroup key={chap?.id || cIdx} label={chap?.title || `Chương ${cIdx + 1}`}>
                    {lessonsList.map((les: any, lIdx: number) => (
                      <option key={les?.id || lIdx} value={String(les?.id || "")}>
                        {les?.title || `Bài học ${lIdx + 1}`}
                      </option>
                    ))}
                  </optgroup>
                );
              })}
            </select>

            {selectedLessonId ? (
              <p className="text-[11px] text-emerald-700 font-medium flex items-center gap-1">
                <BookOpen className="w-3 h-3 shrink-0" />
                <span>
                  Học viên bấm vào lịch sẽ mở thẳng bài học này (<code>lesson://{selectedLessonId}</code>)
                </span>
              </p>
            ) : (
              <div className="relative pt-1">
                <Link2 className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 mt-0.5 pointer-events-none" />
                <input
                  type="text"
                  value={customUrl}
                  onChange={(e) => setCustomUrl(e.target.value)}
                  placeholder="Hoặc dán link Zoom / Google Meet / Drive tùy chỉnh..."
                  className="w-full pl-8 pr-3 py-2 bg-[#F8FAFC] border border-slate-200/90 rounded-lg text-xs font-medium text-slate-800 placeholder:text-slate-400 outline-none focus:bg-white focus:border-[#1D4ED8] transition-colors"
                />
              </div>
            )}
          </div>

          {/* 2. TÊN BUỔI HỌC */}
          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-slate-700">
              Tên buổi học hiển thị trên lịch <span className="text-rose-500">*</span>
            </label>
            <input
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="VD: Buổi 4: Đổi biến + Lượng giác hóa"
              className="w-full px-3 py-2 bg-[#F8FAFC] border border-slate-200/90 rounded-lg text-xs font-medium text-slate-900 placeholder:text-slate-400 outline-none focus:bg-white focus:border-[#1D4ED8] transition-colors"
            />
          </div>

          {/* 3. NGÀY HỌC */}
          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-slate-700">
              Ngày học <span className="text-rose-500">*</span>
            </label>
            <input
              type="date"
              required
              value={isoDate}
              onChange={(e) => setIsoDate(e.target.value)}
              className="w-full px-3 py-2 bg-[#F8FAFC] border border-slate-200/90 rounded-lg text-xs font-semibold text-slate-800 outline-none focus:bg-white focus:border-[#1D4ED8] transition-colors cursor-pointer"
            />
            <p className="text-[11px] font-medium text-[#1D4ED8]">
              {formatFullVietnameseDatePreview(isoDate)}
            </p>
          </div>

          {/* 4. KHUNG GIỜ HỌC */}
          <div className="space-y-2">
            <label className="block text-xs font-semibold text-slate-700">
              Khung giờ học (Chọn nhanh ca chuẩn hoặc nhập tự do)
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
              {DEFAULT_SHIFTS.map((sh) => {
                const isSelected = timeSlot.trim() === sh.timeSlot;
                return (
                  <button
                    key={sh.id}
                    type="button"
                    onClick={() => handleSelectShift(sh)}
                    className={
                      "px-2 py-1.5 rounded-lg border text-left transition-colors cursor-pointer " +
                      (isSelected
                        ? "bg-blue-50 border-[#1D4ED8] text-[#1D4ED8]"
                        : "bg-[#F8FAFC] border-slate-200/90 text-slate-700 hover:bg-white")
                    }
                  >
                    <span className="block text-[10px] font-bold uppercase">{sh.name}</span>
                    <span className="block text-[11px] font-medium tabular-nums">
                      {sh.timeSlot}
                    </span>
                  </button>
                );
              })}
            </div>
            <input
              type="text"
              value={timeSlot}
              onChange={(e) => {
                setTimeSlot(e.target.value);
                setShiftId("custom");
                setShiftName("Ca học");
              }}
              placeholder="VD: 19:30 - 21:00"
              className="w-full px-3 py-2 bg-[#F8FAFC] border border-slate-200/90 rounded-lg text-xs font-semibold text-slate-800 outline-none focus:bg-white focus:border-[#1D4ED8] transition-colors tabular-nums"
            />
          </div>

          {/* 5. ĐỐI TƯỢNG HỌC VIÊN */}
          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-slate-700">
              Đối tượng học viên
            </label>
            <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-[#F8FAFC] border border-slate-200/90">
              {[
                { key: "all" as const, label: "Tất cả (All)" },
                { key: "offline" as const, label: "Lớp Offline" },
                { key: "online" as const, label: "Lớp Online" }
              ].map((opt) => {
                const active = audience === opt.key;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setAudience(opt.key)}
                    className={
                      "py-1.5 px-2 rounded-md text-xs font-semibold transition-colors cursor-pointer " +
                      (active
                        ? "bg-[#1D4ED8] text-white"
                        : "text-slate-600 hover:text-slate-900 hover:bg-white")
                    }
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 6. NÚT LƯU & XUẤT BẢN */}
          <button
            type="submit"
            disabled={isSubmitting}
            className="w-full py-2.5 px-4 bg-[#1D4ED8] hover:bg-blue-800 text-white rounded-lg text-xs font-semibold transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Đang lưu lên lịch...</span>
              </>
            ) : (
              <>
                <Plus className="w-4 h-4" />
                <span>Lưu & Xuất bản lên lịch</span>
              </>
            )}
          </button>
        </form>

        {/* CỘT PHẢI: DANH SÁCH LỊCH HỌC TUẦN NÀY & TUẦN SAU */}
        <div className="lg:col-span-7 bg-white border border-slate-200/90 rounded-xl p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
            <div className="flex items-center gap-2">
              <CalendarDays className="w-4 h-4 text-[#1D4ED8]" />
              <h3 className="text-sm font-bold text-slate-900">
                Danh sách lịch học ({groupedSessions.total})
              </h3>
            </div>

            <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[#F8FAFC] border border-slate-200/90">
              {[
                { key: "two_weeks" as const, label: "Tuần này & Tuần sau" },
                { key: "this_week" as const, label: "Chỉ Tuần này" },
                { key: "next_week" as const, label: "Chỉ Tuần sau" },
                { key: "all" as const, label: "Tất cả" }
              ].map((tab) => {
                const active = weekFilter === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setWeekFilter(tab.key)}
                    className={
                      "px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap " +
                      (active
                        ? "bg-[#1D4ED8] text-white"
                        : "text-slate-600 hover:text-slate-900 hover:bg-white")
                    }
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-5">
            {/* NHÓM TUẦN NÀY */}
            {(weekFilter === "two_weeks" || weekFilter === "this_week" || weekFilter === "all") && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-800 uppercase tracking-wider">
                    Tuần này ({thisWeekBounds.labelRange})
                  </span>
                  <span className="text-[11px] font-semibold text-slate-500">
                    {groupedSessions.thisWeek.length} buổi
                  </span>
                </div>
                {groupedSessions.thisWeek.length > 0 ? (
                  <div className="space-y-2">
                    {groupedSessions.thisWeek.map((sess, idx) => renderSessionRow(sess, idx))}
                  </div>
                ) : (
                  <div className="p-4 rounded-xl bg-[#F8FAFC] border border-dashed border-slate-200 text-center text-xs text-slate-400">
                    Chưa có buổi học nào được xếp trong tuần này.
                  </div>
                )}
              </div>
            )}

            {/* NHÓM TUẦN SAU */}
            {(weekFilter === "two_weeks" || weekFilter === "next_week" || weekFilter === "all") && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-800 uppercase tracking-wider">
                    Tuần sau ({nextWeekBounds.labelRange})
                  </span>
                  <span className="text-[11px] font-semibold text-slate-500">
                    {groupedSessions.nextWeek.length} buổi
                  </span>
                </div>
                {groupedSessions.nextWeek.length > 0 ? (
                  <div className="space-y-2">
                    {groupedSessions.nextWeek.map((sess, idx) => renderSessionRow(sess, idx))}
                  </div>
                ) : (
                  <div className="p-4 rounded-xl bg-[#F8FAFC] border border-dashed border-slate-200 text-center text-xs text-slate-400">
                    Chưa có buổi học nào được xếp cho tuần sau.
                  </div>
                )}
              </div>
            )}

            {/* NHÓM CÁC TUẦN KHÁC (KHI CHỌN TẤT CẢ) */}
            {weekFilter === "all" && groupedSessions.others.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-600 uppercase tracking-wider">
                    Các tuần khác
                  </span>
                  <span className="text-[11px] font-semibold text-slate-500">
                    {groupedSessions.others.length} buổi
                  </span>
                </div>
                <div className="space-y-2">
                  {groupedSessions.others.map((sess, idx) => renderSessionRow(sess, idx))}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
