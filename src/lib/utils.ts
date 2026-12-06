import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// Chuyển đổi YouTube hoặc Google Drive link sang link Embed iframe chuẩn
export function formatEmbedUrl(url: string): string {
  if (!url) return "";

  const cleanUrl = String(url).trim();
  if (!cleanUrl) return "";

  // Xử lý link Google Drive: /file/d/{FILE_ID}/view hoặc ?id={FILE_ID} -> /file/d/{FILE_ID}/preview
  if (cleanUrl.includes("drive.google.com")) {
    const driveMatch =
      cleanUrl.match(/\/file\/d\/([a-zA-Z0-9_-]+)/) ||
      cleanUrl.match(/[?&]id=([a-zA-Z0-9_-]+)/);
    if (driveMatch && driveMatch[1]) {
      return `https://drive.google.com/file/d/${driveMatch[1]}/preview`;
    }
  }

  // Xử lý mọi định dạng link YouTube (watch, youtu.be, shorts, live, embed, v, mobile, ?si=...)
  const ytMatch = cleanUrl.match(
    /(?:youtube\.com\/(?:watch\?.*v=|embed\/|v\/|shorts\/|live\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/
  );
  if (ytMatch && ytMatch[1]) {
    return `https://www.youtube.com/embed/${ytMatch[1]}`;
  }

  // Nếu là URL hợp lệ khác (ví dụ link embed sẵn) thì giữ nguyên
  if (/^https?:\/\//i.test(cleanUrl)) {
    return cleanUrl;
  }

  return "";
}
