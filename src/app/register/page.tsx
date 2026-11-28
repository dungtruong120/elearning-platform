"use client";

import React, { useState } from "react";
import Link from "next/link";
import { supabase } from "@/lib/supabaseClient";
import {
  User,
  Mail,
  Lock,
  Phone,
  School,
  ArrowRight,
  AlertCircle,
  CheckCircle2,
  Globe,
  Users,
  Eye,
  EyeOff,
  Loader2,
} from "lucide-react";

export default function RegisterPage() {
  const [formData, setFormData] = useState({
    fullName: "",
    email: "",
    phone: "",
    password: "",
    confirmPassword: "",
    school: "",
    grade: "Lớp 12",
    learningMode: "offline" as "online" | "offline",
  });

  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [isSuccess, setIsSuccess] = useState(false);

  const generateNextStudentCode = async (): Promise<string> => {
    try {
      const { data } = await supabase
        .from("profiles")
        .select("student_code");

      let maxCodeNum = 0;
      if (Array.isArray(data)) {
        data.forEach((row: any) => {
          const digits = String(row?.student_code || "").replace(/\D/g, "");
          if (digits) {
            const num = parseInt(digits, 10);
            if (!isNaN(num) && num > maxCodeNum) {
              maxCodeNum = num;
            }
          }
        });
      }
      return String(maxCodeNum + 1).padStart(6, "0");
    } catch {
      return String(Date.now()).slice(-6);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage("");

    const emailTrim = formData.email.trim().toLowerCase();
    const fullNameTrim = formData.fullName.trim();
    const phoneTrim = formData.phone.trim();
    const schoolTrim = formData.school.trim() || "THPT";

    if (!fullNameTrim || !emailTrim || !formData.password) {
      setErrorMessage("Vui lòng điền đầy đủ các thông tin bắt buộc!");
      return;
    }

    if (formData.password.length < 6) {
      setErrorMessage("Mật khẩu phải có tối thiểu 6 ký tự!");
      return;
    }

    if (formData.password !== formData.confirmPassword) {
      setErrorMessage("Mật khẩu xác nhận không khớp!");
      return;
    }

    setIsSubmitting(true);

    try {
      const { data: authData, error: authError } = await supabase.auth.signUp({
        email: emailTrim,
        password: formData.password,
        options: {
          data: {
            full_name: fullNameTrim,
            role: "student",
            approval_status: "pending",
            status: "pending",
            is_approved: false,
          },
        },
      });

      if (authError) {
        const msg = String(authError.message || "");
        if (/already\s*(been\s*)?registered|already\s*exists/i.test(msg)) {
          throw new Error(
            "Email này đã được đăng ký. Vui lòng đăng nhập hoặc dùng email khác!"
          );
        }
        if (/rate\s*limit/i.test(msg)) {
          throw new Error(
            "Hệ thống đang nhận nhiều lượt đăng ký cùng lúc, vui lòng thử lại sau ít phút!"
          );
        }
        throw new Error(msg || "Không thể khởi tạo tài khoản.");
      }

      const userId = authData.user?.id;
      if (!userId) {
        throw new Error("Không thể khởi tạo tài khoản. Vui lòng thử lại!");
      }

      const nextStudentCode = await generateNextStudentCode();
      const nowIso = new Date().toISOString();

      const profilePayload = {
        id: userId,
        full_name: fullNameTrim,
        email: emailTrim,
        phone: phoneTrim,
        phone_number: phoneTrim,
        school: schoolTrim,
        grade: formData.grade,
        role: "student",
        student_code: nextStudentCode,
        learning_mode: formData.learningMode,
        study_mode: formData.learningMode,
        status: "pending",
        approval_status: "pending",
        is_approved: false,
        is_locked: false,
        created_at: nowIso,
        updated_at: nowIso,
      };

      const { data: existingProfile } = await supabase
        .from("profiles")
        .select("id")
        .eq("id", userId)
        .maybeSingle();

      if (existingProfile?.id) {
        const { error: updateError } = await supabase
          .from("profiles")
          .update(profilePayload)
          .eq("id", userId);

        if (updateError) {
          throw new Error(
            `Không thể cập nhật hồ sơ học viên: ${updateError.message}`
          );
        }
      } else {
        const { error: insertError } = await supabase
          .from("profiles")
          .insert([profilePayload]);

        if (insertError) {
          throw new Error(
            `Không thể lưu hồ sơ học viên vào hệ thống: ${insertError.message}`
          );
        }
      }

      setIsSuccess(true);
    } catch (err: any) {
      setErrorMessage(
        err?.message || "Đăng ký không thành công. Vui lòng kiểm tra lại!"
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  if (isSuccess) {
    return (
      <div className="min-h-screen w-full bg-[#F1F5F9] flex items-center justify-center p-4 text-slate-800">
        <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs p-6 sm:p-7 max-w-md w-full space-y-5 text-center">
          <div className="w-12 h-12 rounded-xl bg-blue-50 text-[#1D4ED8] flex items-center justify-center mx-auto border border-blue-200">
            <CheckCircle2 className="w-6 h-6" />
          </div>

          <div className="space-y-1">
            <h2 className="text-xl font-bold text-slate-900 tracking-tight">
              Đăng ký thành công
            </h2>
            <p className="text-xs text-slate-500 leading-relaxed">
              Hồ sơ của bạn đã được ghi nhận và đang ở trạng thái{" "}
              <strong className="text-slate-800">Chờ xét duyệt</strong>.
            </p>
          </div>

          <div className="p-4 bg-[#F8FAFC] rounded-xl border border-slate-200/90 text-left text-xs space-y-1.5 text-slate-600">
            <div className="flex justify-between gap-2">
              <span className="text-slate-500">Họ và tên</span>
              <span className="font-semibold text-slate-900 text-right">
                {formData.fullName}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-slate-500">Email</span>
              <span className="font-semibold text-slate-900 text-right truncate">
                {formData.email}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-slate-500">Số điện thoại</span>
              <span className="font-semibold text-slate-900 text-right">
                {formData.phone || "Chưa cập nhật"}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-slate-500">Trường &amp; Khối</span>
              <span className="font-semibold text-slate-900 text-right">
                {formData.school || "THPT"} - {formData.grade}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-slate-500">Hình thức</span>
              <span className="font-semibold text-[#1D4ED8] text-right">
                {formData.learningMode === "offline"
                  ? "Lớp Offline"
                  : "Lớp Online"}
              </span>
            </div>
            <div className="flex justify-between gap-2 pt-1 border-t border-slate-200/70">
              <span className="text-slate-500">Trạng thái</span>
              <span className="font-semibold text-slate-800 text-right">
                Chờ duyệt từ giáo viên
              </span>
            </div>
          </div>

          <Link
            href="/"
            className="w-full py-2.5 bg-[#1D4ED8] hover:bg-blue-800 text-white font-semibold text-xs rounded-xl transition flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <span>Về trang đăng nhập</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen w-full bg-[#F1F5F9] flex items-center justify-center p-4 text-slate-800">
      <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs p-6 sm:p-7 max-w-md w-full space-y-4">
        <div className="space-y-0.5 text-left">
          <h1 className="text-xl font-bold text-slate-900 tracking-tight">
            Đăng ký học viên TCT
          </h1>
          <p className="text-xs text-slate-500">
            Tạo tài khoản học tập &amp; luyện thi trực tuyến
          </p>
        </div>

        {errorMessage && (
          <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{errorMessage}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3.5 text-left">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Họ và tên học sinh <span className="text-rose-500">*</span>
            </label>
            <div className="relative">
              <User className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                required
                type="text"
                placeholder="VD: Nguyễn Văn An"
                value={formData.fullName}
                onChange={(e) =>
                  setFormData({ ...formData, fullName: e.target.value })
                }
                className="w-full pl-9 pr-3 py-2 bg-[#F8FAFC] border border-slate-200/90 rounded-xl text-xs font-medium text-slate-800 outline-none focus:border-[#1D4ED8] focus:bg-white transition"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Email tài khoản <span className="text-rose-500">*</span>
              </label>
              <div className="relative">
                <Mail className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  required
                  type="email"
                  placeholder="an.nguyen@gmail.com"
                  value={formData.email}
                  onChange={(e) =>
                    setFormData({ ...formData, email: e.target.value })
                  }
                  className="w-full pl-9 pr-3 py-2 bg-[#F8FAFC] border border-slate-200/90 rounded-xl text-xs font-medium text-slate-800 outline-none focus:border-[#1D4ED8] focus:bg-white transition"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Số điện thoại / Zalo <span className="text-rose-500">*</span>
              </label>
              <div className="relative">
                <Phone className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  required
                  type="tel"
                  placeholder="0912345678"
                  value={formData.phone}
                  onChange={(e) =>
                    setFormData({ ...formData, phone: e.target.value })
                  }
                  className="w-full pl-9 pr-3 py-2 bg-[#F8FAFC] border border-slate-200/90 rounded-xl text-xs font-medium text-slate-800 outline-none focus:border-[#1D4ED8] focus:bg-white transition"
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Trường THPT <span className="text-rose-500">*</span>
              </label>
              <div className="relative">
                <School className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  required
                  type="text"
                  placeholder="VD: THPT Lê Quý Đôn"
                  value={formData.school}
                  onChange={(e) =>
                    setFormData({ ...formData, school: e.target.value })
                  }
                  className="w-full pl-9 pr-3 py-2 bg-[#F8FAFC] border border-slate-200/90 rounded-xl text-xs font-medium text-slate-800 outline-none focus:border-[#1D4ED8] focus:bg-white transition"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Khối lớp
              </label>
              <select
                value={formData.grade}
                onChange={(e) =>
                  setFormData({ ...formData, grade: e.target.value })
                }
                className="w-full px-3 py-2 bg-[#F8FAFC] border border-slate-200/90 rounded-xl text-xs font-medium text-slate-800 outline-none focus:border-[#1D4ED8] focus:bg-white transition cursor-pointer"
              >
                <option value="Lớp 12">Lớp 12</option>
                <option value="Lớp 11">Lớp 11</option>
                <option value="Lớp 10">Lớp 10</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Hình thức học tập <span className="text-rose-500">*</span>
            </label>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() =>
                  setFormData({ ...formData, learningMode: "offline" })
                }
                className={`px-3 py-2 rounded-xl border text-left transition flex items-center gap-2.5 cursor-pointer ${
                  formData.learningMode === "offline"
                    ? "border-[#1D4ED8] bg-blue-50/50 text-[#1D4ED8]"
                    : "bg-[#F8FAFC] border-slate-200/90 text-slate-600 hover:bg-slate-100/70"
                }`}
              >
                <Users className="w-4 h-4 shrink-0" />
                <div className="min-w-0">
                  <span className="font-semibold text-xs block leading-tight">
                    Lớp Offline
                  </span>
                  <span className="text-[10px] text-slate-500 block">
                    Tại cơ sở TCT
                  </span>
                </div>
              </button>

              <button
                type="button"
                onClick={() =>
                  setFormData({ ...formData, learningMode: "online" })
                }
                className={`px-3 py-2 rounded-xl border text-left transition flex items-center gap-2.5 cursor-pointer ${
                  formData.learningMode === "online"
                    ? "border-[#1D4ED8] bg-blue-50/50 text-[#1D4ED8]"
                    : "bg-[#F8FAFC] border-slate-200/90 text-slate-600 hover:bg-slate-100/70"
                }`}
              >
                <Globe className="w-4 h-4 shrink-0" />
                <div className="min-w-0">
                  <span className="font-semibold text-xs block leading-tight">
                    Lớp Online
                  </span>
                  <span className="text-[10px] text-slate-500 block">
                    Zoom &amp; Video
                  </span>
                </div>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Mật khẩu <span className="text-rose-500">*</span>
              </label>
              <div className="relative">
                <Lock className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  required
                  type={showPassword ? "text" : "password"}
                  placeholder="Tối thiểu 6 ký tự"
                  value={formData.password}
                  onChange={(e) =>
                    setFormData({ ...formData, password: e.target.value })
                  }
                  className="w-full pl-9 pr-9 py-2 bg-[#F8FAFC] border border-slate-200/90 rounded-xl text-xs font-medium text-slate-800 outline-none focus:border-[#1D4ED8] focus:bg-white transition"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-0.5 cursor-pointer"
                  aria-label={showPassword ? "Ẩn mật khẩu" : "Hiện mật khẩu"}
                >
                  {showPassword ? (
                    <EyeOff className="w-3.5 h-3.5" />
                  ) : (
                    <Eye className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Nhập lại mật khẩu <span className="text-rose-500">*</span>
              </label>
              <div className="relative">
                <Lock className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  required
                  type={showPassword ? "text" : "password"}
                  placeholder="Xác nhận mật khẩu"
                  value={formData.confirmPassword}
                  onChange={(e) =>
                    setFormData({
                      ...formData,
                      confirmPassword: e.target.value,
                    })
                  }
                  className="w-full pl-9 pr-3 py-2 bg-[#F8FAFC] border border-slate-200/90 rounded-xl text-xs font-medium text-slate-800 outline-none focus:border-[#1D4ED8] focus:bg-white transition"
                />
              </div>
            </div>
          </div>

          <button
            type="submit"
            disabled={isSubmitting}
            className="w-full py-2.5 bg-[#1D4ED8] hover:bg-blue-800 text-white font-semibold text-xs rounded-xl transition flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Đang gửi hồ sơ...</span>
              </>
            ) : (
              <>
                <span>Gửi hồ sơ đăng ký tài khoản</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </>
            )}
          </button>
        </form>

        <div className="pt-3 border-t border-slate-100 text-center">
          <p className="text-xs text-slate-500">
            Đã có tài khoản?{" "}
            <Link
              href="/"
              className="font-semibold text-[#1D4ED8] hover:underline cursor-pointer"
            >
              Đăng nhập ngay
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}
