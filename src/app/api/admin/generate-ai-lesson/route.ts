import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { GoogleGenAI, Type } from "@google/genai";
import { createClient } from "@supabase/supabase-js";
import type {
  AiImagePin,
  AiLessonStep,
  AiPenAction,
  AiQuestionDiagram,
  AiQuestionLesson
} from "@/types/ai-lesson";

export const runtime = "nodejs";
export const maxDuration = 60;

/* ------------------------------------------------------------------ */
/* Cấu hình ElevenLabs (Ưu tiên giọng clone GV) & Edge-TTS Fallback    */
/* ------------------------------------------------------------------ */

const ELEVENLABS_MODEL_ID = "eleven_flash_v2_5";
const ELEVENLABS_OUTPUT_FORMAT = "mp3_22050_32";
const BYTES_PER_SEC_32KBPS = 4000;

const DEFAULT_EDGE_VOICE = "vi-VN-NamMinhNeural";
const DEFAULT_EDGE_SPEECH_RATE = "+20%";
const EDGE_OUTPUT_FORMAT = "audio-24khz-48kbitrate-mono-mp3";
const BYTES_PER_SEC_48KBPS = 6000;
const TRUSTED_CLIENT_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const EDGE_CHROMIUM_FULL_VERSION = "130.0.2849.68";
const SEC_MS_GEC_VERSION = `1-${EDGE_CHROMIUM_FULL_VERSION}`;
const WINDOWS_EPOCH_OFFSET_SEC = 11644473600;

const STEP_SAFETY_BUFFER_MS = 380;
const PAUSE_TOKEN = "\uE000";

/**
 * 1 khung câm hợp lệ MPEG-2 Layer III, 22050Hz, 32kbps, Mono (khớp 100% ElevenLabs mp3_22050_32):
 * kích thước = floor(72 * 32000 / 22050) = 104 bytes ≈ 26.122ms.
 */
const SILENT_FRAME_22KHZ_32K_MS = (576 / 22050) * 1000;
const SILENT_MP3_FRAME_22KHZ_32K = (() => {
  const frame = Buffer.alloc(104, 0);
  frame[0] = 0xff;
  frame[1] = 0xf3; // MPEG-2, Layer III, no CRC
  frame[2] = 0x40; // bitrate index 4 (32kbps), sample rate index 0 (22050Hz), pad 0
  frame[3] = 0xc4; // Mono, original
  return frame;
})();

/**
 * 1 khung câm hợp lệ MPEG-2 Layer III, 24000Hz, 48kbps, Mono (khớp 100% Edge-TTS 24kHz 48kbps):
 * kích thước = floor(72 * 48000 / 24000) = 144 bytes = 24ms.
 */
const SILENT_FRAME_24KHZ_48K_MS = 24;
const SILENT_MP3_FRAME_24KHZ_48K = (() => {
  const frame = Buffer.alloc(144, 0);
  frame[0] = 0xff;
  frame[1] = 0xf3; // MPEG-2, Layer III, no CRC
  frame[2] = 0x64; // bitrate index 6 (48kbps), sample rate index 1 (24000Hz), pad 0
  frame[3] = 0xc4; // Mono, original
  return frame;
})();

function createSilenceBuffer(
  durationMs: number,
  profile: "22050_32" | "24000_48"
): Buffer {
  if (profile === "22050_32") {
    const count = Math.max(1, Math.round(durationMs / SILENT_FRAME_22KHZ_32K_MS));
    return Buffer.concat(Array.from({ length: count }, () => SILENT_MP3_FRAME_22KHZ_32K));
  }
  const count = Math.max(1, Math.round(durationMs / SILENT_FRAME_24KHZ_48K_MS));
  return Buffer.concat(Array.from({ length: count }, () => SILENT_MP3_FRAME_24KHZ_48K));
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

/* ------------------------------------------------------------------ */
/* Chuẩn hóa phiên âm Toán tiếng Việt cho ElevenLabs & Edge-TTS        */
/* ------------------------------------------------------------------ */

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
 * Chuẩn hóa lời thoại tiếng Việt trước khi gửi sang ElevenLabs / Edge-TTS:
 * - Dấu âm trước số (`-1`, `-2`, `(-2; 4)`...) -> `âm 1`, `âm 2` (tránh đọc thành "gạch ngang một").
 * - Phiên âm chuẩn cụm toán học: `y =` -> `i bằng `, `y(` -> `i tại `, `x =` -> `ích bằng `,
 *   `x \to` -> `ích tiến tới `, `\pm\infty` -> `cộng trừ vô cùng`, `\frac{a}{b}` -> `a phần b`.
 * - Gộp sạch từ/biến lặp liền kề (`y y bằng`, `i i bằng`, `x x bằng`).
 */
function normalizeVietnameseMathSpeech(text: string): string {
  let s = String(text || "");
  if (!s.trim()) return "";

  // 1. Xóa ngoặc vuông nhấn cũ `[[` `]]`, dấu `|` và ký hiệu bọc LaTeX `$`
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

  // 3. Phân số `\dfrac{a}{b}` / `\frac{a}{b}` -> `a phần b` (hỗ trợ lồng nhau)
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

  // 5. Biến đứng cạnh dấu toán / ngoặc hàm / mũi tên tiến tới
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
    .replace(/(?<=\s)=(?=\s)/g, " bằng ");

  // 7. Chuyển dấu âm trước số (`-1`, `-2`, `(-2; 4)`, `tại -1`, `bằng - 2`) -> `âm 1`, `âm 2`
  s = s
    .replace(/(?<=(?:bằng|tại|tiến tới|là|được|từ|đến|tới|khác))\s*[-−]\s*(\d+(?:[.,]\d+)?)/giu, " âm $1")
    .replace(/(?<![\p{L}\d)\]])[-−](\d+(?:[.,]\d+)?)/gu, "âm $1")
    .replace(/(\d+)\s+[-−]\s+(\d+)/g, "$1 trừ $2");

  // 8. Gộp lại các từ lặp liền kề & lặp đồng âm sau phiên âm (VD: "y y", "y i", "i i", "ích x")
  s = s.replace(/\s+/g, " ").trim();
  s = s.replace(dupWordRe, "$1$2");
  s = s.replace(dupWordRe, "$1$2");
  s = s.replace(/(^|[\s,.;:!?()'"-])(?:y\s+i|i\s+y)(?=$|[\s,.;:!?()'"-])/giu, "$1i");
  s = s.replace(/(^|[\s,.;:!?()'"-])(?:x\s+ích|ích\s+x)(?=$|[\s,.;:!?()'"-])/giu, "$1ích");
  s = s.replace(dupWordRe, "$1$2");

  return s
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/,\s*,+/g, ", ")
    .replace(/\s+/g, " ")
    .trim();
}

function estimateSpeechDurationMs(speech: string): number {
  const plain = normalizeVietnameseMathSpeech(speech);
  const words = plain.split(/\s+/).filter(Boolean).length;
  return Math.max(2500, words * 310 + STEP_SAFETY_BUFFER_MS);
}

/* ------------------------------------------------------------------ */
/* Đo & tách khung MPEG Audio chuẩn xác (MPEG-1 / MPEG-2 / MPEG-2.5)  */
/* ------------------------------------------------------------------ */

const BITRATE_MPEG1_L1 = [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448];
const BITRATE_MPEG1_L2 = [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384];
const BITRATE_MPEG1_L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const BITRATE_MPEG2_L1 = [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256];
const BITRATE_MPEG2_L23 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];

const SAMPLE_RATES_BY_VERSION: Record<number, number[]> = {
  3: [44100, 48000, 32000], // MPEG 1
  2: [22050, 24000, 16000], // MPEG 2 (ElevenLabs 22050Hz & Edge-TTS 24000Hz)
  0: [11025, 12000, 8000]   // MPEG 2.5
};

interface ParsedMpegFrame {
  offset: number;
  frameSize: number;
  durationMs: number;
  isInfoFrame: boolean;
}

function parseMpegAudioFrames(mp3Buffer: Buffer): ParsedMpegFrame[] {
  if (!mp3Buffer || mp3Buffer.length < 4) return [];

  let offset = 0;
  let limit = mp3Buffer.length;

  // Bỏ qua ID3v2 header ở đầu file nếu có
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

  // Bỏ qua ID3v1 tag 128 byte ở cuối file nếu có ("TAG")
  if (
    limit - offset >= 128 &&
    mp3Buffer[limit - 128] === 0x54 &&
    mp3Buffer[limit - 127] === 0x41 &&
    mp3Buffer[limit - 126] === 0x47
  ) {
    limit -= 128;
  }

  const frames: ParsedMpegFrame[] = [];

  while (offset + 4 <= limit) {
    if (mp3Buffer[offset] !== 0xff || (mp3Buffer[offset + 1] & 0xe0) !== 0xe0) {
      offset += 1;
      continue;
    }

    const b1 = mp3Buffer[offset + 1];
    const b2 = mp3Buffer[offset + 2];
    const b3 = mp3Buffer[offset + 3];

    const versionBits = (b1 >> 3) & 0x03; // 0=MPEG2.5, 1=reserved, 2=MPEG2, 3=MPEG1
    const layerBits = (b1 >> 1) & 0x03;   // 0=reserved, 1=LayerIII, 2=LayerII, 3=LayerI
    const bitrateIndex = (b2 >> 4) & 0x0f;
    const sampleRateIndex = (b2 >> 2) & 0x03;
    const padding = (b2 >> 1) & 0x01;
    const channelMode = (b3 >> 6) & 0x03; // 3 = Mono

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

    if (frameSize < 4 || offset + frameSize > limit) {
      break;
    }

    // Kiểm tra frame metadata Xing/Info/VBRI ở đầu luồng (không chứa âm thanh)
    let isInfoFrame = false;
    if (frames.length === 0 && layerBits === 1) {
      const sideInfoLen =
        versionBits === 3 ? (channelMode === 3 ? 17 : 32) : channelMode === 3 ? 9 : 17;
      const xingOffset = offset + 4 + sideInfoLen;
      if (xingOffset + 4 <= offset + frameSize) {
        const tag = mp3Buffer.subarray(xingOffset, xingOffset + 4).toString("ascii");
        if (tag === "Xing" || tag === "Info") isInfoFrame = true;
      }
      const vbriOffset = offset + 4 + 32;
      if (!isInfoFrame && vbriOffset + 4 <= offset + frameSize) {
        const tag = mp3Buffer.subarray(vbriOffset, vbriOffset + 4).toString("ascii");
        if (tag === "VBRI") isInfoFrame = true;
      }
    }

    frames.push({
      offset,
      frameSize,
      durationMs: (samplesPerFrame / sampleRate) * 1000,
      isInfoFrame
    });
    offset += frameSize;
  }

  return frames;
}

/**
 * Gỡ bỏ ID3v2 / ID3v1 / Xing-Info header của từng đoạn MP3 trước khi ghép nối
 * để trình duyệt tính chính xác 100% tổng độ dài file ghép và không bị tiếng tách ở điểm nối.
 */
function stripMp3MetadataFrames(mp3Buffer: Buffer): Buffer {
  const frames = parseMpegAudioFrames(mp3Buffer);
  const audioFrames = frames.filter((f) => !f.isInfoFrame);
  if (audioFrames.length === 0) return mp3Buffer;
  const first = audioFrames[0];
  const last = audioFrames[audioFrames.length - 1];
  return mp3Buffer.subarray(first.offset, last.offset + last.frameSize);
}

function measureMp3DurationMs(
  mp3Buffer: Buffer,
  fallbackBytesPerSec: number = BYTES_PER_SEC_32KBPS
): number {
  if (!mp3Buffer || mp3Buffer.length < 4) return 0;
  const frames = parseMpegAudioFrames(mp3Buffer).filter((f) => !f.isInfoFrame);
  if (frames.length === 0) {
    return Math.round((mp3Buffer.length / fallbackBytesPerSec) * 1000);
  }
  const totalMs = frames.reduce((sum, f) => sum + f.durationMs, 0);
  return Math.round(totalMs);
}

/* ------------------------------------------------------------------ */
/* TTS 1 (Ưu tiên): ElevenLabs REST API (Giọng Clone Giáo Viên)        */
/* ------------------------------------------------------------------ */

async function synthesizeElevenLabsChunk(
  text: string,
  apiKey: string,
  voiceId: string,
  timeoutMs: number = 18000
): Promise<Buffer> {
  const cleanText = normalizeVietnameseMathSpeech(text);
  if (!cleanText) return Buffer.alloc(0);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const endpoint =
      `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}` +
      `?output_format=${ELEVENLABS_OUTPUT_FORMAT}`;

    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "xi-api-key": apiKey,
        "Content-Type": "application/json",
        Accept: "audio/mpeg"
      },
      body: JSON.stringify({
        text: cleanText,
        model_id: ELEVENLABS_MODEL_ID,
        language_code: "vi",
        voice_settings: {
          stability: 0.48,
          similarity_boost: 0.82,
          style: 0.22,
          use_speaker_boost: true
        }
      }),
      signal: controller.signal
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      throw new Error(`ElevenLabs HTTP ${res.status}: ${errBody.slice(0, 180)}`);
    }

    const rawBuf = Buffer.from(await res.arrayBuffer());
    if (rawBuf.length === 0) {
      throw new Error("ElevenLabs trả về buffer âm thanh rỗng.");
    }
    return stripMp3MetadataFrames(rawBuf);
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------------------------------------------ */
/* TTS 2 (Dự phòng tự động): Microsoft Edge-TTS (vi-VN-NamMinhNeural)  */
/* ------------------------------------------------------------------ */

function buildNaturalEdgeSsml(
  rawSpeech: string,
  voiceName: string = DEFAULT_EDGE_VOICE
): string {
  const normalized = normalizeVietnameseMathSpeech(rawSpeech);
  const marked = normalized.replace(/([.,;:!?])(?=\s|$)/g, `$1${PAUSE_TOKEN}`);
  const escaped = escapeXml(marked).replaceAll(PAUSE_TOKEN, '<break time="240ms"/>');

  return (
    `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="vi-VN">` +
    `<voice name="${escapeXml(voiceName)}">` +
    `<prosody rate="${DEFAULT_EDGE_SPEECH_RATE}">${escaped}</prosody>` +
    `</voice></speak>`
  );
}

function buildSimpleEdgeSsml(
  rawSpeech: string,
  voiceName: string = DEFAULT_EDGE_VOICE
): string {
  const normalized = normalizeVietnameseMathSpeech(rawSpeech);
  return (
    `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="vi-VN">` +
    `<voice name="${escapeXml(voiceName)}">` +
    `<prosody rate="${DEFAULT_EDGE_SPEECH_RATE}">${escapeXml(normalized)}</prosody>` +
    `</voice></speak>`
  );
}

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
          resolve(stripMp3MetadataFrames(merged));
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
                  outputFormat: EDGE_OUTPUT_FORMAT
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
          if (data.includes("Path:turn.end")) finish();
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

    ws.onerror = () => finish(new Error("Kết nối WebSocket tới Edge-TTS gặp lỗi."));
    ws.onclose = () => {
      if (!settled) {
        if (audioChunks.length > 0) finish();
        else finish(new Error("Kết nối Edge-TTS bị đóng trước khi hoàn tất."));
      }
    };
  });
}

async function synthesizeEdgeTtsChunk(
  text: string,
  voice: string = DEFAULT_EDGE_VOICE,
  timeoutMs: number = 14000
): Promise<Buffer> {
  const cleanText = normalizeVietnameseMathSpeech(text);
  if (!cleanText) return Buffer.alloc(0);

  const naturalSsml = buildNaturalEdgeSsml(cleanText, voice);
  try {
    return await sendSsmlToEdgeTts(naturalSsml, timeoutMs);
  } catch (naturalErr) {
    const simpleSsml = buildSimpleEdgeSsml(cleanText, voice);
    try {
      return await sendSsmlToEdgeTts(simpleSsml, timeoutMs);
    } catch {
      throw naturalErr;
    }
  }
}

/* ------------------------------------------------------------------ */
/* Tải ảnh đề gốc cho Gemini Vision (inlineData)                       */
/* ------------------------------------------------------------------ */

const MAX_VISION_IMAGE_BYTES = 5 * 1024 * 1024;

function inferImageMimeType(url: string, contentTypeHeader?: string | null): string {
  const ct = String(contentTypeHeader || "").split(";")[0].trim().toLowerCase();
  if (ct.startsWith("image/")) return ct;
  const cleanUrl = url.split("?")[0].toLowerCase();
  if (cleanUrl.endsWith(".png")) return "image/png";
  if (cleanUrl.endsWith(".webp")) return "image/webp";
  if (cleanUrl.endsWith(".gif")) return "image/gif";
  return "image/jpeg";
}

async function fetchImageAsInlinePart(
  imageUrl?: string
): Promise<{ inlineData: { mimeType: string; data: string } } | null> {
  const clean = String(imageUrl || "").trim();
  if (!clean) return null;

  // Hỗ trợ trực tiếp ảnh dạng data URI
  const dataMatch = clean.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([\s\S]+)$/);
  if (dataMatch) {
    return {
      inlineData: {
        mimeType: dataMatch[1].toLowerCase(),
        data: dataMatch[2].trim()
      }
    };
  }

  if (!/^https?:\/\//i.test(clean)) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);

  try {
    const res = await fetch(clean, {
      method: "GET",
      signal: controller.signal
    });
    if (!res.ok) return null;

    const ab = await res.arrayBuffer();
    if (ab.byteLength === 0 || ab.byteLength > MAX_VISION_IMAGE_BYTES) return null;

    const mimeType = inferImageMimeType(clean, res.headers.get("content-type"));
    const data = Buffer.from(ab).toString("base64");
    return { inlineData: { mimeType, data } };
  } catch (err) {
    console.warn(
      "[generate-ai-lesson] Không tải được ảnh gốc cho Gemini Vision:",
      err instanceof Error ? err.message : err
    );
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------------------------------------------ */
/* Schema & Prompt Gemini 3.5 Flash Lite (Vision + Prompt Highlights)  */
/* ------------------------------------------------------------------ */

const LESSON_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    topicTag: {
      type: Type.STRING,
      description: "Chuyên đề ngắn gọn (2-5 từ), VD: Cực trị hàm số, Tiệm cận đồ thị, Thể tích khối chóp."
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
          promptHighlights: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description:
              "1 đến 3 cụm từ hoặc biểu thức trích NGUYÊN VĂN từ đề bài gốc đang được khai thác ở bước này."
          },
          imagePins: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                xPercent: {
                  type: Type.NUMBER,
                  description: "Tọa độ ngang trên ảnh gốc theo phần trăm (0 đến 100)."
                },
                yPercent: {
                  type: Type.NUMBER,
                  description: "Tọa độ dọc trên ảnh gốc theo phần trăm (0 đến 100)."
                },
                label: {
                  type: Type.STRING,
                  description: "Nhãn chú thích ngắn gọn (tối đa 5 từ, có thể dùng $...$), VD: TCĐ: $x = -1$."
                },
                color: {
                  type: Type.STRING,
                  enum: ["blue", "red"]
                }
              },
              required: ["xPercent", "yPercent", "label"]
            }
          },
          diagramNote: {
            type: Type.STRING,
            description:
              "Chú thích ngắn gọn tối đa 10-14 từ (hỗ trợ $...$) đặt bên dưới ảnh gốc cho bước này."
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
        required: ["stepIndex", "boardTitle", "boardLatex", "speech", "promptHighlights"]
      }
    }
  },
  required: ["topicTag", "steps"]
};

const SYSTEM_PROMPT = `Bạn là giáo viên luyện thi THPT Quốc Gia & ĐGNL HSA tại Trung tâm Tâm Chí Tài (TCT).
Nhiệm vụ của bạn là biên kịch bài giảng bảng trắng tương tác (4 đến 6 bước) súc tích, chuẩn xác, giúp học sinh hiểu rõ bản chất.

QUY TẮC BẮT BUỘC:
1. ĐI THẲNG VÀO BÀI — CẤM CHÀO HỎI DÀI DÒNG:
   - TUYỆT ĐỐI KHÔNG mở đầu bằng "Thầy chào các em", "Chào các em", "Các em quan sát lên đề bài", hay "Hôm nay thầy sẽ hướng dẫn...".
   - Câu đầu tiên của Bước 0 phải đi thẳng vào việc phân tích dữ kiện giả thiết và câu hỏi trọng tâm (VD: "Đề bài hỏi giá trị cực tiểu, tức là tìm tung độ i cực tiểu chứ không phải hoành độ ích cực tiểu.").
   - Giọng văn giảng bài dứt khoát, tự nhiên như thầy đang viết bảng trên lớp, tuyệt đối không dùng emoji.
2. Lời thoại đọc (speech) tối ưu cho giọng đọc AI tiếng Việt (ElevenLabs / Edge-TTS):
   - TUYỆT ĐỐI KHÔNG chứa ký hiệu LaTeX thô (\\frac, \\sqrt, ^2, $, \\cdot, \\Leftrightarrow...), KHÔNG dùng ngoặc vuông [[...]] hay dấu gạch đứng |.
   - Phiên âm chuẩn 100% sang tiếng Việt tự nhiên: đọc số âm là "âm một", "âm hai"; phân số là "a phần b"; biến toán học đọc là "i bằng...", "ích bằng...", "ích tiến tới cộng trừ vô cùng".
   - TUYỆT ĐỐI không lặp từ hay lặp tên biến liền nhau (không viết "y y bằng", "x x bằng").
   - Dùng dấu phẩy (,) và dấu chấm (.) tự nhiên để giọng đọc có nhịp ngắt rõ ràng.
3. Gạch chân giả thiết trực tiếp trên đề bài gốc (promptHighlights):
   - Ở MỖI bước giải, điền mảng promptHighlights gồm 1 đến 3 cụm từ hoặc biểu thức trích NGUYÊN VĂN từ đề bài gốc mà bước đó đang khai thác (VD: ["giá trị cực tiểu", "$y = x^3 - 3x^2 + 2$"] hoặc ["vuông tại $B$", "$SA = 2a$"]).
   - Ở Bước 0 ("Bước 0: Phân tích giả thiết"), nêu rõ mục tiêu cần tìm, cảnh báo bẫy hay sai và hướng giải tổng quát.
4. TÔN TRỌNG 100% LỜI GIẢI GIÁO VIÊN (teacherSolution):
   - Nếu có teacherSolution, BẮT BUỘC giữ nguyên phương pháp giải, công thức giải nhanh và mẹo của giáo viên.
   - Chỉ chia thành 4 đến 6 bước mạch lạc và giải thích rõ "Tại sao" ở từng bước biến đổi, không tự đổi cách giải khác.
   - Ở bước cuối cùng chốt đáp án, đặt penAction = { type: "box", target: "board", color: "#DC2626" }.
5. Công thức trên bảng (boardLatex):
   - MỌI biểu thức toán học, biến số, phương trình, phân số, giới hạn trong boardLatex BẮT BUỘC bọc trong $...$ hoặc $$...$$.
   - Chia mỗi ý tính toán thành từng dòng rõ ràng (ngăn cách bằng xuống dòng \\n) để hiệu ứng viết tay từng dòng đẹp mắt và dễ theo dõi.
6. GIỮ 100% ẢNH GỐC CỦA ĐỀ THI — KHÔNG VẼ LẠI SVG:
   - TUYỆT ĐỐI KHÔNG tự bịa tọa độ vẽ lại hình SVG.
   - Nếu câu hỏi có ảnh đề gốc được gửi kèm: hãy quan sát thật kỹ bức ảnh bằng thị giác (Vision), xác định chính xác tọa độ phần trăm (xPercent: 0..100 từ trái sang phải, yPercent: 0..100 từ trên xuống dưới) của các chi tiết quan trọng đang nhắc tới ở mỗi bước (đường tiệm cận, điểm cực trị, giao điểm trục, chân đường cao, góc vuông...) và trả về trong mảng imagePins (mỗi bước 0 đến 3 ghim thật chính xác, nhãn ngắn gọn tối đa 5 từ, color: "red" cho điểm nhấn chính hoặc "blue" cho tham chiếu).
   - Kết hợp viết diagramNote ngắn gọn (8–14 từ, dùng $...$) phía dưới ảnh khi bước đó liên quan tới hình vẽ.
   - Nếu câu hỏi KHÔNG có ảnh gốc: để imagePins = [] và không tạo diagramNote dư thừa.`;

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
 * Giữ nguyên 100% ảnh gốc từ đề thi (không cho AI tự bịa nét vẽ SVG).
 */
function normalizeDiagram(imageUrl?: string): AiQuestionDiagram {
  const cleanImage = String(imageUrl || "").trim();
  if (cleanImage) {
    return {
      type: "image_overlay",
      viewBox: "0 0 360 280",
      baseImageUrl: cleanImage,
      elements: []
    };
  }
  return { type: "none", viewBox: "0 0 360 280", elements: [] };
}

function normalizePromptHighlights(raw: any): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const phrase = String(item || "").trim();
    if (phrase.length < 2 || phrase.length > 96) continue;
    const key = phrase.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(phrase);
    if (out.length >= 4) break;
  }
  return out.length > 0 ? out : undefined;
}

function normalizeImagePins(raw: any, hasImage: boolean): AiImagePin[] | undefined {
  if (!hasImage || !Array.isArray(raw)) return undefined;
  const out: AiImagePin[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const x = Number(item.xPercent);
    const y = Number(item.yPercent);
    const label = String(item.label || "").trim().slice(0, 48);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !label) continue;
    out.push({
      xPercent: Math.min(96, Math.max(4, Math.round(x * 10) / 10)),
      yPercent: Math.min(96, Math.max(4, Math.round(y * 10) / 10)),
      label,
      color: item.color === "red" ? "red" : "blue"
    });
    if (out.length >= 4) break;
  }
  return out.length > 0 ? out : undefined;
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
 * Thử thu âm toàn bộ các bước bằng một nhà cung cấp duy nhất để giữ đồng nhất
 * chất giọng và thông số codec MP3 (sample rate + bitrate) trên toàn bộ câu hỏi.
 */
async function synthesizeAllStepsWithProvider(params: {
  speeches: string[];
  provider: "elevenlabs" | "edge_tts";
  elevenLabsApiKey?: string;
  elevenLabsVoiceId?: string;
  edgeVoiceName: string;
}): Promise<{ chunks: Buffer[]; stepDurationsMs: number[] }> {
  const { speeches, provider, elevenLabsApiKey, elevenLabsVoiceId, edgeVoiceName } = params;
  const chunks: Buffer[] = [];
  const stepDurationsMs: number[] = [];
  const silenceProfile = provider === "elevenlabs" ? "22050_32" : "24000_48";
  const fallbackBps = provider === "elevenlabs" ? BYTES_PER_SEC_32KBPS : BYTES_PER_SEC_48KBPS;

  for (let i = 0; i < speeches.length; i++) {
    const cleanSpeech = speeches[i];
    if (!cleanSpeech) {
      const sil = createSilenceBuffer(2500, silenceProfile);
      chunks.push(sil);
      stepDurationsMs.push(measureMp3DurationMs(sil, fallbackBps));
      continue;
    }

    const speechBuf =
      provider === "elevenlabs"
        ? await synthesizeElevenLabsChunk(
            cleanSpeech,
            elevenLabsApiKey as string,
            elevenLabsVoiceId as string
          )
        : await synthesizeEdgeTtsChunk(cleanSpeech, edgeVoiceName);

    const exactAudioMs = measureMp3DurationMs(speechBuf, fallbackBps);
    const desiredStepMs = Math.max(2200, exactAudioMs + STEP_SAFETY_BUFFER_MS);
    const silenceNeededMs = Math.max(STEP_SAFETY_BUFFER_MS, desiredStepMs - exactAudioMs);
    const silenceBuf = createSilenceBuffer(silenceNeededMs, silenceProfile);
    const exactSilenceMs = measureMp3DurationMs(silenceBuf, fallbackBps);

    chunks.push(speechBuf, silenceBuf);
    stepDurationsMs.push(exactAudioMs + exactSilenceMs);
  }

  return { chunks, stepDurationsMs };
}

/**
 * Dùng chung cho cả mode="full" và mode="tts_only":
 * 1. Ưu tiên thu âm giọng clone giáo viên qua ElevenLabs (`eleven_flash_v2_5`, `mp3_22050_32`).
 * 2. Nếu chưa có key hoặc hết quota / lỗi ElevenLabs -> tự động fallback Edge-TTS (`vi-VN-NamMinhNeural`).
 * 3. Đo thời lượng chính xác từng MPEG Audio Frame + đệm 380ms để tuyệt đối không cắt ngang giọng đọc.
 * 4. Ghép thành 1 file `.mp3` duy nhất và upload lên Supabase Storage bucket `"exam-media"`.
 */
async function synthesizeStepsAndUploadAudio(params: {
  examId: string;
  questionId: string;
  questionLabel: string;
  edgeVoiceName: string;
  rawSteps: any[];
  hasBaseImage: boolean;
  preserveSpeechRaw?: boolean;
}): Promise<{
  steps: AiLessonStep[];
  totalDurationMs: number;
  audioUrl: string;
  usedVoiceName: string;
  ttsProvider: "elevenlabs" | "edge_tts" | "none";
}> {
  const {
    examId,
    questionId,
    questionLabel,
    edgeVoiceName,
    rawSteps,
    hasBaseImage,
    preserveSpeechRaw
  } = params;

  const elevenLabsApiKey = process.env.ELEVENLABS_API_KEY?.trim() || "";
  const elevenLabsVoiceId = process.env.ELEVENLABS_VOICE_ID?.trim() || "";

  const normalizedSpeeches = rawSteps.map((st) =>
    normalizeVietnameseMathSpeech(String(st?.speech || "").trim())
  );

  let mergedChunks: Buffer[] = [];
  let stepDurationsMs: number[] = [];
  let ttsProvider: "elevenlabs" | "edge_tts" | "none" = "none";
  let usedVoiceName = edgeVoiceName;

  // 1. Ưu tiên ElevenLabs giọng clone giáo viên
  if (elevenLabsApiKey && elevenLabsVoiceId) {
    try {
      const result = await synthesizeAllStepsWithProvider({
        speeches: normalizedSpeeches,
        provider: "elevenlabs",
        elevenLabsApiKey,
        elevenLabsVoiceId,
        edgeVoiceName
      });
      mergedChunks = result.chunks;
      stepDurationsMs = result.stepDurationsMs;
      ttsProvider = "elevenlabs";
      usedVoiceName = elevenLabsVoiceId;
    } catch (elErr) {
      console.warn(
        `[generate-ai-lesson] ElevenLabs fallback sang Edge-TTS cho ${questionLabel}:`,
        elErr instanceof Error ? elErr.message : elErr
      );
    }
  }

  // 2. Fallback tự động sang Microsoft Edge-TTS (`vi-VN-NamMinhNeural`)
  if (ttsProvider === "none") {
    try {
      const result = await synthesizeAllStepsWithProvider({
        speeches: normalizedSpeeches,
        provider: "edge_tts",
        edgeVoiceName
      });
      mergedChunks = result.chunks;
      stepDurationsMs = result.stepDurationsMs;
      ttsProvider = "edge_tts";
      usedVoiceName = edgeVoiceName;
    } catch (edgeErr) {
      console.warn(
        `[generate-ai-lesson] Edge-TTS cũng gặp lỗi cho ${questionLabel}, dùng bộ đếm thời gian ước lượng:`,
        edgeErr instanceof Error ? edgeErr.message : edgeErr
      );
      stepDurationsMs = normalizedSpeeches.map((sp) => estimateSpeechDurationMs(sp));
      ttsProvider = "none";
    }
  }

  let cursorMs = 0;
  const finalizedSteps: AiLessonStep[] = rawSteps.map((st, i) => {
    const rawSpeech = String(st?.speech || "").trim();
    const ttsSpeech = normalizedSpeeches[i];
    const durationMs = stepDurationsMs[i] ?? estimateSpeechDurationMs(ttsSpeech || rawSpeech);
    const startMs = cursorMs;
    const endMs = cursorMs + durationMs;
    cursorMs = endMs;

    const diagramNote =
      typeof st?.diagramNote === "string" && st.diagramNote.trim()
        ? st.diagramNote.trim()
        : undefined;

    return {
      stepIndex: i,
      startMs,
      endMs,
      boardTitle: String(
        st?.boardTitle || (i === 0 ? "Bước 0: Phân tích giả thiết" : `Bước ${i}`)
      ).trim(),
      boardLatex: String(st?.boardLatex || "").trim(),
      speech: preserveSpeechRaw ? rawSpeech : ttsSpeech,
      promptHighlights: normalizePromptHighlights(st?.promptHighlights),
      imagePins: normalizeImagePins(st?.imagePins, hasBaseImage),
      diagramNote,
      highlightDiagramIds: Array.isArray(st?.highlightDiagramIds)
        ? st.highlightDiagramIds.map((x: any) => String(x)).filter(Boolean)
        : undefined,
      penAction: normalizePenAction(st?.penAction, i)
    };
  });

  let audioUrl = "";
  if (ttsProvider !== "none" && mergedChunks.length > 0) {
    const finalMp3Buffer = Buffer.concat(mergedChunks);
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
    audioUrl,
    usedVoiceName,
    ttsProvider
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
    /* CHẾ ĐỘ 1: tts_only (Bỏ qua Gemini, chỉ thu âm lại MP3 siêu tốc)*/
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
      const edgeVoiceName =
        String(body.voiceName || DEFAULT_EDGE_VOICE).trim() || DEFAULT_EDGE_VOICE;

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

      const hasBaseImage = Boolean(existingLesson.diagram?.baseImageUrl);
      const { steps, totalDurationMs, audioUrl, usedVoiceName, ttsProvider } =
        await synthesizeStepsAndUploadAudio({
          examId,
          questionId,
          questionLabel,
          edgeVoiceName,
          rawSteps: existingLesson.steps,
          hasBaseImage,
          preserveSpeechRaw: true
        });

      const updatedLesson: AiQuestionLesson = {
        ...existingLesson,
        questionId,
        questionNumber,
        questionLabel,
        voiceName: usedVoiceName,
        ttsProvider,
        audioUrl,
        totalDurationMs,
        steps,
        updatedAt: new Date().toISOString()
      };

      return NextResponse.json({ success: true, lesson: updatedLesson }, { status: 200 });
    }

    /* -------------------------------------------------------------- */
    /* CHẾ ĐỘ 2: full (Gemini 3.5 Flash Lite Vision + ElevenLabs TTS) */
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
    const edgeVoiceName = String(body.voiceName || DEFAULT_EDGE_VOICE).trim() || DEFAULT_EDGE_VOICE;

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

    // Nếu câu hỏi có ảnh đề gốc -> tải ảnh gửi kèm Gemini Vision để đặt ghim tọa độ chính xác
    const visionImagePart = imageUrl ? await fetchImageAsInlinePart(imageUrl) : null;

    const optionsBlock =
      options.length > 0
        ? options.map((o) => `${o.key}. ${o.textHtml}`).join("\n")
        : "(Không có phương án trắc nghiệm)";

    const userPrompt = [
      `THÔNG TIN CÂU HỎI (${questionLabel}):`,
      `Đề bài gốc: ${promptHtml}`,
      `Các phương án:\n${optionsBlock}`,
      correctAnswer ? `Đáp án đúng: ${correctAnswer}` : "Đáp án đúng: (tự xác định chính xác)",
      imageUrl
        ? visionImagePart
          ? "Ảnh gốc đề thi: ĐÃ ĐÍNH KÈM TRONG MESSAGE NÀY. Hãy đọc kỹ hình ảnh và trả về tọa độ imagePins (xPercent, yPercent 0..100, label ngắn gọn, color red/blue) + diagramNote cho các bước liên quan. TUYỆT ĐỐI không vẽ lại SVG."
          : `Ảnh gốc đề thi (${imageUrl}): Không tải được ảnh để đọc tọa độ, hãy để imagePins=[] và chỉ viết diagramNote ngắn gọn.`
        : "Ảnh gốc đề thi: Không có (để imagePins=[]).",
      teacherSolution
        ? `LỜI GIẢI & MẸO CỦA GIÁO VIÊN (BẮT BUỘC BÁM SÁT 100%):\n${teacherSolution}`
        : "Lời giải giáo viên: Chưa có, hãy giải theo phương pháp chuẩn sách giáo khoa THPT dễ hiểu nhất.",
      "",
      "Hãy xuất JSON gồm topicTag và 4 đến 6 steps. KHÔNG chào hỏi ở đầu câu, vào thẳng phân tích giả thiết, điền đầy đủ promptHighlights nguyên văn từ đề bài ở mỗi bước và phiên âm speech chuẩn tiếng Việt tự nhiên."
    ].join("\n\n");

    const contentParts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [
      { text: userPrompt }
    ];
    if (visionImagePart) {
      contentParts.push(visionImagePart);
    }

    const response = await ai.models.generateContent({
      model: "gemini-3.5-flash-lite",
      contents: [{ role: "user", parts: contentParts }],
      config: {
        systemInstruction: SYSTEM_PROMPT,
        temperature: 0.25,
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

    const { steps, totalDurationMs, audioUrl, usedVoiceName, ttsProvider } =
      await synthesizeStepsAndUploadAudio({
        examId,
        questionId,
        questionLabel,
        edgeVoiceName,
        rawSteps,
        hasBaseImage: Boolean(imageUrl && visionImagePart)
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
      voiceName: usedVoiceName,
      ttsProvider,
      totalDurationMs,
      diagram: normalizeDiagram(imageUrl),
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
