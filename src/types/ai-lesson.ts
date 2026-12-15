/**
 * Kiểu dữ liệu cho Bảng Giảng AI Tương Tác (Virtual Timeline).
 * Toàn bộ bài giảng là JSON + KaTeX + SVG, chạy hoàn toàn trên trình duyệt.
 */

/** Thao tác của cây bút stylus khi nhấn mạnh một ý. */
export interface AiPenAction {
  type: "none" | "underline" | "circle" | "box" | "arrow_next";
  /** Cụm từ hoặc biểu thức cần gạch chân / đóng khung nhấn mạnh. */
  highlightText?: string;
  /** Màu nét bút nhấn, mặc định "#DC2626". */
  color?: string;
}

/** Một nét vẽ SVG trên bảng hình vẽ. */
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
  stroke?: string;
  strokeWidth?: number;
  dashed?: boolean;
  fill?: string;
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
  /** Lời giảng sư phạm của AI. */
  speech: string;
  /** Nhãn bước ngắn gọn, VD: "Bước 1: Tìm tập xác định". */
  boardTitle?: string;
  /** Nội dung công thức và lời giải viết lên bảng (hỗ trợ $...$, $$...$$). */
  boardLatex: string;
  /** Các nét vẽ cần tô sáng khi đang giảng bước này. */
  highlightDiagramIds?: string[];
  penAction?: AiPenAction;
}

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
  steps: AiLessonStep[];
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
