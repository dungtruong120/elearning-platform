"use client";

import React, { useState, useEffect, useMemo, useCallback } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Calendar as CalendarIcon,
  Clock,
  Video,
  CheckCircle2,
  MapPin,
  ChevronLeft,
  ChevronRight,
  CalendarDays,
  Plus,
  Trash2,
  X,
  BookOpen,
  ExternalLink,
  ChevronDown
} from "lucide-react";
import { Profile, OnlineSession, AttendanceRecord, STANDARD_SHIFTS } from "@/types";
import { supabase } from "@/lib/supabaseClient";

interface ScheduleViewProps {
  profile?: Profile | null;
  mode?: "online" | "offline" | "all";
  isAdmin?: boolean;
  onOpenLessonById?: (lessonId: string) => void;
}

export function parseTimeSlotMinutes(
  timeSlot?: string
): { startMinutes: number; endMinutes: number } | null {
  if (!timeSlot || !timeSlot.includes("-")) return null;
  const parts = timeSlot.split("-").map((s) => s.trim());
  if (parts.length < 2) return null;

  const parsePart = (str: string) => {
    const m = str.match(/(\d{1,2})[:h](\d{2})/i) || str.match(/(\d{1,2})/);
    if (!m) return null;
    const h = parseInt(m[1], 10);
    const min = m[2] ? parseInt(m[2], 10) : 0;
    return h * 60 + min;
  };

  const start = parsePart(parts[0]);
  const end = parsePart(parts[1]);
  if (start === null || end === null) return null;
  return { startMinutes: start, endMinutes: end };
}

export function isSameDate(
  sessDate?: string,
  sessIsoDate?: string,
  targetDate: Date = new Date()
): boolean {
  const d = String(targetDate.getDate()).padStart(2, "0");
  const m = String(targetDate.getMonth() + 1).padStart(2, "0");
  const y = targetDate.getFullYear();
  const dStr = d + "/" + m;
  const isoStr = y + "-" + m + "-" + d;

  if (sessIsoDate && (sessIsoDate === isoStr || sessIsoDate.includes(isoStr))) return true;
  if (sessDate && (sessDate === dStr || sessDate.includes(dStr))) return true;
  return false;
}

export default function ScheduleView({
  profile,
  mode,
  isAdmin = false,
  onOpenLessonById
}: ScheduleViewProps) {
  const [viewType, setViewType] = useState<"week" | "month">("week");
  const [sessions, setSessions] = useState<OnlineSession[]>([]);
  const [personalSchedules, setPersonalSchedules] = useState<any[]>([]);
  const [attendanceRecords, setAttendanceRecords] = useState<AttendanceRecord[]>([]);
  const [successToast, setSuccessToast] = useState<string>("");
  const [weekOffset, setWeekOffset] = useState<number>(0);
  const [currentTime, setCurrentTime] = useState<Date>(new Date());

  const [isAddPersonalModalOpen, setIsAddPersonalModalOpen] = useState<boolean>(false);
  const [personalForm, setPersonalForm] = useState({
    subject: "",
    dayOfWeek: "Thứ 2",
    shiftId: "ca-1",
    timeSlot: "08:00 - 09:30",
    mode: "offline" as "online" | "offline" | "self",
    room: "",
    teacher: ""
  });

  const studentMode = (mode || profile?.learning_mode || profile?.study_mode || "all").toLowerCase();

  useEffect(() => {
    const timer = setInterval(() => setCurrentTime(new Date()), 10000);
    return () => clearInterval(timer);
  }, []);

  // TẢI LỊCH HỌC TỐI ƯU EGRESS SUPABASE (KHÔNG SELECT *, BỎ CỘT guideImages NẶNG)
  const loadScheduleData = useCallback(async () => {
    try {
      const { data, error } = await supabase
        .from("sessions")
        .select(
          "id, title, date, isoDate, shiftId, shiftName, timeSlot, meetingUrl, audience, target_mode, room, created_at"
        )
        .order("isoDate", { ascending: true })
        .limit(60);

      if (!error && data && Array.isArray(data)) {
        setSessions(data as OnlineSession[]);
        if (typeof window !== "undefined") {
          try {
            localStorage.setItem("edunexus_online_sessions", JSON.stringify(data));
          } catch {}
        }
      } else if (typeof window !== "undefined") {
        const savedSessions = localStorage.getItem("edunexus_online_sessions");
        if (savedSessions) {
          const parsed = JSON.parse(savedSessions);
          if (Array.isArray(parsed)) setSessions(parsed);
        }
      }
    } catch {
      if (typeof window !== "undefined") {
        const savedSessions = localStorage.getItem("edunexus_online_sessions");
        if (savedSessions) {
          try {
            const parsed = JSON.parse(savedSessions);
            if (Array.isArray(parsed)) setSessions(parsed);
          } catch {}
        }
      }
    }

    if (typeof window !== "undefined") {
      try {
        const savedPersonal = localStorage.getItem("edunexus_personal_schedules");
        if (savedPersonal) setPersonalSchedules(JSON.parse(savedPersonal));
      } catch {}

      try {
        const savedAtt = localStorage.getItem("edunexus_attendance");
        if (savedAtt) setAttendanceRecords(JSON.parse(savedAtt));
      } catch {}
    }
  }, []);

  useEffect(() => {
    loadScheduleData();

    const channel = supabase
      .channel("realtime-sessions-view")
      .on("postgres_changes", { event: "*", schema: "public", table: "sessions" }, () => {
        loadScheduleData();
      })
      .subscribe();

    window.addEventListener("storage", loadScheduleData);
    return () => {
      supabase.removeChannel(channel);
      window.removeEventListener("storage", loadScheduleData);
    };
  }, [loadScheduleData]);

  const showToast = (msg: string) => {
    setSuccessToast(msg);
    setTimeout(() => setSuccessToast(""), 3500);
  };

  // MỞ THẲNG BÀI HỌC LIÊN KẾT
  const handleOpenLinkedLesson = (lessonId: string) => {
    const cleanId = lessonId.trim();
    if (!cleanId) return;

    if (onOpenLessonById) {
      onOpenLessonById(cleanId);
      return;
    }

    if (typeof window !== "undefined") {
      try {
        sessionStorage.setItem("edunexus_pending_lesson_id", cleanId);
        window.dispatchEvent(
          new CustomEvent("edunexus:open-lesson", { detail: { lessonId: cleanId } })
        );
        window.location.hash = "#courses";
      } catch {}
    }
  };

  // BỘ LỌC CHUẨN XÁC: Hiển thị cả ca học "all" (Cả 2) và ca học đúng phân hệ
  const filteredSessions = useMemo(() => {
    if (isAdmin || mode === "all") return sessions;
    return sessions.filter((sess) => {
      const tMode = (sess.target_mode || sess.audience || "all").toLowerCase();
      if (tMode === "all" || tMode === studentMode) return true;
      if (sess.meetingUrl && sess.meetingUrl.trim() !== "") return true;
      return false;
    });
  }, [sessions, studentMode, isAdmin, mode]);

  const getSessionStatus = useCallback(
    (sess: OnlineSession, dayDate: Date): "past" | "live" | "upcoming" => {
      const now = currentTime;
      const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
      const startOfDay = new Date(
        dayDate.getFullYear(),
        dayDate.getMonth(),
        dayDate.getDate()
      ).getTime();

      if (startOfDay < startOfToday) return "past";
      if (startOfDay > startOfToday) return "upcoming";

      const slot = parseTimeSlotMinutes(sess.timeSlot);
      if (!slot) return "upcoming";

      const curMinutes = now.getHours() * 60 + now.getMinutes();

      if (curMinutes > slot.endMinutes) return "past";
      if (curMinutes >= slot.startMinutes - 15 && curMinutes <= slot.endMinutes) return "live";

      return "upcoming";
    },
    [currentTime]
  );

  const activeLiveBannerSession = useMemo(() => {
    if (isAdmin) return null;
    const now = currentTime;
    return filteredSessions.find((sess) => {
      if (!isSameDate(sess.date, sess.isoDate, now)) return false;
      const slot = parseTimeSlotMinutes(sess.timeSlot);
      if (!slot) return false;
      const curMinutes = now.getHours() * 60 + now.getMinutes();
      return curMinutes >= slot.startMinutes - 15 && curMinutes <= slot.endMinutes;
    });
  }, [filteredSessions, currentTime, isAdmin]);

  const isAttended = (sess: OnlineSession) => {
    if (!profile) return false;
    return attendanceRecords.some(
      (a) =>
        a.studentId === profile.id &&
        ((a as any).sessionId === sess.id || a.sessionDate === sess.date) &&
        (a.status === "present" || a.status === "auto_present")
    );
  };

  const handleCheckIn = (sess: OnlineSession) => {
    if (!profile) return;
    const now = new Date();
    const timeStr =
      String(now.getHours()).padStart(2, "0") + ":" + String(now.getMinutes()).padStart(2, "0");
    const dateStr =
      sess.date ||
      String(now.getDate()).padStart(2, "0") + "/" + String(now.getMonth() + 1).padStart(2, "0");

    const newRecord: AttendanceRecord = {
      id: "att-" + Date.now(),
      studentId: profile.id,
      studentName: profile.full_name,
      sessionDate: dateStr,
      status: "present",
      mode: studentMode === "online" ? "online_auto" : "offline_self",
      attendedAt: now.toISOString(),
      note: "Điểm danh lúc " + timeStr
    };

    const updated = [
      ...attendanceRecords.filter((a) => !(a.studentId === profile.id && a.sessionDate === dateStr)),
      newRecord
    ];
    setAttendanceRecords(updated);

    if (typeof window !== "undefined") {
      try {
        localStorage.setItem("edunexus_attendance", JSON.stringify(updated));
        localStorage.setItem("tct_attendance_records", JSON.stringify(updated));
        window.dispatchEvent(new Event("storage"));
      } catch {}
    }

    const urlStr = String(sess.meetingUrl || "").trim();
    if (urlStr.startsWith("lesson://")) {
      showToast("Điểm danh thành công lúc " + timeStr + "! Đang mở bài học...");
      handleOpenLinkedLesson(urlStr.replace("lesson://", ""));
    } else if (urlStr) {
      showToast("Điểm danh thành công lúc " + timeStr + "! Đang mở lớp học...");
      window.open(urlStr, "_blank");
    } else {
      showToast("Điểm danh thành công! Đã ghi nhận lúc " + timeStr + ".");
    }
  };

  const handleRejoin = (sess: OnlineSession) => {
    const urlStr = String(sess.meetingUrl || "").trim();
    if (urlStr.startsWith("lesson://")) {
      handleOpenLinkedLesson(urlStr.replace("lesson://", ""));
    } else if (urlStr) {
      showToast("Đang kết nối lại lớp học...");
      window.open(urlStr, "_blank");
    }
  };

  const handleAddPersonalSchedule = (e: React.FormEvent) => {
    e.preventDefault();
    if (!personalForm.subject.trim()) return alert("Vui lòng nhập tên môn học!");

    const shiftObj =
      STANDARD_SHIFTS.find((s) => s.id === personalForm.shiftId) || STANDARD_SHIFTS[0];
    const newPersonal = {
      id: "pers-" + Date.now(),
      subject: personalForm.subject.trim(),
      title: personalForm.subject.trim(),
      dayOfWeek: personalForm.dayOfWeek,
      shiftId: shiftObj.id,
      shiftName: shiftObj.name,
      timeSlot: shiftObj.timeSlot,
      target_mode: personalForm.mode,
      room: personalForm.room.trim() || (personalForm.mode === "online" ? "Online" : "TCT"),
      teacherName: personalForm.teacher.trim() || "Tự học",
      isPersonal: true,
      createdAt: new Date().toISOString()
    };

    const updated = [...personalSchedules, newPersonal];
    setPersonalSchedules(updated);

    if (typeof window !== "undefined") {
      try {
        localStorage.setItem("edunexus_personal_schedules", JSON.stringify(updated));
        window.dispatchEvent(new Event("storage"));
      } catch {}
    }

    setIsAddPersonalModalOpen(false);
    setPersonalForm({
      subject: "",
      dayOfWeek: "Thứ 2",
      shiftId: "ca-1",
      timeSlot: "08:00 - 09:30",
      mode: "offline",
      room: "",
      teacher: ""
    });
    showToast('Đã thêm môn "' + newPersonal.subject + '" vào ' + newPersonal.dayOfWeek + "!");
  };

  const handleDeletePersonalSchedule = (id: string, name: string) => {
    if (!confirm('Bạn có chắc muốn xóa môn "' + name + '" khỏi lịch cá nhân?')) return;
    const updated = personalSchedules.filter((p) => p.id !== id);
    setPersonalSchedules(updated);
    if (typeof window !== "undefined") {
      try {
        localStorage.setItem("edunexus_personal_schedules", JSON.stringify(updated));
        window.dispatchEvent(new Event("storage"));
      } catch {}
    }
    showToast('Đã xóa môn "' + name + '".');
  };

  const weekDays = useMemo(() => {
    const now = currentTime;
    const currentDayOfWeek = now.getDay();
    const distanceToMonday = currentDayOfWeek === 0 ? -6 : 1 - currentDayOfWeek;

    const monday = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() + distanceToMonday + weekOffset * 7
    );

    const days: any[] = [];
    const dayLabels = ["Thứ 2", "Thứ 3", "Thứ 4", "Thứ 5", "Thứ 6", "Thứ 7", "Chủ Nhật"];

    for (let i = 0; i < 7; i++) {
      const d = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
      const dayNum = String(d.getDate()).padStart(2, "0");
      const monthNum = String(d.getMonth() + 1).padStart(2, "0");
      const dateStr = dayNum + "/" + monthNum;
      const isoStr = d.getFullYear() + "-" + monthNum + "-" + dayNum;
      const isToday = isSameDate(dateStr, isoStr, currentTime);

      const dayCenterSessions = filteredSessions
        .filter(
          (s) =>
            isSameDate(s.date, s.isoDate, d) ||
            (s.dayOfWeek === dayLabels[i] && weekOffset === 0)
        )
        .sort((a, b) => String(a.timeSlot || "").localeCompare(String(b.timeSlot || "")));
      const dayPersonalSessions = personalSchedules.filter((p) => p.dayOfWeek === dayLabels[i]);

      days.push({
        label: dayLabels[i],
        dateStr,
        isoStr,
        fullDate: d,
        isToday,
        sessions: [...dayCenterSessions, ...dayPersonalSessions]
      });
    }
    return days;
  }, [weekOffset, filteredSessions, personalSchedules, currentTime]);

  const monthDays = useMemo(() => {
    const now = currentTime;
    const year = now.getFullYear();
    const month = now.getMonth();
    const firstDay = new Date(year, month, 1).getDay();
    const offset = firstDay === 0 ? 6 : firstDay - 1;
    const totalDays = new Date(year, month + 1, 0).getDate();
    const dayLabels = ["Chủ Nhật", "Thứ 2", "Thứ 3", "Thứ 4", "Thứ 5", "Thứ 6", "Thứ 7"];

    const cells: any[] = [];
    for (let i = 0; i < offset; i++) {
      cells.push({ empty: true, key: "empty-" + i });
    }
    for (let day = 1; day <= totalDays; day++) {
      const d = new Date(year, month, day);
      const dayNum = String(day).padStart(2, "0");
      const monthNum = String(month + 1).padStart(2, "0");
      const dateStr = dayNum + "/" + monthNum;
      const isoStr = year + "-" + monthNum + "-" + dayNum;
      const isToday = isSameDate(dateStr, isoStr, now);
      const dayOfWeekLabel = dayLabels[d.getDay()];

      const centerMatch = filteredSessions.filter((s) => isSameDate(s.date, s.isoDate, d));
      const personalMatch = personalSchedules.filter((p) => p.dayOfWeek === dayOfWeekLabel);

      cells.push({
        empty: false,
        day,
        dateStr,
        isoStr,
        dayOfWeekLabel,
        isToday,
        sessions: [...centerMatch, ...personalMatch],
        key: "day-" + day
      });
    }
    return cells;
  }, [currentTime, filteredSessions, personalSchedules]);

  const weekRangeLabel = useMemo(() => {
    const range = `${weekDays[0].dateStr} — ${weekDays[6].dateStr}`;
    if (weekOffset === 0) return `Tuần này (${range})`;
    if (weekOffset === 1) return `Tuần sau (${range})`;
    if (weekOffset === -1) return `Tuần trước (${range})`;
    return `Tuần (${range})`;
  }, [weekDays, weekOffset]);

  return (
    <div className="w-full space-y-4 max-w-7xl mx-auto font-sans antialiased text-left">
      <AnimatePresence>
        {successToast && (
          <motion.div
            initial={{ opacity: 0, y: -16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -16 }}
            className="fixed top-5 right-5 z-[500] bg-emerald-600 text-white px-4 py-2.5 rounded-xl flex items-center gap-2 font-semibold text-xs sm:text-sm border border-emerald-700"
          >
            <CheckCircle2 className="w-4 h-4 text-white shrink-0" />
            <span>{successToast}</span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* 1. BANNER LIVE */}
      {activeLiveBannerSession && (
        <div className="p-4 rounded-xl bg-[#1D4ED8] text-white flex flex-col sm:flex-row sm:items-center justify-between gap-3 border border-blue-700">
          <div className="flex items-center gap-3 min-w-0">
            <span className="relative flex h-3 w-3 shrink-0">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-75"></span>
              <span className="relative inline-flex rounded-full h-3 w-3 bg-rose-500"></span>
            </span>
            <div className="min-w-0 text-left">
              <p className="text-[11px] font-bold uppercase tracking-wider text-blue-100 flex items-center gap-1.5">
                <span>LỊCH HỌC ĐANG DIỄN RA</span>
                <span className="px-1.5 py-0.5 rounded bg-rose-600 text-white text-[9px] font-bold">
                  LIVE
                </span>
              </p>
              <p className="text-xs sm:text-sm font-bold text-white truncate">
                {(activeLiveBannerSession.subject || activeLiveBannerSession.title) +
                  " (" +
                  activeLiveBannerSession.timeSlot +
                  ")"}
                <span className="text-blue-200 text-xs font-medium ml-2">
                  {"• " + (activeLiveBannerSession.room || "Zoom / Google Meet")}
                </span>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isAttended(activeLiveBannerSession) ? (
              <div className="flex items-center gap-2">
                <span className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-500/20 text-emerald-100 text-xs font-semibold border border-emerald-400/40">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-300" /> Đã điểm danh
                </span>
                {activeLiveBannerSession.meetingUrl && (
                  <button
                    type="button"
                    onClick={() => handleRejoin(activeLiveBannerSession)}
                    className="relative z-20 px-3.5 py-1.5 bg-emerald-500 hover:bg-emerald-600 text-white font-semibold text-xs rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer"
                  >
                    <Video className="w-3.5 h-3.5" />
                    <span>Vào lại lớp học</span>
                  </button>
                )}
              </div>
            ) : (
              <button
                type="button"
                onClick={() => handleCheckIn(activeLiveBannerSession)}
                className="relative z-20 px-3.5 py-1.5 bg-emerald-500 hover:bg-emerald-600 text-white font-semibold text-xs rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer"
              >
                <Video className="w-3.5 h-3.5" />
                <span>Vào phòng học & Điểm danh</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* 2. THANH TIÊU ĐỀ LỊCH HỌC */}
      <div className="bg-white rounded-xl p-4 border border-slate-200/90 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="p-2 rounded-lg bg-blue-50 text-[#1D4ED8] border border-blue-200/70">
            <CalendarDays className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-sm sm:text-base font-bold text-slate-900 leading-snug">
              Thời khóa biểu & Lịch học TCT
            </h3>
            <p className="text-xs text-slate-500">
              Đồng bộ lịch học Tuần này & Tuần sau theo từng phân hệ
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {!isAdmin && (
            <button
              type="button"
              onClick={() => setIsAddPersonalModalOpen(true)}
              className="relative z-20 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#F8FAFC] hover:bg-slate-100 text-slate-700 font-semibold text-xs border border-slate-200/90 transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5 text-[#1D4ED8]" />
              <span>Thêm môn cá nhân</span>
            </button>
          )}

          <div className="flex items-center gap-1 bg-[#F8FAFC] p-1 rounded-lg border border-slate-200/90">
            <button
              type="button"
              onClick={() => setViewType("week")}
              className={
                "relative z-20 flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer " +
                (viewType === "week"
                  ? "bg-[#1D4ED8] text-white"
                  : "text-slate-600 hover:text-slate-900 hover:bg-white")
              }
            >
              <CalendarIcon className="w-3.5 h-3.5" /> Lịch tuần
            </button>
            <button
              type="button"
              onClick={() => setViewType("month")}
              className={
                "relative z-20 flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer " +
                (viewType === "month"
                  ? "bg-[#1D4ED8] text-white"
                  : "text-slate-600 hover:text-slate-900 hover:bg-white")
              }
            >
              <CalendarDays className="w-3.5 h-3.5" /> Lịch tháng
            </button>
          </div>
        </div>
      </div>

      {/* 3. LƯỚI LỊCH TUẦN */}
      {viewType === "week" && (
        <div className="space-y-3">
          {/* THANH ĐIỀU HƯỚNG TUẦN NÀY / TUẦN SAU */}
          <div className="bg-white rounded-xl px-3.5 py-2.5 border border-slate-200/90 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="inline-flex items-center gap-1">
              <button
                type="button"
                onClick={() => setWeekOffset((prev) => prev - 1)}
                className="relative z-20 p-1.5 rounded-lg bg-[#F8FAFC] border border-slate-200/90 hover:bg-slate-100 text-slate-700 transition-colors cursor-pointer"
                title="Tuần trước"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setWeekOffset(0)}
                className={
                  "relative z-20 px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors cursor-pointer " +
                  (weekOffset === 0
                    ? "bg-[#1D4ED8] text-white border-[#1D4ED8]"
                    : "bg-white text-slate-700 border-slate-200/90 hover:bg-[#F8FAFC]")
                }
              >
                Tuần này
              </button>
              <button
                type="button"
                onClick={() => setWeekOffset(1)}
                className={
                  "relative z-20 px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors cursor-pointer " +
                  (weekOffset === 1
                    ? "bg-[#1D4ED8] text-white border-[#1D4ED8]"
                    : "bg-white text-slate-700 border-slate-200/90 hover:bg-[#F8FAFC]")
                }
              >
                Tuần sau
              </button>
              <button
                type="button"
                onClick={() => setWeekOffset((prev) => prev + 1)}
                className="relative z-20 p-1.5 rounded-lg bg-[#F8FAFC] border border-slate-200/90 hover:bg-slate-100 text-slate-700 transition-colors cursor-pointer"
                title="Tuần tiếp theo"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            <span className="text-xs font-semibold text-slate-700 tabular-nums">
              {weekRangeLabel}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-2.5">
            {weekDays.map((day: any, idx: number) => (
              <div
                key={idx}
                className={
                  "p-3 rounded-xl border transition-colors flex flex-col min-h-[220px] " +
                  (day.isToday
                    ? "bg-blue-50/40 border-[#1D4ED8]/60"
                    : "bg-white border-slate-200/90")
                }
              >
                <div className="pb-2 mb-2.5 border-b border-slate-100 flex items-center justify-between">
                  <div>
                    <span className="text-xs font-bold text-slate-800 uppercase block">
                      {day.label}
                    </span>
                    <span className="text-[11px] font-medium text-slate-500 tabular-nums">
                      {day.dateStr}
                    </span>
                  </div>
                  {day.isToday && (
                    <span className="px-1.5 py-0.5 rounded bg-[#1D4ED8] text-white text-[9px] font-bold uppercase">
                      Hôm nay
                    </span>
                  )}
                </div>

                <div className="space-y-2 flex-1">
                  {day.sessions.length > 0 ? (
                    day.sessions.map((sess: any, sIdx: number) => {
                      const isPersonal = Boolean(sess.isPersonal);
                      const isAtt = isAttended(sess);
                      const tMode = (sess.target_mode || sess.audience || "all").toLowerCase();
                      const isAll = tMode === "all";
                      const isOnline = tMode === "online";
                      const status = getSessionStatus(sess, day.fullDate);
                      const isLive = status === "live";

                      const rawUrl = String(sess.meetingUrl || "").trim();
                      const isLessonLink = rawUrl.startsWith("lesson://");
                      const lessonId = isLessonLink ? rawUrl.replace("lesson://", "").trim() : "";
                      const isExternalWebLink = /^https?:\/\//i.test(rawUrl);

                      return (
                        <div
                          key={sess.id || sIdx}
                          className={
                            "p-2.5 rounded-lg border space-y-1.5 text-left relative " +
                            (isPersonal
                              ? "bg-[#F8FAFC] border-slate-200/90"
                              : "bg-white border-slate-200/90")
                          }
                        >
                          {/* GIỜ HỌC + BADGE PHÂN HỆ */}
                          <div className="flex items-center justify-between gap-1">
                            <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-[#1D4ED8] tabular-nums">
                              <Clock className="w-2.5 h-2.5 shrink-0" />
                              <span>{sess.timeSlot || "Chưa rõ giờ"}</span>
                            </span>

                            <div className="flex items-center gap-1">
                              <span
                                className={
                                  "px-1.5 py-0.5 rounded font-semibold text-[9px] border whitespace-nowrap " +
                                  (isPersonal
                                    ? "bg-slate-100 text-slate-600 border-slate-200"
                                    : isAll
                                      ? "bg-slate-100 text-slate-700 border-slate-200"
                                      : isOnline
                                        ? "bg-blue-50 text-[#1D4ED8] border-blue-200"
                                        : "bg-[#F8FAFC] text-slate-700 border-slate-200")
                                }
                              >
                                {isPersonal
                                  ? "Cá nhân"
                                  : isAll
                                    ? "Cả lớp"
                                    : isOnline
                                      ? "Online"
                                      : "Offline"}
                              </span>

                              {isPersonal && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleDeletePersonalSchedule(
                                      sess.id,
                                      sess.subject || sess.title
                                    )
                                  }
                                  className="relative z-20 text-slate-400 hover:text-rose-600 transition p-0.5 cursor-pointer"
                                  title="Xóa môn"
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              )}
                            </div>
                          </div>

                          {/* TÊN BUỔI HỌC */}
                          <p className="text-xs font-bold text-slate-900 line-clamp-2 leading-snug">
                            {sess.subject || sess.title}
                          </p>

                          {/* PHÒNG / BÀI HỌC */}
                          {sess.room && (
                            <div className="flex items-center gap-1 text-[10px] text-slate-500 truncate">
                              {isLessonLink ? (
                                <BookOpen className="w-2.5 h-2.5 text-[#1D4ED8] shrink-0" />
                              ) : isExternalWebLink ? (
                                <Video className="w-2.5 h-2.5 text-[#1D4ED8] shrink-0" />
                              ) : (
                                <MapPin className="w-2.5 h-2.5 text-slate-400 shrink-0" />
                              )}
                              <span className="truncate">{sess.room}</span>
                            </div>
                          )}

                          {/* TƯƠNG TÁC MỞ BÀI HỌC / LINK NGOÀI / ĐIỂM DANH */}
                          {!isAdmin && !isPersonal && (
                            <div className="pt-1.5 border-t border-slate-100 space-y-1">
                              {isLessonLink && lessonId ? (
                                <button
                                  type="button"
                                  onClick={() => handleOpenLinkedLesson(lessonId)}
                                  className="relative z-20 w-full py-1.5 px-2 bg-[#1D4ED8] hover:bg-blue-800 text-white font-semibold text-[11px] rounded-md transition-colors text-center cursor-pointer"
                                >
                                  Vào học bài này →
                                </button>
                              ) : isExternalWebLink ? (
                                isLive && !isAtt ? (
                                  <button
                                    type="button"
                                    onClick={() => handleCheckIn(sess)}
                                    className="relative z-20 w-full py-1.5 px-2 bg-[#1D4ED8] hover:bg-blue-800 text-white font-semibold text-[11px] rounded-md transition-colors text-center cursor-pointer"
                                  >
                                    Vào học & Điểm danh
                                  </button>
                                ) : (
                                  <a
                                    href={rawUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="relative z-20 w-full py-1.5 px-2 bg-[#F8FAFC] hover:bg-blue-50 text-[#1D4ED8] border border-blue-200 font-semibold text-[11px] rounded-md transition-colors flex items-center justify-center gap-1"
                                  >
                                    <span>Mở liên kết →</span>
                                    <ExternalLink className="w-2.5 h-2.5" />
                                  </a>
                                )
                              ) : isAtt ? (
                                <span className="text-emerald-600 font-semibold text-[10px] flex items-center gap-1">
                                  <CheckCircle2 className="w-3 h-3" /> Đã điểm danh
                                </span>
                              ) : isLive ? (
                                <button
                                  type="button"
                                  onClick={() => handleCheckIn(sess)}
                                  className="relative z-20 w-full py-1 px-2 bg-[#1D4ED8] hover:bg-blue-800 text-white font-semibold text-[11px] rounded-md transition-colors text-center cursor-pointer"
                                >
                                  Điểm danh
                                </button>
                              ) : null}
                            </div>
                          )}
                        </div>
                      );
                    })
                  ) : (
                    <div className="h-full flex items-center justify-center p-3 text-center">
                      <span className="text-[11px] text-slate-300">Không có lịch</span>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 4. LƯỚI LỊCH THÁNG */}
      {viewType === "month" && (
        <div className="bg-white rounded-xl p-4 border border-slate-200/90 space-y-3">
          <div className="flex items-center justify-between pb-2 border-b border-slate-100">
            <h4 className="font-bold text-slate-800 text-xs sm:text-sm flex items-center gap-1.5">
              <CalendarDays className="w-4 h-4 text-[#1D4ED8]" />
              <span>
                {"Tháng " + (currentTime.getMonth() + 1) + ", Năm " + currentTime.getFullYear()}
              </span>
            </h4>
            <span className="text-[11px] font-semibold text-slate-500">
              Khung đào tạo & Môn học cá nhân
            </span>
          </div>

          <div className="grid grid-cols-7 gap-1.5 text-center text-[10px] font-semibold text-slate-500 uppercase tracking-wider">
            <span>Thứ 2</span>
            <span>Thứ 3</span>
            <span>Thứ 4</span>
            <span>Thứ 5</span>
            <span>Thứ 6</span>
            <span>Thứ 7</span>
            <span>Chủ Nhật</span>
          </div>

          <div className="grid grid-cols-7 gap-1.5">
            {monthDays.map((cell: any) => {
              if (cell.empty) {
                return (
                  <div
                    key={cell.key}
                    className="h-16 rounded-lg bg-[#F8FAFC] border border-transparent"
                  />
                );
              }

              return (
                <div
                  key={cell.key}
                  className={
                    "min-h-[75px] p-2 rounded-lg border transition-colors flex flex-col justify-between " +
                    (cell.isToday
                      ? "bg-blue-50/50 border-[#1D4ED8]/60"
                      : cell.sessions && cell.sessions.length > 0
                        ? "bg-[#F8FAFC] border-slate-200/90"
                        : "bg-white border-slate-100")
                  }
                >
                  <div className="flex items-center justify-between">
                    <span
                      className={
                        "text-[11px] font-bold " +
                        (cell.isToday ? "text-[#1D4ED8]" : "text-slate-700")
                      }
                    >
                      {cell.day}
                    </span>
                    {cell.isToday && <span className="w-1.5 h-1.5 rounded-full bg-[#1D4ED8]" />}
                  </div>

                  <div className="space-y-1 my-1">
                    {(cell.sessions || []).slice(0, 2).map((s: any, sIdx: number) => {
                      const isPersonal = Boolean(s.isPersonal);
                      const tMode = (s.target_mode || s.audience || "all").toLowerCase();
                      const isOnline = tMode === "online";
                      return (
                        <div
                          key={s.id || sIdx}
                          title={
                            (s.timeSlot || s.shiftName || "Ca") +
                            ": " +
                            (s.subject || s.title)
                          }
                          className={
                            "px-1.5 py-0.5 rounded text-[9px] font-semibold truncate border " +
                            (isPersonal
                              ? "bg-slate-100 text-slate-700 border-slate-200"
                              : isOnline
                                ? "bg-blue-50 text-[#1D4ED8] border-blue-200"
                                : "bg-white text-slate-800 border-slate-200")
                          }
                        >
                          {s.subject || s.title}
                        </div>
                      );
                    })}
                    {(cell.sessions || []).length > 2 && (
                      <span className="text-[9px] font-semibold text-slate-400 block text-right">
                        {"+" + ((cell.sessions || []).length - 2) + " buổi"}
                      </span>
                    )}
                  </div>

                  <div className="text-[9px] text-slate-400 text-right">
                    {cell.sessions && cell.sessions.length > 0 ? (
                      <span>{cell.sessions.length} buổi</span>
                    ) : (
                      "-"
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 5. KHUNG GIỜ 7 CA HỌC CHUẨN (THU GỌN BẰNG <details>) */}
      <details className="bg-white rounded-xl border border-slate-200/90 group">
        <summary className="px-4 py-2.5 list-none cursor-pointer flex items-center justify-between text-xs font-semibold text-slate-600 hover:text-slate-900 select-none">
          <span className="inline-flex items-center gap-2">
            <Clock className="w-3.5 h-3.5 text-[#1D4ED8]" />
            <span>Xem 7 khung giờ ca học chuẩn tại TCT</span>
          </span>
          <ChevronDown className="w-4 h-4 text-slate-400 transition-transform group-open:rotate-180" />
        </summary>
        <div className="px-4 pb-3.5 pt-1 border-t border-slate-100 grid grid-cols-2 sm:grid-cols-4 md:grid-cols-7 gap-2">
          {STANDARD_SHIFTS.map((sh) => (
            <div
              key={sh.id}
              className="p-2 rounded-lg bg-[#F8FAFC] border border-slate-200/90 text-center space-y-0.5"
            >
              <span className="text-[10px] font-bold text-[#1D4ED8] block uppercase">
                {sh.name}
              </span>
              <span className="text-[11px] font-semibold text-slate-700 block tabular-nums">
                {sh.timeSlot}
              </span>
            </div>
          ))}
        </div>
      </details>

      {/* MODAL THÊM MÔN HỌC CÁ NHÂN */}
      {isAddPersonalModalOpen && (
        <div className="fixed inset-0 z-[1000] flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs overflow-y-auto">
          <form
            onSubmit={handleAddPersonalSchedule}
            className="bg-white rounded-xl w-full max-w-lg p-6 space-y-4 my-auto text-left border border-slate-200/90"
          >
            <div className="flex justify-between items-center pb-3 border-b border-slate-100">
              <h4 className="font-bold text-slate-900 text-sm flex items-center gap-2">
                <CalendarIcon className="w-4 h-4 text-[#1D4ED8]" /> Thêm môn học cá nhân
              </h4>
              <button
                type="button"
                onClick={() => setIsAddPersonalModalOpen(false)}
                className="text-slate-400 hover:text-rose-500 cursor-pointer p-1"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Tên môn học / Chuyên đề *
              </label>
              <input
                required
                type="text"
                value={personalForm.subject}
                onChange={(e) => setPersonalForm({ ...personalForm, subject: e.target.value })}
                placeholder="VD: Hóa học 12, Tiếng Anh, Luyện TSA..."
                className="w-full px-3 py-2 border border-slate-200/90 bg-[#F8FAFC] focus:bg-white rounded-lg text-xs font-medium focus:border-[#1D4ED8] outline-none"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Thứ trong tuần *
                </label>
                <select
                  value={personalForm.dayOfWeek}
                  onChange={(e) =>
                    setPersonalForm({ ...personalForm, dayOfWeek: e.target.value })
                  }
                  className="w-full px-3 py-2 border border-slate-200/90 bg-[#F8FAFC] focus:bg-white rounded-lg text-xs font-medium focus:border-[#1D4ED8] outline-none cursor-pointer"
                >
                  {["Thứ 2", "Thứ 3", "Thứ 4", "Thứ 5", "Thứ 6", "Thứ 7", "Chủ Nhật"].map(
                    (dow) => (
                      <option key={dow} value={dow}>
                        {dow}
                      </option>
                    )
                  )}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Ca học chuẩn *
                </label>
                <select
                  value={personalForm.shiftId}
                  onChange={(e) => {
                    const sh = STANDARD_SHIFTS.find((s) => s.id === e.target.value);
                    setPersonalForm({
                      ...personalForm,
                      shiftId: e.target.value,
                      timeSlot: sh?.timeSlot || "08:00 - 09:30"
                    });
                  }}
                  className="w-full px-3 py-2 border border-slate-200/90 bg-[#F8FAFC] focus:bg-white rounded-lg text-xs font-medium focus:border-[#1D4ED8] outline-none cursor-pointer"
                >
                  {STANDARD_SHIFTS.map((sh) => (
                    <option key={sh.id} value={sh.id}>
                      {sh.name + " (" + sh.timeSlot + ")"}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Hình thức học
                </label>
                <select
                  value={personalForm.mode}
                  onChange={(e) =>
                    setPersonalForm({ ...personalForm, mode: e.target.value as any })
                  }
                  className="w-full px-3 py-2 border border-slate-200/90 bg-[#F8FAFC] focus:bg-white rounded-lg text-xs font-medium focus:border-[#1D4ED8] outline-none cursor-pointer"
                >
                  <option value="offline">Trực tiếp (Offline)</option>
                  <option value="online">Trực tuyến (Online)</option>
                  <option value="self">Tự học</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Phòng học / Link
                </label>
                <input
                  type="text"
                  value={personalForm.room}
                  onChange={(e) => setPersonalForm({ ...personalForm, room: e.target.value })}
                  placeholder="VD: P.201, Zoom..."
                  className="w-full px-3 py-2 border border-slate-200/90 bg-[#F8FAFC] focus:bg-white rounded-lg text-xs font-medium focus:border-[#1D4ED8] outline-none"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setIsAddPersonalModalOpen(false)}
                className="px-4 py-2 bg-[#F8FAFC] hover:bg-slate-100 text-slate-700 border border-slate-200/90 rounded-lg text-xs font-semibold transition-colors cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="submit"
                className="px-4 py-2 bg-[#1D4ED8] hover:bg-blue-800 text-white rounded-lg text-xs font-semibold transition-colors cursor-pointer"
              >
                Lưu môn học
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
