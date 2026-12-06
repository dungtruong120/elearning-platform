"use client";

import React, { useState } from "react";
import { RefreshCw, ShieldCheck, Menu, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { AdminTab } from "@/types/admin";

interface AdminHeaderProps {
  activeTab: AdminTab | "paper-exams" | string;
  onSyncData: () => Promise<void>;
  isDesktopSidebarCollapsed?: boolean;
  onToggleDesktopSidebar?: () => void;
  onOpenMobileSidebar?: () => void;
}

export default function AdminHeader({
  activeTab,
  onSyncData,
  isDesktopSidebarCollapsed = false,
  onToggleDesktopSidebar,
  onOpenMobileSidebar
}: AdminHeaderProps) {
  const [isSyncing, setIsSyncing] = useState(false);

  const getHeaderTitle = () => {
    switch (activeTab) {
      case "lessons":
        return "Quản lý nội dung bài học";
      case "practice":
        return "Quản trị Kho Luyện đề";
      case "paper-exams":
        return "Chấm thi & Bài giấy OMR";
      case "analytics":
        return "Tổng hợp điểm & Xếp hạng";
      case "notifications":
        return "Phát Thông Báo Học Sinh";
      case "students":
        return "Quản lý Học viên & Duyệt Tài khoản";
      case "reports":
        return "Sổ Nhận Xét & Báo Cáo Phụ Huynh";
      case "online_schedule":
      default:
        return "Lịch học & Điểm danh Online";
    }
  };

  const handleSyncClick = async () => {
    if (isSyncing) return;
    setIsSyncing(true);
    try {
      await onSyncData();
    } finally {
      setIsSyncing(false);
    }
  };

  return (
    <header className="h-14 bg-white border-b border-slate-200/90 px-4 sm:px-6 flex items-center justify-between gap-3 shrink-0 sticky top-0 z-10 font-sans antialiased">
      <div className="flex items-center gap-3 min-w-0">
        {onOpenMobileSidebar && (
          <button
            type="button"
            onClick={onOpenMobileSidebar}
            className="lg:hidden px-2.5 py-1.5 rounded-lg bg-[#F8FAFC] hover:bg-slate-100 text-slate-700 border border-slate-200/90 text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition shrink-0"
          >
            <Menu className="w-4 h-4 text-[#1D4ED8]" />
            <span>Menu</span>
          </button>
        )}

        {onToggleDesktopSidebar && (
          <button
            type="button"
            onClick={onToggleDesktopSidebar}
            className="hidden lg:inline-flex px-2.5 py-1.5 rounded-lg bg-[#F8FAFC] hover:bg-slate-100 text-slate-600 border border-slate-200/90 text-xs font-semibold items-center gap-1.5 cursor-pointer transition shrink-0"
          >
            {isDesktopSidebarCollapsed ? (
              <>
                <PanelLeftOpen className="w-4 h-4 text-[#1D4ED8]" />
                <span>Mở Menu</span>
              </>
            ) : (
              <>
                <PanelLeftClose className="w-4 h-4 text-slate-500" />
                <span>Thu gọn</span>
              </>
            )}
          </button>
        )}

        {(onOpenMobileSidebar || onToggleDesktopSidebar) && (
          <div className="hidden sm:block h-4 w-px bg-slate-200 shrink-0" />
        )}

        <h2 className="font-bold text-slate-900 tracking-tight text-sm sm:text-[15px] truncate">
          {getHeaderTitle()}
        </h2>
      </div>

      <div className="flex items-center gap-2.5 shrink-0">
        <button
          type="button"
          disabled={isSyncing}
          onClick={handleSyncClick}
          title="Làm mới dữ liệu từ Supabase"
          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-[#F8FAFC] text-[#1D4ED8] rounded-lg text-xs font-semibold transition cursor-pointer border border-slate-200/90 disabled:opacity-60"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? "animate-spin" : ""}`} />
          <span>Đồng bộ</span>
        </button>

        <div className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#F8FAFC] border border-slate-200/90 rounded-lg text-xs font-semibold text-slate-700 select-none">
          <ShieldCheck className="w-3.5 h-3.5 text-[#1D4ED8]" />
          <span className="hidden sm:inline">Quản trị viên</span>
        </div>
      </div>
    </header>
  );
}
