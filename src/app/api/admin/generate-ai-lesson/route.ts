import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { GoogleGenAI, Type } from "@google/genai";
import { createClient } from "@supabase/supabase-js";
import type {
  AiDiagramElement,
  AiLessonStep,
  AiPenAction,
  AiQuestionDiagram,
  AiQuestionLesson
} from "@/types/ai-lesson";

export const runtime = "nodejs";
export const maxDuration = 60;

/* ------------------------------------------------------------------ */
/* Cấu hình Edge-TTS (Node 20+ native WebSocket, không cần Python)     */
/* ------------------------------------------------------------------ */

const DEFAULT_VOICE = "vi-VN-NamMinhNeural";
const OUTPUT_FORMAT = "audio-24khz-48kbitrate-mono-mp3";
const TRUSTED_CLIENT_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const EDGE_CHROMIUM_FULL_VERSION = "130.0.2849.68";
const SEC_MS_GEC_VERSION = `1-${EDGE_CHROMIUM_FULL_VERSION}`;
const WINDOWS_EPOCH_OFFSET_SEC = 11644473600;
const STEP_PAUSE_MS = 450;
const BYTES_PER_SEC_48KBPS = 6000;

/**
 * 1 khung câm hợp lệ MPEG-2 Layer III, 24kHz, 48kbps, Mono:
 * kích thước = floor(72 * 48000 / 24000) = 144 bytes = 24ms.
 * 19 khung = 456ms nghỉ ngắt nhịp sư phạm thực tế giữa các bước.
 */
const SILENT_MP3_FRAME_24KHZ_48K = (() => {
  const frame = Buffer.alloc(144, 0);
  frame[0] = 0xff;
  frame[1] = 0xf3;
  frame[2] = 0x64;
  frame[3] = 0xc4;
  return frame;
})();

const PAUSE_SILENCE_BUFFER = Buffer.concat(
  Array.from({ length: 19 }, () => SILENT_MP3_FRAME_24KHZ_48K)
);

function generateSecMsGec(): string {
  let ticks = Math.floor(Date.now() / 1000) + WINDOWS_EPOCH_OFFSET_SEC;
  ticks -= ticks % 300;
  const ticks100ns = ticks * 10000000;
  return crypto
    .createHash("sha256")
    .update(`${ticks100ns}${TRUSTED_CLIENT_TOKEN}`, "ascii")
    .digest("hex")
    .toUpperCase();
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function sanitizeSpeechForTts(raw: string): string {
  return String(raw || "")
    .replace(/\$\$/g, " ")
    .replace(/\$/g, " ")
    .replace(/\\dfrac|\\frac/g, " phân số ")
    .replace(/\\sqrt/g, " căn bậc hai của ")
    .replace(/\\perp/g, " vuông góc với ")
    .replace(/\\Leftrightarrow|\\iff/g, " tương đương ")
    .replace(/\\Rightarrow/g, " suy ra ")
    .replace(/\\cdot|\\times/g, " nhân ")
    .replace(/\\infty/g, " vô cùng ")
    .replace(/\\[a-zA-Z]+/g, " ")
    .replace(/[{}^_\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function estimateSpeechDurationMs(speech: string): number {
  const words = speech.trim().split(/\s+/).filter(Boolean).length;
  return Math.max(2500, words * 380 + STEP_PAUSE_MS);
}

/**
 * Kết nối trực tiếp Edge-TTS WebSocket bằng native WebSocket (Node 20+).
 * Trả về Buffer MP3 (24kHz 48kbps mono) cho 1 đoạn lời giảng.
 */
async function synthesizeEdgeTtsChunk(
  text: string,
  voice: string = DEFAULT_VOICE,
  timeoutMs: number = 14000
): Promise<Buffer> {
  const cleanText = sanitizeSpeechForTts(text);
  if (!cleanText) return Buffer.alloc(0);

  const WS = globalThis.WebSocket;
  if (typeof WS !== "function") {
    throw new Error("Native WebSocket không khả dụng trong runtime hiện tại.");
  }

  const connectionId = crypto.randomBytes(16).toString("hex");
  const requestId = crypto.randomBytes(16).toString("hex");
  const secMsGec = generateSecMsGec();
  const wsUrl =
    `wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1` +
    `?TrustedClientToken=${TRUSTED_CLIENT_TOKEN}` +
    `&ConnectionId=${connectionId}` +
    `&Sec-MS-GEC=${secMsGec}` +
    `&Sec-MS-GEC-Version=${SEC_MS_GEC_VERSION}`;

  return new Promise<Buffer>((resolve, reject) => {
    const audioChunks: Buffer[] = [];
    let settled = false;
    let ws: WebSocket;

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        if (ws && (ws.readyState === WS.OPEN || ws.readyState === WS.CONNECTING)) {
          ws.close();
        }
      } catch {}
      if (err) {
        reject(err);
      } else {
        const merged = Buffer.concat(audioChunks);
        if (merged.length === 0) {
          reject(new Error("Edge-TTS không trả về dữ liệu âm thanh."));
        } else {
          resolve(merged);
        }
      }
    };

    const timer = setTimeout(() => {
      finish(new Error("Edge-TTS quá thời gian phản hồi."));
    }, timeoutMs);

    try {
      ws = new WS(wsUrl);
      ws.binaryType = "arraybuffer";
    } catch (err) {
      finish(err instanceof Error ? err : new Error(String(err)));
      return;
    }

    ws.onopen = () => {
      try {
        const timestamp = new Date().toUTCString();
        const configMsg =
          `X-Timestamp:${timestamp}\r\n` +
          `Content-Type:application/json; charset=utf-8\r\n` +
          `Path:speech.config\r\n\r\n` +
          JSON.stringify({
            context: {
              synthesis: {
                audio: {
                  metadataoptions: {
                    sentenceBoundaryEnabled: "false",
                    wordBoundaryEnabled: "false"
                  },
                  outputFormat: OUTPUT_FORMAT
                }
              }
            }
          });

        const ssmlBody =
          `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='vi-VN'>` +
          `<voice name='${escapeXml(voice)}'>` +
          `<prosody pitch='+0Hz' rate='+0%' volume='+0%'>${escapeXml(cleanText)}</prosody>` +
          `</voice></speak>`;

        const ssmlMsg =
          `X-RequestId:${requestId}\r\n` +
          `Content-Type:application/ssml+xml\r\n` +
          `X-Timestamp:${timestamp}\r\n` +
          `Path:ssml\r\n\r\n` +
          ssmlBody;

        ws.send(configMsg);
        ws.send(ssmlMsg);
      } catch (err) {
        finish(err instanceof Error ? err : new Error(String(err)));
      }
    };

    ws.onmessage = async (event: MessageEvent) => {
      try {
        const data = event.data;
        if (typeof data === "string") {
          if (data.includes("Path:turn.end")) {
            finish();
          }
          return;
        }

        let buf: Buffer;
        if (data instanceof ArrayBuffer) {
          buf = Buffer.from(data);
        } else if (typeof Blob !== "undefined" && data instanceof Blob) {
          buf = Buffer.from(await data.arrayBuffer());
        } else if (Buffer.isBuffer(data)) {
          buf = data;
        } else {
          return;
        }

        if (buf.length < 2) return;
        const headerLen = buf.readUInt16BE(0);
        const headerEnd = 2 + headerLen;
        if (headerEnd > buf.length) return;

        const headerText = buf.subarray(2, headerEnd).toString("utf8");
        if (headerText.includes("Path:audio") && headerEnd < buf.length) {
          audioChunks.push(buf.subarray(headerEnd));
        }
      } catch {}
    };

    ws.onerror = () => {
      finish(new Error("Kết nối WebSocket tới Edge-TTS gặp lỗi."));
    };

    ws.onclose = () => {
      if (!settled) {
        if (audioChunks.length > 0) {
          finish();
        } else {
          finish(new Error("Kết nối Edge-TTS bị đóng trước khi hoàn tất."));
        }
      }
    };
  });
}

/* ------------------------------------------------------------------ */
/* Schema & Prompt biên kịch sư phạm Gemini 3.5 Flash Lite             */
/* ------------------------------------------------------------------ */

const LESSON_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    topicTag: {
      type: Type.STRING,
      description: "Chuyên đề ngắn gọn (2-5 từ), VD: Cực trị hàm số, Thể tích khối chóp."
    },
    diagram: {
      type: Type.OBJECT,
      properties: {
        type: {
          type: Type.STRING,
          enum: ["svg_vector", "image_overlay", "none"]
        },
        viewBox: { type: Type.STRING },
        baseImageUrl: { type: Type.STRING },
        elements: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              id: { type: Type.STRING },
              kind: {
                type: Type.STRING,
                enum: ["path", "line", "circle", "point", "label"]
              },
              d: { type: Type.STRING },
              x1: { type: Type.NUMBER },
              y1: { type: Type.NUMBER },
              x2: { type: Type.NUMBER },
              y2: { type: Type.NUMBER },
              cx: { type: Type.NUMBER },
              cy: { type: Type.NUMBER },
              r: { type: Type.NUMBER },
              x: { type: Type.NUMBER },
              y: { type: Type.NUMBER },
              text: { type: Type.STRING },
              stroke: { type: Type.STRING },
              strokeWidth: { type: Type.NUMBER },
              dashed: { type: Type.BOOLEAN },
              fill: { type: Type.STRING },
              drawAtStep: { type: Type.INTEGER }
            },
            required: ["id", "kind"]
          }
        }
      },
      required: ["type", "elements"]
    },
    steps: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          stepIndex: { type: Type.INTEGER },
          boardTitle: { type: Type.STRING },
          boardLatex: { type: Type.STRING },
          speech: { type: Type.STRING },
          highlightDiagramIds: {
            type: Type.ARRAY,
            items: { type: Type.STRING }
          },
          penAction: {
            type: Type.OBJECT,
            properties: {
              type: {
                type: Type.STRING,
                enum: ["none", "underline", "circle", "box"]
              },
              target: {
                type: Type.STRING,
                enum: ["board", "prompt"]
              },
              highlightText: { type: Type.STRING },
              color: { type: Type.STRING }
            },
            required: ["type"]
          }
        },
        required: ["stepIndex", "boardTitle", "boardLatex", "speech"]
      }
    }
  },
  required: ["topicTag", "diagram", "steps"]
};

const SYSTEM_PROMPT = `Bạn là thầy giáo chuyên luyện thi THPT Quốc Gia & ĐGNL HSA tại Trung tâm Tâm Chí Tài (TCT).
Nhiệm vụ của bạn là biên kịch bài giảng bảng trắng tương tác (4 đến 6 bước) giúp học sinh hiểu sâu bản chất.

QUY TẮC BẮT BUỘC:
1. Giọng văn sư phạm chuẩn thầy giáo TCT: xưng "Thầy" - gọi "các em" (VD: "Thầy chào các em", "Các em quan sát lên đề bài...", "Tại sao ta lại biến đổi như vậy?"). Tự nhiên, ấm áp, rành mạch, tuyệt đối không dùng emoji.
2. Bước 0 (stepIndex = 0) LUÔN là "Bước 0: Phân tích đề bài":
   - Chỉ ra chính xác cụm từ khóa quan trọng xuất hiện nguyên văn (phần chữ thường, không nằm trong $...$) trên đề bài gốc và điền vào penAction = { type: "circle" hoặc "underline", target: "prompt", highlightText: "<cụm từ khóa nguyên văn>", color: "#DC2626" }.
   - Cảnh báo bẫy thường gặp và nêu định hướng giải tổng quát.
3. TÔN TRỌNG 100% LỜI GIẢI GIÁO VIÊN (teacherSolution):
   - Nếu có teacherSolution, BẮT BUỘC giữ đúng phương pháp giải, công thức giải nhanh và mẹo của giáo viên.
   - Chỉ tách thành 4 đến 6 bước nhỏ rõ ràng và giải thích rõ "Tại sao" ở từng phép biến đổi, tuyệt đối không tự ý đổi sang cách giải khác.
4. Chuẩn hóa công thức & lời đọc:
   - boardLatex: trình bày ngắn gọn, sạch đẹp bằng KaTeX chuẩn ($...$, $$...$$, dùng \\dfrac thay cho \\frac, có thể dùng bảng biến thiên thu gọn bằng \\begin{array} nếu là câu cực trị/đơn điệu).
   - speech: TUYỆT ĐỐI KHÔNG chứa ký hiệu LaTeX thô (\\frac, \\sqrt, ^2, $, \\cdot, \\Leftrightarrow...). Phiên âm hoàn toàn sang tiếng Việt tự nhiên để giọng đọc Nam Minh đọc trôi chảy (VD: "x bình phương trừ 3x cộng 2", "căn bậc hai của 3", "a mũ 3 căn 3 chia 3").
5. Hình vẽ SVG (diagram):
   - Nếu đề bài đã cung cấp imageUrl gốc, bắt buộc đặt diagram.type = "image_overlay", baseImageUrl = imageUrl, elements = [].
   - Nếu không có imageUrl và câu hỏi thuộc hàm số, hình học hoặc xác suất, sinh diagram.type = "svg_vector" trên viewBox = "0 0 360 280":
     + Nét vẽ chuẩn đề thi sách giáo khoa: thanh mảnh, màu đen than stroke = "#1E293B", strokeWidth = 1.5.
     + Đường gióng tọa độ hoặc cạnh khuất: dashed = true, stroke = "#64748B", strokeWidth = 1.1.
     + Chấm điểm gọn r = 3, nhãn tọa độ/đỉnh ngắn gọn.
   - Nếu câu hỏi thuần đại số/tính toán không cần hình, đặt diagram.type = "none", elements = [].`;

interface GenerateAiLessonRequest {
  mode?: "full" | "tts_only";
  examId: string;
  questionId: string;
  questionNumber: number;
  questionLabel?: string;
  promptHtml?: string;
  options?: { key: string; textHtml: string }[];
  correctAnswer?: string;
  teacherSolution?: string;
  imageUrl?: string;
  voiceName?: string;
  existingLesson?: AiQuestionLesson;
}

function sanitizeIdPart(raw: string): string {
  return String(raw || "item")
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .slice(0, 64);
}

function normalizeDiagram(raw: any, imageUrl?: string): AiQuestionDiagram {
  const cleanImage = String(imageUrl || "").trim();
  if (cleanImage) {
    return {
      type: "image_overlay",
      viewBox: "0 0 360 280",
      baseImageUrl: cleanImage,
      elements: Array.isArray(raw?.elements) ? normalizeElements(raw.elements) : []
    };
  }

  const rawType = raw?.type;
  if (rawType !== "svg_vector" && rawType !== "image_overlay") {
    return { type: "none", viewBox: "0 0 360 280", elements: [] };
  }

  const elements = Array.isArray(raw?.elements) ? normalizeElements(raw.elements) : [];
  if (rawType === "svg_vector" && elements.length === 0) {
    return { type: "none", viewBox: "0 0 360 280", elements: [] };
  }

  return {
    type: rawType,
    viewBox: typeof raw?.viewBox === "string" && raw.viewBox.trim() ? raw.viewBox.trim() : "0 0 360 280",
    baseImageUrl: rawType === "image_overlay" ? raw?.baseImageUrl : undefined,
    elements
  };
}

function normalizeElements(rawList: any[]): AiDiagramElement[] {
  const allowedKinds = new Set(["path", "line", "circle", "point", "label"]);
  const out: AiDiagramElement[] = [];

  rawList.forEach((item, idx) => {
    if (!item || !allowedKinds.has(item.kind)) return;
    const dashed = Boolean(item.dashed);
    const el: AiDiagramElement = {
      id: String(item.id || `el-${idx}`),
      kind: item.kind,
      stroke:
        typeof item.stroke === "string" && item.stroke.trim()
          ? item.stroke.trim()
          : dashed
            ? "#64748B"
            : "#1E293B",
      strokeWidth:
        typeof item.strokeWidth === "number" && item.strokeWidth > 0
          ? Math.min(2.2, item.strokeWidth)
          : dashed
            ? 1.1
            : 1.5,
      dashed,
      drawAtStep: typeof item.drawAtStep === "number" ? Math.max(0, Math.floor(item.drawAtStep)) : 0
    };

    if (typeof item.d === "string") el.d = item.d;
    if (typeof item.x1 === "number") el.x1 = item.x1;
    if (typeof item.y1 === "number") el.y1 = item.y1;
    if (typeof item.x2 === "number") el.x2 = item.x2;
    if (typeof item.y2 === "number") el.y2 = item.y2;
    if (typeof item.cx === "number") el.cx = item.cx;
    if (typeof item.cy === "number") el.cy = item.cy;
    if (typeof item.r === "number") el.r = item.kind === "point" ? Math.min(4, item.r) : item.r;
    if (typeof item.x === "number") el.x = item.x;
    if (typeof item.y === "number") el.y = item.y;
    if (typeof item.text === "string") el.text = item.text;
    if (typeof item.fill === "string") el.fill = item.fill;

    out.push(el);
  });

  return out;
}

function normalizePenAction(raw: any, stepIndex: number): AiPenAction | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const allowed = new Set(["none", "underline", "circle", "box"]);
  const type = allowed.has(raw.type) ? (raw.type as AiPenAction["type"]) : "none";
  if (type === "none") return undefined;
  return {
    type,
    target:
      raw.target === "prompt" ||
      (stepIndex === 0 && typeof raw.highlightText === "string" && raw.highlightText.trim())
        ? "prompt"
        : "board",
    highlightText: typeof raw.highlightText === "string" ? raw.highlightText.trim() : undefined,
    color: typeof raw.color === "string" && raw.color.trim() ? raw.color.trim() : "#DC2626"
  };
}

/**
 * Dùng chung cho cả mode="full" và mode="tts_only":
 * Thu âm tuần tự từng bước qua Edge-TTS (48kbps mono), tính chính xác startMs/endMs,
 * ghép 1 file MP3 duy nhất và upload lên Supabase Storage bucket "exam-media".
 */
async function synthesizeStepsAndUploadAudio(params: {
  examId: string;
  questionId: string;
  questionLabel: string;
  voiceName: string;
  rawSteps: any[];
  preserveSpeechRaw?: boolean;
}): Promise<{
  steps: AiLessonStep[];
  totalDurationMs: number;
  audioUrl: string;
}> {
  const { examId, questionId, questionLabel, voiceName, rawSteps, preserveSpeechRaw } = params;
  const synthesizedChunks: Buffer[] = [];
  let ttsAvailable = true;
  let cursorMs = 0;
  const finalizedSteps: AiLessonStep[] = [];

  for (let i = 0; i < rawSteps.length; i++) {
    const st = rawSteps[i];
    const rawSpeech = String(st?.speech || "").trim();
    const ttsSpeech = sanitizeSpeechForTts(rawSpeech);
    let stepDurationMs = estimateSpeechDurationMs(ttsSpeech || rawSpeech);

    if (ttsAvailable && ttsSpeech) {
      try {
        const chunkBuf = await synthesizeEdgeTtsChunk(ttsSpeech, voiceName);
        const rawAudioMs = Math.round((chunkBuf.length / BYTES_PER_SEC_48KBPS) * 1000);
        stepDurationMs = Math.max(2500, rawAudioMs + STEP_PAUSE_MS);
        synthesizedChunks.push(chunkBuf);
        if (i < rawSteps.length - 1) {
          synthesizedChunks.push(PAUSE_SILENCE_BUFFER);
        }
      } catch (ttsErr) {
        console.warn(
          `[generate-ai-lesson] Edge-TTS fallback cho ${questionLabel} (bước ${i}):`,
          ttsErr instanceof Error ? ttsErr.message : ttsErr
        );
        ttsAvailable = false;
        synthesizedChunks.length = 0;
      }
    }

    const startMs = cursorMs;
    const endMs = cursorMs + stepDurationMs;
    cursorMs = endMs;

    finalizedSteps.push({
      stepIndex: i,
      startMs,
      endMs,
      boardTitle: String(
        st?.boardTitle || (i === 0 ? "Bước 0: Phân tích đề bài" : `Bước ${i}`)
      ).trim(),
      boardLatex: String(st?.boardLatex || "").trim(),
      speech: preserveSpeechRaw ? rawSpeech : ttsSpeech,
      highlightDiagramIds: Array.isArray(st?.highlightDiagramIds)
        ? st.highlightDiagramIds.map((x: any) => String(x)).filter(Boolean)
        : undefined,
      penAction: normalizePenAction(st?.penAction, i)
    });
  }

  let audioUrl = "";
  if (ttsAvailable && synthesizedChunks.length > 0) {
    const finalMp3Buffer = Buffer.concat(synthesizedChunks);
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

    if (supabaseUrl && supabaseServiceKey && finalMp3Buffer.length > 0) {
      try {
        const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey, {
          auth: { persistSession: false, autoRefreshToken: false }
        });

        const storagePath = `ai-lessons-audio/${sanitizeIdPart(examId)}/${sanitizeIdPart(
          questionId
        )}_${Date.now()}.mp3`;

        const { error: uploadError } = await supabaseAdmin.storage
          .from("exam-media")
          .upload(storagePath, finalMp3Buffer, {
            contentType: "audio/mpeg",
            cacheControl: "31536000",
            upsert: true
          });

        if (!uploadError) {
          const { data: pub } = supabaseAdmin.storage
            .from("exam-media")
            .getPublicUrl(storagePath);
          audioUrl = pub?.publicUrl || "";
        } else {
          console.warn(
            "[generate-ai-lesson] Upload Supabase Storage thất bại:",
            uploadError.message
          );
        }
      } catch (storageErr) {
        console.warn(
          "[generate-ai-lesson] Lỗi ngoại lệ khi upload Supabase Storage:",
          storageErr instanceof Error ? storageErr.message : storageErr
        );
      }
    }
  }

  return {
    steps: finalizedSteps,
    totalDurationMs: Math.max(cursorMs, 3000),
    audioUrl
  };
}

/* ------------------------------------------------------------------ */
/* POST /api/admin/generate-ai-lesson                                  */
/* ------------------------------------------------------------------ */

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as Partial<GenerateAiLessonRequest>;
    const mode = body.mode === "tts_only" ? "tts_only" : "full";

    /* -------------------------------------------------------------- */
    /* CHẾ ĐỘ 1: tts_only (Bỏ qua Gemini, chỉ thu âm lại Edge-TTS)    */
    /* -------------------------------------------------------------- */
    if (mode === "tts_only") {
      const existingLesson = body.existingLesson;
      const examId = String(body.examId || "").trim();
      const questionId = String(body.questionId || existingLesson?.questionId || "").trim();
      const questionNumber = Number(
        body.questionNumber || existingLesson?.questionNumber || 1
      );
      const questionLabel = String(
        body.questionLabel || existingLesson?.questionLabel || `Câu ${questionNumber}`
      ).trim();
      const voiceName =
        String(body.voiceName || existingLesson?.voiceName || DEFAULT_VOICE).trim() ||
        DEFAULT_VOICE;

      if (
        !examId ||
        !questionId ||
        !existingLesson ||
        !Array.isArray(existingLesson.steps) ||
        existingLesson.steps.length === 0
      ) {
        return NextResponse.json(
          {
            success: false,
            error: "Thiếu dữ liệu existingLesson hoặc danh sách bước để thu âm lại."
          },
          { status: 400 }
        );
      }

      const { steps, totalDurationMs, audioUrl } = await synthesizeStepsAndUploadAudio({
        examId,
        questionId,
        questionLabel,
        voiceName,
        rawSteps: existingLesson.steps,
        preserveSpeechRaw: true
      });

      const updatedLesson: AiQuestionLesson = {
        ...existingLesson,
        questionId,
        questionNumber,
        questionLabel,
        voiceName,
        audioUrl,
        totalDurationMs,
        steps,
        updatedAt: new Date().toISOString()
      };

      return NextResponse.json({ success: true, lesson: updatedLesson }, { status: 200 });
    }

    /* -------------------------------------------------------------- */
    /* CHẾ ĐỘ 2: full (Gemini 3.5 Flash Lite + Edge-TTS Nam Minh)     */
    /* -------------------------------------------------------------- */
    const examId = String(body.examId || "").trim();
    const questionId = String(body.questionId || "").trim();
    const questionNumber = Number(body.questionNumber || 1);
    const questionLabel = String(body.questionLabel || `Câu ${questionNumber}`).trim();
    const promptHtml = String(body.promptHtml || "").trim();
    const options = Array.isArray(body.options) ? body.options : [];
    const correctAnswer = body.correctAnswer ? String(body.correctAnswer).trim() : undefined;
    const teacherSolution = body.teacherSolution ? String(body.teacherSolution).trim() : undefined;
    const imageUrl = body.imageUrl ? String(body.imageUrl).trim() : undefined;
    const voiceName = String(body.voiceName || DEFAULT_VOICE).trim() || DEFAULT_VOICE;

    if (!examId || !questionId || !promptHtml) {
      return NextResponse.json(
        { success: false, error: "Thiếu dữ liệu bắt buộc (examId, questionId hoặc promptHtml)." },
        { status: 400 }
      );
    }

    const geminiApiKey = process.env.GEMINI_API_KEY;
    if (!geminiApiKey) {
      return NextResponse.json(
        { success: false, error: "Chưa cấu hình biến môi trường GEMINI_API_KEY trên server." },
        { status: 500 }
      );
    }

    const ai = new GoogleGenAI({ apiKey: geminiApiKey });

    const optionsBlock =
      options.length > 0
        ? options.map((o) => `${o.key}. ${o.textHtml}`).join("\n")
        : "(Không có phương án trắc nghiệm)";

    const userPrompt = [
      `THÔNG TIN CÂU HỎI (${questionLabel}):`,
      `Đề bài: ${promptHtml}`,
      `Các phương án:\n${optionsBlock}`,
      correctAnswer ? `Đáp án đúng: ${correctAnswer}` : "Đáp án đúng: (tự xác định chính xác)",
      imageUrl ? `Ảnh gốc từ đề thi (imageUrl): ${imageUrl}` : "Ảnh gốc từ đề thi: Không có",
      teacherSolution
        ? `LỜI GIẢI & MẸO CỦA GIÁO VIÊN (BẮT BUỘC BÁM SÁT 100%):\n${teacherSolution}`
        : "Lời giải giáo viên: Chưa có, hãy giải theo phương pháp chuẩn sách giáo khoa THPT dễ hiểu nhất.",
      "",
      "Hãy xuất JSON gồm topicTag, diagram và 4 đến 6 steps đúng chuẩn sư phạm."
    ].join("\n\n");

    const response = await ai.models.generateContent({
      model: "gemini-3.5-flash-lite",
      contents: userPrompt,
      config: {
        systemInstruction: SYSTEM_PROMPT,
        temperature: 0.3,
        responseMimeType: "application/json",
        responseSchema: LESSON_RESPONSE_SCHEMA
      }
    });

    const rawText = response.text?.trim();
    if (!rawText) {
      return NextResponse.json(
        { success: false, error: "Gemini không trả về nội dung kịch bản." },
        { status: 502 }
      );
    }

    let parsed: any;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      const cleaned = rawText.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
      parsed = JSON.parse(cleaned);
    }

    const rawSteps: any[] = Array.isArray(parsed?.steps) ? parsed.steps : [];
    if (rawSteps.length === 0) {
      return NextResponse.json(
        { success: false, error: "Kịch bản Gemini trả về không có bước giảng nào." },
        { status: 502 }
      );
    }

    const { steps, totalDurationMs, audioUrl } = await synthesizeStepsAndUploadAudio({
      examId,
      questionId,
      questionLabel,
      voiceName,
      rawSteps
    });

    const lesson: AiQuestionLesson = {
      questionId,
      questionNumber,
      questionLabel,
      topicTag: typeof parsed?.topicTag === "string" ? parsed.topicTag.trim() : undefined,
      promptHtml,
      options: options.length > 0 ? options : undefined,
      correctAnswer,
      teacherSolution,
      audioUrl,
      voiceName,
      totalDurationMs,
      diagram: normalizeDiagram(parsed?.diagram, imageUrl),
      steps,
      updatedAt: new Date().toISOString()
    };

    return NextResponse.json({ success: true, lesson }, { status: 200 });
  } catch (err) {
    console.error("[generate-ai-lesson] Lỗi xử lý API:", err);
    return NextResponse.json(
      {
        success: false,
        error: err instanceof Error ? err.message : "Không thể tạo bài giảng AI lúc này."
      },
      { status: 500 }
    );
  }
}
