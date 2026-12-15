/**
 * Kiểu dữ liệu chuẩn cho hệ thống Bảng Giảng AI Tương Tác (Tâm Chí Tài EduNexus).
 * Kịch bản JSON nhẹ (~8 KB/câu) lưu trong cột `data` (JSONB), audio MP3 48kbps
 * lưu trên Supabase Storage bucket `exam-media`.
 */

/** Thao tác của cây bút stylus khi nhấn mạnh từ khóa đề bài hoặc kết quả trên bảng. */
export interface AiPenAction {
  type: "none" | "underline" | "circle" | "box";
  /**
   * Vị trí bút nhấn mạnh:
   * - "prompt": khoanh / gạch chân cụm từ khóa ngay trên đề bài gốc (Bước 0).
   * - "board" (mặc định): gạch chân / đóng khung dòng kết quả trên bảng lời giải.
   */
  target?: "board" | "prompt";
  /** Cụm từ hoặc biểu thức cần gạch chân / khoanh tròn / đóng khung nhấn mạnh. */
  highlightText?: string;
  /** Màu nét bút nhấn, mặc định "#DC2626". */
  color?: string;
}

/** Một phần tử nét vẽ SVG chuẩn sách giáo khoa (nét mảnh #1E293B, strokeWidth 1.5). */
export interface AiDiagramElement {
  id: string;
  kind: "path" | "line" | "circle" | "point" | "label";
  /** Đường cong / đa giác cho kind="path". */
  d?: string;
  /** Đoạn thẳng cho kind="line". */
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
  /** Đường tròn / chấm điểm cho kind="circle" | "point". */
  cx?: number;
  cy?: number;
  r?: number;
  /** Nhãn tọa độ / đỉnh cho kind="label". */
  x?: number;
  y?: number;
  text?: string;
  /** Mặc định "#1E293B" (đường gióng nét đứt: "#64748B"). */
  stroke?: string;
  /** Mặc định 1.5 (đường gióng nét đứt: 1.1). */
  strokeWidth?: number;
  dashed?: boolean;
  /** Mẫu nét đứt, mặc định "3 3" (cạnh khuất hình học không gian: "4 3"). */
  dashArray?: string;
  fill?: string;
  /** Chỉ hiển thị khi id nằm trong highlightDiagramIds (VD: mảng tô nền mặt đáy). */
  onlyWhenHighlighted?: boolean;
  /** Bước bắt đầu vẽ nét này; 0 hoặc undefined = hiện sẵn từ đầu. */
  drawAtStep?: number;
}

export interface AiQuestionDiagram {
  type: "svg_vector" | "image_overlay" | "none";
  /** Mặc định "0 0 360 280". */
  viewBox?: string;
  /** Ảnh gốc trích từ file đề Word (khi type = "image_overlay"). */
  baseImageUrl?: string;
  elements: AiDiagramElement[];
}

export interface AiLessonStep {
  stepIndex: number;
  /** Mốc bắt đầu trong nội bộ câu hỏi (ms). */
  startMs: number;
  /** Mốc kết thúc trong nội bộ câu hỏi (ms). */
  endMs: number;
  /** Lời giảng sư phạm tiếng Việt tự nhiên (không chứa LaTeX thô) cho Edge-TTS. */
  speech: string;
  /** Nhãn bước ngắn gọn, VD: "Bước 0: Phân tích đề bài". */
  boardTitle?: string;
  /** Nội dung lời giải & công thức KaTeX viết lên bảng ($...$, $$...$$). */
  boardLatex: string;
  /** Danh sách id các nét vẽ ở cột hình vẽ cần tô sáng đồng bộ. */
  highlightDiagramIds?: string[];
  /** Chú thích trực quan ngắn gọn (10-14 từ, hỗ trợ $...$) hiển thị dưới hình vẽ ở bước này. */
  diagramNote?: string;
  penAction?: AiPenAction;
}

export interface AiQuestionLesson {
  questionId: string;
  questionNumber: number;
  /** VD: "Câu 1". */
  questionLabel: string;
  /** VD: "Cực trị hàm số", "Thể tích khối chóp". */
  topicTag?: string;
  /** Đề bài gốc (LaTeX / văn bản). */
  promptHtml: string;
  options?: { key: string; textHtml: string }[];
  correctAnswer?: string;
  /** Lời giải & mẹo giải nhanh của giáo viên làm nguồn chuẩn để AI bám sát. */
  teacherSolution?: string;
  /** Link file MP3 thật trên Supabase Storage (Edge-TTS). Rỗng khi dùng fallback. */
  audioUrl?: string;
  /** Tên giọng đọc Edge-TTS, mặc định "vi-VN-NamMinhNeural". */
  voiceName?: string;
  totalDurationMs: number;
  diagram?: AiQuestionDiagram;
  steps: AiLessonStep[];
  updatedAt?: string;
}

export interface VirtualTimelineSegment {
  id: string;
  kind: "intro" | "question" | "outro";
  globalStartMs: number;
  globalEndMs: number;
  durationMs: number;
  questionLesson?: AiQuestionLesson;
  title: string;
}
