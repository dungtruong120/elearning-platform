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

type AiLessonStepWithNote = AiLessonStep & {
  diagramNote?: string;
};

/* ------------------------------------------------------------------ */
/* Cấu hình Edge-TTS (Node 20+ native WebSocket, SSML nhấn nhá)        */
/* ------------------------------------------------------------------ */

const DEFAULT_VOICE = "vi-VN-NamMinhNeural";
const DEFAULT_SPEECH_RATE = "+16%";
const OUTPUT_FORMAT = "audio-24khz-48kbitrate-mono-mp3";
const TRUSTED_CLIENT_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const EDGE_CHROMIUM_FULL_VERSION = "130.0.2849.68";
const SEC_MS_GEC_VERSION = `1-${EDGE_CHROMIUM_FULL_VERSION}`;
const WINDOWS_EPOCH_OFFSET_SEC = 11644473600;
const STEP_SAFETY_BUFFER_MS = 450;
const BYTES_PER_SEC_48KBPS = 6000;
const SILENT_FRAME_DURATION_MS = 24;

/**
 * 1 khung câm hợp lệ MPEG-2 Layer III, 24kHz, 48kbps, Mono:
 * kích thước = floor(72 * 48000 / 24000) = 144 bytes = 24ms.
 */
const SILENT_MP3_FRAME_24KHZ_48K = (() => {
  const frame = Buffer.alloc(144, 0);
  frame[0] = 0xff;
  frame[1] = 0xf3;
  frame[2] = 0x64;
  frame[3] = 0xc4;
  return frame;
})();

function createSilenceBuffer(durationMs: number): Buffer {
  const frameCount = Math.max(1, Math.round(durationMs / SILENT_FRAME_DURATION_MS));
  return Buffer.concat(Array.from({ length: frameCount }, () => SILENT_MP3_FRAME_24KHZ_48K));
}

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

/**
 * Làm sạch ký hiệu LaTeX thô nhưng GIỮ NGUYÊN thẻ nhấn `[[...]]` và dấu ngắt `|`
 * để `buildExpressiveSsml` biên dịch thành `<prosody>` và `<break>`.
 */
function sanitizeSpeechPreservingMarkup(raw: string): string {
  return String(raw || "")
    .replace(/\$\$/g, " ")
    .replace(/\$/g, " ")
    .replace(/\\dfrac|\\frac/g, " phân số ")
    .replace(/\\sqrt/g, " căn bậc hai của ")
    .replace(/\\perp/g, " vuông góc với ")
    .replace(/\\Leftrightarrow|\\iff/g, " tương đương ")
    .replace(/\\Rightarrow|\\implies/g, " suy ra ")
    .replace(/\\cdot|\\times/g, " nhân ")
    .replace(/\\infty/g, " vô cùng ")
    .replace(/\\[a-zA-Z]+/g, " ")
    .replace(/[{}^_\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stripExpressiveMarkup(raw: string): string {
  return sanitizeSpeechPreservingMarkup(raw)
    .replace(/\[\[([\s\S]*?)\]\]/g, "$1")
    .replace(/\s*\|\s*/g, ", ")
    .replace(/\s+/g, " ")
    .trim();
}

function estimateSpeechDurationMs(speech: string): number {
  const plain = stripExpressiveMarkup(speech);
  const words = plain.split(/\s+/).filter(Boolean).length;
  // Tốc độ đọc +16% (~330ms/từ) + đệm an toàn 450ms
  return Math.max(2500, words * 330 + STEP_SAFETY_BUFFER_MS);
}

/**
 * Biên dịch lời thoại có thẻ nhấn `[[từ khóa]]` và dấu dừng `|` thành SSML biểu cảm:
 * - Tốc độ giảng mặc định: rate="+16%"
 * - `[[từ khóa]]` -> `<prosody pitch="+6%" rate="-4%" volume="+12%">từ khóa</prosody><break time="140ms"/>`
 * - `|` và dấu `.` `:` `!` `?` -> `<break time="320ms"/>`
 * - Dấu `,` -> `<break time="220ms"/>`
 */
function buildExpressiveSsml(rawSpeech: string, voiceName: string = DEFAULT_VOICE): string {
  const cleaned = sanitizeSpeechPreservingMarkup(rawSpeech);
  const formatPlainSegment = (segment: string): string => {
    let escaped = escapeXml(segment);
    escaped = escaped.replace(/\s*\|\s*/g, '<break time="320ms"/> ');
    escaped = escaped.replace(/([.:!?])(\s+|$)/g, '$1<break time="320ms"/> ');
    escaped = escaped.replace(/(,)(\s+)/g, '$1<break time="220ms"/> ');
    return escaped;
  };

  const re = /\[\[([\s\S]+?)\]\]/g;
  let inner = "";
  let last = 0;
  let m: RegExpExecArray | null;

  while ((m = re.exec(cleaned)) !== null) {
    if (m.index > last) {
      inner += formatPlainSegment(cleaned.slice(last, m.index));
    }
    const emphasized = escapeXml(m[1].trim());
    if (emphasized) {
      inner += `<prosody pitch="+6%" rate="-4%" volume="+12%">${emphasized}</prosody><break time="140ms"/>`;
    }
    last = m.index + m[0].length;
  }

  if (last < cleaned.length) {
    inner += formatPlainSegment(cleaned.slice(last));
  }

  return (
    `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="vi-VN">` +
    `<voice name="${escapeXml(voiceName)}">` +
    `<prosody pitch="+0Hz" rate="${DEFAULT_SPEECH_RATE}" volume="+0%">${inner}</prosody>` +
    `</voice></speak>`
  );
}

/**
 * SSML dự phòng an toàn (không lồng `<prosody>`, không `<break>`) trong trường hợp
 * Edge ReadAloud từ chối thẻ SSML nâng cao.
 */
function buildSimpleFastSsml(rawSpeech: string, voiceName: string = DEFAULT_VOICE): string {
  const plain = stripExpressiveMarkup(rawSpeech);
  return (
    `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="vi-VN">` +
    `<voice name="${escapeXml(voiceName)}">` +
    `<prosody pitch="+0Hz" rate="${DEFAULT_SPEECH_RATE}" volume="+0%">${escapeXml(plain)}</prosody>` +
    `</voice></speak>`
  );
}

/* ------------------------------------------------------------------ */
/* Đo chính xác thời lượng MP3 theo từng MPEG Audio Frame Header       */
/* ------------------------------------------------------------------ */

const BITRATE_MPEG1_L1 = [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448];
const BITRATE_MPEG1_L2 = [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384];
const BITRATE_MPEG1_L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const BITRATE_MPEG2_L1 = [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256];
const BITRATE_MPEG2_L23 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];

const SAMPLE_RATES_BY_VERSION: Record<number, number[]> = {
  3: [44100, 48000, 32000], // MPEG 1
  2: [22050, 24000, 16000], // MPEG 2
  0: [11025, 12000, 8000]   // MPEG 2.5
};

function measureMp3DurationMs(mp3Buffer: Buffer): number {
  if (!mp3Buffer || mp3Buffer.length < 4) return 0;

  let offset = 0;

  // Bỏ qua ID3v2 header nếu có
  if (
    mp3Buffer.length >= 10 &&
    mp3Buffer[0] === 0x49 &&
    mp3Buffer[1] === 0x44 &&
    mp3Buffer[2] === 0x33
  ) {
    const id3Size =
      ((mp3Buffer[6] & 0x7f) << 21) |
      ((mp3Buffer[7] & 0x7f) << 14) |
      ((mp3Buffer[8] & 0x7f) << 7) |
      (mp3Buffer[9] & 0x7f);
    const hasFooter = (mp3Buffer[5] & 0x10) !== 0 ? 10 : 0;
    offset = Math.min(mp3Buffer.length, 10 + id3Size + hasFooter);
  }

  let totalMs = 0;
  let frameCount = 0;

  while (offset + 4 <= mp3Buffer.length) {
    // Kiểm tra 11-bit sync word (0xFF 0xE0)
    if (mp3Buffer[offset] !== 0xff || (mp3Buffer[offset + 1] & 0xe0) !== 0xe0) {
      offset += 1;
      continue;
    }

    const b1 = mp3Buffer[offset + 1];
    const b2 = mp3Buffer[offset + 2];

    const versionBits = (b1 >> 3) & 0x03; // 0=MPEG2.5, 1=reserved, 2=MPEG2, 3=MPEG1
    const layerBits = (b1 >> 1) & 0x03;   // 0=reserved, 1=LayerIII, 2=LayerII, 3=LayerI
    const bitrateIndex = (b2 >> 4) & 0x0f;
    const sampleRateIndex = (b2 >> 2) & 0x03;
    const padding = (b2 >> 1) & 0x01;

    if (
      versionBits === 1 ||
      layerBits === 0 ||
      bitrateIndex === 0 ||
      bitrateIndex === 15 ||
      sampleRateIndex === 3
    ) {
      offset += 1;
      continue;
    }

    const sampleRates = SAMPLE_RATES_BY_VERSION[versionBits];
    const sampleRate = sampleRates?.[sampleRateIndex] ?? 0;

    let bitrateKbps = 0;
    if (versionBits === 3) {
      if (layerBits === 3) bitrateKbps = BITRATE_MPEG1_L1[bitrateIndex];
      else if (layerBits === 2) bitrateKbps = BITRATE_MPEG1_L2[bitrateIndex];
      else bitrateKbps = BITRATE_MPEG1_L3[bitrateIndex];
    } else {
      bitrateKbps =
        layerBits === 3 ? BITRATE_MPEG2_L1[bitrateIndex] : BITRATE_MPEG2_L23[bitrateIndex];
    }

    if (!sampleRate || !bitrateKbps) {
      offset += 1;
      continue;
    }

    const samplesPerFrame =
      layerBits === 3 ? 384 : layerBits === 2 ? 1152 : versionBits === 3 ? 1152 : 576;

    const bitrateBps = bitrateKbps * 1000;
    const frameSize =
      layerBits === 3
        ? Math.floor((12 * bitrateBps) / sampleRate + padding) * 4
        : Math.floor(((samplesPerFrame / 8) * bitrateBps) / sampleRate) + padding;

    if (frameSize < 4 || offset + frameSize > mp3Buffer.length) {
      break;
    }

    totalMs += (samplesPerFrame / sampleRate) * 1000;
    frameCount += 1;
    offset += frameSize;
  }

  if (frameCount === 0) {
    return Math.round((mp3Buffer.length / BYTES_PER_SEC_48KBPS) * 1000);
  }
  return Math.round(totalMs);
}

/* ------------------------------------------------------------------ */
/* Gửi SSML qua Edge-TTS WebSocket                                     */
/* ------------------------------------------------------------------ */

async function sendSsmlToEdgeTts(ssmlBody: string, timeoutMs: number = 14000): Promise<Buffer> {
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

async function synthesizeEdgeTtsChunk(
  text: string,
  voice: string = DEFAULT_VOICE,
  timeoutMs: number = 14000
): Promise<Buffer> {
  const cleanText = sanitizeSpeechPreservingMarkup(text);
  if (!cleanText) return Buffer.alloc(0);

  const expressiveSsml = buildExpressiveSsml(cleanText, voice);
  try {
    return await sendSsmlToEdgeTts(expressiveSsml, timeoutMs);
  } catch (expressiveErr) {
    // Dự phòng 1 lần với SSML đơn giản (vẫn giữ rate="+16%") nếu Edge-TTS từ chối thẻ lồng
    const simpleSsml = buildSimpleFastSsml(cleanText, voice);
    try {
      return await sendSsmlToEdgeTts(simpleSsml, timeoutMs);
    } catch {
      throw expressiveErr;
    }
  }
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
          diagramNote: {
            type: Type.STRING,
            description:
              "Chỉ dẫn trực quan ngắn gọn tối đa 10-14 từ (có thể dùng $...$) chỉ rõ chi tiết cần quan sát trên hình vẽ ở bước này."
          },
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
1. Giọng văn sư phạm chuẩn thầy giáo TCT: xưng "Thầy" - gọi "các em" (VD: "Thầy chào các em", "Các em quan sát lên đề bài...", "Tại sao ta lại biến đổi như vậy?"). Tự nhiên, dứt khoát, rành mạch, tuyệt đối không dùng emoji.
2. Nhấn nhá và ngắt nghỉ trong lời thoại (speech):
   - TUYỆT ĐỐI KHÔNG chứa ký hiệu LaTeX thô (\\frac, \\sqrt, ^2, $, \\cdot, \\Leftrightarrow...). Phiên âm hoàn toàn sang tiếng Việt tự nhiên để giọng đọc Nam Minh đọc trôi chảy.
   - BẮT BUỘC đánh dấu 1 đến 3 cụm từ khóa quan trọng nhất trong mỗi bước bằng cặp ngoặc vuông kép [[...]] để giọng đọc nhấn mạnh (VD: "Các em nhìn vào đồ thị, đường [[tiệm cận đứng]] chính là đường nét đứt tại [[x bằng âm 1]].").
   - Dùng dấu gạch đứng | tại những chỗ thầy cần dừng lại một nhịp suy nghĩ trước khi chốt ý quan trọng.
3. Bước 0 (stepIndex = 0) LUÔN là "Bước 0: Phân tích đề bài":
   - Chỉ ra chính xác cụm từ khóa quan trọng xuất hiện nguyên văn (phần chữ thường, không nằm trong $...$) trên đề bài gốc và điền vào penAction = { type: "circle" hoặc "underline", target: "prompt", highlightText: "<cụm từ khóa nguyên văn>", color: "#DC2626" }.
   - Cảnh báo bẫy thường gặp và nêu định hướng giải tổng quát.
4. TÔN TRỌNG 100% LỜI GIẢI GIÁO VIÊN (teacherSolution):
   - Nếu có teacherSolution, BẮT BUỘC giữ đúng phương pháp giải, công thức giải nhanh và mẹo của giáo viên.
   - Chỉ tách thành 4 đến 6 bước nhỏ rõ ràng và giải thích rõ "Tại sao" ở từng phép biến đổi, tuyệt đối không tự ý đổi sang cách giải khác.
5. Công thức trên bảng (boardLatex):
   - MỌI biểu thức toán học, biến số, phương trình, phân số, giới hạn trong boardLatex BẮT BUỘC bọc chuẩn trong $...$ hoặc $$...$$ (VD: $$y = \\dfrac{2x-1}{x+1}$$). Không bao giờ để lệnh LaTeX trần bên ngoài dấu $.
6. Hình vẽ & Chỉ dẫn trực quan (diagram và diagramNote):
   - Nếu câu hỏi có imageUrl gốc từ file Word:
     + BẮT BUỘC đặt diagram.type = "image_overlay", baseImageUrl = imageUrl, và elements = [] (TUYỆT ĐỐI KHÔNG tự đoán tọa độ để vẽ đè lên ảnh gốc).
     + Ở các bước liên quan đến hình vẽ, điền trường diagramNote thật súc tích (tối đa 10-14 từ, dùng $...$ chuẩn KaTeX), VD: "Đường tiệm cận đứng là nét đứt thẳng đứng tại $x = -1$" hoặc "Đồ thị đi qua điểm $(0; -2)$ và $(2; 0)$".
   - Nếu KHÔNG có imageUrl và câu hỏi thuộc hàm số, hình học hoặc xác suất:
     + Sinh diagram.type = "svg_vector" trên viewBox = "0 0 360 280" với nét vẽ mảnh chuẩn SGK: stroke = "#1E293B", strokeWidth = 1.5; đường gióng/cạnh khuất dashed = true, stroke = "#64748B", strokeWidth = 1.1; chấm điểm gọn r = 3.
     + Kết hợp highlightDiagramIds và diagramNote ngắn gọn nếu hữu ích.
   - Nếu câu hỏi thuần đại số/tính toán không cần hình: đặt diagram.type = "none", elements = [].`;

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
    // Ảnh gốc từ đề Word: không vẽ đè tọa độ mù lên ảnh, chỉ dùng ảnh gốc + thẻ diagramNote
    return {
      type: "image_overlay",
      viewBox: "0 0 360 280",
      baseImageUrl: cleanImage,
      elements: []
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
    viewBox:
      typeof raw?.viewBox === "string" && raw.viewBox.trim()
        ? raw.viewBox.trim()
        : "0 0 360 280",
    baseImageUrl: rawType === "image_overlay" ? raw?.baseImageUrl : undefined,
    elements: rawType === "image_overlay" ? [] : elements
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
 * Thu âm từng bước bằng Edge-TTS SSML biểu cảm, đo thời lượng thực tế từng MPEG frame
 * (`measureMp3DurationMs`) + đệm an toàn 450ms để tuyệt đối không cắt ngang giọng đọc,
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
  steps: AiLessonStepWithNote[];
  totalDurationMs: number;
  audioUrl: string;
}> {
  const { examId, questionId, questionLabel, voiceName, rawSteps, preserveSpeechRaw } = params;
  const synthesizedChunks: Buffer[] = [];
  let ttsAvailable = true;
  let cursorMs = 0;
  const finalizedSteps: AiLessonStepWithNote[] = [];

  for (let i = 0; i < rawSteps.length; i++) {
    const st = rawSteps[i];
    const rawSpeech = String(st?.speech || "").trim();
    const ttsSpeech = sanitizeSpeechPreservingMarkup(rawSpeech);
    let stepDurationMs = estimateSpeechDurationMs(ttsSpeech || rawSpeech);

    if (ttsAvailable && ttsSpeech) {
      try {
        const chunkBuf = await synthesizeEdgeTtsChunk(ttsSpeech, voiceName);
        const exactAudioMs = measureMp3DurationMs(chunkBuf);
        const desiredStepMs = Math.max(2500, exactAudioMs + STEP_SAFETY_BUFFER_MS);
        const silenceNeededMs = Math.max(STEP_SAFETY_BUFFER_MS, desiredStepMs - exactAudioMs);
        const silenceBuf = createSilenceBuffer(silenceNeededMs);
        const exactSilenceMs = measureMp3DurationMs(silenceBuf);

        stepDurationMs = exactAudioMs + exactSilenceMs;
        synthesizedChunks.push(chunkBuf, silenceBuf);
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

    const diagramNote =
      typeof st?.diagramNote === "string" && st.diagramNote.trim()
        ? st.diagramNote.trim()
        : undefined;

    finalizedSteps.push({
      stepIndex: i,
      startMs,
      endMs,
      boardTitle: String(
        st?.boardTitle || (i === 0 ? "Bước 0: Phân tích đề bài" : `Bước ${i}`)
      ).trim(),
      boardLatex: String(st?.boardLatex || "").trim(),
      speech: preserveSpeechRaw ? rawSpeech : ttsSpeech,
      diagramNote,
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
    /* CHẾ ĐỘ 2: full (Gemini 3.5 Flash Lite + Edge-TTS SSML Nam Minh)*/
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
      imageUrl
        ? `Ảnh gốc từ đề thi (imageUrl): ${imageUrl} (Hãy dùng image_overlay với elements=[] và viết diagramNote chỉ dẫn trực quan cho từng bước liên quan)`
        : "Ảnh gốc từ đề thi: Không có",
      teacherSolution
        ? `LỜI GIẢI & MẸO CỦA GIÁO VIÊN (BẮT BUỘC BÁM SÁT 100%):\n${teacherSolution}`
        : "Lời giải giáo viên: Chưa có, hãy giải theo phương pháp chuẩn sách giáo khoa THPT dễ hiểu nhất.",
      "",
      "Hãy xuất JSON gồm topicTag, diagram và 4 đến 6 steps đúng chuẩn sư phạm, có đánh dấu [[từ khóa]] và | trong speech."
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
