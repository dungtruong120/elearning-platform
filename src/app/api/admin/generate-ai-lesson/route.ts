import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { GoogleGenAI, Type } from "@google/genai";
import { createClient } from "@supabase/supabase-js";
import type {
  AiDiagramElement,
  AiInkColor,
  AiLessonStep,
  AiPenAction,
  AiQuestionDiagram,
  AiQuestionLesson,
  TeacherAnnotationItem
} from "@/types/ai-lesson";

/** Kiểu mở rộng nội bộ tương thích ngược 100% với `src/types/ai-lesson.ts`. */
interface StatementVerdict {
  key: string;
  isTrue: boolean;
}

type StudioDiagramElement = Omit<AiDiagramElement, "kind"> & {
  kind: AiDiagramElement["kind"] | "arrow" | "polyline";
  /** Danh sách cặp tọa độ cho kind="polyline", VD: "60,200 180,120 260,150". */
  points?: string;
};

type StudioLessonStep = AiLessonStep & {
  /** Kết luận Đúng/Sai cho từng mệnh đề (a, b, c, d) ở dạng trắc nghiệm Đúng/Sai. */
  statementVerdicts?: StatementVerdict[];
};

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
const BREAK_PLACEHOLDER_PREFIX = "\uE001BRK";
const BREAK_PLACEHOLDER_SUFFIX = "\uE002";

/** Tắt hoàn toàn ghim tọa độ do AI tự đoán trên ảnh đề gốc; chỉ giữ nét vẽ vector `annotations` của giáo viên. */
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

interface SpeechNormalizeOptions {
  /** Giữ lại thẻ `<break time="0.3s"/>` cho ElevenLabs / Edge-TTS (mặc định false để làm sạch phụ đề & đếm từ). */
  preserveBreaks?: boolean;
}

/**
 * Chuẩn hóa thẻ `<break time="..."/>` thành số giây an toàn (0.1s – 1.5s) tương thích ElevenLabs.
 */
function parseBreakDurationSeconds(valueStr: string, unit: string): string {
  const num = Number(valueStr);
  if (!Number.isFinite(num) || num <= 0) return "0.3";
  const sec = unit.toLowerCase() === "ms" ? num / 1000 : num;
  const clamped = Math.min(1.5, Math.max(0.1, sec));
  return Number(clamped.toFixed(2)).toString();
}

/**
 * Chuẩn hóa lời thoại tiếng Việt trước khi gửi sang ElevenLabs / Edge-TTS:
 * - Phiên âm từ mượn thực tế: `flycam` -> `phờ-lai-cam`, `radar` -> `ra-đa`,
 *   `camera` -> `ca-mê-ra`, `container` -> `công-ten-nơ`.
 * - Dấu âm & số thập phân (`-0,9` / `-0.9` -> `âm 0 phẩy 9`, `0,9` -> `0 phẩy 9`, `-1` -> `âm 1`).
 * - Phiên âm chuẩn cụm toán học: `y =` -> `i bằng `, `y(` -> `i tại `, `x =` -> `ích bằng `,
 *   `x \to` -> `ích tiến tới `, `\pm\infty` -> `cộng trừ vô cùng`, `\frac{a}{b}` -> `a phần b`.
 * - Phiên âm chữ cái đáp án `D` độc lập (`loại B, C, D`, `đáp án D`, `chọn D`, `ý d`) -> `Đê` (tránh đọc thành "Dê").
 * - Bảo toàn an toàn thẻ `<break time="0.3s"/>` khi `preserveBreaks = true`, gỡ sạch khi hiển thị/đếm từ.
 * - Gộp sạch từ/biến lặp liền kề (`y y bằng`, `i i bằng`, `x x bằng`).
 */
function normalizeVietnameseMathSpeech(
  text: string,
  options?: SpeechNormalizeOptions
): string {
  let s = String(text || "");
  if (!s.trim()) return "";

  const preserveBreaks = Boolean(options?.preserveBreaks);
  const breakValues: string[] = [];
  s = s.replace(
    /<\s*break\s+time\s*=\s*["']?([0-9]+(?:\.[0-9]+)?)(ms|s)["']?\s*\/?>/gi,
    (_, val: string, unit: string) => {
      if (!preserveBreaks) return " ";
      const idx = breakValues.length;
      breakValues.push(parseBreakDurationSeconds(val, unit));
      return ` ${BREAK_PLACEHOLDER_PREFIX}${idx}${BREAK_PLACEHOLDER_SUFFIX} `;
    }
  );

  s = s
    .replace(/\[\[/g, "")
    .replace(/\]\]/g, "")
    .replace(/\s*\|\s*/g, ", ")
    .replace(/\$\$/g, " ")
    .replace(/\$/g, " ");

  // Chuẩn hóa từ mượn tiếng Anh hay gặp trong bài toán thực tế THPT
  s = s
    .replace(/(?<![a-zA-Z\p{L}])flycams?(?![a-zA-Z\p{L}])/giu, "phờ-lai-cam")
    .replace(/(?<![a-zA-Z\p{L}])radars?(?![a-zA-Z\p{L}])/giu, "ra-đa")
    .replace(/(?<![a-zA-Z\p{L}])cameras?(?![a-zA-Z\p{L}])/giu, "ca-mê-ra")
    .replace(/(?<![a-zA-Z\p{L}])containers?(?![a-zA-Z\p{L}])/giu, "công-ten-nơ");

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

  // Phép trừ giữa hai số trước, sau đó mới chuyển dấu âm trước số (`-0,9` -> `âm 0,9`)
  s = s
    .replace(/(\d+(?:[.,]\d+)?)\s+[-−]\s+(\d+(?:[.,]\d+)?)/g, "$1 trừ $2")
    .replace(
      /(?<=(?:bằng|tại|tiến tới|là|được|từ|đến|tới|khác|độ cao|hoành độ|tung độ|cao độ|tọa độ))\s*[-−]\s*(\d+(?:[.,]\d+)?)/giu,
      " âm $1"
    )
    .replace(/(?<![\p{L}\d)\]])[-−](\d+(?:[.,]\d+)?)/gu, "âm $1");

  // Số thập phân kiểu Việt (`0,9` -> `0 phẩy 9`, `âm 0,9` -> `âm 0 phẩy 9`) & dấu chấm thập phân (`0.9` -> `0 phẩy 9`)
  s = s
    .replace(/(\d+),(\d+)/g, "$1 phẩy $2")
    .replace(/(?<![\d.])0\.(\d{1,4})(?!\d|\.\d)/g, "0 phẩy $1")
    .replace(/(?<![\d.])(\d+)\.(\d{1,2})(?!\d|\.\d)/g, "$1 phẩy $2");

  // Phiên âm đáp án / mệnh đề chữ D độc lập -> "Đê" (tránh đọc thành "Dê")
  s = s
    .replace(/(?<![a-zA-Z\p{L}\d])D(?![a-zA-Z\p{L}\d])/gu, "Đê")
    .replace(
      /(?<=(?:đáp án|phương án|chọn|loại|khoanh|gạch|bỏ|câu|ý|mệnh đề|nốt|còn)\s+(?:[ABCabc]\s*[,vàhoặc\s]+)*)d(?![a-zA-Z\p{L}\d])/giu,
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

  s = s
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/,\s*,+/g, ", ")
    .replace(/\s+/g, " ")
    .trim();

  if (preserveBreaks && breakValues.length > 0) {
    s = s.replace(
      new RegExp(`${BREAK_PLACEHOLDER_PREFIX}(\\d+)${BREAK_PLACEHOLDER_SUFFIX}`, "g"),
      (_, rawIdx: string) => {
        const sec = breakValues[Number(rawIdx)] || "0.3";
        return `<break time="${sec}s"/>`;
      }
    );
  }

  return s.replace(/\s+/g, " ").trim();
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
  const cleanText = normalizeVietnameseMathSpeech(text, { preserveBreaks: true });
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
          stability: 0.56,
          similarity_boost: 0.85,
          style: 0.14,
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
  const normalized = normalizeVietnameseMathSpeech(rawSpeech, { preserveBreaks: true });
  const explicitBreaks: string[] = [];
  const withExplicitTokens = normalized.replace(
    /<\s*break\s+time\s*=\s*["']?([0-9]+(?:\.[0-9]+)?)(ms|s)["']?\s*\/?>/gi,
    (_, val: string, unit: string) => {
      const sec = Number(parseBreakDurationSeconds(val, unit));
      const ms = Math.round(sec * 1000);
      const idx = explicitBreaks.length;
      explicitBreaks.push(`<break time="${ms}ms"/>`);
      return `${BREAK_PLACEHOLDER_PREFIX}${idx}${BREAK_PLACEHOLDER_SUFFIX}`;
    }
  );
  const marked = withExplicitTokens.replace(/([.,;:!?])(?=\s|$)/g, `$1${PAUSE_TOKEN}`);
  let escaped = escapeXml(marked).replaceAll(PAUSE_TOKEN, '<break time="240ms"/>');
  if (explicitBreaks.length > 0) {
    escaped = escaped.replace(
      new RegExp(`${BREAK_PLACEHOLDER_PREFIX}(\\d+)${BREAK_PLACEHOLDER_SUFFIX}`, "g"),
      (_, rawIdx: string) => explicitBreaks[Number(rawIdx)] || '<break time="300ms"/>'
    );
  }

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
  const normalized = normalizeVietnameseMathSpeech(rawSpeech, { preserveBreaks: false });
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
  const cleanText = normalizeVietnameseMathSpeech(text, { preserveBreaks: true });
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
/* Schema & Prompt Gemini 3.5 Flash Lite (Studio 16:9 + Sơ đồ SVG)     */
/* ------------------------------------------------------------------ */

const LESSON_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    topicTag: {
      type: Type.STRING,
      description:
        "Chuyên đề ngắn gọn (2-5 từ), VD: Tọa độ không gian Oxyz, Cực trị hàm số, Tiệm cận đồ thị, Xác suất có điều kiện."
    },
    visualElements: {
      type: Type.ARRAY,
      description:
        "Sơ đồ vector SVG minh họa động (viewBox 0 0 360 280) tự dựng theo từng bước drawAtStep KHI VÀ CHỈ KHI câu hỏi CHƯA CÓ ảnh gốc (imageUrl rỗng). Nếu câu đã có ảnh gốc, BẮT BUỘC trả mảng rỗng [].",
      items: {
        type: Type.OBJECT,
        properties: {
          id: {
            type: Type.STRING,
            description: "Mã định danh duy nhất ngắn gọn (VD: axis-ox, pt-a, drop-a, vec-ab, lbl-a)."
          },
          kind: {
            type: Type.STRING,
            enum: ["arrow", "line", "path", "polyline", "circle", "point", "label"],
            description:
              "Loại phần tử SVG: arrow (trục tọa độ/vectơ có mũi tên tại x2,y2), line (đoạn thẳng/đường gióng), path (đường cong/đa giác), polyline (đường gấp khúc), circle (đường tròn), point (chấm điểm), label (nhãn chữ thuần không chứa $)."
          },
          x1: { type: Type.NUMBER, description: "Hoành độ đầu cho line/arrow (8..352)." },
          y1: { type: Type.NUMBER, description: "Tung độ đầu cho line/arrow (12..272)." },
          x2: { type: Type.NUMBER, description: "Hoành độ cuối cho line/arrow (8..352)." },
          y2: { type: Type.NUMBER, description: "Tung độ cuối cho line/arrow (12..272)." },
          d: { type: Type.STRING, description: "Thuộc tính d của SVG path (cho kind=path)." },
          points: {
            type: Type.STRING,
            description: "Danh sách điểm 'x1,y1 x2,y2 ...' cho kind=polyline."
          },
          cx: { type: Type.NUMBER, description: "Hoành độ tâm cho point/circle (8..352)." },
          cy: { type: Type.NUMBER, description: "Tung độ tâm cho point/circle (12..272)." },
          r: { type: Type.NUMBER, description: "Bán kính cho point (3.5) hoặc circle." },
          x: { type: Type.NUMBER, description: "Hoành độ đặt chữ cho kind=label (12..340)." },
          y: { type: Type.NUMBER, description: "Tung độ đặt chữ cho kind=label (16..268)." },
          text: {
            type: Type.STRING,
            description:
              "Nội dung nhãn ngắn gọn bằng chữ thuần (KHÔNG dùng $ LaTeX), VD: Đông (x), Bắc (y), Cao độ (z), O, A(20; 10; 0,9), h = 0,9, t = ?."
          },
          stroke: {
            type: Type.STRING,
            description: "Màu nét hex: #334155 (trục), #1E293B (hình chính), #64748B (đường gióng đứt), #1D4ED8 (nhấn xanh), #DC2626 (nhấn đỏ)."
          },
          strokeWidth: { type: Type.NUMBER, description: "Độ dày nét 1.1 đến 2.2." },
          dashed: { type: Type.BOOLEAN, description: "true cho đường gióng nét đứt, cạnh khuất, tiệm cận." },
          dashArray: { type: Type.STRING, description: "Mẫu nét đứt, VD: '4 3' hoặc '3 3'." },
          fill: {
            type: Type.STRING,
            description: "Màu tô cho point/label hoặc vùng mờ rgba(29,78,216,0.12) cho đa giác."
          },
          drawAtStep: {
            type: Type.INTEGER,
            description: "Chỉ số bước stepIndex (0, 1, 2, ...) mà nét vẽ này bắt đầu hiện lên đồng bộ giọng giảng."
          }
        },
        required: ["id", "kind", "drawAtStep"]
      }
    },
    steps: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          stepIndex: { type: Type.INTEGER },
          boardTitle: {
            type: Type.STRING,
            description:
              "Tiêu đề ý ngắn 3-8 từ tiếng Việt hiển thị thành đầu mục có chấm tròn đỏ trên bảng (VD: Dựng hệ trục Oxyz và vị trí xuất phát, Lập phương trình quỹ đạo, Kết luận đáp án). KHÔNG có tiền tố Bước n."
          },
          boardLatex: {
            type: Type.STRING,
            description:
              "Các dòng biến đổi viết gọn thụt lề dưới tiêu đề ý (CHỈ bọc công thức toán trong $...$ hoặc $$...$$, KHÔNG bọc chữ tiếng Việt vào $; tách dòng bằng \\n). TUYỆT ĐỐI không ghi 'Bước 1:', 'Phân tích giả thiết:'."
          },
          speech: {
            type: Type.STRING,
            description:
              "Lời thầy giảng tự nhiên, giàu hình ảnh không gian như ngồi cạnh chỉ bài, không chào hỏi, không chứa ký hiệu LaTeX thô; có thể chèn <break time=\"0.3s\"/> sau ý cần dừng nhịp cho học sinh nhìn hình."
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
              "Chỉ dùng cho trắc nghiệm 4 lựa chọn A, B, C, D: các ký tự đáp án nhiễu bị loại ở nhịp này (VD: [\"C\", \"D\"]). Không bao giờ điền đáp án đúng. Với câu Đúng/Sai a, b, c, d, luôn để rỗng []."
          },
          statementVerdicts: {
            type: Type.ARRAY,
            description:
              "Chỉ dùng cho trắc nghiệm Đúng/Sai (a, b, c, d): kết luận Đúng/Sai của các ý được chốt ở bước này để bật huy hiệu ĐÚNG/SAI ngay cạnh mệnh đề.",
            items: {
              type: Type.OBJECT,
              properties: {
                key: {
                  type: Type.STRING,
                  description: "Khóa mệnh đề chữ thường: a, b, c hoặc d."
                },
                isTrue: {
                  type: Type.BOOLEAN,
                  description: "true nếu mệnh đề ĐÚNG, false nếu mệnh đề SAI."
                }
              },
              required: ["key", "isTrue"]
            }
          },
          inkColor: {
            type: Type.STRING,
            enum: ["black", "blue", "red"],
            description:
              "Màu mực trên bảng lời giải: black (tính toán/biến đổi chính), blue (công thức nhớ nhanh/định lý/mẹo giải), red (kết quả quan trọng hoặc chốt đáp án cuối)."
          },
          diagramNote: {
            type: Type.STRING,
            description:
              "Chú thích ngắn gọn tối đa 10-14 từ (hỗ trợ $...$) đặt bên dưới ảnh gốc hoặc sơ đồ SVG minh họa."
          },
          highlightDiagramIds: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description:
              "Danh sách id các phần tử trong visualElements cần bật sáng màu đỏ ở bước này (chỉ dùng khi câu sinh visualElements)."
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

const SYSTEM_PROMPT = `Bạn là giáo viên Toán THPT luyện thi Tốt nghiệp & ĐGNL HSA tại Trung tâm Tâm Chí Tài (TCT), đang trực tiếp ghi hình bài giảng Video Studio 16:9: vừa giảng bằng giọng nói truyền cảm dễ hình dung, vừa ghi lời giải ngắn gọn và vẽ sơ đồ minh họa từng bước cho học sinh.

QUY TẮC BẮT BUỘC:
1. VÀO THẲNG BÀI — LỜI GIẢNG VIẾT CHO TAI NGHE, GIÀU HÌNH ẢNH KHÔNG GIAN:
   - TUYỆT ĐỐI KHÔNG chào hỏi ("Thầy chào các em", "Chào các em", "Các em quan sát lên đề bài", "Hôm nay thầy sẽ hướng dẫn...").
   - CẤM văn phong máy móc, đọc đánh số ("Bước một ta làm...", "Bước hai ta xét...").
   - DỊCH KÝ HIỆU TOÁN HỌC KHÔ CỨNG THÀNH NGÔN NGỮ HÌNH ẢNH ĐỜI THƯỜNG: TUYỆT ĐỐI không đọc thô kiểu "A mở ngoặc 20 chấm phẩy 10 chấm phẩy 0,9". Phải diễn giải ý nghĩa trực quan để học sinh nhắm mắt cũng hình dung ra (VD: "Ta gắn hệ trục tọa độ Oxyz với trục Ox hướng về phía Đông, trục Oy hướng về phía Bắc, và trục Oz thẳng đứng biểu diễn độ cao so với mặt đất. Lúc đầu, thiết bị xuất phát tại điểm A cách gốc 20 đơn vị về phía Đông, 10 đơn vị về phía Bắc, và ở độ cao 0 phẩy 9...").
   - Giải thích rõ lý do của từng phép tính thay vì chỉ đọc đáp số.
   - Tuyệt đối không dùng emoji.
2. LỜI THOẠI (speech) TỐI ƯU CHO ELEVENLABS VOICE CLONE & EDGE-TTS:
   - Toàn bộ speech của các nhịp sẽ được NỐI THÀNH MỘT BÀI NÓI LIỀN MẠCH và thu âm 1 lần duy nhất, nên mỗi speech là 1-2 câu hoàn chỉnh kết thúc bằng dấu chấm; các bước tiếp nối tự nhiên thành một mạch giảng thống nhất.
   - Sau các ý quan trọng cần cho học sinh nhìn kịp lên hình vẽ, có thể đặt thẻ ngắt nhịp nhẹ <break time="0.3s"/> giữa hai câu (tối đa 1-2 thẻ mỗi bước).
   - TUYỆT ĐỐI KHÔNG chứa ký hiệu LaTeX thô (\\frac, \\sqrt, ^2, $, \\cdot, \\Leftrightarrow...), KHÔNG dùng ngoặc vuông [[...]] hay dấu gạch đứng |.
   - Phiên âm chuẩn 100% tiếng Việt: số âm đọc "âm một", "âm 0 phẩy 9"; thập phân đọc "0 phẩy 9"; phân số đọc "a phần b"; biến toán đọc "i bằng...", "ích bằng...", "ích tiến tới cộng trừ vô cùng"; đáp án D đọc "Đê" (VD: "loại B, C, Đê"); từ mượn thực tế đọc tự nhiên ("phờ-lai-cam", "ra-đa", "ca-mê-ra", "công-ten-nơ").
   - TUYỆT ĐỐI không lặp tên biến liền nhau (không viết "y y bằng", "i i bằng", "x x bằng").
3. TỰ ĐỘNG DỰNG SƠ ĐỒ VECTOR SVG ĐỘNG (visualElements) KHI ĐỀ CHƯA CÓ ẢNH GỐC:
   - Nếu đề ĐÃ CÓ ảnh gốc (imageUrl có giá trị): BẮT BUỘC để visualElements là mảng rỗng [] (giữ nguyên 100% ảnh gốc + nét vẽ của giáo viên, không vẽ đè SVG lên ảnh).
   - Nếu đề CHƯA CÓ ảnh gốc (imageUrl rỗng) và thuộc dạng Hình học không gian Oxyz, bài toán thực tế phương hướng (Đông – Tây – Nam – Bắc, cao độ, vận tốc, quãng đường), đồ thị hàm số, hình học phẳng/không gian, hoặc xác suất (sơ đồ cây): BẮT BUỘC tự động sinh mảng visualElements (viewBox "0 0 360 280") với các phần tử bật dần theo đúng drawAtStep:
     * Mẫu chuẩn bài toán Oxyz & phương hướng thực tế (Đông - Bắc - Cao độ):
       - drawAtStep = 0: Dựng 3 trục Oxyz dạng kind="arrow" (màu "#334155", strokeWidth 1.3) từ gốc O(110, 195): trục Ox hướng phải (110,195)->(315,205) kèm label "Đông (x)" tại (262,224); trục Oy chéo lên phải (110,195)->(208,128) kèm label "Bắc (y)" tại (196,120); trục Oz thẳng đứng (110,195)->(110,26) kèm label "Cao độ (z)" tại (120,32); gốc label "O" tại (92,206).
       - drawAtStep = 1: Chấm điểm xuất phát A (kind="point", fill="#1D4ED8", r=3.8, VD cx=186, cy=124) và hình chiếu A' trên (Oxy) (cx=186, cy=182), vẽ đường gióng nét đứt vuông góc A->A' (kind="line", dashed=true, stroke="#64748B", strokeWidth=1.2), gắn nhãn cao độ ngắn gọn cạnh đường gióng (VD "h = 0,9" tại x=192, y=156) và nhãn tọa độ điểm A (VD "A(20; 10; 0,9)" tại x=142, y=112).
       - drawAtStep = 2: Chấm điểm đích B (VD cx=282, cy=84), đường gióng nét đứt xuống đáy (282,168), vẽ mũi tên chuyển động A->B (kind="arrow", stroke="#DC2626", strokeWidth=1.9) và gắn nhãn yếu tố cần tìm (VD "t = ?" hoặc "AB" tại x=232, y=94), nhãn "B" tại (290,82).
     * Mẫu hàm số / đồ thị / hình phẳng / xác suất (khi chưa có ảnh): Dùng kind="arrow" cho trục tọa độ hoặc vectơ, kind="path" / "polyline" cho đường cong/đa giác/đường gấp khúc, kind="line" (dashed=true) cho đường cao/đường gióng, kind="point" + kind="label" cho điểm đặc biệt. Mọi tọa độ nằm gọn trong x: [18..342], y: [20..264], đặt nhãn lệch khỏi nét vẽ và ngắn gọn (KHÔNG bọc $ trong text của label SVG).
     * Gắn các id quan trọng vào highlightDiagramIds của bước tương ứng để nét/nhãn bật sáng màu đỏ đồng bộ lời giảng.
4. KỊCH BẢN CÔ ĐỌNG 3-4 Ý VỪA KHÍT KHUNG VIDEO (boardTitle + boardLatex):
   - Với câu trắc nghiệm 4 lựa chọn nhận biết / thông hiểu: xuất 3 ý cô đọng (mỗi ý tối đa 2-3 dòng ngắn). Với bài vận dụng, bài Oxyz thực tế hoặc câu Đúng/Sai a, b, c, d: xuất 3 đến 4 ý mạch lạc.
   - boardTitle: tiêu đề ý ngắn 3-7 từ tiếng Việt hiển thị đầu mục chấm đỏ (KHÔNG có tiền tố "Bước n:").
   - QUY TẮC DẤU $: CHỈ bọc CÔNG THỨC TOÁN HỌC trong $...$. TUYỆT ĐỐI KHÔNG bọc chữ tiếng Việt (TCĐ, TCN, Loại, Chọn, Mẫu số, Độ cao, Thời gian...) vào trong $...$. ĐÚNG: "TCĐ: $x = -1$", "Độ cao: $h = 0{,}9$", "$\\Rightarrow$ Chọn A." — SAI: "$TCĐ: x = -1$", "$Loại C, D$".
   - TUYỆT ĐỐI KHÔNG viết tiền tố máy móc ("Bước 0:", "Bước 1:", "Phân tích giả thiết:", "Kết luận:") trong boardLatex.
   - Tách mỗi ý viết thành 1 dòng ngắn gọn bằng \\n (tối đa 2-3 dòng mỗi bước).
5. HỖ TRỢ ĐẦY ĐỦ CẢ 2 DẠNG CÂU HỎI (4 LỰA CHỌN A-D VÀ ĐÚNG/SAI a-d):
   - Dạng 4 lựa chọn (A, B, C, D): dùng crossedOptions (VD ["C", "D"]) khi loại phương án nhiễu (không bao giờ đưa đáp án đúng vào crossedOptions); để statementVerdicts rỗng [].
   - Dạng Đúng / Sai (a, b, c, d): TUYỆT ĐỐI để crossedOptions rỗng []. Ở đúng bước thầy kết luận mệnh đề nào đúng hay sai, điền statementVerdicts (VD: [{ "key": "a", "isTrue": true }, { "key": "b", "isTrue": false }]) để huy hiệu ĐÚNG/SAI bật lên đồng bộ ngay cạnh từng mệnh đề.
6. BA MÀU MỰC (inkColor), HIGHLIGHT ĐỀ BÀI (promptHighlights) & TÔN TRỌNG LỜI GIẢI GIÁO VIÊN:
   - inkColor = "black" (biến đổi chính), "blue" (công thức/mẹo/định lý), "red" (kết quả quan trọng/chốt đáp án kèm penAction underline hoặc circle).
   - promptHighlights: 1-3 cụm từ trích NGUYÊN VĂN từ đề bài gốc ở mỗi bước.
   - Nếu có teacherSolution, BẮT BUỘC bám sát 100% phương pháp và mẹo của giáo viên. Nếu ảnh gốc có chú thích vector của giáo viên, giảng khớp 100% các nét vẽ và stepIndex đó.`;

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

const SAFE_SVG_COLOR_RE = /^(?:#[0-9a-fA-F]{3,8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)|none)$/;
const SAFE_SVG_PATH_RE = /^[MmLlHhVvCcSsQqTtAaZz0-9.,\s+\-]+$/;

function clampNum(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(v * 10) / 10));
}

function sanitizeSvgColor(raw: unknown, fallback: string): string {
  const s = String(raw || "").trim();
  return SAFE_SVG_COLOR_RE.test(s) ? s : fallback;
}

function sanitizeSvgPoints(raw: unknown): string | undefined {
  const str = String(raw || "").trim();
  if (!str) return undefined;
  const nums = str.match(/-?\d+(?:\.\d+)?/g);
  if (!nums || nums.length < 4) return undefined;
  const pairs: string[] = [];
  for (let i = 0; i + 1 < nums.length; i += 2) {
    const x = Number(nums[i]);
    const y = Number(nums[i + 1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    pairs.push(`${clampNum(x, 8, 352)},${clampNum(y, 12, 272)}`);
    if (pairs.length >= 24) break;
  }
  return pairs.length >= 2 ? pairs.join(" ") : undefined;
}

function sanitizeSvgLabelText(raw: unknown): string {
  return String(raw || "")
    .replace(/\$/g, "")
    .replace(/\\(?:text|mathrm)\s*\{([^{}]*)\}/g, "$1")
    .replace(/\\sqrt\s*\{?(\d+)\}?/g, "\u221A$1")
    .replace(/\\[a-zA-Z]+/g, "")
    .replace(/[{}]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 36);
}

/**
 * Chuẩn hóa sơ đồ minh họa:
 * - Nếu đề ĐÃ CÓ ảnh gốc (`imageUrl`): giữ 100% ảnh gốc (`image_overlay`) + nét vẽ `annotations` của giáo viên.
 * - Nếu đề CHƯA CÓ ảnh gốc: chuẩn hóa & kiểm duyệt an toàn các phần tử SVG động (`svg_vector`, viewBox 0 0 360 280)
 *   do Gemini tự dựng (hỗ trợ arrow, line, path, polyline, circle, point, label).
 */
function normalizeGeneratedDiagram(
  imageUrl?: string,
  rawVisualElements?: unknown
): AiQuestionDiagram {
  const cleanImage = String(imageUrl || "").trim();
  if (cleanImage) {
    return {
      type: "image_overlay",
      viewBox: "0 0 360 280",
      baseImageUrl: cleanImage,
      elements: []
    };
  }

  if (!Array.isArray(rawVisualElements) || rawVisualElements.length === 0) {
    return { type: "none", viewBox: "0 0 360 280", elements: [] };
  }

  const allowedKinds = new Set([
    "path",
    "line",
    "arrow",
    "polyline",
    "circle",
    "point",
    "label"
  ]);
  const seenIds = new Set<string>();
  const elements: StudioDiagramElement[] = [];

  for (let i = 0; i < rawVisualElements.length; i++) {
    const raw = rawVisualElements[i] as Record<string, unknown>;
    if (!raw || typeof raw !== "object") continue;

    const kind = String(raw.kind || "").trim() as StudioDiagramElement["kind"];
    if (!allowedKinds.has(kind)) continue;

    let id = sanitizeIdPart(String(raw.id || `el-${i}`));
    if (!id || seenIds.has(id)) id = `el-${i}-${elements.length}`;
    seenIds.add(id);

    const drawAtStep = Math.max(0, Math.min(8, Math.floor(Number(raw.drawAtStep) || 0)));
    const dashed = Boolean(raw.dashed);
    const dashArray =
      typeof raw.dashArray === "string" && /^[\d.\s,]{1,16}$/.test(raw.dashArray.trim())
        ? raw.dashArray.trim()
        : undefined;

    const rawSw = Number(raw.strokeWidth);
    const strokeWidth = Number.isFinite(rawSw) ? clampNum(rawSw, 0.8, 3.2) : undefined;

    if (kind === "line" || kind === "arrow") {
      const x1 = Number(raw.x1);
      const y1 = Number(raw.y1);
      const x2 = Number(raw.x2);
      const y2 = Number(raw.y2);
      if (
        !Number.isFinite(x1) ||
        !Number.isFinite(y1) ||
        !Number.isFinite(x2) ||
        !Number.isFinite(y2)
      ) {
        continue;
      }
      const cx1 = clampNum(x1, 8, 352);
      const cy1 = clampNum(y1, 12, 272);
      const cx2 = clampNum(x2, 8, 352);
      const cy2 = clampNum(y2, 12, 272);
      if (Math.hypot(cx2 - cx1, cy2 - cy1) < 2) continue;

      elements.push({
        id,
        kind,
        x1: cx1,
        y1: cy1,
        x2: cx2,
        y2: cy2,
        stroke: sanitizeSvgColor(
          raw.stroke,
          kind === "arrow" ? "#334155" : dashed ? "#64748B" : "#1E293B"
        ),
        strokeWidth: strokeWidth ?? (dashed ? 1.2 : 1.5),
        dashed: dashed || undefined,
        dashArray: dashed ? dashArray ?? "4 3" : undefined,
        drawAtStep
      });
    } else if (kind === "point" || kind === "circle") {
      const cx = Number(raw.cx);
      const cy = Number(raw.cy);
      if (!Number.isFinite(cx) || !Number.isFinite(cy)) continue;
      const rawR = Number(raw.r);
      const r =
        kind === "point"
          ? clampNum(Number.isFinite(rawR) ? rawR : 3.5, 2, 6)
          : clampNum(Number.isFinite(rawR) ? rawR : 18, 4, 110);

      elements.push({
        id,
        kind,
        cx: clampNum(cx, 8, 352),
        cy: clampNum(cy, 12, 272),
        r,
        stroke:
          kind === "circle"
            ? sanitizeSvgColor(raw.stroke, dashed ? "#64748B" : "#1E293B")
            : undefined,
        strokeWidth: kind === "circle" ? strokeWidth ?? 1.4 : undefined,
        fill:
          kind === "point"
            ? sanitizeSvgColor(raw.fill ?? raw.stroke, "#1D4ED8")
            : raw.fill
              ? sanitizeSvgColor(raw.fill, "none")
              : undefined,
        dashed: kind === "circle" && dashed ? true : undefined,
        dashArray: kind === "circle" && dashed ? dashArray ?? "3 3" : undefined,
        drawAtStep
      });
    } else if (kind === "label") {
      const x = Number(raw.x);
      const y = Number(raw.y);
      const text = sanitizeSvgLabelText(raw.text);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !text) continue;
      elements.push({
        id,
        kind: "label",
        x: clampNum(x, 10, 344),
        y: clampNum(y, 14, 270),
        text,
        fill: sanitizeSvgColor(raw.fill ?? raw.stroke, "#1E293B"),
        drawAtStep
      });
    } else if (kind === "polyline") {
      const pts = sanitizeSvgPoints(raw.points);
      if (!pts) continue;
      elements.push({
        id,
        kind: "polyline",
        points: pts,
        stroke: sanitizeSvgColor(raw.stroke, dashed ? "#64748B" : "#1E293B"),
        strokeWidth: strokeWidth ?? 1.5,
        dashed: dashed || undefined,
        dashArray: dashed ? dashArray ?? "4 3" : undefined,
        fill: raw.fill ? sanitizeSvgColor(raw.fill, "none") : undefined,
        drawAtStep
      });
    } else if (kind === "path") {
      const d = String(raw.d || "").trim();
      if (!d || d.length > 480 || !/^[Mm]/.test(d) || !SAFE_SVG_PATH_RE.test(d)) continue;
      elements.push({
        id,
        kind: "path",
        d,
        stroke: sanitizeSvgColor(raw.stroke, dashed ? "#64748B" : "#1E293B"),
        strokeWidth: strokeWidth ?? 1.5,
        dashed: dashed || undefined,
        dashArray: dashed ? dashArray ?? "3 3" : undefined,
        fill: raw.fill ? sanitizeSvgColor(raw.fill, "none") : undefined,
        drawAtStep
      });
    }

    if (elements.length >= 42) break;
  }

  if (elements.length < 2) {
    return { type: "none", viewBox: "0 0 360 280", elements: [] };
  }

  return {
    type: "svg_vector",
    viewBox: "0 0 360 280",
    elements: elements as unknown as AiDiagramElement[]
  };
}

/** Nhận diện câu hỏi dạng trắc nghiệm Đúng/Sai (`a, b, c, d` hoặc mệnh đề dài). */
function detectTrueFalseOptions(
  options: { key: string; textHtml: string }[],
  correctAnswer?: string
): boolean {
  if (!Array.isArray(options) || options.length === 0) return false;
  const keys = options.map((o) => String(o.key || "").trim().replace(/[.)\s]+$/g, ""));
  if (keys.length >= 2 && keys.every((k) => /^[a-h]$/.test(k))) return true;

  const cleanAns = String(correctAnswer || "").trim();
  if (/^[ĐSđsTFtf,\s;-]{2,}$/.test(cleanAns) && !/^[A-H]$/i.test(cleanAns)) {
    return true;
  }

  const hasLongStatement = options.some((o) => String(o.textHtml || "").trim().length > 65);
  const isSingleMcqKey = /^[A-H]$/.test(cleanAns);
  return hasLongStatement && !isSingleMcqKey;
}

function normalizeStatementVerdicts(raw: unknown): StatementVerdict[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: StatementVerdict[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const key = String(rec.key || "")
      .trim()
      .toLowerCase()
      .replace(/[^a-h]/g, "");
    if (!key || key.length !== 1 || seen.has(key)) continue;
    if (typeof rec.isTrue !== "boolean") continue;
    seen.add(key);
    out.push({ key, isTrue: rec.isTrue });
    if (out.length >= 8) break;
  }
  return out.length > 0 ? out : undefined;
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
    .map((s) =>
      /[.!?\u2026>]$/.test(s) ? s : s.replace(/[,;:\s]+$/, "") + "."
    )
    .join(" ");
}

function countSpeechWords(speech: string): number {
  return String(speech || "")
    .replace(/<\s*break\b[^>]*\/?>/gi, " ")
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
  isTrueFalse?: boolean;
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
    isTrueFalse,
    edgeVoiceName,
    rawSteps,
    preserveRawBoardAndSpeech
  } = params;

  const elevenLabsApiKey = process.env.ELEVENLABS_API_KEY?.trim() || "";
  const elevenLabsVoiceId = process.env.ELEVENLABS_VOICE_ID?.trim() || "";

  const ttsSpeeches = rawSteps.map((st) =>
    normalizeVietnameseMathSpeech(String(st?.speech || "").trim(), { preserveBreaks: true })
  );
  const cleanSubtitleSpeeches = rawSteps.map((st) =>
    normalizeVietnameseMathSpeech(String(st?.speech || "").trim(), { preserveBreaks: false })
  );

  let mergedChunks: Buffer[] = [];
  let stepDurationsMs: number[] = [];
  let ttsProvider: "elevenlabs" | "edge_tts" | "none" = "none";
  let usedVoiceName = edgeVoiceName;

  if (elevenLabsApiKey && elevenLabsVoiceId) {
    try {
      const take = await synthesizeSingleTake({
        speeches: ttsSpeeches,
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
        speeches: ttsSpeeches,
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
      stepDurationsMs = cleanSubtitleSpeeches.map((sp) => estimateSpeechDurationMs(sp));
      ttsProvider = "none";
    }
  }

  let cursorMs = 0;
  const lastIdx = rawSteps.length - 1;
  const finalizedSteps: StudioLessonStep[] = rawSteps.map((st, i) => {
    const rawSpeech = String(st?.speech || "").trim();
    const subtitleSpeech = cleanSubtitleSpeeches[i];
    const durationMs = stepDurationsMs[i] ?? estimateSpeechDurationMs(subtitleSpeech || rawSpeech);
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

    const statementVerdicts = normalizeStatementVerdicts(st?.statementVerdicts);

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
      speech: preserveRawBoardAndSpeech ? rawSpeech : subtitleSpeech,
      promptHighlights: normalizePromptHighlights(st?.promptHighlights),
      crossedOptions:
        isTrueFalse || statementVerdicts
          ? undefined
          : normalizeCrossedOptions(st?.crossedOptions, correctAnswer),
      statementVerdicts,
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
          isTrueFalse: detectTrueFalseOptions(
            existingLesson.options ?? [],
            body.correctAnswer ?? existingLesson.correctAnswer
          ),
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

    const isTrueFalse = detectTrueFalseOptions(options, correctAnswer);
    const hasTeacherAnnotations = Boolean(teacherAnnotations && teacherAnnotations.length > 0);
    const maxAnnotatedStep = hasTeacherAnnotations
      ? Math.max(...(teacherAnnotations as TeacherAnnotationItem[]).map((a) => a.stepIndex))
      : 0;
    const minStepsTarget = hasTeacherAnnotations
      ? Math.min(5, Math.max(3, maxAnnotatedStep + 1))
      : isTrueFalse
        ? Math.min(4, Math.max(3, options.length))
        : 3;
    const maxStepsTarget = Math.max(4, minStepsTarget);

    const imageInstruction = hasTeacherAnnotations
      ? [
          annotatedCanvasPart
            ? "Ảnh đính kèm ĐÃ BAO GỒM CÁC NÉT VẼ CHÚ THÍCH VECTOR DO GIÁO VIÊN ĐẶT TRỰC TIẾP TRÊN ẢNH ĐỀ GỐC."
            : "Giáo viên đã gắn các nét vẽ chú thích vector lên ảnh đề gốc.",
          "DANH SÁCH NÉT VẼ CỦA GIÁO VIÊN (BẮT BUỘC GIẢNG KHỚP 100%):",
          formatTeacherAnnotationsForPrompt(teacherAnnotations as TeacherAnnotationItem[]),
          `Hãy biên kịch ${minStepsTarget} nhịp giảng cô đọng (stepIndex từ 0 đến ${minStepsTarget - 1}) sao cho mỗi nhịp nhắc đúng các đường tiệm cận / hệ trục Oxy / điểm mà giáo viên đã gắn cho nhịp đó, để visualElements là mảng rỗng [], và viết diagramNote ngắn gọn dưới ảnh.`
        ].join("\n")
      : imageUrl
        ? visionImagePart
          ? "Ảnh gốc đề thi: ĐÃ ĐÍNH KÈM TRONG MESSAGE NÀY. Hãy đọc kỹ đồ thị/hình vẽ trên ảnh, viết diagramNote ngắn gọn dưới ảnh, và BẮT BUỘC để visualElements là mảng rỗng [] (giữ 100% ảnh gốc, không vẽ SVG đè lên ảnh)."
          : `Ảnh gốc đề thi (${imageUrl}): Không tải được ảnh, viết diagramNote ngắn gọn dựa trên dữ kiện đề bài và để visualElements là mảng rỗng [].`
        : "Ảnh gốc đề thi: KHÔNG CÓ (imageUrl rỗng). Nếu bài toán thuộc dạng Oxyz / phương hướng Đông-Tây-Nam-Bắc / cao độ / vận tốc / đồ thị hàm số / hình học / xác suất cây, BẮT BUỘC tự động sinh mảng visualElements (viewBox 0 0 360 280) rõ ràng, chuẩn tỷ lệ, bật dần theo drawAtStep (0, 1, 2...) kèm highlightDiagramIds và diagramNote ngắn gọn tương ứng từng bước!";

    const questionFormatInstruction = isTrueFalse
      ? "DẠNG CÂU HỎI: Trắc nghiệm ĐÚNG / SAI (a, b, c, d). BẮT BUỘC để crossedOptions rỗng [] ở mọi bước, và điền chính xác `statementVerdicts` ([{ key: \"a\", isTrue: true/false }, ...]) ngay tại bước chốt kết luận cho từng ý a, b, c, d."
      : "DẠNG CÂU HỎI: Trắc nghiệm 4 lựa chọn (A, B, C, D). Điền `crossedOptions` (VD: [\"C\", \"D\"]) tại bước loại đáp án nhiễu (không bao giờ điền đáp án đúng) và để `statementVerdicts` rỗng [].";

    const userPrompt = [
      `THÔNG TIN CÂU HỎI (${questionLabel}):`,
      `Đề bài gốc: ${promptHtml}`,
      `Các phương án:\n${optionsBlock}`,
      correctAnswer ? `Đáp án đúng: ${correctAnswer}` : "Đáp án đúng: (tự xác định chính xác)",
      questionFormatInstruction,
      imageInstruction,
      teacherSolution
        ? `LỜI GIẢI & MẸO CỦA GIÁO VIÊN (BẮT BUỘC BÁM SÁT 100%):\n${teacherSolution}`
        : "Lời giải giáo viên: Chưa có, hãy giải ngắn gọn, dễ hiểu theo tư duy thi trắc nghiệm THPT.",
      "",
      `Hãy xuất JSON gồm topicTag, visualElements (chỉ điền khi đề không có ảnh gốc và có thể minh họa trực quan) và ${minStepsTarget === maxStepsTarget ? minStepsTarget : `${minStepsTarget} đến ${maxStepsTarget}`} steps. CHỈ bọc công thức toán học trong $...$, KHÔNG bọc chữ tiếng Việt trong $. Viết speech cho tai nghe dễ hình dung không gian, giải thích lý do từng phép tính, nối liền mạch (có thể dùng <break time="0.3s"/> giữa các ý cần nhìn hình), phiên âm chuẩn từ mượn/số thập phân/đáp án D là "Đê", KHÔNG chào hỏi.`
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
        isTrueFalse,
        edgeVoiceName,
        rawSteps
      });

    const diagram = normalizeGeneratedDiagram(imageUrl, parsed?.visualElements);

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
      diagram,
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
