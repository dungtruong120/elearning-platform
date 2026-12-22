/**
 * Kiểu dữ liệu chuẩn cho hệ thống Bảng Giảng AI Tương Tác (Tâm Chí Tài EduNexus).
 * Hỗ trợ đầy đủ cả kiến trúc Local Studio → Web Player (`lesson-pack.json`, `customSvg`,
 * `mathScene`) lẫn dữ liệu bài giảng bảng trắng hiện hành (kịch bản JSON + chú thích vector
 * giáo viên 0 byte Egress lưu trong cột `data` JSONB; audio MP3 lưu trên Storage / R2).
 */

/* ------------------------------------------------------------------ */
/* PHẦN 1: Chuẩn dữ liệu `lesson-pack.json` (Local Studio → Web)      */
/* ------------------------------------------------------------------ */

export interface LessonStep {
  id?: string;
  title: string;              // Tiêu đề ngắn của bước (VD: "Xác định hệ trục tọa độ Oxyz")
  boardLines: string[];       // Các dòng chữ + LaTeX ($...$) hiển thị trên bảng trắng
  speech: string;             // Lời thoại tương ứng của bước này
  startMs: number;            // Mốc bắt đầu (ms) trong file audio của câu
  endMs: number;              // Mốc kết thúc (ms) trong file audio của câu
  highlightParts?: string[];  // ID các thành phần cần sáng lên trên SVG / MathScene (nếu có)
  highlightLabels?: string[]; // Tên các đỉnh cần khoanh sáng trên ảnh gốc (image_scan)
}

export interface ImportedLessonItem {
  questionId: string;         // PHẢI khớp chính xác id câu hỏi trong đề thi gốc
  orderIndex?: number;        // Số thứ tự câu (1, 2, 3...)
  topicTag?: string;          // Nhãn chuyên đề ngắn
  audioUrl: string;           // Link file .mp3 (Supabase Storage / R2 / URL tĩnh)
  durationMs: number;         // Tổng thời lượng file audio (ms)
  steps: LessonStep[];        // Các bước lời giải & phụ đề
  customSvg?: string;         // Chuỗi mã <svg viewBox="0 0 360 280">...</svg> do Antigravity vẽ sẵn cho câu thực tế / hình học
  mathScene?: any;            // Dữ liệu space_3d / function_2d / image_scan (nếu không dùng customSvg)
  caption?: string;           // Chú thích ngắn dưới hình minh họa (VD: "Hình chiếu G của I lên (Oxy)")
}

export interface LessonPackPayload {
  version: "1.0";
  examId: string;
  examTitle?: string;
  generatedAt?: string;
  lessons: ImportedLessonItem[];
}

/** Cấu trúc từng câu hỏi khi Admin xuất `exam-export-[id].json` sang Local Studio. */
export interface ExamExportQuestionItem {
  questionId: string;
  orderIndex: number;
  sectionTitle: string;
  type: string;
  promptHtml: string;
  options: { key: string; textHtml: string }[];
  correctAnswer: string;
  solutionHtml: string;
  imageUrl: string | null;
}

/** Payload chuẩn cho file `exam-export-[id].json`. */
export interface ExamExportPayload {
  examId: string;
  examTitle: string;
  totalQuestions: number;
  exportedAt?: string;
  questions: ExamExportQuestionItem[];
}

/* ------------------------------------------------------------------ */
/* Kiểu dữ liệu đầy đủ của trình phát & trình biên tập bài giảng AI   */
/* ------------------------------------------------------------------ */

/** Thao tác của cây bút stylus khi nhấn mạnh từ khóa đề bài hoặc kết quả trên trang vở. */
export interface AiPenAction {
  type: "none" | "underline" | "circle" | "box";
  /**
   * Vị trí bút nhấn mạnh:
   * - "prompt": khoanh / gạch chân cụm từ khóa ngay trên đề bài gốc.
   * - "board" (mặc định): gạch chân / khoanh tròn elip dòng kết quả trên trang vở.
   */
  target?: "board" | "prompt";
  /** Cụm từ hoặc biểu thức cần gạch chân / khoanh tròn nhấn mạnh. */
  highlightText?: string;
  /** Màu nét bút nhấn, mặc định "#DC2626". */
  color?: string;
}

/** Màu mực giáo viên viết tay trên trang vở iPad (GoodNotes / Notability). */
export type AiInkColor = "black" | "blue" | "red";

/** Ghim chú thích theo tọa độ phần trăm (giữ lại cho tương thích ngược với dữ liệu cũ). */
export interface AiImagePin {
  /** Tọa độ ngang theo phần trăm chiều rộng ảnh gốc (0–100). */
  xPercent: number;
  /** Tọa độ dọc theo phần trăm chiều cao ảnh gốc (0–100). */
  yPercent: number;
  /** Nhãn chú thích ngắn gọn (hỗ trợ $...$ KaTeX), VD: "TCĐ: $x = -1$". */
  label: string;
  /** Màu ghim định vị: xanh dương học thuật ("blue") hoặc đỏ nhấn mạnh ("red"). */
  color?: "blue" | "red";
}

/**
 * Nét vẽ chú thích vector giáo viên đặt trực tiếp lên ảnh đề gốc.
 * Sử dụng hệ tọa độ chuẩn hóa phần trăm 0–100 để tự co giãn chính xác trên mọi màn hình (0 byte Egress).
 */
export interface TeacherAnnotationItem {
  id: string;
  /** Nét vẽ xuất hiện đồng bộ khi bài giảng chạy tới bước `stepIndex`. */
  stepIndex: number;
  kind: "dashed_line" | "solid_line" | "axes" | "pin";
  /** Tọa độ điểm đầu / gốc trục / tâm điểm theo phần trăm (0–100). */
  x1: number;
  y1: number;
  /** Tọa độ điểm cuối theo phần trăm (0–100) dành cho `dashed_line` / `solid_line`. */
  x2?: number;
  y2?: number;
  /** Nhãn chú thích ngắn gọn (hỗ trợ $...$), VD: "TCĐ: x = -1", "TCN: y = 1", "O(0;0)", "(-2; 4)". */
  label?: string;
  /** Màu nét vẽ: đỏ nhấn (#DC2626), xanh học thuật (#1D4ED8), đen than (#0F172A). */
  color: "red" | "blue" | "slate";
}

/** Một phần tử nét vẽ SVG (dùng cho bộ bài giảng mẫu tích hợp sẵn). */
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
  /** Ảnh gốc trích từ file đề Word (giữ 100% ảnh gốc khi type = "image_overlay"). */
  baseImageUrl?: string;
  elements: AiDiagramElement[];
  /** Dữ liệu hình học toán học 2D/3D hoặc bounding box ảnh gốc (nếu có). */
  mathScene?: any;
}

export interface AiLessonStep {
  id?: string;
  stepIndex: number;
  /** Mốc bắt đầu trong nội bộ câu hỏi (ms). */
  startMs: number;
  /** Mốc kết thúc trong nội bộ câu hỏi (ms). */
  endMs: number;
  /** Lời giảng tự nhiên như thầy giáo ngồi cạnh chỉ bài (không chứa LaTeX thô) cho ElevenLabs / Edge-TTS. */
  speech: string;
  /** Tiêu đề ngắn của bước (tương thích `LessonStep.title`). */
  title?: string;
  /** Nhãn nội bộ ngắn gọn phục vụ quản trị Step Editor & tiêu đề ý trên bảng trắng. */
  boardTitle?: string;
  /** Danh sách dòng chữ + LaTeX (`LessonStep.boardLines`). */
  boardLines?: string[];
  /** Nội dung viết tay cô đọng lên trang vở ($...$, $$...$$), phân tách dòng bằng \n. */
  boardLatex: string;
  /** Các cụm từ nguyên văn trên đề bài gốc cần gạch chân/bôi vàng ở bước này. */
  promptHighlights?: string[];
  /** Các ký tự phương án nhiễu bị gạch chéo đỏ loại bỏ ở bước này, VD: ["C", "D"]. */
  crossedOptions?: string[];
  /** Kết luận từng mệnh đề Đúng/Sai cho câu trắc nghiệm a, b, c, d. */
  statementVerdicts?: { key: string; isTrue: boolean }[];
  /** Màu mực giáo viên viết trên trang vở iPad: "black" (#0F172A), "blue" (#1D4ED8), "red" (#DC2626). */
  inkColor?: AiInkColor;
  /** Trường tương thích ngược; luôn để trống khi sinh bài giảng mới (chỉ dùng annotations của giáo viên). */
  imagePins?: AiImagePin[];
  /** Chú thích trực quan ngắn gọn (hỗ trợ $...$) hiển thị bên dưới ảnh ở bước này. */
  diagramNote?: string;
  /** Danh sách id các nét vẽ SVG cần tô sáng đồng bộ. */
  highlightDiagramIds?: string[];
  /** ID các thành phần cần sáng lên trên `customSvg` / `MathScene` (chuẩn `LessonStep`). */
  highlightParts?: string[];
  /** Tên các đỉnh cần khoanh sáng trên ảnh gốc (`image_scan`). */
  highlightLabels?: string[];
  penAction?: AiPenAction;
}

export interface AiQuestionLesson {
  questionId: string;
  questionNumber: number;
  /** Số thứ tự câu tương thích `ImportedLessonItem.orderIndex`. */
  orderIndex?: number;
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
  /** Link file MP3 thật trên Supabase Storage / R2 / URL tĩnh. */
  audioUrl?: string;
  /** Tên giọng đọc hoặc ElevenLabs Voice ID đã dùng để thu âm. */
  voiceName?: string;
  /** Nhà cung cấp TTS đã tạo file âm thanh ("elevenlabs" | "edge_tts" | "none"). */
  ttsProvider?: "elevenlabs" | "edge_tts" | "none";
  /** Tổng thời lượng file audio (ms), đồng bộ cùng `totalDurationMs`. */
  durationMs?: number;
  totalDurationMs: number;
  /** Chuỗi mã `<svg viewBox="0 0 360 280">...</svg>` do Local Studio vẽ sẵn (ưu tiên hiển thị cao nhất). */
  customSvg?: string;
  /** Dữ liệu `space_3d` / `function_2d` / `image_scan` (ưu tiên thứ 2 sau `customSvg`). */
  mathScene?: any;
  /** Chú thích ngắn hiển thị bên dưới hình minh họa. */
  caption?: string;
  diagram?: AiQuestionDiagram;
  /** Danh sách nét chú thích vector giáo viên vẽ trực tiếp lên ảnh đề gốc (tọa độ % 0–100). */
  annotations?: TeacherAnnotationItem[];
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
