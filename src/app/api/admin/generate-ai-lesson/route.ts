import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { GoogleGenAI, Type } from "@google/genai";
import { createClient } from "@supabase/supabase-js";
import type {
  AiInkColor,
  AiLessonStep,
  AiPenAction,
  AiQuestionDiagram,
  AiQuestionLesson,
  TeacherAnnotationItem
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

/** Tắt hoàn toàn ghim tọa độ do AI tự đoán; chỉ giữ nét vẽ vector `annotations` của giáo viên. */
const ALLOW_AI_IMAGE_PINS = false;

/**
 * 1 khung câm hợp lệ MPEG-2 Layer III, 22050Hz, 32kbps, Mono (khớp 100% ElevenLabs mp3_22050_32):
 * kích thước = floor(72 * 32000 / 22050) = 104 bytes ≈ 26.12245ms.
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
 * - Phiên âm chữ cái đáp án `D` độc lập (`loại B, C, D`, `đáp án D`, `chọn D`) -> `Đê` (tránh đọc thành "Dê").
 * - Gộp sạch từ/biến lặp liền kề (`y y bằng`, `i i bằng`, `x x bằng`, `y, i bằng`).
 */
function normalizeVietnameseMathSpeech(text: string): string {
  let s = String(text || "");
  if (!s.trim()) return "";

  s = s
    .replace(/\[\[/g, "")
    .replace(/\]\]/g, "")
    .replace(/\s*\|\s*/g, ", ")
    .replace(/\$\$/g, " ")
    .replace(/\$/g, " ");

  const dupWordRe = /(^|[\s,.;:!?()'"-])(\p{L}+)\s+\2(?=$|[\s,.;:!?()'"-])/giu;
  for (let pass = 0; pass < 3; pass++) {
    s = s.replace(dupWordRe, "$1$2");
  }

  for (let pass = 0; pass < 4; pass++) {
    const next = s.replace(/\\d?frac\s*\{([^{}]+)\}\s*\{([^{}]+)\}/g, (_, num, den) => {
      return ` ${speakFractionPart(num)} phần ${speakFractionPart(den)} `;
    });
    if (next === s) break;
    s = next;
  }

  s = s
    .replace(/\\pm\s*\\infty|±\s*∞/g, " cộng trừ vô cùng ")
    .replace(/\\mp\s*\\infty/g, " trừ cộng vô cùng ")
    .replace(/\+\s*\\infty|\+\s*∞/g, " dương vô cùng ")
    .replace(/[-−]\s*\\infty|[-−]\s*∞/g, " âm vô cùng ")
    .replace(/\\infty|∞/g, " vô cùng ");

  // Gộp biến lặp trước khi phiên âm (`y y =`, `i y =`, `x x =`)
  s = s
    .replace(/(?<![a-zA-Z\p{L}\d])(?:y|i)(?:[\s,]+(?:y|i))+(?=\s*(?:'|\(|=|\\to|\\rightarrow|->|→|bằng))/giu, "y")
    .replace(/(?<![a-zA-Z\p{L}\d])(?:x|ích)(?:[\s,]+(?:x|ích))+(?=\s*(?:\(|=|\\to|\\rightarrow|->|→|bằng))/giu, "x");

  s = s
    .replace(/(?<![a-zA-Z\p{L}\d])x\s*(?:\\to|\\rightarrow|->|→)/giu, " ích tiến tới ")
    .replace(/(?<![a-zA-Z\p{L}\d])y\s*(?:\\to|\\rightarrow|->|→)/giu, " i tiến tới ")
    .replace(/(?<![a-zA-Z\p{L}\d])y\s*'\s*=/giu, " i phẩy bằng ")
    .replace(/(?<![a-zA-Z\p{L}\d])y\s*'\s*\(([^()]+)\)/giu, " i phẩy tại $1 ")
    .replace(/(?<![a-zA-Z\p{L}\d])y\s*'\s*\(/giu, " i phẩy tại ")
    .replace(/(?<![a-zA-Z\p{L}\d])y\s*=/giu, " i bằng ")
    .replace(/(?<![a-zA-Z\p{L}\d])y\s*\(([^()]+)\)/giu, " i tại $1 ")
    .replace(/(?<![a-zA-Z\p{L}\d])y\s*\(/giu, " i tại ")
    .replace(/(?<![a-zA-Z\p{L}\d])y(?=\s+(?:bằng|dương|âm|khác|cực đại|cực tiểu|lớn hơn|nhỏ hơn|tiến tới)\b)/giu, "i")
    .replace(/(?<![a-zA-Z\p{L}\d])x\s*=/giu, " ích bằng ")
    .replace(/(?<![a-zA-Z\p{L}\d])x\s*\(([^()]+)\)/giu, " ích tại $1 ")
    .replace(/(?<![a-zA-Z\p{L}\d])f\s*'\s*\(\s*x\s*\)/giu, " ép phẩy ích ")
    .replace(/(?<![a-zA-Z\p{L}\d])f\s*\(\s*x\s*\)/giu, " ép ích ")
    .replace(/(\d+)\s*x(?![a-zA-Z\p{L}])/giu, "$1 ích");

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

  s = s
    .replace(/(?<=(?:bằng|tại|tiến tới|là|được|từ|đến|tới|khác))\s*[-−]\s*(\d+(?:[.,]\d+)?)/giu, " âm $1")
    .replace(/(?<![\p{L}\d)\]])[-−](\d+(?:[.,]\d+)?)/gu, "âm $1")
    .replace(/(\d+)\s+[-−]\s+(\d+)/g, "$1 trừ $2");

  // Phiên âm đáp án / ký hiệu chữ D đứng độc lập -> "Đê" (tránh đọc thành "Dê")
  s = s
    .replace(/(?<![a-zA-Z\p{L}\d])D(?![a-zA-Z\p{L}\d])/gu, "Đê")
    .replace(
      /(?<=(?:đáp án|phương án|chọn|loại|khoanh|gạch|bỏ|câu|nốt|còn)\s+(?:[ABCabc]\s*[,vàhoặc\s]+)*)d(?![a-zA-Z\p{L}\d])/giu,
      "Đê"
    );

  s = s.replace(/\s+/g, " ").trim();
  for (let pass = 0; pass < 3; pass++) {
    s = s
      .replace(dupWordRe, "$1$2")
      .replace(/(^|[\s,.;:!?()'"-])(?:y|i)(?:[\s,]+(?:y|i))+(?=\s+(?:bằng|phẩy|tại|tiến tới|dương|âm|khác|cực))/giu, "$1i")
      .replace(/(^|[\s,.;:!?()'"-])(?:y\s+i|i\s+y|y\s+y|i\s+i)(?=$|[\s,.;:!?()'"-])/giu, "$1i")
      .replace(/(^|[\s,.;:!?()'"-])(?:x\s+ích|ích\s+x|x\s+x|ích\s+ích)(?=$|[\s,.;:!?()'"-])/giu, "$1ích");
  }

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

    const versionBits = (b1 >> 3) & 0x03;
    const layerBits = (b1 >> 1) & 0x03;
    const bitrateIndex = (b2 >> 4) & 0x0f;
    const sampleRateIndex = (b2 >> 2) & 0x03;
    const padding = (b2 >> 1) & 0x01;
    const channelMode = (b3 >> 6) & 0x03;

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
/* Chuẩn bị ảnh gốc hoặc ảnh canvas có nét vẽ GV cho Gemini Vision     */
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

function parseInlineBase64Image(
  raw?: string
): { inlineData: { mimeType: string; data: string } } | null {
  const clean = String(raw || "").trim();
  if (!clean) return null;

  const dataMatch = clean.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([\s\S]+)$/);
  if (dataMatch) {
    const b64 = dataMatch[2].trim();
    if (b64.length > MAX_VISION_IMAGE_BYTES * 1.4) return null;
    return {
      inlineData: {
        mimeType: dataMatch[1].toLowerCase(),
        data: b64
      }
    };
  }

  if (
    /^[A-Za-z0-9+/=\s]+$/.test(clean) &&
    clean.length > 64 &&
    clean.length <= MAX_VISION_IMAGE_BYTES * 1.4
  ) {
    return {
      inlineData: {
        mimeType: "image/jpeg",
        data: clean.replace(/\s+/g, "")
      }
    };
  }
  return null;
}

async function fetchImageAsInlinePart(
  imageUrl?: string
): Promise<{ inlineData: { mimeType: string; data: string } } | null> {
  const clean = String(imageUrl || "").trim();
  if (!clean) return null;

  const inline = parseInlineBase64Image(clean);
  if (inline) return inline;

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
/* Schema & Prompt Gemini 3.5 Flash Lite (Hơi thở iPad viết tay thật)  */
/* ------------------------------------------------------------------ */

const LESSON_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    topicTag: {
      type: Type.STRING,
      description:
        "Chuyên đề ngắn gọn (2-5 từ), VD: Cực trị hàm số, Tiệm cận đồ thị, Thể tích khối chóp."
    },
    steps: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          stepIndex: { type: Type.INTEGER },
          boardTitle: {
            type: Type.STRING,
            description: "Tiêu đề ý ngắn 3-8 từ tiếng Việt hiển thị thành đầu mục có chấm tròn đỏ trên bảng (VD: Xác định tiệm cận đứng, Kiểm tra điểm đi qua, Kết luận đáp án). KHÔNG có tiền tố Bước n."
          },
          boardLatex: {
            type: Type.STRING,
            description:
              "Các dòng biến đổi viết gọn thụt lề dưới tiêu đề ý (CHỈ bọc công thức toán trong $...$ hoặc $$...$$, KHÔNG bọc chữ tiếng Việt vào $; tách dòng bằng \\n). TUYỆT ĐỐI không ghi 'Bước 1:', 'Phân tích giả thiết:'."
          },
          speech: {
            type: Type.STRING,
            description:
              "Lời thầy giảng tự nhiên như ngồi cạnh chỉ bài trên iPad, không chào hỏi, không chứa ký hiệu LaTeX thô."
          },
          promptHighlights: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description:
              "1 đến 3 cụm từ hoặc biểu thức trích NGUYÊN VĂN từ đề bài gốc đang được khai thác ở nhịp này."
          },
          crossedOptions: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description:
              "Các ký tự đáp án nhiễu bị loại ở nhịp này (VD: [\"C\", \"D\"]). Không bao giờ điền đáp án đúng."
          },
          inkColor: {
            type: Type.STRING,
            enum: ["black", "blue", "red"],
            description:
              "Màu mực trên giấy vở: black (tính toán/biến đổi chính), blue (công thức nhớ nhanh/định lý/mẹo giải), red (kết quả quan trọng hoặc chốt đáp án cuối)."
          },
          diagramNote: {
            type: Type.STRING,
            description:
              "Chú thích ngắn gọn tối đa 10-14 từ (hỗ trợ $...$) đặt bên dưới ảnh gốc nếu câu có hình."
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
        required: ["stepIndex", "boardTitle", "boardLatex", "speech", "promptHighlights", "inkColor"]
      }
    }
  },
  required: ["topicTag", "steps"]
};

const SYSTEM_PROMPT = `Bạn là giáo viên Toán THPT luyện thi Tốt nghiệp & ĐGNL HSA tại Trung tâm Tâm Chí Tài (TCT), đang vừa cầm bút viết tay lên iPad (GoodNotes) vừa giảng bài trực tiếp cho học sinh ngồi bên cạnh.

QUY TẮC BẮT BUỘC:
1. VÀO THẲNG BÀI — GIỌNG TRÒ CHUYỆN TỰ NHIÊN NHƯ THẦY NGỒI CẠNH CHỈ BÀI:
   - TUYỆT ĐỐI KHÔNG chào hỏi ("Thầy chào các em", "Chào các em", "Các em quan sát lên đề bài", "Hôm nay thầy sẽ hướng dẫn...").
   - CẤM văn phong sách giáo khoa cứng nhắc hay đọc đánh số máy móc ("Bước một ta làm...", "Bước hai ta xét...").
   - Đi thẳng vào điểm mấu chốt ngay giây đầu tiên, dứt khoát, trực quan (VD: "Nhìn vào đồ thị này, đập vào mắt đầu tiên là đường tiệm cận đứng nằm ở ích bằng âm một, nên mình gạch bỏ ngay hai đáp án C và D.").
   - Tuyệt đối không dùng emoji.
2. Lời thoại đọc (speech) tối ưu cho ElevenLabs Voice Clone / Edge-TTS:
   - Toàn bộ speech của các nhịp sẽ được NỐI THÀNH MỘT BÀI NÓI LIỀN MẠCH và thu âm 1 lần duy nhất, nên mỗi speech là 1-2 câu hoàn chỉnh kết thúc bằng dấu chấm, các nhịp tiếp nối tự nhiên như một mạch giảng, không lặp lại câu mở đầu.
   - TUYỆT ĐỐI KHÔNG chứa ký hiệu LaTeX thô (\\frac, \\sqrt, ^2, $, \\cdot, \\Leftrightarrow...), KHÔNG dùng ngoặc vuông [[...]] hay dấu gạch đứng |.
   - Phiên âm chuẩn 100% sang tiếng Việt tự nhiên: số âm đọc là "âm một", "âm hai"; phân số đọc "a phần b"; biến toán học đọc "i bằng...", "ích bằng...", "ích tiến tới cộng trừ vô cùng"; phương án D đọc là "Đê" (VD: "loại B, C, Đê").
   - TUYỆT ĐỐI không lặp từ hay lặp tên biến liền nhau (không viết "y y bằng", "i i bằng", "x x bằng").
   - Ngắt nhịp bằng dấu phẩy (,) và dấu chấm (.) như hơi thở tự nhiên của người nói.
3. KỊCH BẢN CÔ ĐỌNG 3 Ý VỪA KHÍT KHUNG 16:9 (boardTitle + boardLatex):
   - Với câu nhận biết / thông hiểu: xuất ĐÚNG 3 ý chính cô đọng (tổng thời lượng bài nói khoảng 25-32 giây), mỗi ý tối đa 2-3 dòng ngắn gọn để toàn bộ bài giải nằm trọn trong khung video 16:9 không cần cuộn dọc (chỉ tăng lên 4 ý nếu bài vận dụng nhiều bước hoặc giáo viên gắn chú thích vượt quá 3 bước).
   - boardTitle: tiêu đề ý ngắn 3-7 từ tiếng Việt hiển thị thành đầu mục có chấm tròn đỏ trên bảng (VD: "Xác định tiệm cận đứng", "Xác định tiệm cận ngang", "Kiểm tra điểm đi qua và chọn đáp án"), KHÔNG có tiền tố "Bước n:".
   - QUY TẮC DẤU $: CHỈ bọc CÔNG THỨC TOÁN HỌC trong $...$. TUYỆT ĐỐI KHÔNG bọc chữ tiếng Việt (TCĐ, TCN, Loại, Chọn, Mẫu số, Đồ thị...) vào trong $...$ vì KaTeX sẽ biến chữ tiếng Việt thành chữ nghiêng dính liền. ĐÚNG: "TCĐ: $x = -1$", "TCN: $y = 1 \\Rightarrow$ loại C, D.", "Mẫu số $= 0 \\Rightarrow x = -1$", "$\\Rightarrow$ Chọn A." — SAI: "$TCĐ: x = -1$", "$Loại C, D$", "$Mẫu số = 0$".
   - TUYỆT ĐỐI KHÔNG viết các tiền tố máy móc như "Bước 0:", "Bước 1:", "Bước 2:", "Phân tích giả thiết:", "Kết luận:" vào trong boardLatex.
   - MỌI biểu thức toán học, biến số, phương trình, phân số, giới hạn BẮT BUỘC bọc trong $...$ hoặc $$...$$.
   - Tách mỗi ý viết thành 1 dòng ngắn gọn bằng \\n (tối đa 2-3 dòng mỗi ý).
4. BA MÀU MỰC IPAD (inkColor) & GẠCH CHÉO ĐÁP ÁN NHIỄU (crossedOptions):
   - inkColor = "black": Các bước biến đổi đại số, thay số, tính toán chính.
   - inkColor = "blue": Công thức nhớ nhanh, định lý áp dụng, nhận xét bẫy hoặc mẹo giải nhanh.
   - inkColor = "red": Nhấn mạnh kết quả trung gian cốt lõi (kèm penAction = { type: "underline", target: "board", color: "#DC2626" }) và nhịp chốt đáp án cuối cùng (kèm penAction = { type: "circle", target: "board", color: "#DC2626" }).
   - crossedOptions: Bất cứ nhịp nào suy luận loại được phương án trắc nghiệm sai, liệt kê chữ cái in hoa bị loại (VD: ["C", "D"]) để trình phát lập tức kẻ gạch chéo đỏ lên phương án đó. TUYỆT ĐỐI không bao giờ đưa đáp án đúng vào crossedOptions.
5. GẠCH CHÂN GIẢ THIẾT TRÊN ĐỀ BÀI (promptHighlights):
   - Ở mỗi nhịp, điền 1 đến 3 cụm từ hoặc biểu thức trích NGUYÊN VĂN từ đề bài gốc mà nhịp đó đang khai thác.
6. TÔN TRỌNG 100% LỜI GIẢI & NÉT VẼ CỦA GIÁO VIÊN — CẤM TỰ BỊA TỌA ĐỘ:
   - Nếu có teacherSolution, BẮT BUỘC bám sát phương pháp giải, công thức và mẹo của giáo viên.
   - TUYỆT ĐỐI KHÔNG vẽ lại SVG và KHÔNG đoán tọa độ ghim trên ảnh gốc.
   - Nếu ảnh đính kèm có các nét vẽ chú thích vector của giáo viên (đường tiệm cận nét đứt, trục tọa độ Oxy, điểm chấm theo từng bước), BẮT BUỘC giảng khớp 100% với đúng các nét vẽ và số thứ tự bước giáo viên đã gắn nhãn, kèm diagramNote ngắn gọn dưới ảnh.`;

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
  /** Ảnh tạm thời render từ canvas gồm ảnh đề gốc + nét vẽ vector giáo viên (KHÔNG lưu Storage). */
  annotatedImageBase64?: string;
  /** Danh sách nét vẽ chú thích vector chuẩn hóa 0–100% của giáo viên. */
  annotations?: TeacherAnnotationItem[];
  voiceName?: string;
  existingLesson?: AiQuestionLesson;
}

function sanitizeIdPart(raw: string): string {
  return String(raw || "item")
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .slice(0, 64);
}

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

function normalizePromptHighlights(raw: unknown): string[] | undefined {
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

function normalizeCrossedOptions(raw: unknown, correctAnswer?: string): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const correctKey = String(correctAnswer || "").trim().toUpperCase();
  const seen = new Set<string>();
  const out: string[] = [];

  for (const item of raw) {
    const cleaned = String(item || "")
      .trim()
      .toUpperCase()
      .replace(/[^A-H]/g, "");
    if (!cleaned || cleaned.length !== 1) continue;
    if (correctKey && cleaned === correctKey) continue;
    if (seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
    if (out.length >= 6) break;
  }
  return out.length > 0 ? out : undefined;
}

function normalizeInkColor(raw: unknown, isFinalStep: boolean): AiInkColor {
  if (raw === "blue" || raw === "red" || raw === "black") return raw;
  return isFinalStep ? "red" : "black";
}

/**
 * Sửa lỗi AI lỡ bọc chữ tiếng Việt vào $...$ (VD: `$TCĐ: x = -1$` -> `TCĐ: $x = -1$`,
 * `$Mẫu số = 0$` -> `Mẫu số $= 0$`, `$Loại C, D$` -> `Loại C, D`)
 * để KaTeX không biến chữ tiếng Việt thành chữ nghiêng dính liền.
 */
const VI_DIACRITIC_RE = /[àáảãạăắằẳẵặâấầẩẫậđèéẻẽẹêếềểễệìíỉĩịòóỏõọôốồổỗộơớờởỡợùúủũụưứừửữựỳýỷỹỵ]/i;

function repairVietnameseInsideMath(line: string): string {
  return String(line || "").replace(/(?<!\$)\$(?!\$)([^$\n]+?)\$(?!\$)/g, (whole, inner: string) => {
    const trimmed = inner.trim();
    if (!trimmed || trimmed.includes("\\text{")) return whole;

    // 1. Dạng nhãn có dấu hai chấm: `$TCĐ: x = -1$` -> `TCĐ: $x = -1$`
    const colonMatch = trimmed.match(/^([^:=\\{}^_$]{2,40}?)\s*:\s*(.+)$/);
    if (colonMatch) {
      const label = colonMatch[1].trim();
      if (/\p{L}{2,}/u.test(label)) {
        return `${label}: $${colonMatch[2].trim()}$`;
      }
    }

    // 2. Cụm tiếng Việt thuần túy không có lệnh LaTeX hay toán tử: `$Loại C, D$`, `$Chọn A$`
    if (
      (VI_DIACRITIC_RE.test(trimmed) || /^(?:TCĐ|TCN|Loại|Chọn|Đáp án)\b/i.test(trimmed)) &&
      !/[=<>+\-*/^_\\{}]/.test(trimmed)
    ) {
      return trimmed;
    }

    // 3. Cụm từ tiếng Việt đứng đầu ngay trước toán tử toán học: `$Mẫu số = 0 \Rightarrow x = -1$`
    const proseHead = trimmed.match(
      /^((?:TCĐ|TCN|[\p{L}]{2,}(?:\s+[\p{L}]{1,})+))\s+((?:=|\\neq|\\le|\\ge|<|>|\\Rightarrow|\\Leftrightarrow|\\implies|\\to)[\s\S]+)$/u
    );
    if (proseHead) {
      const head = proseHead[1].trim();
      if (VI_DIACRITIC_RE.test(head) || /^(?:TCĐ|TCN)$/i.test(head)) {
        return `${head} $${proseHead[2].trim()}$`;
      }
    }

    return whole;
  });
}

/** Gỡ bỏ các tiền tố máy móc như "Bước 1:", "Phân tích giả thiết:" nếu AI lỡ viết vào boardLatex / boardTitle. */
function stripBoardStepPrefix(rawLatex: string): string {
  return String(rawLatex || "")
    .split("\n")
    .map((line) =>
      repairVietnameseInsideMath(
        line
          .replace(
            /^\s*(?:Bước\s*\d+\s*[:.-]\s*|Phân tích giả thiết\s*[:.-]\s*|Phân tích đề(?:\s*bài)?\s*[:.-]\s*|Kết luận\s*[:.-]\s*)/i,
            ""
          )
          .trimEnd()
      )
    )
    .filter((line) => line.trim().length > 0)
    .join("\n")
    .trim();
}

function normalizeTeacherAnnotations(raw: unknown): TeacherAnnotationItem[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const allowedKinds = new Set(["dashed_line", "solid_line", "axes", "pin"]);
  const allowedColors = new Set(["red", "blue", "slate"]);
  const clampPct = (v: number) => Math.min(100, Math.max(0, Math.round(v * 10) / 10));

  const out: TeacherAnnotationItem[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i] as Record<string, unknown>;
    if (!item || typeof item !== "object" || !allowedKinds.has(String(item.kind))) continue;
    const x1 = Number(item.x1);
    const y1 = Number(item.y1);
    if (!Number.isFinite(x1) || !Number.isFinite(y1)) continue;

    const ann: TeacherAnnotationItem = {
      id: String(item.id || `ann-${i}-${Date.now()}`).slice(0, 64),
      stepIndex: Math.max(0, Math.floor(Number(item.stepIndex) || 0)),
      kind: item.kind as TeacherAnnotationItem["kind"],
      x1: clampPct(x1),
      y1: clampPct(y1),
      color: allowedColors.has(String(item.color))
        ? (item.color as TeacherAnnotationItem["color"])
        : "red"
    };

    if (item.kind === "dashed_line" || item.kind === "solid_line") {
      const x2 = Number(item.x2);
      const y2 = Number(item.y2);
      if (!Number.isFinite(x2) || !Number.isFinite(y2)) continue;
      ann.x2 = clampPct(x2);
      ann.y2 = clampPct(y2);
    }

    if (typeof item.label === "string" && item.label.trim()) {
      ann.label = item.label.trim().slice(0, 64);
    }

    out.push(ann);
    if (out.length >= 40) break;
  }

  return out.length > 0 ? out : undefined;
}

function formatTeacherAnnotationsForPrompt(annotations: TeacherAnnotationItem[]): string {
  const kindLabel: Record<TeacherAnnotationItem["kind"], string> = {
    dashed_line: "Đường nét đứt (tiệm cận / đường gióng)",
    solid_line: "Đoạn thẳng nét liền",
    axes: "Hệ trục tọa độ Oxy",
    pin: "Điểm đánh dấu"
  };
  const colorLabel: Record<TeacherAnnotationItem["color"], string> = {
    red: "đỏ",
    blue: "xanh dương",
    slate: "đen than"
  };

  return annotations
    .map((a) => {
      const lbl = a.label ? ` — nhãn: "${a.label}"` : "";
      return `- Nhịp ${a.stepIndex}: ${kindLabel[a.kind]} (màu ${colorLabel[a.color]}, vị trí ${a.x1}%, ${a.y1}%)${lbl}`;
    })
    .join("\n");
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
 * Nối toàn bộ lời thoại các bước thành MỘT đoạn văn liền mạch duy nhất
 * (ngăn cách tự nhiên bằng dấu chấm câu ". ") để TTS đọc một hơi từ đầu đến cuối câu,
 * không còn khoảng lặng chèn giữa các request rời rạc gây khựng / đứt nhịp.
 */
function joinSpeechesIntoSingleTake(speeches: string[]): string {
  return speeches
    .map((s) => String(s || "").trim())
    .filter(Boolean)
    .map((s) => (/[.!?\u2026]$/.test(s) ? s : s.replace(/[,;:\s]+$/, "") + "."))
    .join(" ");
}

function countSpeechWords(speech: string): number {
  return String(speech || "")
    .split(/\s+/)
    .filter(Boolean).length;
}

/**
 * Phân bổ tổng thời lượng thực tế của file MP3 cho từng bước tỷ lệ thuận chính xác theo số từ
 * (stepWords / totalWords * totalAudioMs). Mốc cuối luôn trùng khít 100% tổng độ dài file âm thanh.
 */
function allocateStepDurationsMs(speeches: string[], totalAudioMs: number): number[] {
  const weights = speeches.map((s) => Math.max(1, countSpeechWords(s)));
  const totalWeight = weights.reduce((a, b) => a + b, 0) || 1;
  const total = Math.max(0, Math.round(totalAudioMs));
  const out: number[] = [];
  let cumWeight = 0;
  let prevBoundary = 0;

  for (let i = 0; i < weights.length; i++) {
    cumWeight += weights[i];
    const boundary =
      i === weights.length - 1 ? total : Math.round((total * cumWeight) / totalWeight);
    out.push(Math.max(0, boundary - prevBoundary));
    prevBoundary = boundary;
  }
  return out;
}

/**
 * Thu âm TOÀN BỘ lời giảng của 1 câu bằng DUY NHẤT 1 request TTS (ElevenLabs hoặc Edge-TTS),
 * đo tổng độ dài thực tế bằng measureMp3DurationMs rồi chia mốc startMs / endMs cho từng bước theo số từ.
 */
async function synthesizeSingleTake(params: {
  speeches: string[];
  provider: "elevenlabs" | "edge_tts";
  elevenLabsApiKey?: string;
  elevenLabsVoiceId?: string;
  edgeVoiceName: string;
}): Promise<{ buffer: Buffer; totalAudioMs: number; stepDurationsMs: number[] }> {
  const { speeches, provider, elevenLabsApiKey, elevenLabsVoiceId, edgeVoiceName } = params;
  const fullText = joinSpeechesIntoSingleTake(speeches);
  if (!fullText) {
    throw new Error("Không có lời thoại nào để thu âm.");
  }

  const fallbackBps = provider === "elevenlabs" ? BYTES_PER_SEC_32KBPS : BYTES_PER_SEC_48KBPS;

  const buffer =
    provider === "elevenlabs"
      ? await synthesizeElevenLabsChunk(
          fullText,
          elevenLabsApiKey as string,
          elevenLabsVoiceId as string,
          30000
        )
      : await synthesizeEdgeTtsChunk(fullText, edgeVoiceName, 25000);

  const totalAudioMs = measureMp3DurationMs(buffer, fallbackBps);
  if (totalAudioMs <= 0) {
    throw new Error("Không đo được thời lượng file âm thanh vừa thu.");
  }

  return {
    buffer,
    totalAudioMs,
    stepDurationsMs: allocateStepDurationsMs(speeches, totalAudioMs)
  };
}

async function synthesizeStepsAndUploadAudio(params: {
  examId: string;
  questionId: string;
  questionLabel: string;
  correctAnswer?: string;
  edgeVoiceName: string;
  rawSteps: any[];
  preserveRawBoardAndSpeech?: boolean;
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
    correctAnswer,
    edgeVoiceName,
    rawSteps,
    preserveRawBoardAndSpeech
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

  if (elevenLabsApiKey && elevenLabsVoiceId) {
    try {
      const take = await synthesizeSingleTake({
        speeches: normalizedSpeeches,
        provider: "elevenlabs",
        elevenLabsApiKey,
        elevenLabsVoiceId,
        edgeVoiceName
      });
      mergedChunks = [take.buffer];
      stepDurationsMs = take.stepDurationsMs;
      ttsProvider = "elevenlabs";
      usedVoiceName = elevenLabsVoiceId;
    } catch (elErr) {
      console.warn(
        `[generate-ai-lesson] ElevenLabs fallback sang Edge-TTS cho ${questionLabel}:`,
        elErr instanceof Error ? elErr.message : elErr
      );
    }
  }

  if (ttsProvider === "none") {
    try {
      const take = await synthesizeSingleTake({
        speeches: normalizedSpeeches,
        provider: "edge_tts",
        edgeVoiceName
      });
      mergedChunks = [take.buffer];
      stepDurationsMs = take.stepDurationsMs;
      ttsProvider = "edge_tts";
      usedVoiceName = edgeVoiceName;
    } catch (edgeErr) {
      console.warn(
        `[generate-ai-lesson] Edge-TTS cũng gặp lỗi cho ${questionLabel}, dùng bộ đếm thời gian ước lượng:`,
        edgeErr instanceof Error ? edgeErr.message : edgeErr
      );
      mergedChunks = [];
      stepDurationsMs = normalizedSpeeches.map((sp) => estimateSpeechDurationMs(sp));
      ttsProvider = "none";
    }
  }

  let cursorMs = 0;
  const lastIdx = rawSteps.length - 1;
  const finalizedSteps: AiLessonStep[] = rawSteps.map((st, i) => {
    const rawSpeech = String(st?.speech || "").trim();
    const ttsSpeech = normalizedSpeeches[i];
    const durationMs = stepDurationsMs[i] ?? estimateSpeechDurationMs(ttsSpeech || rawSpeech);
    const startMs = cursorMs;
    const endMs = cursorMs + durationMs;
    cursorMs = endMs;

    const rawBoardLatex = String(st?.boardLatex || "").trim();
    const cleanBoardLatex = preserveRawBoardAndSpeech
      ? rawBoardLatex
      : stripBoardStepPrefix(rawBoardLatex);

    const diagramNote =
      typeof st?.diagramNote === "string" && st.diagramNote.trim()
        ? st.diagramNote.trim()
        : undefined;

    return {
      stepIndex: i,
      startMs,
      endMs,
      boardTitle:
        (preserveRawBoardAndSpeech
          ? String(st?.boardTitle || "").trim()
          : stripBoardStepPrefix(String(st?.boardTitle || "")).replace(/\s*\n\s*/g, " ")) ||
        `Ý ${i + 1}`,
      boardLatex: cleanBoardLatex,
      speech: preserveRawBoardAndSpeech ? rawSpeech : ttsSpeech,
      promptHighlights: normalizePromptHighlights(st?.promptHighlights),
      crossedOptions: normalizeCrossedOptions(st?.crossedOptions, correctAnswer),
      inkColor: normalizeInkColor(st?.inkColor, i === lastIdx),
      imagePins: ALLOW_AI_IMAGE_PINS ? undefined : undefined,
      diagramNote,
      highlightDiagramIds: Array.isArray(st?.highlightDiagramIds)
        ? st.highlightDiagramIds.map((x: unknown) => String(x)).filter(Boolean)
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

      const teacherAnnotations = normalizeTeacherAnnotations(
        body.annotations ?? existingLesson.annotations
      );

      const { steps, totalDurationMs, audioUrl, usedVoiceName, ttsProvider } =
        await synthesizeStepsAndUploadAudio({
          examId,
          questionId,
          questionLabel,
          correctAnswer: body.correctAnswer ?? existingLesson.correctAnswer,
          edgeVoiceName,
          rawSteps: existingLesson.steps,
          preserveRawBoardAndSpeech: true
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
        annotations: teacherAnnotations,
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
    const teacherAnnotations = normalizeTeacherAnnotations(body.annotations);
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

    // Ưu tiên ảnh tạm canvas đã vẽ nét của giáo viên (KHÔNG lưu Storage); nếu không có thì tải ảnh đề gốc
    const annotatedCanvasPart = parseInlineBase64Image(body.annotatedImageBase64);
    const visionImagePart =
      annotatedCanvasPart || (imageUrl ? await fetchImageAsInlinePart(imageUrl) : null);

    const optionsBlock =
      options.length > 0
        ? options.map((o) => `${o.key}. ${o.textHtml}`).join("\n")
        : "(Không có phương án trắc nghiệm)";

    const hasTeacherAnnotations = Boolean(teacherAnnotations && teacherAnnotations.length > 0);
    const maxAnnotatedStep = hasTeacherAnnotations
      ? Math.max(...(teacherAnnotations as TeacherAnnotationItem[]).map((a) => a.stepIndex))
      : 0;
    const minStepsTarget = hasTeacherAnnotations
      ? Math.min(5, Math.max(3, maxAnnotatedStep + 1))
      : 3;
    const maxStepsTarget = Math.max(4, minStepsTarget);

    const imageInstruction = hasTeacherAnnotations
      ? [
          annotatedCanvasPart
            ? "Ảnh đính kèm ĐÃ BAO GỒM CÁC NÉT VẼ CHÚ THÍCH VECTOR DO GIÁO VIÊN ĐẶT TRỰC TIẾP TRÊN ẢNH ĐỀ GỐC."
            : "Giáo viên đã gắn các nét vẽ chú thích vector lên ảnh đề gốc.",
          "DANH SÁCH NÉT VẼ CỦA GIÁO VIÊN (BẮT BUỘC GIẢNG KHỚP 100%):",
          formatTeacherAnnotationsForPrompt(teacherAnnotations as TeacherAnnotationItem[]),
          `Hãy biên kịch ${minStepsTarget} nhịp giảng cô đọng (stepIndex từ 0 đến ${minStepsTarget - 1}) sao cho mỗi nhịp nhắc đúng các đường tiệm cận / hệ trục Oxy / điểm mà giáo viên đã gắn cho nhịp đó và viết diagramNote ngắn gọn dưới ảnh.`
        ].join("\n")
      : imageUrl
        ? visionImagePart
          ? "Ảnh gốc đề thi: ĐÃ ĐÍNH KÈM TRONG MESSAGE NÀY. Hãy đọc kỹ đồ thị/hình vẽ trên ảnh và viết diagramNote ngắn gọn dưới ảnh cho các nhịp cần nhìn hình. TUYỆT ĐỐI không vẽ lại SVG và không tự đoán tọa độ ghim."
          : `Ảnh gốc đề thi (${imageUrl}): Không tải được ảnh, chỉ viết diagramNote ngắn gọn dựa trên dữ kiện đề bài.`
        : "Ảnh gốc đề thi: Không có (để diagramNote rỗng).";

    const userPrompt = [
      `THÔNG TIN CÂU HỎI (${questionLabel}):`,
      `Đề bài gốc: ${promptHtml}`,
      `Các phương án:\n${optionsBlock}`,
      correctAnswer ? `Đáp án đúng: ${correctAnswer}` : "Đáp án đúng: (tự xác định chính xác)",
      imageInstruction,
      teacherSolution
        ? `LỜI GIẢI & MẸO CỦA GIÁO VIÊN (BẮT BUỘC BÁM SÁT 100%):\n${teacherSolution}`
        : "Lời giải giáo viên: Chưa có, hãy giải ngắn gọn, dễ hiểu theo tư duy thi trắc nghiệm THPT.",
      "",
      `Hãy xuất JSON gồm topicTag và ${minStepsTarget === maxStepsTarget ? minStepsTarget : `${minStepsTarget} đến ${maxStepsTarget}`} steps (ưu tiên đúng 3 ý cô đọng khoảng 25-32 giây cho câu nhận biết/thông hiểu, mỗi ý tối đa 2-3 dòng ngắn). CHỈ bọc công thức toán học trong $...$, KHÔNG bọc chữ tiếng Việt (TCĐ, TCN, Loại, Chọn...) trong $. Giọng nói tự nhiên nối liền mạch, đọc đáp án D là "Đê", KHÔNG chào hỏi, điền rõ inkColor (black/blue/red), crossedOptions khi loại đáp án nhiễu, và promptHighlights nguyên văn từ đề bài.`
    ].join("\n\n");

    const contentParts: Array<
      { text: string } | { inlineData: { mimeType: string; data: string } }
    > = [{ text: userPrompt }];
    if (visionImagePart) {
      contentParts.push(visionImagePart);
    }

    const candidateModels = [
      "gemini-3.5-flash-lite",
      "gemini-3.1-flash-lite",
      "gemini-3.8-flash"
    ];

    let response: Awaited<ReturnType<typeof ai.models.generateContent>> | null = null;
    let lastModelError: unknown = null;

    for (const modelName of candidateModels) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          response = await ai.models.generateContent({
            model: modelName,
            contents: [{ role: "user", parts: contentParts }],
            config: {
              systemInstruction: SYSTEM_PROMPT,
              temperature: 0.25,
              responseMimeType: "application/json",
              responseSchema: LESSON_RESPONSE_SCHEMA
            }
          });
          break;
        } catch (err) {
          lastModelError = err;
          const errMsg = err instanceof Error ? err.message : String(err || "");
          const isTransient =
            /503|429|404|UNAVAILABLE|overloaded|high demand|RESOURCE_EXHAUSTED|not found/i.test(
              errMsg
            );
          if (!isTransient) {
            throw err;
          }
          // Chờ 1 giây rồi thử lại; nếu lần 2 vẫn bận thì tự nhảy sang model dự phòng tiếp theo
          await new Promise((r) => setTimeout(r, 1000));
        }
      }
      if (response) break;
    }

    if (!response) {
      throw lastModelError instanceof Error
        ? lastModelError
        : new Error("Các máy chủ Gemini hiện đang quá tải, vui lòng thử lại sau ít giây.");
    }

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
        correctAnswer,
        edgeVoiceName,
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
      voiceName: usedVoiceName,
      ttsProvider,
      totalDurationMs,
      diagram: normalizeDiagram(imageUrl),
      annotations: teacherAnnotations,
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
