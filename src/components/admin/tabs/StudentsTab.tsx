"use client";

import React, { useMemo, useState } from "react";
import { Search, Globe, Users, Check, Trash2, X, RotateCcw } from "lucide-react";

interface StudentsTabProps {
  registeredStudents: any[];
  studentFilter: "all" | "pending" | "approved" | "rejected";
  setStudentFilter: (f: "all" | "pending" | "approved" | "rejected") => void;
  studentSearch: string;
  setStudentSearch: (s: string) => void;
  handleUpdateStudentStatus: (studentId: string, status: "approved" | "rejected") => Promise<void>;
  handleDeleteStudent: (studentId: string) => Promise<void>;
}

type ModeFilterType = "all" | "offline" | "online";
type GradeFilterType = "all" | "12" | "11" | "10";

// CHUẨN HÓA KHỐI LỚP THÔNG MINH
const normalizeStudentGrade = (
  gradeRaw: any
): { key: "12" | "11" | "10" | "other"; label: string } => {
  const raw = String(gradeRaw ?? "").trim();
  if (!raw) {
    return { key: "12", label: "Lớp 12" };
  }

  const lower = raw.toLowerCase();
  if (/(?:^|\D)12(?:\D|$)/.test(lower)) {
    return { key: "12", label: "Lớp 12" };
  }
  if (/(?:^|\D)11(?:\D|$)/.test(lower)) {
    return { key: "11", label: "Lớp 11" };
  }
  if (/(?:^|\D)10(?:\D|$)/.test(lower)) {
    return { key: "10", label: "Lớp 10" };
  }

  return { key: "other", label: raw };
};

export default function StudentsTab({
  registeredStudents = [],
  studentFilter,
  setStudentFilter,
  studentSearch,
  setStudentSearch,
  handleUpdateStudentStatus,
  handleDeleteStudent
}: StudentsTabProps) {
  const [modeFilter, setModeFilter] = useState<ModeFilterType>("all");
  const [gradeFilter, setGradeFilter] = useState<GradeFilterType>("all");

  // HÀM KIỂM TRA HÌNH THỨC HỌC TẬP THÔNG MINH (CHỐNG NHẢY SAI THÀNH ONLINE)
  const isStudentOffline = (s: any): boolean => {
    const mode = String(
      s?.learning_mode || s?.learningMode || s?.study_mode || s?.studyMode || ""
    )
      .toLowerCase()
      .trim();
    return mode === "offline" || mode.includes("off");
  };

  // HÀM LẤY SỐ ĐIỆN THOẠI ĐA NGUỒN
  const getStudentPhone = (s: any): string => {
    return s?.phone || s?.phone_number || s?.phoneNumber || s?.tel || "";
  };

  // HÀM LẤY EMAIL ĐA NGUỒN
  const getStudentEmail = (s: any): string => {
    return s?.email || s?.user_email || s?.userEmail || "";
  };

  // HÀM CHUẨN HÓA TRẠNG THÁI DUYỆT
  const getStudentStatus = (s: any): "pending" | "approved" | "rejected" => {
    const raw = s?.approval_status || s?.status || (s?.is_approved ? "approved" : "pending");
    if (raw === "approved" || raw === "rejected" || raw === "pending") {
      return raw;
    }
    return s?.is_approved ? "approved" : "pending";
  };

  // THỐNG KÊ SỐ LƯỢNG CHO KPI & BỘ LỌC
  const stats = useMemo(() => {
    let online = 0;
    let offline = 0;
    let pending = 0;
    let approved = 0;
    let rejected = 0;
    let grade12 = 0;
    let grade11 = 0;
    let grade10 = 0;

    for (const s of registeredStudents) {
      if (isStudentOffline(s)) {
        offline += 1;
      } else {
        online += 1;
      }

      const st = getStudentStatus(s);
      if (st === "pending") pending += 1;
      else if (st === "approved") approved += 1;
      else rejected += 1;

      const gradeInfo = normalizeStudentGrade(s?.grade);
      if (gradeInfo.key === "12") grade12 += 1;
      else if (gradeInfo.key === "11") grade11 += 1;
      else if (gradeInfo.key === "10") grade10 += 1;
    }

    return {
      total: registeredStudents.length,
      online,
      offline,
      pending,
      approved,
      rejected,
      grade12,
      grade11,
      grade10
    };
  }, [registeredStudents]);

  // DANH SÁCH HỌC VIÊN SAU KHI ÁP DỤNG ĐỒNG THỜI 4 BỘ LỌC
  const filteredStudents = useMemo(() => {
    const q = studentSearch.trim().toLowerCase();

    return registeredStudents.filter((s) => {
      if (studentFilter !== "all" && getStudentStatus(s) !== studentFilter) {
        return false;
      }

      const offline = isStudentOffline(s);
      if (modeFilter === "offline" && !offline) return false;
      if (modeFilter === "online" && offline) return false;

      if (gradeFilter !== "all") {
        const gradeInfo = normalizeStudentGrade(s?.grade);
        if (gradeInfo.key !== gradeFilter) return false;
      }

      if (q) {
        const name = String(s?.full_name || s?.name || "").toLowerCase();
        const email = getStudentEmail(s).toLowerCase();
        const school = String(s?.school || "").toLowerCase();
        const phone = getStudentPhone(s).toLowerCase();
        const rawSbd = String(s?.student_code || s?.sbd || "").toLowerCase();
        const paddedSbd = rawSbd
          ? rawSbd.replace(/\D/g, "").padStart(6, "0").slice(-6)
          : "";
        const gradeLabel = normalizeStudentGrade(s?.grade).label.toLowerCase();

        const matched =
          name.includes(q) ||
          email.includes(q) ||
          school.includes(q) ||
          phone.includes(q) ||
          rawSbd.includes(q) ||
          paddedSbd.includes(q) ||
          gradeLabel.includes(q);

        if (!matched) return false;
      }

      return true;
    });
  }, [registeredStudents, studentFilter, modeFilter, gradeFilter, studentSearch]);

  const hasActiveFilters =
    studentFilter !== "all" ||
    modeFilter !== "all" ||
    gradeFilter !== "all" ||
    studentSearch.trim().length > 0;

  const handleResetFilters = () => {
    setStudentFilter("all");
    setModeFilter("all");
    setGradeFilter("all");
    setStudentSearch("");
  };

  return (
    <div className="space-y-5 animate-in fade-in duration-300 max-w-7xl mx-auto text-left font-sans antialiased">
      {/* 4 THẺ THỐNG KÊ KPI PHẲNG, ĐỒNG BỘ */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white p-4 rounded-xl border border-slate-200/90">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 block">
            Tổng học viên
          </span>
          <span className="text-2xl font-bold text-slate-900 mt-1.5 block tabular-nums">
            {stats.total}
          </span>
        </div>

        <div className="bg-white p-4 rounded-xl border border-slate-200/90">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 block">
            Học sinh Online
          </span>
          <span className="text-2xl font-bold text-[#1D4ED8] mt-1.5 block tabular-nums">
            {stats.online}
          </span>
        </div>

        <div className="bg-white p-4 rounded-xl border border-slate-200/90">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 block">
            Học sinh Offline
          </span>
          <span className="text-2xl font-bold text-slate-900 mt-1.5 block tabular-nums">
            {stats.offline}
          </span>
        </div>

        <div className="bg-white p-4 rounded-xl border border-slate-200/90">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 block">
            Chờ xét duyệt
          </span>
          <span
            className={
              "text-2xl font-bold mt-1.5 block tabular-nums " +
              (stats.pending > 0 ? "text-amber-600" : "text-slate-900")
            }
          >
            {stats.pending}
          </span>
        </div>
      </div>

      {/* THANH CÔNG CỤ LỌC 2 HÀNG GỌN GÀNG */}
      <div className="bg-white p-4 rounded-xl border border-slate-200/90 space-y-3">
        {/* HÀNG 1: TRẠNG THÁI + TÌM KIẾM */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[#F8FAFC] border border-slate-200/90 w-fit">
            {[
              { key: "all" as const, label: "Tất cả", count: stats.total },
              { key: "pending" as const, label: "Chờ duyệt", count: stats.pending },
              { key: "approved" as const, label: "Đã duyệt", count: stats.approved },
              { key: "rejected" as const, label: "Bị khóa", count: stats.rejected }
            ].map((tab) => {
              const isActive = studentFilter === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setStudentFilter(tab.key)}
                  className={
                    "px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap " +
                    (isActive
                      ? "bg-[#1D4ED8] text-white"
                      : "text-slate-600 hover:text-slate-900 hover:bg-white")
                  }
                >
                  <span>{tab.label}</span>
                  <span
                    className={
                      "text-[11px] px-1.5 py-0.5 rounded font-semibold tabular-nums " +
                      (isActive
                        ? "bg-white/20 text-white"
                        : "bg-slate-200/70 text-slate-600")
                    }
                  >
                    {tab.count}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="relative w-full lg:w-80">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={studentSearch}
              onChange={(e) => setStudentSearch(e.target.value)}
              placeholder="Tìm tên, SBD, email, trường, SĐT..."
              className="w-full pl-9 pr-8 py-2 bg-[#F8FAFC] border border-slate-200/90 rounded-lg text-xs font-medium text-slate-800 placeholder:text-slate-400 outline-none focus:bg-white focus:border-[#1D4ED8] transition-colors"
            />
            {studentSearch.length > 0 && (
              <button
                type="button"
                onClick={() => setStudentSearch("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 transition-colors cursor-pointer"
                title="Xóa từ khóa"
                aria-label="Xóa từ khóa tìm kiếm"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* HÀNG 2: HÌNH THỨC HỌC + KHỐI LỚP + ĐẶT LẠI */}
        <div className="border-t border-slate-100 pt-3 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          {/* CỤM LỌC HÌNH THỨC HỌC */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mr-1">
              Hình thức:
            </span>
            {[
              { key: "all" as const, label: "Tất cả hình thức", count: stats.total },
              { key: "offline" as const, label: "Offline", count: stats.offline },
              { key: "online" as const, label: "Online", count: stats.online }
            ].map((item) => {
              const isActive = modeFilter === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setModeFilter(item.key)}
                  className={
                    "px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap " +
                    (isActive
                      ? "bg-blue-50 text-[#1D4ED8] border-blue-200"
                      : "bg-white text-slate-600 border-slate-200/90 hover:bg-[#F8FAFC] hover:text-slate-900")
                  }
                >
                  <span>{item.label}</span>
                  <span
                    className={
                      "text-[11px] tabular-nums " +
                      (isActive ? "text-[#1D4ED8]/80" : "text-slate-400")
                    }
                  >
                    ({item.count})
                  </span>
                </button>
              );
            })}
          </div>

          {/* CỤM LỌC KHỐI LỚP + NÚT ĐẶT LẠI */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mr-1">
              Khối lớp:
            </span>
            {[
              { key: "all" as const, label: "Tất cả khối", count: stats.total },
              { key: "12" as const, label: "Lớp 12", count: stats.grade12 },
              { key: "11" as const, label: "Lớp 11", count: stats.grade11 },
              { key: "10" as const, label: "Lớp 10", count: stats.grade10 }
            ].map((item) => {
              const isActive = gradeFilter === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setGradeFilter(item.key)}
                  className={
                    "px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap " +
                    (isActive
                      ? "bg-blue-50 text-[#1D4ED8] border-blue-200"
                      : "bg-white text-slate-600 border-slate-200/90 hover:bg-[#F8FAFC] hover:text-slate-900")
                  }
                >
                  <span>{item.label}</span>
                  <span
                    className={
                      "text-[11px] tabular-nums " +
                      (isActive ? "text-[#1D4ED8]/80" : "text-slate-400")
                    }
                  >
                    ({item.count})
                  </span>
                </button>
              );
            })}

            {hasActiveFilters && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="ml-1 px-2.5 py-1 rounded-lg text-xs font-semibold text-slate-600 hover:text-slate-900 bg-[#F8FAFC] hover:bg-slate-100 border border-slate-200/90 transition-colors cursor-pointer inline-flex items-center gap-1 whitespace-nowrap"
                title="Đặt lại tất cả bộ lọc"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Đặt lại bộ lọc</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* BẢNG DANH SÁCH HỌC VIÊN */}
      <div className="bg-white rounded-xl border border-slate-200/90 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-[#F8FAFC] text-[11px] font-semibold uppercase tracking-wider text-slate-500 border-b border-slate-200/90">
              <tr>
                <th className="py-3 px-3 text-center w-12">STT</th>
                <th className="py-3 px-3 text-center w-28">SBD</th>
                <th className="py-3 px-4 min-w-[180px]">Họ và tên</th>
                <th className="py-3 px-4 min-w-[190px]">Liên hệ</th>
                <th className="py-3 px-4 min-w-[170px]">Trường THPT</th>
                <th className="py-3 px-3 text-center w-28">Khối lớp</th>
                <th className="py-3 px-3 text-center w-28">Hình thức</th>
                <th className="py-3 px-3 text-center w-28">Trạng thái</th>
                <th className="py-3 px-4 text-right w-32 whitespace-nowrap">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredStudents.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-12 px-4 text-center">
                    <div className="max-w-sm mx-auto space-y-2">
                      <p className="text-sm font-semibold text-slate-700">
                        Không tìm thấy học viên phù hợp
                      </p>
                      <p className="text-xs text-slate-500">
                        {hasActiveFilters
                          ? "Không có học viên nào khớp với bộ lọc hoặc từ khóa tìm kiếm hiện tại."
                          : "Danh sách học viên đăng ký hiện đang trống."}
                      </p>
                      {hasActiveFilters && (
                        <button
                          type="button"
                          onClick={handleResetFilters}
                          className="mt-2 px-3 py-1.5 rounded-lg text-xs font-semibold text-[#1D4ED8] bg-blue-50 hover:bg-blue-100 border border-blue-200 transition-colors cursor-pointer inline-flex items-center gap-1.5"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>Đặt lại bộ lọc</span>
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ) : (
                filteredStudents.map((student, idx) => {
                  const statusVal = getStudentStatus(student);
                  const isPending = statusVal === "pending";
                  const isApproved = statusVal === "approved";
                  const phoneVal = getStudentPhone(student);
                  const emailVal = getStudentEmail(student);
                  const isOffline = isStudentOffline(student);
                  const gradeInfo = normalizeStudentGrade(student?.grade);
                  const rawSbd = student?.student_code || student?.sbd;
                  const formattedSbd = rawSbd
                    ? String(rawSbd).replace(/\D/g, "").padStart(6, "0").slice(-6)
                    : "";

                  return (
                    <tr
                      key={student.id || idx}
                      className="hover:bg-[#F8FAFC] transition-colors bg-white"
                    >
                      {/* 1. STT */}
                      <td className="py-3.5 px-3 text-center font-medium text-slate-400 tabular-nums w-12">
                        {idx + 1}
                      </td>

                      {/* 2. SBD */}
                      <td className="py-3.5 px-3 text-center w-28">
                        {formattedSbd ? (
                          <span className="inline-block font-mono font-bold text-xs px-2 py-0.5 rounded bg-[#F8FAFC] text-slate-800 border border-slate-200/90 whitespace-nowrap">
                            {formattedSbd}
                          </span>
                        ) : (
                          <span className="inline-block text-[11px] font-medium text-slate-400 whitespace-nowrap">
                            Chưa cấp
                          </span>
                        )}
                      </td>

                      {/* 3. HỌ VÀ TÊN */}
                      <td className="py-3.5 px-4 min-w-[180px]">
                        <div className="font-semibold text-slate-900 whitespace-nowrap">
                          {student.full_name || student.name || "Chưa cập nhật"}
                        </div>
                        <div className="text-[11px] text-slate-400 font-normal mt-0.5 whitespace-nowrap">
                          ĐK: {new Date(student.created_at || Date.now()).toLocaleDateString("vi-VN")}
                        </div>
                      </td>

                      {/* 4. LIÊN HỆ */}
                      <td className="py-3.5 px-4 min-w-[190px]">
                        <div className="font-medium text-slate-700 break-all">
                          {emailVal ? (
                            emailVal
                          ) : (
                            <span className="text-slate-400 italic">Chưa có email</span>
                          )}
                        </div>
                        <div className="text-[11px] font-medium text-slate-500 mt-0.5 tabular-nums whitespace-nowrap">
                          {phoneVal ? phoneVal : <span className="text-slate-300">--</span>}
                        </div>
                      </td>

                      {/* 5. TRƯỜNG THPT */}
                      <td className="py-3.5 px-4 min-w-[170px]">
                        <div className="font-medium text-slate-700">
                          {student.school || "THPT"}
                        </div>
                      </td>

                      {/* 6. KHỐI LỚP */}
                      <td className="py-3.5 px-3 text-center w-28">
                        <span className="inline-block px-2.5 py-0.5 rounded-md bg-[#F8FAFC] text-slate-700 border border-slate-200/90 font-semibold text-xs whitespace-nowrap">
                          {gradeInfo.label}
                        </span>
                      </td>

                      {/* 7. HÌNH THỨC */}
                      <td className="py-3.5 px-3 text-center w-28">
                        {isOffline ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 bg-[#F8FAFC] text-slate-700 font-semibold text-[11px] rounded-md border border-slate-200/90 whitespace-nowrap">
                            <Users className="w-3 h-3 text-slate-500" />
                            <span>Offline</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 bg-blue-50 text-[#1D4ED8] font-semibold text-[11px] rounded-md border border-blue-200 whitespace-nowrap">
                            <Globe className="w-3 h-3" />
                            <span>Online</span>
                          </span>
                        )}
                      </td>

                      {/* 8. TRẠNG THÁI */}
                      <td className="py-3.5 px-3 text-center w-28">
                        {isPending ? (
                          <span className="inline-block px-2.5 py-0.5 bg-amber-50 text-amber-700 font-semibold text-[11px] rounded-md border border-amber-200 whitespace-nowrap">
                            Chờ duyệt
                          </span>
                        ) : isApproved ? (
                          <span className="inline-block px-2.5 py-0.5 bg-emerald-50 text-emerald-700 font-semibold text-[11px] rounded-md border border-emerald-200 whitespace-nowrap">
                            Đã duyệt
                          </span>
                        ) : (
                          <span className="inline-block px-2.5 py-0.5 bg-rose-50 text-rose-700 font-semibold text-[11px] rounded-md border border-rose-200 whitespace-nowrap">
                            Đã khóa
                          </span>
                        )}
                      </td>

                      {/* 9. THAO TÁC */}
                      <td className="py-3.5 px-4 text-right w-32 whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          {isPending && (
                            <button
                              type="button"
                              onClick={() => handleUpdateStudentStatus(student.id, "approved")}
                              className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-semibold transition-colors inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>Duyệt</span>
                            </button>
                          )}
                          {isApproved && (
                            <button
                              type="button"
                              onClick={() => handleUpdateStudentStatus(student.id, "rejected")}
                              className="px-2.5 py-1 bg-white hover:bg-amber-50 text-amber-700 border border-slate-200/90 hover:border-amber-200 rounded-lg text-xs font-semibold transition-colors cursor-pointer"
                              title="Khóa quyền vào học"
                            >
                              Khóa
                            </button>
                          )}
                          {!isApproved && !isPending && (
                            <button
                              type="button"
                              onClick={() => handleUpdateStudentStatus(student.id, "approved")}
                              className="px-2.5 py-1 bg-white hover:bg-blue-50 text-[#1D4ED8] border border-slate-200/90 hover:border-blue-200 rounded-lg text-xs font-semibold transition-colors cursor-pointer"
                              title="Mở khóa lại"
                            >
                              Mở lại
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleDeleteStudent(student.id)}
                            className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
                            title="Xóa học sinh vĩnh viễn"
                            aria-label="Xóa học sinh"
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

        {/* CHÂN BẢNG HIỂN THỊ TỔNG SỐ KẾT QUẢ */}
        {registeredStudents.length > 0 && (
          <div className="px-4 py-2.5 bg-[#F8FAFC] border-t border-slate-200/90 flex items-center justify-between text-[11px] text-slate-500">
            <span>
              Hiển thị <strong className="font-semibold text-slate-700">{filteredStudents.length}</strong> /{" "}
              <strong className="font-semibold text-slate-700">{registeredStudents.length}</strong> học viên
            </span>
            {hasActiveFilters && (
              <span className="text-slate-400">Đang áp dụng bộ lọc</span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
