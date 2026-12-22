/**
 * Bộ giải mã công thức MathType (.docx OLE2 CFB / MTEF v5 & v3) và OMML sang LaTeX chuẩn KaTeX.
 *
 * Luồng xử lý OLE2 MathType:
 *   word/embeddings/oleObject*.bin
 *     -> CFB.read(uint8, { type: "array" })
 *     -> CFB.find(container, "Equation Native")
 *     -> đọc cbHdr (2 bytes LE của EQNOLEFILEHDR, thường = 28 bytes)
 *     -> cắt luồng MTEF từ content.subarray(cbHdr)
 *     -> giải mã Header & mọi Record MTEF v5 (và dự phòng MTEF v3/v2) sang LaTeX.
 */

import * as CFB from "cfb";

/* ------------------------------------------------------------------ */
/* 1. Bảng ánh xạ MTCode / Unicode & Symbol font 8-bit sang LaTeX      */
/* ------------------------------------------------------------------ */

export const MTCODE_TO_LATEX: Record<number, string> = {
  // Toán tử số học & dấu trừ chuẩn
  0x00b1: "\\pm ",
  0x2213: "\\mp ",
  0x00d7: "\\times ",
  0x00f7: "\\div ",
  0x00b7: "\\cdot ",
  0x2219: "\\cdot ",
  0x22c5: "\\cdot ",
  0x2212: "-",
  0x2013: "-",
  0x2014: "-",
  0x2218: "\\circ ",
  0x221e: "\\infty ",
  0x221a: "\\sqrt ",
  0x2202: "\\partial ",
  0x2207: "\\nabla ",
  0x2211: "\\sum ",
  0x220f: "\\prod ",
  0x2210: "\\coprod ",
  0x222b: "\\int ",
  0x222c: "\\iint ",
  0x222d: "\\iiint ",
  0x222e: "\\oint ",
  0x2026: "\\ldots ",
  0x22ef: "\\cdots ",
  0x22ee: "\\vdots ",
  0x22f1: "\\ddots ",

  // Quan hệ so sánh & logic
  0x2264: "\\le ",
  0x2a7d: "\\le ",
  0x2265: "\\ge ",
  0x2a7e: "\\ge ",
  0x2260: "\\ne ",
  0x2248: "\\approx ",
  0x2261: "\\equiv ",
  0x2262: "\\not\\equiv ",
  0x223c: "\\sim ",
  0x2243: "\\simeq ",
  0x2245: "\\cong ",
  0x221d: "\\propto ",
  0x226a: "\\ll ",
  0x226b: "\\gg ",
  0x2200: "\\forall ",
  0x2203: "\\exists ",
  0x2204: "\\nexists ",
  0x00ac: "\\neg ",
  0x2227: "\\land ",
  0x2228: "\\lor ",
  0x2234: "\\therefore ",
  0x2235: "\\because ",

  // Tập hợp & tập số
  0x2208: "\\in ",
  0x2209: "\\notin ",
  0x220b: "\\ni ",
  0x2282: "\\subset ",
  0x2283: "\\supset ",
  0x2284: "\\not\\subset ",
  0x2286: "\\subseteq ",
  0x2287: "\\supseteq ",
  0x222a: "\\cup ",
  0x2229: "\\cap ",
  0x2216: "\\setminus ",
  0x2205: "\\emptyset ",
  0x211d: "\\mathbb{R}",
  0x2115: "\\mathbb{N}",
  0x2124: "\\mathbb{Z}",
  0x211a: "\\mathbb{Q}",
  0x2102: "\\mathbb{C}",

  // Mũi tên & suy luận
  0x2192: "\\to ",
  0x2190: "\\leftarrow ",
  0x2194: "\\leftrightarrow ",
  0x2191: "\\uparrow ",
  0x2193: "\\downarrow ",
  0x2197: "\\nearrow ",
  0x2198: "\\searrow ",
  0x21a6: "\\mapsto ",
  0x21d2: "\\Rightarrow ",
  0x21d0: "\\Leftarrow ",
  0x21d4: "\\Leftrightarrow ",
  0x27f9: "\\Longrightarrow ",
  0x27fa: "\\Longleftrightarrow ",

  // Hình học & góc
  0x22a5: "\\perp ",
  0x2225: "\\parallel ",
  0x2226: "\\nparallel ",
  0x2220: "\\angle ",
  0x2221: "\\measuredangle ",
  0x2222: "\\sphericalangle ",
  0x25b3: "\\triangle ",
  0x2206: "\\Delta ",
  0x00b0: "^\\circ ",
  0x2032: "'",
  0x2033: "''",
  0x2034: "'''",
  0x02b9: "'",
  0x2019: "'",
  0x27e8: "\\langle ",
  0x27e9: "\\rangle ",
  0x2329: "\\langle ",
  0x232a: "\\rangle ",
  0x230a: "\\lfloor ",
  0x230b: "\\rfloor ",
  0x2308: "\\lceil ",
  0x2309: "\\rceil ",

  // Chữ cái Hy Lạp thường
  0x03b1: "\\alpha ",
  0x03b2: "\\beta ",
  0x03b3: "\\gamma ",
  0x03b4: "\\delta ",
  0x03b5: "\\varepsilon ",
  0x03f5: "\\epsilon ",
  0x03b6: "\\zeta ",
  0x03b7: "\\eta ",
  0x03b8: "\\theta ",
  0x03d1: "\\vartheta ",
  0x03b9: "\\iota ",
  0x03ba: "\\kappa ",
  0x03bb: "\\lambda ",
  0x03bc: "\\mu ",
  0x03bd: "\\nu ",
  0x03be: "\\xi ",
  0x03c0: "\\pi ",
  0x03d6: "\\varpi ",
  0x03c1: "\\rho ",
  0x03c3: "\\sigma ",
  0x03c2: "\\varsigma ",
  0x03c4: "\\tau ",
  0x03c5: "\\upsilon ",
  0x03c6: "\\varphi ",
  0x03d5: "\\phi ",
  0x03c7: "\\chi ",
  0x03c8: "\\psi ",
  0x03c9: "\\omega ",

  // Chữ cái Hy Lạp hoa
  0x0393: "\\Gamma ",
  0x0394: "\\Delta ",
  0x0398: "\\Theta ",
  0x039b: "\\Lambda ",
  0x039e: "\\Xi ",
  0x03a0: "\\Pi ",
  0x03a3: "\\Sigma ",
  0x03a5: "\\Upsilon ",
  0x03a6: "\\Phi ",
  0x03a8: "\\Psi ",
  0x03a9: "\\Omega ",

  // Khoảng trắng & Private Use Area đặc thù của MathType (MTCode PUA)
  0x00a0: " ",
  0x2009: "\\,",
  0x2002: "\\ ",
  0x2003: "\\quad ",
  0xef01: "",
  0xef02: "\\,",
  0xef03: "\\,",
  0xef04: "\\;",
  0xef05: "\\quad ",
  0xef06: "\\qquad ",
  0xeb01: "",
  0xeb02: "\\,",
  0xeb04: "\\;",
  0xeb05: "\\quad ",
  0xeb06: "\\qquad ",
  0xe90b: "\\angle ",
  0xe932: "\\perp ",
  0xe933: "\\parallel ",
  0xee07: "\\mathbb{R}",
  0xee08: "\\mathbb{N}",
  0xee09: "\\mathbb{Z}",
  0xee0a: "\\mathbb{Q}",
  0xee0b: "\\mathbb{C}"
};

/** Bảng ánh xạ vị trí 8-bit của font Symbol (dùng khi CHAR có cờ NO_MTCODE hoặc MTEF v3). */
const SYMBOL_FONT_8BIT_TO_LATEX: Record<number, string> = {
  0x22: "\\forall ",
  0x24: "\\exists ",
  0x27: "\\ni ",
  0x2a: "*",
  0x2b: "+",
  0x2d: "-",
  0x3c: "<",
  0x3d: "=",
  0x3e: ">",
  0x40: "\\cong ",
  0x44: "\\Delta ",
  0x46: "\\Phi ",
  0x47: "\\Gamma ",
  0x4a: "\\vartheta ",
  0x4c: "\\Lambda ",
  0x50: "\\Pi ",
  0x51: "\\Theta ",
  0x53: "\\Sigma ",
  0x55: "\\Upsilon ",
  0x57: "\\Omega ",
  0x58: "\\Xi ",
  0x59: "\\Psi ",
  0x5e: "\\perp ",
  0x61: "\\alpha ",
  0x62: "\\beta ",
  0x63: "\\chi ",
  0x64: "\\delta ",
  0x65: "\\varepsilon ",
  0x66: "\\varphi ",
  0x67: "\\gamma ",
  0x68: "\\eta ",
  0x69: "\\iota ",
  0x6a: "\\phi ",
  0x6b: "\\kappa ",
  0x6c: "\\lambda ",
  0x6d: "\\mu ",
  0x6e: "\\nu ",
  0x6f: "o",
  0x70: "\\pi ",
  0x71: "\\theta ",
  0x72: "\\rho ",
  0x73: "\\sigma ",
  0x74: "\\tau ",
  0x75: "\\upsilon ",
  0x76: "\\varpi ",
  0x77: "\\omega ",
  0x78: "\\xi ",
  0x79: "\\psi ",
  0x7a: "\\zeta ",
  0x7e: "\\sim ",
  0xa2: "'",
  0xa3: "\\le ",
  0xa4: "/",
  0xa5: "\\infty ",
  0xab: "\\leftrightarrow ",
  0xac: "\\leftarrow ",
  0xad: "\\uparrow ",
  0xae: "\\to ",
  0xaf: "\\downarrow ",
  0xb0: "^\\circ ",
  0xb1: "\\pm ",
  0xb2: "''",
  0xb3: "\\ge ",
  0xb4: "\\times ",
  0xb5: "\\propto ",
  0xb6: "\\partial ",
  0xb7: "\\cdot ",
  0xb8: "\\div ",
  0xb9: "\\ne ",
  0xba: "\\equiv ",
  0xbb: "\\approx ",
  0xbc: "\\ldots ",
  0xc6: "\\emptyset ",
  0xc7: "\\cap ",
  0xc8: "\\cup ",
  0xc9: "\\supset ",
  0xca: "\\supseteq ",
  0xcb: "\\not\\subset ",
  0xcc: "\\subset ",
  0xcd: "\\subseteq ",
  0xce: "\\in ",
  0xcf: "\\notin ",
  0xd0: "\\angle ",
  0xd1: "\\nabla ",
  0xd5: "\\prod ",
  0xd6: "\\sqrt ",
  0xd7: "\\cdot ",
  0xd8: "\\neg ",
  0xd9: "\\land ",
  0xda: "\\lor ",
  0xdb: "\\Leftrightarrow ",
  0xdc: "\\Leftarrow ",
  0xde: "\\Rightarrow ",
  0xe1: "\\langle ",
  0xe5: "\\sum ",
  0xf1: "\\rangle ",
  0xf2: "\\int "
};

/** Bảng ánh xạ vị trí 8-bit của font MT Extra (dấu chấm, suy ra, song song...). */
const MTEXTRA_FONT_8BIT_TO_LATEX: Record<number, string> = {
  0x23: "\\parallel ",
  0x4c: "\\ldots ",
  0x63: "\\cdots ",
  0x64: "\\ddots ",
  0x6c: "\\ell ",
  0x6d: "\\mp ",
  0x76: "\\vdots ",
  0x77: "\\widehat "
};

const KNOWN_MATH_FUNCTIONS = new Set([
  "sin",
  "cos",
  "tan",
  "cot",
  "sec",
  "csc",
  "arcsin",
  "arccos",
  "arctan",
  "sinh",
  "cosh",
  "tanh",
  "log",
  "ln",
  "lg",
  "lim",
  "exp",
  "max",
  "min",
  "sup",
  "inf",
  "det",
  "gcd"
]);

/* ------------------------------------------------------------------ */
/* 2. Kiểm duyệt đầu ra LaTeX sạch                                     */
/* ------------------------------------------------------------------ */

export function isCleanLatex(latex: string): boolean {
  if (!latex || typeof latex !== "string") return false;
  const trimmed = latex.trim();
  if (trimmed.length < 1) return false;

  const inner =
    trimmed.startsWith("$$") && trimmed.endsWith("$$")
      ? trimmed.slice(2, -2).trim()
      : trimmed.startsWith("$") && trimmed.endsWith("$")
        ? trimmed.slice(1, -1).trim()
        : trimmed;

  if (!inner) return false;

  if (
    inner === "()" ||
    inner === "[]" ||
    inner === "{}" ||
    inner === "\\left(\\right)" ||
    inner === "\\left[\\right]" ||
    inner === "\\left\\{\\right\\}" ||
    inner === "$$"
  ) {
    return false;
  }

  if (
    /MathType|DSMT|WinAllBasic|Courier|MTExtra|CompObj|OleObject|Times New Roman|Word\.Document|Equation Native/i.test(
      inner
    )
  ) {
    return false;
  }

  for (let i = 0; i < inner.length; i++) {
    const code = inner.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3040 && code <= 0x30ff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xe000 && code <= 0xf8ff) ||
      (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d)
    ) {
      return false;
    }
  }

  return true;
}

/* ------------------------------------------------------------------ */
/* 3. Hằng số đặc tả MTEF v5 (Design Science / Wiris)                  */
/* ------------------------------------------------------------------ */

// Record Types (MTEF v5 dùng nguyên byte tag, KHÔNG mask & 0x0f)
const REC_END = 0;
const REC_LINE = 1;
const REC_CHAR = 2;
const REC_TMPL = 3;
const REC_PILE = 4;
const REC_MATRIX = 5;
const REC_EMBELL = 6;
const REC_RULER = 7;
const REC_FONT_STYLE_DEF = 8;
const REC_SIZE = 9;
const REC_FULL = 10;
const REC_SUB = 11;
const REC_SUB2 = 12;
const REC_SYM = 13;
const REC_SUBSYM = 14;
const REC_COLOR = 15;
const REC_COLOR_DEF = 16;
const REC_FONT_DEF = 17;
const REC_EQN_PREFS = 18;
const REC_ENCODING_DEF = 19;
const REC_FUTURE = 100;

// Option bitflags (MTEF v5)
const OPT_NUDGE = 0x08;

// LINE / PILE options
const OPT_LINE_NULL = 0x01;
const OPT_LP_RULER = 0x02;
const OPT_LINE_LSPACE = 0x04;

// CHAR options (chuẩn MTEF v5: 0x01=EMBELL, 0x02=FUNC_START, 0x04=CHAR_8, 0x08=NUDGE, 0x10=CHAR_16, 0x20=NO_MTCODE)
const OPT_CHAR_EMBELL = 0x01;
const OPT_CHAR_FUNC_START = 0x02;
const OPT_CHAR_ENC_CHAR_8 = 0x04;
const OPT_CHAR_ENC_CHAR_16 = 0x10;
const OPT_CHAR_ENC_NO_MTCODE = 0x20;

// COLOR_DEF options
const OPT_COLOR_CMYK = 0x01;
const OPT_COLOR_NAME = 0x04;

// Template Selectors (chuẩn bảng selector MTEF v5: 0..40)
const TM_ANGLE = 0;
const TM_PAREN = 1;
const TM_BRACE = 2;
const TM_BRACK = 3;
const TM_BAR = 4;
const TM_DBAR = 5;
const TM_FLOOR = 6;
const TM_CEILING = 7;
const TM_LBLB = 8;
const TM_RBRB = 9;
const TM_ROOT = 10;
const TM_FRACT = 11;
const TM_UBAR = 12;
const TM_OBAR = 13;
const TM_ARROW = 14;
const TM_INTEG = 15;
const TM_SUM = 16;
const TM_PROD = 17;
const TM_COPROD = 18;
const TM_UNION = 19;
const TM_INTER = 20;
const TM_INTOP = 21;
const TM_SUMOP = 22;
const TM_LIM = 23;
const TM_HBRACE = 24;
const TM_HBRACK = 25;
const TM_LDIV = 26;
const TM_SUB = 27;
const TM_SUP = 28;
const TM_SUBSUP = 29;
const TM_DIRAC = 30;
const TM_VEC = 31;
const TM_TILDE = 32;
const TM_HAT = 33;
const TM_ARC = 34;
const TM_JSTATUS = 35;
const TM_STRIKE = 36;
const TM_BOX = 37;
const TM_RBLB = 38;
const TM_LBRP = 39;
const TM_LPRB = 40;

// Template variation flags (chuẩn MTEF v5)
const TV_FENCE_L = 0x0001;
const TV_FENCE_R = 0x0002;
const TV_ROOT_NTH = 0x0001;
const TV_FR_SLASH = 0x0002;
const TV_BO_LOWER = 0x0010;
const TV_BO_UPPER = 0x0020;
const TV_INT_2 = 0x0002;
const TV_INT_3 = 0x0003;
const TV_INT_LOOP_MASK = 0x000c;
const TV_HB_TOP = 0x0001;
const TV_AR_TOP = 0x0004;
const TV_AR_BOTTOM = 0x0008;
const TV_AR_LEFT = 0x0010;
const TV_AR_RIGHT = 0x0020;
const TV_VE_LEFT = 0x0001;
const TV_VE_RIGHT = 0x0002;
const TV_VE_UNDER = 0x0004;

// Embellishments (EMBELL = 6)
const EMB_1DOT = 2;
const EMB_2DOT = 3;
const EMB_3DOT = 4;
const EMB_1PRIME = 5;
const EMB_2PRIME = 6;
const EMB_BPRIME = 7;
const EMB_TILDE = 8;
const EMB_HAT = 9;
const EMB_NOT = 10;
const EMB_RARROW = 11;
const EMB_LARROW = 12;
const EMB_BARROW = 13;
const EMB_R1ARROW = 14;
const EMB_L1ARROW = 15;
const EMB_OBAR = 17;
const EMB_3PRIME = 18;
const EMB_FROWN = 19;
const EMB_SMILE = 20;
const EMB_U_OBAR = 28;

/* ------------------------------------------------------------------ */
/* 4. Binary Reader an toàn cho luồng byte MTEF                        */
/* ------------------------------------------------------------------ */

class MtefBinaryReader {
  private readonly data: Uint8Array;
  public pos: number = 0;

  constructor(data: Uint8Array, offset: number = 0) {
    this.data = data;
    this.pos = Math.max(0, Math.min(offset, data.length));
  }

  get length(): number {
    return this.data.length;
  }

  hasMore(): boolean {
    return this.pos < this.data.length;
  }

  peekByte(): number {
    return this.pos < this.data.length ? this.data[this.pos] : 0;
  }

  readByte(): number {
    return this.pos < this.data.length ? this.data[this.pos++] : 0;
  }

  readUint16LE(): number {
    if (this.pos + 2 > this.data.length) {
      this.pos = this.data.length;
      return 0;
    }
    const val = this.data[this.pos] | (this.data[this.pos + 1] << 8);
    this.pos += 2;
    return val;
  }

  /** MTEF unsigned integer: 1 byte nếu < 255; nếu == 255 đọc thêm uint16 LE. */
  readUnsignedInt(): number {
    const b = this.readByte();
    if (b < 0xff) return b;
    return this.readUint16LE();
  }

  /** MTEF nudge (khi bit OPT_NUDGE = 0x08 được bật): 2 bytes, hoặc 6 bytes nếu (128, 128). */
  skipNudge(): void {
    const b1 = this.readByte();
    const b2 = this.readByte();
    if (b1 === 128 && b2 === 128) {
      this.skip(4);
    }
  }

  skip(n: number): void {
    if (n <= 0) return;
    this.pos = Math.min(this.data.length, this.pos + n);
  }

  readNullTerminatedString(maxLen: number = 256): string {
    const bytes: number[] = [];
    let guard = 0;
    while (this.hasMore() && guard < maxLen) {
      const b = this.readByte();
      guard += 1;
      if (b === 0) break;
      bytes.push(b);
    }
    return String.fromCharCode(...bytes);
  }

  /** Đọc mảng dimension nibble trong EQN_PREFS (mỗi phần tử kết thúc bởi nibble 0x0f). */
  skipDimensionArray(): void {
    const count = this.readByte();
    let parsed = 0;
    let safety = 0;
    const maxBytes = Math.min(this.data.length - this.pos + 1, 2048);

    while (parsed < count && this.hasMore() && safety < maxBytes) {
      const b = this.readByte();
      safety += 1;
      const hi = (b >> 4) & 0x0f;
      const lo = b & 0x0f;
      if (hi === 0x0f) {
        parsed += 1;
        if (parsed >= count) break;
      }
      if (lo === 0x0f) {
        parsed += 1;
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/* 5. Biểu diễn node trung gian để xử lý PILE / MATRIX / TMPL chuẩn    */
/* ------------------------------------------------------------------ */

interface ParsedSlot {
  kind: "line" | "pile" | "matrix" | "other";
  latex: string;
  isNull?: boolean;
  pileLines?: string[];
  matrixRows?: string[][];
}

function isSingleVisualChar(expr: string): boolean {
  const t = expr.trim();
  if (!t) return true;
  if (t.length === 1) return true;
  // Một lệnh Hy Lạp đơn lẻ (VD: \alpha, \omega) vẫn xem như 1 ký tự
  return /^\\[a-zA-Z]+$/.test(t);
}

function applyEmbellishments(base: string, embells: number[]): string {
  let out = base;
  if (embells.length === 0) return out;

  // Đếm các dấu phẩy đạo hàm liên tiếp trước, sau đó bọc các dấu mũ/vectơ/gạch đầu
  let primes = 0;
  const accents: number[] = [];
  for (const e of embells) {
    if (e === EMB_1PRIME) primes += 1;
    else if (e === EMB_2PRIME) primes += 2;
    else if (e === EMB_3PRIME) primes += 3;
    else accents.push(e);
  }

  for (const e of accents) {
    switch (e) {
      case EMB_1DOT:
        out = `\\dot{${out}}`;
        break;
      case EMB_2DOT:
        out = `\\ddot{${out}}`;
        break;
      case EMB_3DOT:
        out = `\\dddot{${out}}`;
        break;
      case EMB_TILDE:
        out = `\\tilde{${out}}`;
        break;
      case EMB_HAT:
        out = `\\hat{${out}}`;
        break;
      case EMB_NOT:
        out = `\\not ${out}`;
        break;
      case EMB_RARROW:
      case EMB_R1ARROW:
        out = isSingleVisualChar(out) ? `\\vec{${out}}` : `\\overrightarrow{${out}}`;
        break;
      case EMB_LARROW:
      case EMB_L1ARROW:
        out = `\\overleftarrow{${out}}`;
        break;
      case EMB_BARROW:
        out = `\\overleftrightarrow{${out}}`;
        break;
      case EMB_OBAR:
        out = `\\overline{${out}}`;
        break;
      case EMB_U_OBAR:
        out = `\\underline{${out}}`;
        break;
      case EMB_FROWN:
        out = `\\overset{\\frown}{${out}}`;
        break;
      case EMB_SMILE:
        out = `\\overset{\\smile}{${out}}`;
        break;
      case EMB_BPRIME:
        out = `\`${out}`;
        break;
      default:
        break;
    }
  }

  if (primes === 1) out += "'";
  else if (primes === 2) out += "''";
  else if (primes >= 3) out += "'''";

  return out;
}

function decodeCharCode(
  mtcode: number,
  fontPos: number,
  typeface: number,
  fontTable: string[]
): string {
  // Ưu tiên MTCode 16-bit chuẩn MTEF v5
  if (mtcode > 0) {
    if (mtcode in MTCODE_TO_LATEX) {
      return MTCODE_TO_LATEX[mtcode];
    }
    if (mtcode >= 0x20 && mtcode <= 0x7e) {
      const ch = String.fromCharCode(mtcode);
      if (ch === "{") return "\\{";
      if (ch === "}") return "\\}";
      if (ch === "%") return "\\%";
      if (ch === "#") return "\\#";
      if (ch === "$") return "\\$";
      if (ch === "&") return "\\&";
      if (ch === "_") return "\\_";
      if (ch === "\\") return "\\backslash ";
      return ch;
    }
    // Ký tự tiếng Việt hoặc Unicode mở rộng hợp lệ (không phải PUA / CJK)
    if (mtcode >= 0x00c0 && mtcode <= 0x1eff) {
      return String.fromCharCode(mtcode);
    }
  }

  // Fallback theo font position 8-bit / 16-bit (khi cờ NO_MTCODE = 0x20 bật hoặc MTEF v3)
  if (fontPos > 0) {
    const fontName =
      typeface < 0 ? (fontTable[-typeface - 1] || "").toLowerCase() : "";
    const isSymbolFont =
      fontName.includes("symbol") ||
      typeface === 4 || // fnLCGREEK
      typeface === 5 || // fnUCGREEK
      typeface === 6;   // fnSYMBOL
    const isMtExtra =
      fontName.includes("mt extra") || fontName.includes("mtextra") || typeface === 11;

    if (isMtExtra && fontPos in MTEXTRA_FONT_8BIT_TO_LATEX) {
      return MTEXTRA_FONT_8BIT_TO_LATEX[fontPos];
    }
    if (isSymbolFont && fontPos in SYMBOL_FONT_8BIT_TO_LATEX) {
      return SYMBOL_FONT_8BIT_TO_LATEX[fontPos];
    }
    if (fontPos in MTCODE_TO_LATEX) {
      return MTCODE_TO_LATEX[fontPos];
    }
    if (fontPos >= 0x20 && fontPos <= 0x7e) {
      const ch = String.fromCharCode(fontPos);
      if (ch === "{") return "\\{";
      if (ch === "}") return "\\}";
      return ch;
    }
  }

  return "";
}

function normalizeFunctionToken(raw: string): string {
  const t = raw.trim();
  if (!t) return "";
  if (t.startsWith("\\")) return t;
  const lower = t.toLowerCase();
  if (KNOWN_MATH_FUNCTIONS.has(lower)) {
    return `\\${lower}`;
  }
  return t;
}

function postProcessLatex(raw: string): string {
  let s = raw.trim();
  if (!s) return "";

  // Chuẩn hóa tên hàm quen thuộc khi nằm dạng chữ rời (VD: "2sin x", "cos x", "lim_{...}", "log_2 x")
  s = s.replace(
    /(?<![\\a-zA-Z])(arcsin|arccos|arctan|sinh|cosh|tanh|sin|cos|tan|cot|sec|csc|log|ln|lim|max|min|exp|det)(?![a-zA-Z])/g,
    (match, fn: string, offset: number, full: string) => {
      const next = full[offset + match.length] || "";
      return next && /[a-zA-Z0-9]/.test(next) ? `\\${fn} ` : `\\${fn}`;
    }
  );

  // Loại bỏ khoảng trắng thừa trước chỉ số/mũ/phẩy đạo hàm
  s = s
    .replace(/\s+([_^'])/g, "$1")
    .replace(/\\left\(\s*\\right\)/g, "")
    .replace(/\\left\[\s*\\right\]/g, "")
    .replace(/\\left\\\{\s*\\right\\\}/g, "")
    .replace(/\{\s*\}\s*([_^])/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .trim();

  return s;
}

/* ------------------------------------------------------------------ */
/* 6. Bộ giải mã MTEF v5 đầy đủ (chuẩn đặc tả Wiris / Design Science)  */
/* ------------------------------------------------------------------ */

class Mtef5Parser {
  private readonly r: MtefBinaryReader;
  private readonly fontTable: string[] = [];
  private depth: number = 0;
  private readonly maxDepth: number = 64;

  constructor(data: Uint8Array, offset: number) {
    this.r = new MtefBinaryReader(data, offset);
  }

  public parse(): string {
    const parts: string[] = [];
    let guard = 0;
    const maxRecords = 8192;

    while (this.r.hasMore() && guard < maxRecords) {
      guard += 1;
      const tag = this.r.readByte();
      if (tag === REC_END) break;

      const parsed = this.parseRecord(tag);
      if (parsed && parsed.latex) {
        parts.push(parsed.latex);
      }
    }

    return postProcessLatex(parts.join(""));
  }

  private skipRulerPayload(): void {
    const nStops = this.r.readByte();
    // Mỗi tab stop: 1 byte tabType + 2 bytes tabOffset (LE)
    this.r.skip(nStops * 3);
  }

  private skipMetadataRecord(tag: number): boolean {
    if (tag === REC_RULER) {
      this.skipRulerPayload();
      return true;
    }
    if (tag === REC_FONT_STYLE_DEF) {
      this.r.readUnsignedInt(); // font_def_index
      this.r.readByte(); // char_style
      return true;
    }
    if (tag === REC_SIZE) {
      const b = this.r.readByte();
      if (b === 101) {
        this.r.readUint16LE(); // explicit point size
      } else if (b === 100) {
        this.r.readByte(); // lsize
        this.r.readUint16LE(); // large dsize
      } else {
        this.r.readByte(); // small dsize
      }
      return true;
    }
    if (
      tag === REC_FULL ||
      tag === REC_SUB ||
      tag === REC_SUB2 ||
      tag === REC_SYM ||
      tag === REC_SUBSYM
    ) {
      // 0 payload bytes
      return true;
    }
    if (tag === REC_COLOR) {
      this.r.readUnsignedInt(); // color_def_index
      return true;
    }
    if (tag === REC_COLOR_DEF) {
      const opts = this.r.readByte();
      const compCount = opts & OPT_COLOR_CMYK ? 4 : 3;
      this.r.skip(compCount * 2);
      if (opts & OPT_COLOR_NAME) {
        this.r.readNullTerminatedString();
      }
      return true;
    }
    if (tag === REC_FONT_DEF) {
      this.r.readUnsignedInt(); // enc_def_index
      const fontName = this.r.readNullTerminatedString();
      this.fontTable.push(fontName);
      return true;
    }
    if (tag === REC_EQN_PREFS) {
      this.r.readByte(); // options
      this.r.skipDimensionArray(); // sizes
      this.r.skipDimensionArray(); // spaces
      const styleCount = this.r.readByte();
      for (let i = 0; i < styleCount && this.r.hasMore(); i++) {
        const c = this.r.readByte();
        if (c !== 0) {
          this.r.readByte();
        }
      }
      return true;
    }
    if (tag === REC_ENCODING_DEF) {
      this.r.readNullTerminatedString();
      return true;
    }
    if (tag >= REC_FUTURE) {
      const byteLen = this.r.readUnsignedInt();
      this.r.skip(byteLen);
      return true;
    }
    return false;
  }

  private parseRecord(tag: number): ParsedSlot | null {
    if (this.depth > this.maxDepth) return null;
    if (this.skipMetadataRecord(tag)) return null;

    this.depth += 1;
    try {
      switch (tag) {
        case REC_LINE:
          return this.parseLine();
        case REC_CHAR:
          return { kind: "other", latex: this.parseChar() };
        case REC_TMPL:
          return { kind: "other", latex: this.parseTemplate() };
        case REC_PILE:
          return this.parsePile();
        case REC_MATRIX:
          return this.parseMatrix();
        case REC_EMBELL:
          return { kind: "other", latex: this.parseStandaloneEmbell() };
        default:
          return null;
      }
    } finally {
      this.depth -= 1;
    }
  }

  private parseLine(): ParsedSlot {
    const opts = this.r.readByte();
    if (opts & OPT_NUDGE) this.r.skipNudge();
    if (opts & OPT_LINE_LSPACE) this.r.readUint16LE();
    if ((opts & OPT_LP_RULER) && this.r.peekByte() === REC_RULER) {
      this.r.readByte();
      this.skipRulerPayload();
    }

    // Dòng rỗng (mtefOPT_LINE_NULL): KHÔNG có object list và KHÔNG có byte END
    if (opts & OPT_LINE_NULL) {
      return { kind: "line", latex: "", isNull: true };
    }

    const parts: string[] = [];
    const nonEmptyChildren: ParsedSlot[] = [];
    let guard = 0;
    while (this.r.hasMore() && guard < 4096) {
      guard += 1;
      const tag = this.r.readByte();
      if (tag === REC_END) break;
      const sub = this.parseRecord(tag);
      if (sub && sub.latex) {
        parts.push(sub.latex);
        nonEmptyChildren.push(sub);
      }
    }

    // Nếu LINE chỉ bọc duy nhất 1 PILE hoặc MATRIX bên trong (thường gặp trong hệ phương trình MathType 6/7),
    // truyền trực tiếp cấu trúc pileLines / matrixRows lên cho TMPL bao ngoài xử lý \begin{cases} / \begin{pmatrix}.
    if (
      nonEmptyChildren.length === 1 &&
      (nonEmptyChildren[0].kind === "pile" || nonEmptyChildren[0].kind === "matrix")
    ) {
      return nonEmptyChildren[0];
    }

    return { kind: "line", latex: parts.join("") };
  }

  private parseChar(): string {
    const opts = this.r.readByte();
    if (opts & OPT_NUDGE) this.r.skipNudge();

    const typeface = this.r.readUnsignedInt() - 128;

    let mtcode = 0;
    if ((opts & OPT_CHAR_ENC_NO_MTCODE) === 0) {
      mtcode = this.r.readUint16LE();
    }

    let fontPos = 0;
    if (opts & OPT_CHAR_ENC_CHAR_8) {
      fontPos = this.r.readByte();
    } else if (opts & OPT_CHAR_ENC_CHAR_16) {
      fontPos = this.r.readUint16LE();
    }

    const embells: number[] = [];
    if (opts & OPT_CHAR_EMBELL) {
      let guard = 0;
      while (this.r.hasMore() && guard < 64) {
        guard += 1;
        const eTag = this.r.readByte();
        if (eTag === REC_END) break;
        if (eTag === REC_EMBELL) {
          const eOpts = this.r.readByte();
          if (eOpts & OPT_NUDGE) this.r.skipNudge();
          embells.push(this.r.readByte());
        } else {
          this.skipMetadataRecord(eTag);
        }
      }
    }

    // Cờ OPT_CHAR_FUNC_START (0x02) không có thêm byte payload
    void OPT_CHAR_FUNC_START;

    const base = decodeCharCode(mtcode, fontPos, typeface, this.fontTable);
    if (!base) return "";
    return applyEmbellishments(base, embells);
  }

  private parseStandaloneEmbell(): string {
    const opts = this.r.readByte();
    if (opts & OPT_NUDGE) this.r.skipNudge();
    const emb = this.r.readByte();
    if (emb === EMB_1PRIME) return "'";
    if (emb === EMB_2PRIME) return "''";
    if (emb === EMB_3PRIME) return "'''";
    return "";
  }

  private parsePile(): ParsedSlot {
    const opts = this.r.readByte();
    if (opts & OPT_NUDGE) this.r.skipNudge();
    this.r.readByte(); // halign
    this.r.readByte(); // valign
    if ((opts & OPT_LP_RULER) && this.r.peekByte() === REC_RULER) {
      this.r.readByte();
      this.skipRulerPayload();
    }

    const lines: string[] = [];
    let guard = 0;
    while (this.r.hasMore() && guard < 512) {
      guard += 1;
      const tag = this.r.readByte();
      if (tag === REC_END) break;
      const sub = this.parseRecord(tag);
      if (sub && sub.kind === "line") {
        lines.push(sub.latex.trim());
      } else if (sub && sub.latex) {
        lines.push(sub.latex.trim());
      }
    }

    const nonEmpty = lines.filter((l) => l.length > 0);
    const body = (nonEmpty.length > 0 ? nonEmpty : lines).join(" \\\\ ");
    const latex =
      nonEmpty.length > 1 ? `\\begin{aligned} ${body} \\end{aligned}` : body;

    return {
      kind: "pile",
      latex,
      pileLines: nonEmpty.length > 0 ? nonEmpty : lines
    };
  }

  private parseMatrix(): ParsedSlot {
    const opts = this.r.readByte();
    if (opts & OPT_NUDGE) this.r.skipNudge();
    this.r.readByte(); // valign
    this.r.readByte(); // h_just
    this.r.readByte(); // v_just
    const rows = this.r.readByte();
    const cols = this.r.readByte();

    // Bỏ qua partition lines: 2 bits cho mỗi đường ngăn (rows + 1) và (cols + 1), làm tròn lên byte
    const rowPartBytes = Math.ceil((rows + 1) / 4);
    const colPartBytes = Math.ceil((cols + 1) / 4);
    this.r.skip(rowPartBytes + colPartBytes);

    const cells: string[] = [];
    let guard = 0;
    while (this.r.hasMore() && guard < 2048) {
      guard += 1;
      const tag = this.r.readByte();
      if (tag === REC_END) break;
      const sub = this.parseRecord(tag);
      if (sub && (sub.kind === "line" || sub.kind === "pile" || sub.kind === "matrix")) {
        cells.push(sub.latex.trim());
      } else if (sub && sub.latex) {
        cells.push(sub.latex.trim());
      }
    }

    const safeCols = Math.max(1, cols);
    const safeRows = Math.max(1, rows || Math.ceil(cells.length / safeCols));
    const matrixRows: string[][] = [];

    for (let rIdx = 0; rIdx < safeRows; rIdx++) {
      const row: string[] = [];
      for (let cIdx = 0; cIdx < safeCols; cIdx++) {
        row.push(cells[rIdx * safeCols + cIdx] ?? "");
      }
      matrixRows.push(row);
    }

    const latexBody = matrixRows.map((row) => row.join(" & ")).join(" \\\\ ");
    return {
      kind: "matrix",
      latex: `\\begin{matrix} ${latexBody} \\end{matrix}`,
      matrixRows
    };
  }

  private parseTemplate(): string {
    const opts = this.r.readByte();
    if (opts & OPT_NUDGE) this.r.skipNudge();

    const selector = this.r.readByte();

    // Đọc variation chuẩn MTEF v5: 1 byte nếu bit 0x80 == 0, 2 bytes nếu bit 0x80 == 1
    const var1 = this.r.readByte();
    let variation = var1;
    if (var1 & 0x80) {
      const var2 = this.r.readByte();
      variation = (var1 & 0x7f) | (var2 << 8);
    }

    // Đọc 1 byte template_options
    this.r.readByte();

    // Tách riêng slot cấu trúc (LINE / PILE / MATRIX) khỏi ký tự khung/toán tử (CHAR) mà MathType nhúng kèm
    const slots: ParsedSlot[] = [];
    const embeddedChars: string[] = [];
    let guard = 0;

    while (this.r.hasMore() && guard < 512) {
      guard += 1;
      const tag = this.r.readByte();
      if (tag === REC_END) break;
      if (this.skipMetadataRecord(tag)) continue;

      if (tag === REC_CHAR) {
        const ch = this.parseChar();
        if (ch) embeddedChars.push(ch);
      } else {
        const sub = this.parseRecord(tag);
        if (sub) slots.push(sub);
      }
    }

    return this.formatTemplate(selector, variation, slots, embeddedChars);
  }

  private formatFence(
    leftDelim: string,
    rightDelim: string,
    variation: number,
    slot?: ParsedSlot,
    selector?: number
  ): string {
    const inner = slot?.latex?.trim() || "";
    const hasLeft = (variation & TV_FENCE_L) !== 0 || (variation & (TV_FENCE_L | TV_FENCE_R)) === 0;
    const hasRight = (variation & TV_FENCE_R) !== 0 || (variation & (TV_FENCE_L | TV_FENCE_R)) === 0;
    const leftOnly = (variation & (TV_FENCE_L | TV_FENCE_R)) === TV_FENCE_L;

    // Ngoặc nhọn 1 bên trái + PILE / MATRIX -> hệ phương trình \begin{cases}...\end{cases}
    if (selector === TM_BRACE && leftOnly && slot) {
      if (slot.kind === "pile" && slot.pileLines && slot.pileLines.length > 0) {
        return `\\begin{cases} ${slot.pileLines.join(" \\\\ ")} \\end{cases}`;
      }
      if (slot.kind === "matrix" && slot.matrixRows && slot.matrixRows.length > 0) {
        const rowsStr = slot.matrixRows.map((row) => row.join(" & ")).join(" \\\\ ");
        return `\\begin{cases} ${rowsStr} \\end{cases}`;
      }
    }

    // Ngoặc vuông 1 bên trái + PILE / MATRIX -> tuyển (hoặc) \left[\begin{aligned}...\end{aligned}\right.
    if (selector === TM_BRACK && leftOnly && slot) {
      if (slot.kind === "pile" && slot.pileLines && slot.pileLines.length > 0) {
        return `\\left[\\begin{aligned} ${slot.pileLines.join(" \\\\ ")} \\end{aligned}\\right.`;
      }
      if (slot.kind === "matrix" && slot.matrixRows && slot.matrixRows.length > 0) {
        const rowsStr = slot.matrixRows.map((row) => row.join(" & ")).join(" \\\\ ");
        return `\\left[\\begin{aligned} ${rowsStr} \\end{aligned}\\right.`;
      }
    }

    // Ma trận đặt trong ngoặc tròn / vuông / trị tuyệt đối
    if (slot?.kind === "matrix" && slot.matrixRows && hasLeft && hasRight) {
      const body = slot.matrixRows.map((row) => row.join(" & ")).join(" \\\\ ");
      if (selector === TM_PAREN) return `\\begin{pmatrix} ${body} \\end{pmatrix}`;
      if (selector === TM_BRACK) return `\\begin{bmatrix} ${body} \\end{bmatrix}`;
      if (selector === TM_BAR) return `\\begin{vmatrix} ${body} \\end{vmatrix}`;
      if (selector === TM_DBAR) return `\\begin{Vmatrix} ${body} \\end{Vmatrix}`;
      if (selector === TM_BRACE) return `\\begin{Bmatrix} ${body} \\end{Bmatrix}`;
    }

    const l = hasLeft ? `\\left${leftDelim}` : "\\left.";
    const r = hasRight ? `\\right${rightDelim}` : "\\right.";
    return `${l}${inner}${r}`;
  }

  private formatBigOperator(
    opLatex: string,
    variation: number,
    slots: ParsedSlot[],
    isIntegral: boolean = false
  ): string {
    const main = slots[0]?.latex?.trim() || "";
    const hasLower = isIntegral
      ? (variation & TV_BO_LOWER) !== 0
      : (variation & TV_BO_LOWER) !== 0 || (variation & 0x0001) !== 0;
    const hasUpper = isIntegral
      ? (variation & TV_BO_UPPER) !== 0
      : (variation & TV_BO_UPPER) !== 0 || (variation & 0x0002) !== 0;

    let lower = "";
    let upper = "";
    if (slots.length >= 3) {
      lower = slots[1]?.latex?.trim() || "";
      upper = slots[2]?.latex?.trim() || "";
    } else if (slots.length === 2) {
      const s1 = slots[1]?.latex?.trim() || "";
      if (hasUpper && !hasLower) upper = s1;
      else lower = s1;
    }

    let out = opLatex;
    if (lower) out += `_{${lower}}`;
    if (upper) out += `^{${upper}}`;
    if (main) out += ` ${main}`;
    else out += " ";
    return out;
  }

  private formatTemplate(
    selector: number,
    variation: number,
    slots: ParsedSlot[],
    embeddedChars: string[]
  ): string {
    const s0 = slots[0]?.latex?.trim() || "";
    const s1 = slots[1]?.latex?.trim() || "";
    const s2 = slots[2]?.latex?.trim() || "";

    switch (selector) {
      // Ngoặc & dấu giá trị tuyệt đối
      case TM_ANGLE:
        return this.formatFence("\\langle ", "\\rangle ", variation, slots[0], selector);
      case TM_PAREN:
        return this.formatFence("(", ")", variation, slots[0], selector);
      case TM_BRACE:
        return this.formatFence("\\{", "\\}", variation, slots[0], selector);
      case TM_BRACK:
        return this.formatFence("[", "]", variation, slots[0], selector);
      case TM_BAR:
        return this.formatFence("|", "|", variation, slots[0], selector);
      case TM_DBAR:
        return this.formatFence("\\|", "\\|", variation, slots[0], selector);
      case TM_FLOOR:
        return this.formatFence("\\lfloor ", "\\rfloor ", variation, slots[0], selector);
      case TM_CEILING:
        return this.formatFence("\\lceil ", "\\rceil ", variation, slots[0], selector);
      case TM_LBLB:
        return `\\left[${s0}\\right[`;
      case TM_RBRB:
        return `\\left]${s0}\\right]`;
      case TM_RBLB:
        return `\\left]${s0}\\right[`;
      case TM_LBRP:
        return `\\left[${s0}\\right)`;
      case TM_LPRB:
        return `\\left(${s0}\\right]`;

      // Căn bậc 2 / bậc n (MTEF v5: slot 0 = biểu thức dưới căn, slot 1 = bậc căn)
      case TM_ROOT: {
        if (((variation & TV_ROOT_NTH) !== 0 || Boolean(s1)) && s1) {
          return `\\sqrt[${s1}]{${s0}}`;
        }
        return `\\sqrt{${s0}}`;
      }

      // Phân số
      case TM_FRACT: {
        if (variation & TV_FR_SLASH) {
          return `${s0}/${s1}`;
        }
        return `\\frac{${s0}}{${s1}}`;
      }

      // Gạch chân & Gạch đầu
      case TM_UBAR:
        return `\\underline{${s0}}`;
      case TM_OBAR:
        return `\\overline{${s0}}`;

      // Mũi tên có chữ trên/dưới
      case TM_ARROW: {
        const hasTop = (variation & TV_AR_TOP) !== 0;
        const hasBot = (variation & TV_AR_BOTTOM) !== 0;
        const isLeft = (variation & TV_AR_LEFT) !== 0;
        const isRight = (variation & TV_AR_RIGHT) !== 0;
        const top = hasTop ? s0 : "";
        const bot = hasTop ? (hasBot ? s1 : "") : hasBot ? s0 : "";
        const cmd =
          isLeft && isRight
            ? "\\xleftrightarrow"
            : isLeft
              ? "\\xleftarrow"
              : "\\xrightarrow";
        if (top || bot) {
          return bot ? `${cmd}[${bot}]{${top}}` : `${cmd}{${top}}`;
        }
        return isLeft && isRight
          ? "\\leftrightarrow "
          : isLeft
            ? "\\leftarrow "
            : "\\to ";
      }

      // Tích phân (đơn, bội 2, bội 3, tích phân đường cong kín)
      case TM_INTEG: {
        const intCount = variation & 0x03;
        const isLoop = (variation & TV_INT_LOOP_MASK) !== 0;
        const op = isLoop
          ? "\\oint"
          : intCount === TV_INT_3
            ? "\\iiint"
            : intCount === TV_INT_2
              ? "\\iint"
              : "\\int";
        return this.formatBigOperator(op, variation, slots, true);
      }

      // Tổng, Tích, Hợp, Giao
      case TM_SUM:
        return this.formatBigOperator("\\sum", variation, slots);
      case TM_PROD:
        return this.formatBigOperator("\\prod", variation, slots);
      case TM_COPROD:
        return this.formatBigOperator("\\coprod", variation, slots);
      case TM_UNION:
        return this.formatBigOperator("\\bigcup", variation, slots);
      case TM_INTER:
        return this.formatBigOperator("\\bigcap", variation, slots);
      case TM_INTOP:
      case TM_SUMOP: {
        const customOp = embeddedChars.join("").trim() || (selector === TM_INTOP ? "\\int" : "\\sum");
        return this.formatBigOperator(customOp, variation, slots);
      }

      // Giới hạn \lim_{...} & biểu thức trên/dưới (tvULIM=0: trên, tvLLIM=1: dưới, tvBLIM=2: cả hai)
      case TM_LIM: {
        const base = normalizeFunctionToken(s0 || "\\lim");
        const isLimitFunc = /^\\(?:lim|max|min|sup|inf|gcd)$/.test(base);
        const isUpperOnly =
          slots.length === 2 && (variation & 0x03) === 0 && !isLimitFunc;
        const lower = isUpperOnly ? "" : s1;
        const upper = isUpperOnly ? s1 : s2;
        if (isLimitFunc) {
          let res = base;
          if (lower) res += `_{${lower}}`;
          if (upper) res += `^{${upper}}`;
          return res + " ";
        }
        let res = base;
        if (lower) res = `\\underset{${lower}}{${res}}`;
        if (upper) res = `\\overset{${upper}}{${res}}`;
        return res;
      }

      // Ngoặc ngang trên / dưới
      case TM_HBRACE:
        return variation & TV_HB_TOP
          ? `\\overbrace{${s0}}${s1 ? `^{${s1}}` : ""}`
          : `\\underbrace{${s0}}${s1 ? `_{${s1}}` : ""}`;
      case TM_HBRACK:
        return variation & TV_HB_TOP
          ? `\\overset{${s1}}{\\overline{${s0}}}`
          : `\\underset{${s1}}{\\underline{${s0}}}`;

      // Chia đa thức / chia dài
      case TM_LDIV:
        return s1 ? `\\frac{${s0}}{${s1}}` : s0;

      // Chỉ số dưới, số mũ, cả hai
      case TM_SUB: {
        const sub = s0 || s1;
        return sub ? `_{${sub}}` : "";
      }
      case TM_SUP: {
        const sup = slots.length >= 2 && !s0 && s1 ? s1 : s0;
        return sup ? `^{${sup}}` : "";
      }
      case TM_SUBSUP: {
        let out = "";
        if (s0) out += `_{${s0}}`;
        if (s1) out += `^{${s1}}`;
        return out;
      }

      // Dirac bra-ket
      case TM_DIRAC:
        return `\\left\\langle ${s0} \\mid ${s1} \\right\\rangle`;

      // Vectơ (\vec cho 1 ký tự, \overrightarrow cho nhiều ký tự như AB, OM)
      case TM_VEC: {
        if (!s0) return "";
        const isLeft = (variation & TV_VE_LEFT) !== 0 && (variation & TV_VE_RIGHT) === 0;
        const isBoth = (variation & (TV_VE_LEFT | TV_VE_RIGHT)) === (TV_VE_LEFT | TV_VE_RIGHT);
        const isUnder = (variation & TV_VE_UNDER) !== 0;
        if (isUnder) {
          if (isBoth) return `\\underleftrightarrow{${s0}}`;
          if (isLeft) return `\\underleftarrow{${s0}}`;
          return `\\underrightarrow{${s0}}`;
        }
        if (isBoth) return `\\overleftrightarrow{${s0}}`;
        if (isLeft) return `\\overleftarrow{${s0}}`;
        return isSingleVisualChar(s0) ? `\\vec{${s0}}` : `\\overrightarrow{${s0}}`;
      }

      // Dấu ngã, mũ góc (\widehat{ABC}), cung tròn
      case TM_TILDE:
        return isSingleVisualChar(s0) ? `\\tilde{${s0}}` : `\\widetilde{${s0}}`;
      case TM_HAT:
        return `\\widehat{${s0}}`;
      case TM_ARC:
        return `\\overset{\\frown}{${s0}}`;
      case TM_JSTATUS:
        return `\\overline{${s0}}`;
      case TM_STRIKE:
        return `\\cancel{${s0}}`;
      case TM_BOX:
        return `\\boxed{${s0}}`;

      default:
        return slots
          .map((sl) => sl.latex.trim())
          .filter(Boolean)
          .join(" ");
    }
  }
}

/* ------------------------------------------------------------------ */
/* 7. Bộ giải mã dự phòng MTEF v3/v2 (Equation Editor 3.0 cũ)          */
/* ------------------------------------------------------------------ */

class Mtef3Parser {
  private readonly r: MtefBinaryReader;
  private depth: number = 0;

  constructor(data: Uint8Array, offset: number) {
    this.r = new MtefBinaryReader(data, offset);
  }

  public parse(): string {
    const parts: string[] = [];
    let guard = 0;
    while (this.r.hasMore() && guard < 4096) {
      guard += 1;
      const tag = this.r.readByte();
      if (tag === 0) break;
      const piece = this.parseRecord(tag);
      if (piece) parts.push(piece);
    }
    return postProcessLatex(parts.join(""));
  }

  private parseRecord(tag: number): string {
    if (this.depth > 48) return "";
    const recType = tag & 0x0f;
    const opts = (tag >> 4) & 0x0f;

    this.depth += 1;
    try {
      switch (recType) {
        case REC_LINE: {
          if (opts & 0x08) this.r.skipNudge();
          if (opts & 0x04) this.r.readUint16LE();
          if (opts & 0x02 && (this.r.peekByte() & 0x0f) === REC_RULER) {
            this.r.readByte();
            const nStops = this.r.readByte();
            this.r.skip(nStops * 3);
          }
          if (opts & 0x01) return "";
          const out: string[] = [];
          let guard = 0;
          while (this.r.hasMore() && guard < 2048) {
            guard += 1;
            const t = this.r.readByte();
            if (t === 0) break;
            const s = this.parseRecord(t);
            if (s) out.push(s);
          }
          return out.join("");
        }

        case REC_CHAR: {
          if (opts & 0x08) this.r.skipNudge();
          const typeface = this.r.readByte() - 128;
          const chCode = this.r.readUint16LE();
          const embells: number[] = [];
          if (opts & 0x01) {
            let guard = 0;
            while (this.r.hasMore() && guard < 32) {
              guard += 1;
              const et = this.r.readByte();
              if (et === 0) break;
              if ((et & 0x0f) === REC_EMBELL) {
                if ((et >> 4) & 0x08) this.r.skipNudge();
                embells.push(this.r.readByte());
              }
            }
          }
          const ch = decodeCharCode(chCode > 0xff ? chCode : 0, chCode & 0xff, typeface, []);
          return ch ? applyEmbellishments(ch, embells) : "";
        }

        case REC_TMPL: {
          if (opts & 0x08) this.r.skipNudge();
          const selector = this.r.readByte();
          const variation = this.r.readByte();
          this.r.readByte(); // template options
          const slots: string[] = [];
          let guard = 0;
          while (this.r.hasMore() && guard < 256) {
            guard += 1;
            const t = this.r.readByte();
            if (t === 0) break;
            const rt = t & 0x0f;
            const piece = this.parseRecord(t);
            if (rt !== REC_CHAR) slots.push(piece.trim());
          }
          const s0 = slots[0] || "";
          const s1 = slots[1] || "";
          if (selector === TM_PAREN) return `\\left(${s0}\\right)`;
          if (selector === TM_BRACK) return `\\left[${s0}\\right]`;
          if (selector === TM_BRACE) return `\\left\\{${s0}\\right\\}`;
          if (selector === TM_BAR) return `\\left|${s0}\\right|`;
          if (selector === TM_ROOT) return variation === 1 && s1 ? `\\sqrt[${s1}]{${s0}}` : `\\sqrt{${s0}}`;
          if (selector === TM_FRACT) return `\\frac{${s0}}{${s1}}`;
          if (selector === TM_SUB) return s0 ? `_{${s0}}` : "";
          if (selector === TM_SUP) return s0 ? `^{${s0}}` : "";
          if (selector === TM_SUBSUP) return `${s0 ? `_{${s0}}` : ""}${s1 ? `^{${s1}}` : ""}`;
          if (selector === TM_INTEG) return `\\int${s1 ? `_{${s1}}` : ""} ${s0}`;
          if (selector === TM_SUM) return `\\sum${s1 ? `_{${s1}}` : ""} ${s0}`;
          if (selector === TM_VEC) return isSingleVisualChar(s0) ? `\\vec{${s0}}` : `\\overrightarrow{${s0}}`;
          if (selector === TM_OBAR) return `\\overline{${s0}}`;
          if (selector === TM_HAT) return `\\widehat{${s0}}`;
          return slots.filter(Boolean).join(" ");
        }

        case REC_PILE: {
          if (opts & 0x08) this.r.skipNudge();
          this.r.readByte(); // halign
          this.r.readByte(); // valign
          const lines: string[] = [];
          let guard = 0;
          while (this.r.hasMore() && guard < 256) {
            guard += 1;
            const t = this.r.readByte();
            if (t === 0) break;
            const s = this.parseRecord(t);
            if (s) lines.push(s.trim());
          }
          return lines.length > 1
            ? `\\begin{aligned} ${lines.join(" \\\\ ")} \\end{aligned}`
            : lines.join("");
        }

        case REC_MATRIX: {
          if (opts & 0x08) this.r.skipNudge();
          this.r.skip(3); // valign, h_just, v_just
          const rows = this.r.readByte();
          const cols = this.r.readByte();
          this.r.skip(Math.ceil((rows + 1) / 4) + Math.ceil((cols + 1) / 4));
          const cells: string[] = [];
          let guard = 0;
          while (this.r.hasMore() && guard < 512) {
            guard += 1;
            const t = this.r.readByte();
            if (t === 0) break;
            cells.push(this.parseRecord(t).trim());
          }
          const c = Math.max(1, cols);
          const outRows: string[] = [];
          for (let i = 0; i < cells.length; i += c) {
            outRows.push(cells.slice(i, i + c).join(" & "));
          }
          return `\\begin{matrix} ${outRows.join(" \\\\ ")} \\end{matrix}`;
        }

        case REC_RULER: {
          const nStops = this.r.readByte();
          this.r.skip(nStops * 3);
          return "";
        }

        case REC_FONT_STYLE_DEF:
          this.r.skip(2);
          return "";

        case REC_SIZE: {
          const b = this.r.readByte();
          if (b === 101) this.r.skip(2);
          else if (b === 100) this.r.skip(3);
          else this.r.skip(1);
          return "";
        }

        case REC_FULL:
        case REC_SUB:
        case REC_SUB2:
        case REC_SYM:
        case REC_SUBSYM:
          return "";

        default:
          return "";
      }
    } finally {
      this.depth -= 1;
    }
  }
}

/* ------------------------------------------------------------------ */
/* 8. Giải mã luồng MTEF thuần & bóc vỏ OLE2 CFB / WMF dự phòng        */
/* ------------------------------------------------------------------ */

/** Giải mã trực tiếp luồng byte MTEF (bắt đầu ngay từ byte `version` của MTEF header). */
export function decodeMtefStreamToLatex(mtefBytes: Uint8Array): string {
  if (!mtefBytes || mtefBytes.length < 6) return "";

  const version = mtefBytes[0];
  const platform = mtefBytes[1];
  const product = mtefBytes[2];

  if (
    (version !== 5 && version !== 3 && version !== 2) ||
    (platform !== 0 && platform !== 1) ||
    (product !== 0 && product !== 1)
  ) {
    return "";
  }

  let bodyOffset = 5; // version, platform, product, product_version, product_subversion

  if (version >= 5) {
    // application_key (chuỗi kết thúc bởi \0, VD: "DSMT4\0", "DSMT6\0", "DSMT7\0")
    while (bodyOffset < mtefBytes.length && mtefBytes[bodyOffset] !== 0) {
      bodyOffset += 1;
    }
    if (bodyOffset >= mtefBytes.length) return "";
    bodyOffset += 1; // bỏ qua byte '\0'
    if (bodyOffset >= mtefBytes.length) return "";
    bodyOffset += 1; // bỏ qua 1 byte equation_options
  }

  try {
    const latex =
      version >= 5
        ? new Mtef5Parser(mtefBytes, bodyOffset).parse()
        : new Mtef3Parser(mtefBytes, bodyOffset).parse();

    if (!latex || !isCleanLatex(latex)) return "";
    return `$${latex}$`;
  } catch {
    return "";
  }
}

/** Cắt header EQNOLEFILEHDR (cbHdr = 2 bytes LE đầu tiên, thường = 28 bytes) từ stream "Equation Native". */
function stripEqnOleFileHeader(streamBytes: Uint8Array): Uint8Array | null {
  if (!streamBytes || streamBytes.length < 8) return null;

  const cbHdr = streamBytes[0] | (streamBytes[1] << 8);
  if (cbHdr >= 2 && cbHdr < streamBytes.length) {
    let cbObject = 0;
    if (cbHdr >= 12 && streamBytes.length >= 12) {
      cbObject =
        (streamBytes[8] |
          (streamBytes[9] << 8) |
          (streamBytes[10] << 16) |
          (streamBytes[11] << 24)) >>>
        0;
    }
    const end =
      cbObject > 0 && cbHdr + cbObject <= streamBytes.length
        ? cbHdr + cbObject
        : streamBytes.length;
    return streamBytes.subarray(cbHdr, end);
  }

  // Trường hợp luồng đã là MTEF thuần không có EQNOLEFILEHDR
  if (streamBytes[0] === 5 || streamBytes[0] === 3 || streamBytes[0] === 2) {
    return streamBytes;
  }

  return null;
}

/**
 * Bóc file OLE2 Compound File Binary (`word/embeddings/oleObject*.bin`) bằng `cfb`,
 * trích chính xác stream `"Equation Native"`, cắt `EQNOLEFILEHDR` (`cbHdr`) và dịch MTEF sang LaTeX.
 */
export function parseMathTypeOleToLatex(uint8: Uint8Array): string {
  if (!uint8 || uint8.length < 16) return "";

  try {
    const container = CFB.read(uint8, { type: "array" });
    let entry = CFB.find(container, "Equation Native");

    if (!entry && Array.isArray(container.FullPaths) && Array.isArray(container.FileIndex)) {
      const idx = container.FullPaths.findIndex((p) =>
        /(?:^|\/)equation\s*native$/i.test(String(p || "").trim())
      );
      if (idx >= 0) {
        entry = container.FileIndex[idx];
      }
    }

    if (entry && entry.content) {
      const contentBytes =
        entry.content instanceof Uint8Array
          ? entry.content
          : new Uint8Array(entry.content as ArrayLike<number>);
      const mtefBytes = stripEqnOleFileHeader(contentBytes);
      if (mtefBytes) {
        const latex = decodeMtefStreamToLatex(mtefBytes);
        if (latex) return latex;
      }
    }
  } catch {
    // Fallback an toàn nếu dữ liệu đầu vào là stream Equation Native / MTEF không bọc OLE2
    const mtefBytes = stripEqnOleFileHeader(uint8);
    if (mtefBytes) {
      const latex = decodeMtefStreamToLatex(mtefBytes);
      if (latex) return latex;
    }
  }

  return "";
}

/**
 * Dự phòng trích xuất MTEF ẩn trong ảnh `.wmf` (comment `AppsMFCC`) nếu `oleObject*.bin` bị thiếu/hỏng.
 */
export function parseMathTypeWmfToLatex(wmfBytes: Uint8Array): string {
  if (!wmfBytes || wmfBytes.length < 32) return "";
  // Chữ ký ASCII "AppsMFCC"
  const sig = [0x41, 0x70, 0x70, 0x73, 0x4d, 0x46, 0x43, 0x43];
  const limit = wmfBytes.length - 24;

  for (let i = 0; i < limit; i++) {
    let match = true;
    for (let k = 0; k < sig.length; k++) {
      if (wmfBytes[i + k] !== sig[k]) {
        match = false;
        break;
      }
    }
    if (!match) continue;

    // Sau "AppsMFCC" (8 bytes) là header comment (thường 14 bytes: ver, totalLen, chunkLen...) tới byte MTEF version (5/3)
    const searchEnd = Math.min(wmfBytes.length - 8, i + 48);
    for (let j = i + 8; j < searchEnd; j++) {
      const v = wmfBytes[j];
      const plat = wmfBytes[j + 1];
      const prod = wmfBytes[j + 2];
      if ((v === 5 || v === 3) && (plat === 0 || plat === 1) && (prod === 0 || prod === 1)) {
        const latex = decodeMtefStreamToLatex(wmfBytes.subarray(j));
        if (latex) return latex;
      }
    }
  }

  return "";
}

/* ------------------------------------------------------------------ */
/* 9. Bộ dịch OMML (Office Math Markup Language) cải tiến sang LaTeX   */
/* ------------------------------------------------------------------ */

function getXmlLocalName(node: Node | null | undefined): string {
  if (!node) return "";
  const el = node as Element;
  return el.localName || el.nodeName?.split(":").pop() || "";
}

function findDirectChild(el: Element, localName: string): Element | null {
  for (let i = 0; i < el.childNodes.length; i++) {
    const child = el.childNodes[i];
    if (child.nodeType === 1 && getXmlLocalName(child) === localName) {
      return child as Element;
    }
  }
  return null;
}

function findDirectChildren(el: Element, localName: string): Element[] {
  const out: Element[] = [];
  for (let i = 0; i < el.childNodes.length; i++) {
    const child = el.childNodes[i];
    if (child.nodeType === 1 && getXmlLocalName(child) === localName) {
      out.push(child as Element);
    }
  }
  return out;
}

function getOmmlValAttr(el: Element | null): string | null {
  if (!el) return null;
  return (
    el.getAttribute("m:val") ??
    el.getAttribute("val") ??
    el.getAttributeNS?.("http://schemas.openxmlformats.org/officeDocument/2006/math", "val") ??
    null
  );
}

function convertUnicodeMathTextToLatex(raw: string): string {
  if (!raw) return "";
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code in MTCODE_TO_LATEX) {
      out += MTCODE_TO_LATEX[code];
    } else {
      out += raw[i];
    }
  }
  return out;
}

function escapeOmmlDelimiter(chr: string): string {
  const c = chr.trim();
  if (!c) return ".";
  if (c === "{") return "\\{";
  if (c === "}") return "\\}";
  if (c === "|") return "|";
  if (c === "‖" || c === "||") return "\\|";
  if (c === "⟨" || c === "〈") return "\\langle ";
  if (c === "⟩" || c === "〉") return "\\rangle ";
  if (c === "⌊") return "\\lfloor ";
  if (c === "⌋") return "\\rfloor ";
  if (c === "⌈") return "\\lceil ";
  if (c === "⌉") return "\\rceil ";
  return c;
}

function extractMatrixRowsFromOmml(matrixEl: Element): string[][] {
  const rows = findDirectChildren(matrixEl, "mr");
  return rows.map((mr) =>
    findDirectChildren(mr, "e").map((cell) => convertOmmlNode(cell).trim())
  );
}

function extractEqArrRowsFromOmml(eqArrEl: Element): string[] {
  return findDirectChildren(eqArrEl, "e").map((row) => convertOmmlNode(row).trim());
}

function convertOmmlNode(node: Node): string {
  if (node.nodeType === 3) {
    return convertUnicodeMathTextToLatex(node.textContent || "");
  }
  if (node.nodeType !== 1) return "";

  const el = node as Element;
  const name = getXmlLocalName(el);

  // Bỏ qua các node thuộc tính thuần (tránh đọc nhầm metadata vào chuỗi toán)
  if (name.endsWith("Pr") || name === "rPr" || name === "ctrlPr") {
    return "";
  }

  if (name === "t") {
    return convertUnicodeMathTextToLatex(el.textContent || "");
  }

  // Phân số (m:f)
  if (name === "f") {
    const fPr = findDirectChild(el, "fPr");
    const typeVal = getOmmlValAttr(fPr ? findDirectChild(fPr, "type") : null);
    const num = findDirectChild(el, "num");
    const den = findDirectChild(el, "den");
    const numStr = num ? convertOmmlNode(num).trim() : "";
    const denStr = den ? convertOmmlNode(den).trim() : "";

    if (typeVal === "noBar") return `\\binom{${numStr}}{${denStr}}`;
    if (typeVal === "lin") return `${numStr}/${denStr}`;
    return `\\frac{${numStr}}{${denStr}}`;
  }

  // Số mũ (m:sSup)
  if (name === "sSup") {
    const e = findDirectChild(el, "e");
    const sup = findDirectChild(el, "sup");
    const baseStr = e ? convertOmmlNode(e).trim() : "";
    const supStr = sup ? convertOmmlNode(sup).trim() : "";
    return `{${baseStr}}^{${supStr}}`;
  }

  // Chỉ số dưới (m:sSub)
  if (name === "sSub") {
    const e = findDirectChild(el, "e");
    const sub = findDirectChild(el, "sub");
    const baseStr = e ? convertOmmlNode(e).trim() : "";
    const subStr = sub ? convertOmmlNode(sub).trim() : "";
    return `{${baseStr}}_{${subStr}}`;
  }

  // Chỉ số dưới + mũ (m:sSubSup)
  if (name === "sSubSup") {
    const e = findDirectChild(el, "e");
    const sub = findDirectChild(el, "sub");
    const sup = findDirectChild(el, "sup");
    const baseStr = e ? convertOmmlNode(e).trim() : "";
    const subStr = sub ? convertOmmlNode(sub).trim() : "";
    const supStr = sup ? convertOmmlNode(sup).trim() : "";
    return `{${baseStr}}_{${subStr}}^{${supStr}}`;
  }

  // Tiền chỉ số (m:sPre)
  if (name === "sPre") {
    const e = findDirectChild(el, "e");
    const sub = findDirectChild(el, "sub");
    const sup = findDirectChild(el, "sup");
    const baseStr = e ? convertOmmlNode(e).trim() : "";
    const subStr = sub ? convertOmmlNode(sub).trim() : "";
    const supStr = sup ? convertOmmlNode(sup).trim() : "";
    return `{}_{${subStr}}^{${supStr}}{${baseStr}}`;
  }

  // Căn thức (m:rad)
  if (name === "rad") {
    const deg = findDirectChild(el, "deg");
    const e = findDirectChild(el, "e");
    const degStr = deg ? convertOmmlNode(deg).trim() : "";
    const eStr = e ? convertOmmlNode(e).trim() : "";
    return degStr ? `\\sqrt[${degStr}]{${eStr}}` : `\\sqrt{${eStr}}`;
  }

  // Toán tử lớn có cận: Tích phân, Tổng, Tích, Hợp, Giao (m:nary)
  if (name === "nary") {
    const naryPr = findDirectChild(el, "naryPr");
    const chrVal = getOmmlValAttr(naryPr ? findDirectChild(naryPr, "chr") : null) || "\u222B";
    const opMap: Record<string, string> = {
      "\u222B": "\\int",
      "\u222C": "\\iint",
      "\u222D": "\\iiint",
      "\u222E": "\\oint",
      "\u2211": "\\sum",
      "\u220F": "\\prod",
      "\u2210": "\\coprod",
      "\u22C3": "\\bigcup",
      "\u222A": "\\bigcup",
      "\u22C2": "\\bigcap",
      "\u2229": "\\bigcap"
    };
    const opLatex = opMap[chrVal] || convertUnicodeMathTextToLatex(chrVal).trim() || "\\int";

    const sub = findDirectChild(el, "sub");
    const sup = findDirectChild(el, "sup");
    const e = findDirectChild(el, "e");
    const subStr = sub ? convertOmmlNode(sub).trim() : "";
    const supStr = sup ? convertOmmlNode(sup).trim() : "";
    const bodyStr = e ? convertOmmlNode(e).trim() : "";

    let out = opLatex;
    if (subStr) out += `_{${subStr}}`;
    if (supStr) out += `^{${supStr}}`;
    if (bodyStr) out += ` ${bodyStr}`;
    return out;
  }

  // Giới hạn dưới (m:limLow: \lim_{x \to 0}, \max_{...}, \min_{...})
  if (name === "limLow") {
    const e = findDirectChild(el, "e");
    const lim = findDirectChild(el, "lim");
    const baseStr = normalizeFunctionToken(e ? convertOmmlNode(e).trim() : "\\lim");
    const limStr = lim ? convertOmmlNode(lim).trim() : "";
    if (!limStr) return baseStr;
    if (/^\\(?:lim|max|min|sup|inf|gcd)$/.test(baseStr)) {
      return `${baseStr}_{${limStr}}`;
    }
    return `\\underset{${limStr}}{${baseStr}}`;
  }

  // Giới hạn trên (m:limUpp)
  if (name === "limUpp") {
    const e = findDirectChild(el, "e");
    const lim = findDirectChild(el, "lim");
    const baseStr = e ? convertOmmlNode(e).trim() : "";
    const limStr = lim ? convertOmmlNode(lim).trim() : "";
    return limStr ? `\\overset{${limStr}}{${baseStr}}` : baseStr;
  }

  // Hàm toán học (m:func: sin, cos, tan, cot, log, ln, lim...)
  if (name === "func") {
    const fName = findDirectChild(el, "fName");
    const e = findDirectChild(el, "e");
    const fnStr = normalizeFunctionToken(fName ? convertOmmlNode(fName).trim() : "");
    const argStr = e ? convertOmmlNode(e).trim() : "";
    if (!fnStr) return argStr;
    return argStr ? `${fnStr} ${argStr}` : fnStr;
  }

  // Ma trận (m:m)
  if (name === "m") {
    const rows = extractMatrixRowsFromOmml(el);
    if (rows.length === 0) return "";
    const body = rows.map((r) => r.join(" & ")).join(" \\\\ ");
    return `\\begin{matrix} ${body} \\end{matrix}`;
  }

  // Mảng phương trình (m:eqArr)
  if (name === "eqArr") {
    const rows = extractEqArrRowsFromOmml(el).filter(Boolean);
    if (rows.length === 0) return "";
    return `\\begin{aligned} ${rows.join(" \\\\ ")} \\end{aligned}`;
  }

  // Ngoặc bao (m:d — hỗ trợ nhận diện hệ phương trình \begin{cases} & tuyển \left[\begin{aligned})
  if (name === "d") {
    const dPr = findDirectChild(el, "dPr");
    const begAttr = getOmmlValAttr(dPr ? findDirectChild(dPr, "begChr") : null);
    const endAttr = getOmmlValAttr(dPr ? findDirectChild(dPr, "endChr") : null);
    const sepAttr = getOmmlValAttr(dPr ? findDirectChild(dPr, "sepChr") : null);

    const begChr = begAttr !== null ? begAttr : "(";
    const endChr = endAttr !== null ? endAttr : ")";
    const sepChr = sepAttr !== null ? sepAttr : "|";

    const eNodes = findDirectChildren(el, "e");
    if (eNodes.length === 0) return "";

    // Kiểm tra hệ phương trình / tuyển khi chỉ có 1 bên ngoặc trái bọc m:m hoặc m:eqArr
    if (eNodes.length === 1 && endChr.trim() === "") {
      const innerMatrix = findDirectChild(eNodes[0], "m");
      const innerEqArr = findDirectChild(eNodes[0], "eqArr");

      if (innerMatrix) {
        const rows = extractMatrixRowsFromOmml(innerMatrix);
        const body = rows.map((r) => r.join(" & ")).join(" \\\\ ");
        if (begChr.trim() === "{") return `\\begin{cases} ${body} \\end{cases}`;
        if (begChr.trim() === "[") return `\\left[\\begin{aligned} ${body} \\end{aligned}\\right.`;
      }
      if (innerEqArr) {
        const rows = extractEqArrRowsFromOmml(innerEqArr).filter(Boolean);
        const body = rows.join(" \\\\ ");
        if (begChr.trim() === "{") return `\\begin{cases} ${body} \\end{cases}`;
        if (begChr.trim() === "[") return `\\left[\\begin{aligned} ${body} \\end{aligned}\\right.`;
      }
    }

    // Ma trận bọc ngoặc hai bên
    if (eNodes.length === 1) {
      const innerMatrix = findDirectChild(eNodes[0], "m");
      if (innerMatrix) {
        const rows = extractMatrixRowsFromOmml(innerMatrix);
        const body = rows.map((r) => r.join(" & ")).join(" \\\\ ");
        if (begChr === "(" && endChr === ")") return `\\begin{pmatrix} ${body} \\end{pmatrix}`;
        if (begChr === "[" && endChr === "]") return `\\begin{bmatrix} ${body} \\end{bmatrix}`;
        if (begChr === "|" && endChr === "|") return `\\begin{vmatrix} ${body} \\end{vmatrix}`;
        if (begChr === "{" && endChr === "}") return `\\begin{Bmatrix} ${body} \\end{Bmatrix}`;
      }
    }

    const parts = eNodes.map((n) => convertOmmlNode(n).trim());
    const joined = parts.join(` ${sepChr} `).trim();
    if (!joined) return "";

    return `\\left${escapeOmmlDelimiter(begChr)}${joined}\\right${escapeOmmlDelimiter(endChr)}`;
  }

  // Dấu mũ / vectơ / gạch đầu / cung tròn (m:acc)
  if (name === "acc") {
    const accPr = findDirectChild(el, "accPr");
    const chrVal = getOmmlValAttr(accPr ? findDirectChild(accPr, "chr") : null) || "\u20D7";
    const e = findDirectChild(el, "e");
    const inner = e ? convertOmmlNode(e).trim() : "";
    if (!inner) return "";

    if (chrVal === "^" || chrVal === "\u0302" || chrVal === "\u02C6") {
      return isSingleVisualChar(inner) ? `\\hat{${inner}}` : `\\widehat{${inner}}`;
    }
    if (chrVal === "~" || chrVal === "\u0303" || chrVal === "\u02DC") {
      return isSingleVisualChar(inner) ? `\\tilde{${inner}}` : `\\widetilde{${inner}}`;
    }
    if (chrVal === "\u0304" || chrVal === "\u00AF" || chrVal === "-") {
      return `\\overline{${inner}}`;
    }
    if (chrVal === "\u0307" || chrVal === "\u02D9") return `\\dot{${inner}}`;
    if (chrVal === "\u0308" || chrVal === "\u00A8") return `\\ddot{${inner}}`;
    if (chrVal === "\u2322" || chrVal === "\u0311") return `\\overset{\\frown}{${inner}}`;
    if (chrVal === "\u20D6" || chrVal === "\u2190") return `\\overleftarrow{${inner}}`;
    return isSingleVisualChar(inner) ? `\\vec{${inner}}` : `\\overrightarrow{${inner}}`;
  }

  // Gạch đầu / gạch chân (m:bar)
  if (name === "bar") {
    const barPr = findDirectChild(el, "barPr");
    const posVal = getOmmlValAttr(barPr ? findDirectChild(barPr, "pos") : null);
    const e = findDirectChild(el, "e");
    const inner = e ? convertOmmlNode(e).trim() : "";
    return posVal === "bot" ? `\\underline{${inner}}` : `\\overline{${inner}}`;
  }

  // Ký hiệu nhóm trên / dưới (m:groupChr: overbrace, underbrace, vector arrow)
  if (name === "groupChr") {
    const gPr = findDirectChild(el, "groupChrPr");
    const chrVal = getOmmlValAttr(gPr ? findDirectChild(gPr, "chr") : null) || "\u23DF";
    const posVal = getOmmlValAttr(gPr ? findDirectChild(gPr, "pos") : null);
    const e = findDirectChild(el, "e");
    const inner = e ? convertOmmlNode(e).trim() : "";
    if (chrVal === "\u2192") return `\\overrightarrow{${inner}}`;
    if (chrVal === "\u2190") return `\\overleftarrow{${inner}}`;
    if (chrVal === "\u23DE" || posVal === "top") return `\\overbrace{${inner}}`;
    return `\\underbrace{${inner}}`;
  }

  // Khung hộp (m:borderBox)
  if (name === "borderBox") {
    const e = findDirectChild(el, "e");
    const inner = e ? convertOmmlNode(e).trim() : "";
    return `\\boxed{${inner}}`;
  }

  let str = "";
  for (let i = 0; i < el.childNodes.length; i++) {
    str += convertOmmlNode(el.childNodes[i]);
  }
  return str;
}

export function convertOmmlToLatex(node: Node): string {
  return postProcessLatex(convertOmmlNode(node));
}
