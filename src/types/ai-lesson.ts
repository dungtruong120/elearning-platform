/**
 * Kiểu dữ liệu cho Bảng Giảng AI Tương Tác (Virtual Timeline).
 * Toàn bộ bài giảng là JSON + KaTeX + SVG, chạy hoàn toàn trên trình duyệt.
 *
 * Quy trình giảng sư phạm chuẩn của một câu:
 *   Bước 0  Phân tích đề: bút khoanh / gạch chân từ khóa ngay trên đề gốc (penAction.target = "prompt").
 *   Bước 1+ Lập luận "tại sao" rồi tính toán, không nhảy bước.
 *   Bước cuối  Chốt đáp án.
 */

/** Thao tác của cây bút stylus khi nhấn mạnh một ý. */
export interface AiPenAction {
  type: "none" | "underline" | "circle" | "box" | "arrow_next";
  /**
   * Nơi bút viết nhấn mạnh:
   * - "board" (mặc định): quanh dòng kết quả cuối của bước trên bảng lời giải.
   * - "prompt": khoanh / gạch chân cụm từ khóa ngay trên đề bài gốc (dạ quang vàng).
   */
  target?: "board" | "prompt";
  /**
   * Cụm từ cần nhấn mạnh. Với target = "prompt" đây là đoạn chữ thường (không nằm trong $...$)
   * có mặt nguyên văn trong `promptHtml`.
   */
  highlightText?: string;
  /** Màu nét bút nhấn, mặc định "#DC2626". */
  color?: string;
}

/** Một nét vẽ SVG trên bảng hình vẽ (phong cách đồ thị sách giáo khoa: nét mảnh). */
export interface AiDiagramElement {
  id: string;
  kind: "path" | "line" | "circle" | "point" | "label";
  /** path */
  d?: string;
  /** line */
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
  /** circle / point */
  cx?: number;
  cy?: number;
  r?: number;
  /** label */
  x?: number;
  y?: number;
  text?: string;
  /** Mặc định "#1E293B" (nét đứt: "#64748B"). */
  stroke?: string;
  /** Mặc định 1.5 (nét đứt: 1.1). */
  strokeWidth?: number;
  dashed?: boolean;
  /** Mẫu nét đứt, mặc định "3 3" (cạnh khuất hình học nên dùng "4 3"). */
  dashArray?: string;
  fill?: string;
  /** Chỉ hiện khi được tô sáng (dùng cho mảng tô nền như mặt đáy). */
  onlyWhenHighlighted?: boolean;
  /** Bước bắt đầu được vẽ ra. 0 hoặc undefined = có sẵn từ đầu. */
  drawAtStep?: number;
}

export interface AiQuestionDiagram {
  type: "svg_vector" | "image_overlay" | "none";
  /** Mặc định "0 0 360 280". */
  viewBox?: string;
  /** Ảnh gốc từ đề thi (nếu có). */
  baseImageUrl?: string;
  elements: AiDiagramElement[];
}

export interface AiLessonStep {
  stepIndex: number;
  /** Mốc bắt đầu trong nội bộ câu hỏi (ms). */
  startMs: number;
  /** Mốc kết thúc trong nội bộ câu hỏi (ms). */
  endMs: number;
  /** Lời giảng sư phạm của AI (giải thích vì sao, không chỉ nêu kết quả). */
  speech: string;
  /** Nhãn bước ngắn gọn, VD: "Bước 1: Tính đạo hàm". */
  boardTitle?: string;
  /** Nội dung lời giải viết lên bảng ($...$, $$...$$; mỗi dòng cách nhau bằng "\n"). */
  boardLatex: string;
  /** Các nét vẽ cần tô sáng khi đang giảng bước này. */
  highlightDiagramIds?: string[];
  penAction?: AiPenAction;
}

/** Nguồn của lời giải đang dùng cho câu hỏi. */
export type AiSolutionSource = "teacher" | "source" | "ai";

export interface AiQuestionLesson {
  questionId: string;
  questionNumber: number;
  /** VD: "Câu 1". */
  questionLabel: string;
  /** VD: "Cực trị hàm số". */
  topicTag?: string;
  /** Đề bài gốc (LaTeX). */
  promptHtml: string;
  options?: { key: string; textHtml: string }[];
  correctAnswer?: string;
  /** Link .mp3 thật. Nếu trống: dùng bộ đếm thời gian ảo + giọng đọc trình duyệt tùy chọn. */
  audioUrl?: string;
  totalDurationMs: number;
  diagram?: AiQuestionDiagram;
  /** Các bước giảng do AI soạn. Có thể để trống nếu đã có lời giải của giáo viên / đề gốc. */
  steps: AiLessonStep[];

  /**
   * Lời giải / mẹo giải do giáo viên nhập ở Admin. Mỗi dòng là một bước viết tay.
   * Nếu có, trình phát dùng đúng các dòng này (không đổi sang cách giải khác của AI).
   */
  teacherCustomNotes?: string;
  /** Lời giải gốc lấy từ đề Word (HTML/LaTeX). Dùng khi không có teacherCustomNotes. */
  sourceSolutionHtml?: string;
  /** Ép nguồn lời giải. Mặc định: teacher, rồi source, rồi ai. */
  solutionSource?: AiSolutionSource;
}

export interface VirtualTimelineSegment {
  id: string;
  kind: "intro" | "question" | "transition" | "outro";
  globalStartMs: number;
  globalEndMs: number;
  durationMs: number;
  questionLesson?: AiQuestionLesson;
  title: string;
}
