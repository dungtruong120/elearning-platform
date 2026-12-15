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
/* Cấu hình Edge-TTS (Node 20+ native WebSocket, giọng tự nhiên +20%)  */
/* ------------------------------------------------------------------ */

const DEFAULT_VOICE = "vi-VN-NamMinhNeural";
const DEFAULT_SPEECH_RATE = "+20%";
const OUTPUT_FORMAT = "audio-24khz-48kbitrate-mono-mp3";
const TRUSTED_CLIENT_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const EDGE_CHROMIUM_FULL_VERSION = "130.0.2849.68";
const SEC_MS_GEC_VERSION = `1-${EDGE_CHROMIUM_FULL_VERSION}`;
const WINDOWS_EPOCH_OFFSET_SEC = 11644473600;
const STEP_SAFETY_BUFFER_MS = 450;
const BYTES_PER_SEC_48KBPS = 6000;
const SILENT_FRAME_DURATION_MS = 24;
const PAUSE_TOKEN = "\uE000";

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
 * Phiên âm biểu thức toán đơn giản nằm bên trong tử/mẫu của `\frac{a}{b}`.
 */
function speakFractionPart(expr: string): string {
  let part = String(expr || "").trim();
  part = part.replace(/^\s*[-−]\s*/, "âm ");
  part = part
    .replace(/(\d+)\s*x(?![a-zA-Z\p{L}])/giu, "$1 ích")
    .replace(/(?<![a-zA-Z\p{L}])x(?![a-zA-Z\p{L}])/giu, "ích")
    .replace(/(\d+)\s*y(?![a-zA-Z\p{L}])/giu, "$1 i")
    .replace(/(?<![a-zA-Z\p{L}])y(?![a-zA-Z\p{L}])/giu, "i")
    .replace(/\^\{?2\}?/g, " bình phương ")
    .replace(/\^\{?3\}?/g, " mũ ba ")
    .replace(/\+/g, " cộng ")
    .replace(/[-−]/g, " trừ ")
    .replace(/\\cdot|\\times|×/g, " nhân ")
    .replace(/\s+/g, " ")
    .trim();
  return part;
}

/**
 * Chuẩn hóa lời thoại tiếng Việt trước khi gửi sang Edge-TTS:
 * - Xóa sạch ngoặc vuông `[[` `]]` và đổi `|` thành dấu phẩy ngắt nhịp.
 * - Phiên âm chuẩn các cụm biến/ký hiệu toán (`y =`, `y(`, `x =`, `x \to`, `\pm\infty`, `\frac{a}{b}`...).
 * - Triệt tiêu hoàn toàn lỗi đọc lặp liền kề (VD: "y y bằng", "i i bằng", "x x bằng").
 */
function normalizeVietnameseMathSpeech(text: string): string {
  let s = String(text || "");
  if (!s.trim()) return "";

  // 1. Xóa sạch ngoặc vuông nhấn cũ `[[` `]]`, dấu `|` và ký hiệu bọc LaTeX `$`
  s = s
    .replace(/\[\[/g, "")
    .replace(/\]\]/g, "")
    .replace(/\s*\|\s*/g, ", ")
    .replace(/\$\$/g, " ")
    .replace(/\$/g, " ");

  // 2. Gộp trước các từ/chữ cái lặp liền kề (VD: "y y = 2" -> "y = 2")
  const dupWordRe = /(^|[\s,.;:!?()'"-])(\p{L}+)\s+\2(?=$|[\s,.;:!?()'"-])/giu;
  s = s.replace(dupWordRe, "$1$2");
  s = s.replace(dupWordRe, "$1$2");

  // 3. Chuyển phân số `\dfrac{a}{b}` / `\frac{a}{b}` -> `a phần b` (hỗ trợ lồng nhau)
  for (let pass = 0; pass < 4; pass++) {
    const next = s.replace(/\\d?frac\s*\{([^{}]+)\}\s*\{([^{}]+)\}/g, (_, num, den) => {
      return ` ${speakFractionPart(num)} phần ${speakFractionPart(den)} `;
    });
    if (next === s) break;
    s = next;
  }

  // 4. Vô cực & giới hạn
  s = s
    .replace(/\\pm\s*\\infty|±\s*∞/g, " cộng trừ vô cùng ")
    .replace(/\\mp\s*\\infty/g, " trừ cộng vô cùng ")
    .replace(/\+\s*\\infty|\+\s*∞/g, " dương vô cùng ")
    .replace(/[-−]\s*\\infty|[-−]\s*∞/g, " âm vô cùng ")
    .replace(/\\infty|∞/g, " vô cùng ");

  // 5. Phiên âm biến toán học đứng cạnh dấu bằng, ngoặc hàm hoặc mũi tên tiến tới
  s = s
    .replace(/(?<![a-zA-Z\p{L}])x\s*(?:\\to|\\rightarrow|->|→)/giu, " ích tiến tới ")
    .replace(/(?<![a-zA-Z\p{L}])y\s*(?:\\to|\\rightarrow|->|→)/giu, " i tiến tới ")
    .replace(/(?<![a-zA-Z\p{L}])y\s*'\s*=/giu, " i phẩy bằng ")
    .replace(/(?<![a-zA-Z\p{L}])y\s*'\s*\(([^()]+)\)/giu, " i phẩy tại $1 ")
    .replace(/(?<![a-zA-Z\p{L}])y\s*'\s*\(/giu, " i phẩy tại ")
    .replace(/(?<![a-zA-Z\p{L}])y\s*=/giu, " i bằng ")
    .replace(/(?<![a-zA-Z\p{L}])y\s*\(([^()]+)\)/giu, " i tại $1 ")
    .replace(/(?<![a-zA-Z\p{L}])y\s*\(/giu, " i tại ")
    .replace(/(?<![a-zA-Z\p{L}])x\s*=/giu, " ích bằng ")
    .replace(/(?<![a-zA-Z\p{L}])x\s*\(([^()]+)\)/giu, " ích tại $1 ")
    .replace(/(?<![a-zA-Z\p{L}])f\s*'\s*\(\s*x\s*\)/giu, " ép phẩy ích ")
    .replace(/(?<![a-zA-Z\p{L}])f\s*\(\s*x\s*\)/giu, " ép ích ")
    .replace(/(\d+)\s*x(?![a-zA-Z\p{L}])/giu, "$1 ích");

  // 6. Các lệnh & toán tử LaTeX còn lại
  s = s
    .replace(/\\sqrt\s*\{([^{}]+)\}/g, " căn bậc hai của $1 ")
    .replace(/\\sqrt/g, " căn bậc hai của ")
    .replace(/\\lim/g, " giới hạn ")
    .replace(/\\perp/g, " vuông góc với ")
    .replace(/\\parallel/g, " song song với ")
    .replace(/\\Leftrightarrow|\\iff/g, " tương đương ")
    .replace(/\\Rightarrow|\\implies/g, " suy ra ")
    .replace(/\\to|\\rightarrow|→/g, " tiến tới ")
    .replace(/\\le|\\leq|≤/g, " nhỏ hơn hoặc bằng ")
    .replace(/\\ge|\\geq|≥/g, " lớn hơn hoặc bằng ")
    .replace(/\\neq|≠/g, " khác ")
    .replace(/\\approx|≈/g, " xấp xỉ ")
    .replace(/\\pm|±/g, " cộng trừ ")
    .replace(/\\cdot|\\times|×/g, " nhân ")
    .replace(/\\text\s*\{([^{}]*)\}/g, " $1 ")
    .replace(/\\d?frac/g, " phân số ")
    .replace(/\\[a-zA-Z]+/g, " ")
    .replace(/[{}^_\\]/g, " ")
    .replace(/(?<=\s)=(?=\s)/g, " bằng ")
    .replace(/(?<=(?:bằng|tại|tiến tới))\s*[-−]\s*(\d+)/giu, " âm $1");

  // 7. Gộp lại các từ lặp liền kề & lặp đồng âm sau khi phiên âm (VD: "y i", "i i", "ích x")
  s = s.replace(/\s+/g, " ").trim();
  s = s.replace(dupWordRe, "$1$2");
  s = s.replace(dupWordRe, "$1$2");
  s = s.replace(/(^|[\s,.;:!?()'"-])(?:y\s+i|i\s+y)(?=$|[\s,.;:!?()'"-])/giu, "$1i");
  s = s.replace(/(^|[\s,.;:!?()'"-])(?:x\s+ích|ích\s+x)(?=$|[\s,.;:!?()'"-])/giu, "$1ích");
  s = s.replace(dupWordRe, "$1$2");

  // 8. Làm gọn khoảng trắng trước dấu câu
  return s
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/,\s*,+/g, ", ")
    .replace(/\s+/g, " ")
    .trim();
}

function estimateSpeechDurationMs(speech: string): number {
  const plain = normalizeVietnameseMathSpeech(speech);
  const words = plain.split(/\s+/).filter(Boolean).length;
  // Tốc độ đọc +20% (~310ms/từ) + đệm an toàn 450ms
  return Math.max(2500, words * 310 + STEP_SAFETY_BUFFER_MS);
}

/**
 * Tạo SSML tự nhiên cho giọng Nam Minh (`vi-VN-NamMinhNeural`):
 * - TUYỆT ĐỐI KHÔNG dùng `pitch` hay `volume` (tránh méo âm sắc Neural Voice).
 * - Chỉ dùng `<prosody rate="+20%">` để giọng giảng nhanh gọn, dứt khoát.
 * - Chèn `<break time="240ms"/>` tại dấu câu để có nhịp thở tự nhiên.
 */
function buildNaturalSsml(rawSpeech: string, voiceName: string = DEFAULT_VOICE): string {
  const normalized = normalizeVietnameseMathSpeech(rawSpeech);
  // Đánh dấu vị trí ngắt nhịp TRƯỚC escapeXml để không bao giờ chèn break sau ";" của &quot;/&amp;
  const marked = normalized.replace(/([.,;:!?])(?=\s|$)/g, `$1${PAUSE_TOKEN}`);
  const escaped = escapeXml(marked).replaceAll(PAUSE_TOKEN, '<break time="240ms"/>');

  return (
    `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="vi-VN">` +
    `<voice name="${escapeXml(voiceName)}">` +
    `<prosody rate="${DEFAULT_SPEECH_RATE}">${escaped}</prosody>` +
    `</voice></speak>`
  );
}

/**
 * SSML dự phòng đơn giản (không chứa `<break>`) nếu Edge ReadAloud từ chối thẻ break.
 */
function buildSimpleFastSsml(rawSpeech: string, voiceName: string = DEFAULT_VOICE): string {
  const normalized = normalizeVietnameseMathSpeech(rawSpeech);
  return (
    `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="vi-VN">` +
    `<voice name="${escapeXml(voiceName)}">` +
    `<prosody rate="${DEFAULT_SPEECH_RATE}">${escapeXml(normalized)}</prosody>` +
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
  const cleanText = normalizeVietnameseMathSpeech(text);
  if (!cleanText) return Buffer.alloc(0);

  const naturalSsml = buildNaturalSsml(cleanText, voice);
  try {
    return await sendSsmlToEdgeTts(naturalSsml, timeoutMs);
  } catch (naturalErr) {
    // Dự phòng 1 lần với SSML không chứa <break> (vẫn giữ rate="+20%")
    const simpleSsml = buildSimpleFastSsml(cleanText, voice);
    try {
      return await sendSsmlToEdgeTts(simpleSsml, timeoutMs);
    } catch {
      throw naturalErr;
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
      description: "Chuyên đề ngắn gọn (2-5 từ), VD: Cực trị hàm số, Tiệm cận đồ thị, Thể tích khối chóp."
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
              dashArray: { type: Type.STRING },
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
1. Giọng văn sư phạm chuẩn thầy giáo TCT: xưng "Thầy" - gọi "các em" (VD: "Thầy chào các em.", "Các em quan sát lên đề bài.", "Tại sao ta lại biến đổi như vậy?"). Tự nhiên, nhanh gọn, dứt khoát, tuyệt đối không dùng emoji.
2. Lời thoại đọc (speech) chuẩn tiếng Việt tự nhiên cho giọng Nam Minh:
   - TUYỆT ĐỐI KHÔNG chứa ký hiệu LaTeX thô (\\frac, \\sqrt, ^2, $, \\cdot, \\Leftrightarrow...), KHÔNG dùng ngoặc vuông [[...]] hay dấu gạch đứng |.
   - Phiên âm hoàn toàn công thức sang tiếng Việt tự nhiên (VD: "i bằng hai ích trừ một phần ích cộng một", "ích tiến tới cộng trừ vô cùng", "ích bằng âm một").
   - TUYỆT ĐỐI không lặp từ hoặc lặp tên biến cạnh nhau (không viết "y y bằng", "x x bằng").
   - Dùng dấu phẩy (,) và dấu chấm (.) đúng nhịp giảng để giọng đọc ngắt nghỉ tự nhiên như người thật.
3. Bước 0 (stepIndex = 0) LUÔN là "Bước 0: Phân tích đề bài":
   - Chỉ ra chính xác cụm từ khóa quan trọng xuất hiện nguyên văn (phần chữ thường, không nằm trong $...$) trên đề bài gốc và điền vào penAction = { type: "circle" hoặc "underline", target: "prompt", highlightText: "<cụm từ khóa nguyên văn>", color: "#DC2626" }.
   - Cảnh báo bẫy thường gặp và nêu định hướng giải tổng quát.
4. TÔN TRỌNG 100% LỜI GIẢI GIÁO VIÊN (teacherSolution):
   - Nếu có teacherSolution, BẮT BUỘC giữ đúng phương pháp giải, công thức giải nhanh và mẹo của giáo viên.
   - Chỉ tách thành 4 đến 6 bước nhỏ rõ ràng và giải thích rõ "Tại sao" ở từng phép biến đổi, tuyệt đối không tự ý đổi sang cách giải khác.
   - Ở bước cuối cùng chốt đáp án, đặt penAction = { type: "box", target: "board", color: "#DC2626" }.
5. Công thức trên bảng (boardLatex):
   - MỌI biểu thức toán học, biến số, phương trình, phân số, giới hạn trong boardLatex BẮT BUỘC bọc chuẩn trong $...$ hoặc $$...$$ (VD: $$y = \\dfrac{2x-1}{x+1}$$). Không bao giờ để lệnh LaTeX trần bên ngoài dấu $.
6. Vẽ lại Đồ thị & Hình học bằng SVG nét mảnh có chú thích trực tiếp trên hình (0 Byte Egress):
   - Với MỌI câu hỏi liên quan đến Đồ thị hàm số (bậc ba, bậc bốn, phân thức hữu tỉ (ax+b)/(cx+d), mũ/logarit), Hình học không gian, Hình học Oxyz hoặc sơ đồ cây xác suất:
     + BẮT BUỘC tự dựng lại hình vẽ sắc nét bằng SVG (diagram.type = "svg_vector", viewBox = "0 0 360 280"), KỂ CẢ KHI ĐỀ BÀI CÓ ĐÍNH KÈM ẢNH GỐC (imageUrl).
     + Chuẩn đề thi Sở:
       * Trục tọa độ Ox, Oy: kind = "line", stroke = "#334155", strokeWidth = 1.2, kèm 2 mũi tên nhọn tam giác ở đầu trục (kind = "path", fill = "#334155", stroke = "none", strokeWidth = 0) và các nhãn kind = "label" cho "x", "y", "O".
       * Đường cong đồ thị hoặc cạnh thấy hình không gian: stroke = "#1E293B", strokeWidth = 1.5, fill = "none".
       * Đường tiệm cận đứng/ngang, đường gióng tọa độ, cạnh khuất: dashed = true, stroke = "#64748B", strokeWidth = 1.1.
       * Điểm đặc biệt (cực trị, giao điểm trục, điểm đi qua): kind = "point", r = 3.5.
       * Chú thích trực tiếp lên hình bằng kind = "label" đặt gọn cạnh từng chi tiết, VD: "TCĐ: x = -1", "TCN: y = 1", "M(-2; 4)", "(0; 2)".
     + ĐỒNG BỘ TÔ SÁNG: Gắn chính xác id của đường tiệm cận, đường gióng, điểm đặc biệt và nhãn chữ tương ứng vào highlightDiagramIds của đúng bước đang giảng (VD: khi giảng "Bước 1: Xét tiệm cận đứng", gắn ["tcd-line", "tcd-label"] vào highlightDiagramIds để các phần tử đó lập tức sáng đỏ #DC2626 trên hình vẽ).
     + Có thể kèm thêm diagramNote ngắn gọn (8-14 từ, dùng $...$) khi hữu ích.
   - Chỉ đặt diagram.type = "image_overlay" (baseImageUrl = imageUrl, elements = []) nếu câu hỏi có ảnh chụp/biểu đồ phức tạp không thể dựng bằng SVG vector.
   - Nếu câu hỏi thuần đại số/tính toán không cần hình vẽ: đặt diagram.type = "none", elements = [].`;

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

/**
 * Ưu tiên tuyệt đối `svg_vector` (JSON ~1-2 KB, 0 byte Egress, tô sáng trực tiếp từng nét)
 * kể cả khi đề có ảnh gốc `imageUrl`. Chỉ fallback sang `image_overlay` nếu không có nét SVG.
 */
function normalizeDiagram(raw: any, imageUrl?: string): AiQuestionDiagram {
  const cleanImage = String(imageUrl || "").trim();
  const rawType = raw?.type;
  const elements = Array.isArray(raw?.elements) ? normalizeElements(raw.elements) : [];

  if (rawType === "svg_vector" && elements.length > 0) {
    return {
      type: "svg_vector",
      viewBox:
        typeof raw?.viewBox === "string" && raw.viewBox.trim()
          ? raw.viewBox.trim()
          : "0 0 360 280",
      elements
    };
  }

  if (cleanImage) {
    return {
      type: "image_overlay",
      viewBox: "0 0 360 280",
      baseImageUrl: cleanImage,
      elements: []
    };
  }

  if (rawType === "image_overlay" && typeof raw?.baseImageUrl === "string" && raw.baseImageUrl.trim()) {
    return {
      type: "image_overlay",
      viewBox:
        typeof raw?.viewBox === "string" && raw.viewBox.trim()
          ? raw.viewBox.trim()
          : "0 0 360 280",
      baseImageUrl: raw.baseImageUrl.trim(),
      elements: []
    };
  }

  return { type: "none", viewBox: "0 0 360 280", elements: [] };
}

function normalizeElements(rawList: any[]): AiDiagramElement[] {
  const allowedKinds = new Set(["path", "line", "circle", "point", "label"]);
  const out: AiDiagramElement[] = [];

  rawList.forEach((item, idx) => {
    if (!item || !allowedKinds.has(item.kind)) return;
    const dashed = Boolean(item.dashed);
    const hasExplicitNoStroke = item.stroke === "none" || item.strokeWidth === 0;
    const el: AiDiagramElement = {
      id: String(item.id || `el-${idx}`),
      kind: item.kind,
      stroke: hasExplicitNoStroke
        ? "none"
        : typeof item.stroke === "string" && item.stroke.trim()
          ? item.stroke.trim()
          : dashed
            ? "#64748B"
            : "#1E293B",
      strokeWidth: hasExplicitNoStroke
        ? 0
        : typeof item.strokeWidth === "number" && item.strokeWidth > 0
          ? Math.min(2.2, item.strokeWidth)
          : dashed
            ? 1.1
            : 1.5,
      dashed,
      drawAtStep: typeof item.drawAtStep === "number" ? Math.max(0, Math.floor(item.drawAtStep)) : 0
    };

    if (typeof item.dashArray === "string" && item.dashArray.trim()) {
      el.dashArray = item.dashArray.trim();
    }
    if (typeof item.onlyWhenHighlighted === "boolean") {
      el.onlyWhenHighlighted = item.onlyWhenHighlighted;
    }
    if (typeof item.d === "string") el.d = item.d;
    if (typeof item.x1 === "number") el.x1 = item.x1;
    if (typeof item.y1 === "number") el.y1 = item.y1;
    if (typeof item.x2 === "number") el.x2 = item.x2;
    if (typeof item.y2 === "number") el.y2 = item.y2;
    if (typeof item.cx === "number") el.cx = item.cx;
    if (typeof item.cy === "number") el.cy = item.cy;
    if (item.kind === "point") {
      el.r =
        typeof item.r === "number" && item.r > 0
          ? Math.min(4.5, Math.max(2.5, item.r))
          : 3.5;
    } else if (typeof item.r === "number") {
      el.r = item.r;
    }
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
 * - Chuẩn hóa lời thoại bằng `normalizeVietnameseMathSpeech` (không lặp "y y", không đọc ngọng).
 * - Thu âm từng bước bằng Edge-TTS (`rate="+20%"`, không `pitch`/`volume`, ngắt nghỉ `<break time="240ms"/>`).
 * - Đo chính xác thời lượng từng MPEG frame (`measureMp3DurationMs`) + đệm an toàn 450ms để không cắt ngang câu.
 * - Ghép 1 file MP3 duy nhất và upload lên Supabase Storage bucket "exam-media".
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
    const ttsSpeech = normalizeVietnameseMathSpeech(rawSpeech);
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
    /* CHẾ ĐỘ 2: full (Gemini 3.5 Flash Lite + Edge-TTS Nam Minh +20%)*/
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
        ? `Ảnh gốc từ đề thi (imageUrl): ${imageUrl} (Nếu là đồ thị hàm số, hình học không gian hay Oxyz thì HÃY DỰNG LẠI BẰNG svg_vector viewBox="0 0 360 280" có chú thích trực tiếp như TCĐ/TCN/tọa độ điểm và gắn highlightDiagramIds; chỉ dùng image_overlay nếu ảnh không thể vẽ vector)`
        : "Ảnh gốc từ đề thi: Không có (Nếu câu thuộc đồ thị hàm số, hình học không gian, Oxyz hoặc xác suất thì dựng bằng svg_vector nét mảnh chuẩn đề thi Sở)",
      teacherSolution
        ? `LỜI GIẢI & MẸO CỦA GIÁO VIÊN (BẮT BUỘC BÁM SÁT 100%):\n${teacherSolution}`
        : "Lời giải giáo viên: Chưa có, hãy giải theo phương pháp chuẩn sách giáo khoa THPT dễ hiểu nhất.",
      "",
      "Hãy xuất JSON gồm topicTag, diagram và 4 đến 6 steps đúng chuẩn sư phạm, lời thoại speech thuần tiếng Việt tự nhiên (không có [[...]], không lặp từ, không LaTeX thô)."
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
