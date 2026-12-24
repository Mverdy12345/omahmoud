/**
 * مشاهد الكولاج الورقي — ستايل "collage" في VerticalShort.
 *
 * كل قسم في السكريبت = لقطة كاملة لوحدها:
 *   - ورقة خريطة قديمة ممزقة (شكل ساحلي مختلف لكل مشهد) + دبوس مدينة + خط منقّط
 *   - قطع كولاج فعلية (تذكرة، شنطة، طيارة، باسبور، دبوس، سهم، ختم) بخلفية شفافة
 *     وظل ورقي، بتدخل بترتيب الكلام من جهات مختلفة
 *   - كاميرا مقفولة: مفيش زووم ولا بان، بس حياة ورق خفيفة
 *   - التخطيط محسوب جوّه الإطار: مفيش قطعة بتتقطع عند حدود الشاشة
 *
 * الرسم كله SVG/CSS — مفيش صور خارجية، فالرندر على Actions مش محتاج تحميل أصول.
 */

import React from "react";
import {
  AbsoluteFill,
  Img,
  interpolate,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import type { CaptionGroup, ScriptSection } from "./props";
import { WORLD, countryFor, neighbours, windowFor } from "./maps";

const PAPER = "#ece0c6";
const PAPER_DEEP = "#d8c6a6";
const INK = "#2b2118";
const CARD = "#fbf4e2";

const FRAME_W = 1080;
const FRAME_H = 1920;
const MARGIN = 44;
const CAPTION_TOP = 1440;

type Word = { word: string; start: number; end: number };

type ObjKind = "ticket" | "bag" | "plane" | "pin" | "arrow" | "passport" | "stamp" | "wallet";

type Piece = {
  key: string;
  label: string;
  kind: ObjKind;
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
  at: number;
  dir: number;
};

/** كلمات وظيفية مش بتصلح تبقى عنوان قطعة */
const STOP = [
  "من", "في", "على", "عشان", "اللي", "لما", "مش", "ما", "إن", "ان", "هو", "هي",
  "ده", "دي", "بقى", "كمان", "أو", "او", "ثم", "كل", "بعد", "قبل", "زي", "مع",
  "لو", "إنك", "انك", "اللي", "بس", "غير", "حاجة",
  "أول", "تاني", "تالت", "تالتة", "ثاني", "ثانية", "ثالث", "ثالثة", "رابع",
  "رابعة", "خامس", "خامسة", "أولى", "الأولى",
];

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** حدود ممزقة للورقة */
function tornClip(rand: () => number): string {
  const pts: string[] = [];
  for (let i = 0; i <= 4; i++) {
    pts.push(`${((i / 4) * 100).toFixed(1)}% ${(1 + rand() * 3).toFixed(1)}%`);
  }
  for (let i = 0; i <= 4; i++) {
    pts.push(`${(97 + rand() * 2.6).toFixed(1)}% ${((i / 4) * 100).toFixed(1)}%`);
  }
  for (let i = 4; i >= 0; i--) {
    pts.push(`${((i / 4) * 100).toFixed(1)}% ${(96 + rand() * 3).toFixed(1)}%`);
  }
  for (let i = 4; i >= 0; i--) {
    pts.push(`${(1 + rand() * 2.6).toFixed(1)}% ${((i / 4) * 100).toFixed(1)}%`);
  }
  return `polygon(${pts.join(",")})`;
}

/** كلمة مفهومة (اسم) من كلمات القسم */
/** قاموس المعاني: الكلمة اللي بتتقال بتحدد العنصر اللي يدخل معاها */
const SEM: { kind: ObjKind; words: string[] }[] = [
  {
    kind: "wallet",
    words: ["فلوس", "فلوسك", "جنيه", "مصاري", "ميزانية", "سعر", "السعر", "أسعار", "رخيص",
            "رخيصة", "غالي", "غالية", "تكلفة", "دفع", "تدفع", "مصاريف", "مبلغ", "قروش"],
  },
  {
    kind: "passport",
    words: ["باسبور", "جواز", "أوراق", "أوراقك", "ورق", "فيزا", "تأشيرة", "نسخة", "هوية",
            "تصريح"],
  },
  {
    kind: "ticket",
    words: ["تذكرة", "تذاكر", "حجز", "احجز", "محجوز", "موعد", "مواعيد", "بوردنغ", "رحلة"],
  },
  {
    kind: "plane",
    words: ["طيران", "مطار", "طيارة", "طايرة", "تسافر", "سافر", "السفر", "سفر", "رحلتك",
            "بلاد", "بلد", "يسافر", "بيسافر", "مسافر", "رحلات"],
  },
  {
    kind: "pin",
    words: ["مكان", "مدينة", "قريب", "قريبة", "هنا", "هناك", "الخريطة", "خريطة", "وجهة"],
  },
  {
    kind: "bag",
    words: ["شنطة", "حقيبة", "هدوم", "لبس", "عفش", "أمتعة", "متعة"],
  },
  {
    kind: "stamp",
    words: ["وقت", "بدرى", "بدري", "متأخر", "فترة", "شهر", "أسبوع", "يوم", "النهارده", "بعدين"],
  },
  {
    kind: "arrow",
    words: ["ابدأ", "تبدأ", "خطوة", "الطريق", "روح", "امشي", "كمل", "اختار"],
  },
];

/** تطبيع للمقارنة: تشكيل وألف/ياء/تاء مربوطة */
function normWord(w: string): string {
  return w
    .replace(/[^\u0621-\u064A]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه");
}

function semanticFor(word: string): ObjKind | null {
  const base = normWord(word);
  if (base.length < 3) return null;
  // بندي فرصة للكلمة من غير «ال» و«و» في الأول (وأوراقك، الطيران، والسعر…)
  const cands = [base];
  const noWaw = base.replace(/^و/, "");
  if (noWaw !== base) cands.push(noWaw);
  for (const c of cands.slice()) {
    const noAl = c.replace(/^ال/, "");
    if (noAl !== c) cands.push(noAl);
  }
  for (const n of cands) {
    if (n.length < 3) continue;
    for (const entry of SEM) {
      for (const w of entry.words) {
        if (n === normWord(w)) return entry.kind;
      }
    }
  }
  for (const n of cands) {
    if (n.length < 4) continue;
    for (const entry of SEM) {
      for (const w of entry.words) {
        const nw = normWord(w);
        if (nw.length >= 4 && (n.startsWith(nw) || nw.startsWith(n))) return entry.kind;
      }
    }
  }
  return null;
}

/** أشكال سواحل مختلفة — خريطة كل مشهد بشكل مختلف */
const COASTS: string[] = [
  "M40 150 C 110 90, 200 120, 260 70 C 330 20, 430 60, 470 120 C 520 190, 470 260, 400 300 C 330 340, 250 320, 200 370 C 150 420, 70 400, 40 340 Z",
  "M60 80 C 150 40, 230 110, 320 90 C 410 70, 470 140, 440 210 C 410 280, 330 280, 290 330 C 240 390, 150 380, 110 330 C 70 280, 20 130, 60 80 Z",
  "M30 200 C 80 120, 170 140, 220 90 C 280 30, 380 50, 420 110 C 460 170, 520 200, 480 270 C 440 340, 350 330, 300 380 C 240 430, 120 410, 70 350 C 30 300, 10 250, 30 200 Z",
  "M80 60 C 170 30, 260 80, 340 60 C 420 40, 500 90, 470 160 C 440 230, 360 240, 320 300 C 270 370, 160 380, 100 330 C 40 280, 30 100, 80 60 Z",
];

const OBJECTS: Record<ObjKind, React.ReactNode> = {
  ticket: (
    <>
      <rect x="18" y="58" width="164" height="84" rx="10" fill={CARD} stroke={INK} strokeWidth="4" />
      <path d="M18 100 H182" stroke={INK} strokeWidth="2" strokeDasharray="6 6" opacity="0.5" />
      <circle cx="182" cy="100" r="10" fill={PAPER} stroke={INK} strokeWidth="3" />
      <circle cx="18" cy="100" r="10" fill={PAPER} stroke={INK} strokeWidth="3" />
      <path d="M36 80 H96 M36 120 H84" stroke={INK} strokeWidth="4" strokeLinecap="round" opacity="0.65" />
      <path d="M120 80 H164" stroke={INK} strokeWidth="4" strokeLinecap="round" opacity="0.35" />
    </>
  ),
  bag: (
    <>
      <rect x="52" y="70" width="96" height="96" rx="12" fill={CARD} stroke={INK} strokeWidth="4" />
      <path d="M78 70 V56 a22 22 0 0 1 44 0 V70" fill="none" stroke={INK} strokeWidth="5" />
      <path d="M52 110 H148" stroke={INK} strokeWidth="3" opacity="0.5" />
      <rect x="90" y="120" width="20" height="18" rx="4" fill={INK} opacity="0.35" />
    </>
  ),
  plane: (
    <>
      <path d="M22 108 L168 66 L120 128 L96 118 Z" fill={CARD} stroke={INK} strokeWidth="4" strokeLinejoin="round" />
      <path d="M120 128 L108 166 L96 118" fill={CARD} stroke={INK} strokeWidth="4" strokeLinejoin="round" />
      <path d="M22 108 L96 118" stroke={INK} strokeWidth="3" opacity="0.4" />
    </>
  ),
  pin: (
    <>
      <path d="M100 176 C 100 176, 46 116, 46 82 a54 54 0 0 1 108 0 c0 34 -54 94 -54 94 Z" fill={CARD} stroke={INK} strokeWidth="5" />
      <circle cx="100" cy="82" r="20" fill={PAPER} stroke={INK} strokeWidth="4" />
    </>
  ),
  arrow: (
    <>
      <path d="M30 150 L150 60" stroke={INK} strokeWidth="9" strokeLinecap="round" />
      <path d="M150 60 L112 62 M150 60 L146 98" stroke={INK} strokeWidth="9" strokeLinecap="round" />
    </>
  ),
  passport: (
    <>
      <rect x="52" y="46" width="96" height="128" rx="8" fill={CARD} stroke={INK} strokeWidth="4" />
      <circle cx="100" cy="96" r="22" fill="none" stroke={INK} strokeWidth="4" />
      <path d="M78 96 H122 M100 74 V118" stroke={INK} strokeWidth="3" opacity="0.6" />
      <path d="M70 146 H130" stroke={INK} strokeWidth="4" strokeLinecap="round" opacity="0.5" />
    </>
  ),
  stamp: (
    <>
      <circle cx="100" cy="100" r="58" fill="none" stroke={INK} strokeWidth="5" strokeDasharray="10 8" />
      <circle cx="100" cy="100" r="38" fill="none" stroke={INK} strokeWidth="3" opacity="0.6" />
      <path d="M74 100 H126" stroke={INK} strokeWidth="4" strokeLinecap="round" opacity="0.5" />
    </>
  ),
};

/** صور العناصر الحقيقية — اتولّدت على Flow واتقصّت بخلفية شفافة في remotion/public/elements */
const ELEMENT_SRC: Record<ObjKind, string> = {
  ticket: "elements/ticket.png",
  bag: "elements/suitcase.png",
  plane: "elements/plane.png",
  pin: "elements/pin.png",
  arrow: "elements/arrow.png",
  passport: "elements/passport.png",
  stamp: "elements/stamp.png",
  wallet: "elements/wallet.png",
};

const ObjectView: React.FC<{ kind: ObjKind; size: number }> = ({ kind, size }) => (
  <div style={{ position: "relative", display: "flex", alignItems: "center", justifyContent: "center" }}>
    <Img
      src={staticFile(ELEMENT_SRC[kind])}
      style={{
        position: "absolute",
        maxWidth: size * 1.035,
        maxHeight: size * 1.035,
        objectFit: "contain",
        filter: "brightness(0) invert(1)",
        opacity: 0.92,
      }}
    />
    <Img
      src={staticFile(ELEMENT_SRC[kind])}
      style={{ position: "relative", display: "block", maxWidth: size, maxHeight: size, objectFit: "contain" }}
    />
  </div>
);

const PaperBackground: React.FC = () => (
  <AbsoluteFill style={{ backgroundColor: PAPER }}>
    <AbsoluteFill style={{ background: `radial-gradient(120% 90% at 50% 0%, ${PAPER} 0%, ${PAPER_DEEP} 100%)` }} />
    <svg width={FRAME_W} height={FRAME_H} viewBox={`0 0 ${FRAME_W} ${FRAME_H}`} style={{ position: "absolute", inset: 0 }}>
      <defs>
        <filter id="grain">
          <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="3" stitchTiles="stitch" />
          <feColorMatrix type="saturate" values="0" />
        </filter>
      </defs>
      <g stroke="#b9a582" strokeWidth="2" fill="none" opacity="0.32">
        <path d="M-40 320 C 240 250, 520 400, 1120 300" />
        <path d="M-40 700 C 300 640, 700 780, 1120 690" />
        <path d="M-40 1180 C 260 1110, 640 1260, 1120 1150" />
        <path d="M-40 1600 C 320 1540, 720 1670, 1120 1580" />
      </g>
      <rect width={FRAME_W} height={FRAME_H} filter="url(#grain)" opacity="0.06" />
    </svg>
    <AbsoluteFill
      style={{ background: "radial-gradient(80% 60% at 50% 45%, rgba(0,0,0,0) 40%, rgba(60,42,20,0.26) 100%)" }}
    />
  </AbsoluteFill>
);

/** مكان القطعة البطلة: كبيرة ومربوطة بالكلمة، ومش بتخرج بره الورقة */
const HERO_SLOTS = [
  { x: 150, y: 470, w: 780, h: 770 },
  { x: 58, y: 430, w: 720, h: 740 },
  { x: 310, y: 540, w: 720, h: 700 },
  { x: 190, y: 610, w: 740, h: 660 },
];
/** مشاهد كارت النص (هوك/CTA): القطعة فوق الكارت */
const HERO_SLOT_UPPER = { x: 150, y: 250, w: 780, h: 540 };

/** العنصر الأهم في الجملة: الأسماء قبل الأفعال */
const PRIORITY: ObjKind[] = ["wallet", "passport", "ticket", "plane", "pin", "bag", "stamp", "arrow"];

const KINDS: ObjKind[] = ["ticket", "bag", "plane", "pin", "arrow", "passport", "stamp"];

/** أهم كلمة معنى في المشهد + نوعها */
function heroWord(words: Word[]): { word: string; start: number; kind: ObjKind; rank: number } | null {
  const clean = (w: string) => w.replace(/[؟!.,،؛:«»"()]/g, "").trim();
  let best: { word: string; start: number; kind: ObjKind; rank: number } | null = null;
  for (const w of words) {
    const kind = semanticFor(w.word);
    if (!kind) continue;
    const rank = PRIORITY.indexOf(kind);
    if (rank < 0) continue;
    if (!best || rank < best.rank) best = { word: clean(w.word), start: w.start, kind, rank };
  }
  return best;
}

/** أنواع العناصر لكل مشهد بالترتيب — ممنوع نفس العنصر في مشهدين ورا بعض */
function heroKindsFor(sections: ScriptSection[], groups: CaptionGroup[]): Record<string, ObjKind> {
  const out: Record<string, ObjKind> = {};
  let prev: ObjKind | null = null;
  for (const sc of sections) {
    const ws: Word[] = groups
      .filter((g) => g.section === sc.name)
      .reduce<Word[]>((acc, g) => acc.concat(g.words), []);
    const ranked = ws
      .map((w) => ({ w, kind: semanticFor(w.word) }))
      .filter((x) => x.kind)
      .sort((a, b) => PRIORITY.indexOf(a.kind as ObjKind) - PRIORITY.indexOf(b.kind as ObjKind));
    let pick: ObjKind | null = null;
    for (const r of ranked) {
      if (r.kind !== prev) {
        pick = r.kind as ObjKind;
        break;
      }
    }
    if (!pick) pick = prev ? (prev === "pin" ? "plane" : "pin") : "pin";
    out[sc.name] = pick;
    prev = pick;
  }
  return out;
}

function buildPieces(
  scene: ScriptSection,
  words: Word[],
  seed: number,
  slot: { x: number; y: number; w: number; h: number } = HERO_SLOTS[0],
  forcedKind?: ObjKind
): Piece[] {
  const rand = rng(seed);
  const best = heroWord(words);
  const kind: ObjKind = forcedKind || (best ? best.kind : "pin");
  const label = best ? best.word : "";
  const at = best ? Math.min(best.start, scene.start - 0.15) : scene.start + 0.1;
  return [
    {
      key: `${scene.name}-hero`,
      label,
      kind,
      x: slot.x,
      y: slot.y,
      w: slot.w,
      h: slot.h,
      rot: -4 + rand() * 8,
      at,
      dir: [0, 90, 180, 270][Math.floor(rand() * 4)] + (rand() * 14 - 7),
    },
  ];
}

const PieceView: React.FC<{ piece: Piece; t: number; frame: number; fps: number }> = ({
  piece,
  t,
  frame,
  fps,
}) => {
  const localFrame = frame - Math.round(piece.at * fps);
  const enter = spring({ frame: localFrame, fps, config: { damping: 26, mass: 0.6, stiffness: 150 } });
  const rad = (piece.dir * Math.PI) / 180;
  const dx = (1 - enter) * 900 * Math.cos(rad);
  const dy = (1 - enter) * 900 * Math.sin(rad);
  const wobble = Math.sin(t * 1.05 + piece.x) * 0.5;
  const spin = piece.dir > 135 && piece.dir < 225 ? 16 : piece.dir < 45 || piece.dir > 315 ? -16 : 11;
  const rot = piece.rot + (1 - enter) * spin + wobble;
  const opacity = interpolate(enter, [0, 0.35], [0, 1], { extrapolateRight: "clamp" });

  return (
    <div
      style={{
        position: "absolute",
        left: piece.x,
        top: piece.y,
        width: piece.w,
        height: piece.h,
        opacity,
        transform: `translate(${dx}px, ${dy}px) rotate(${rot}deg)`,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        filter: "drop-shadow(0 26px 30px rgba(58,40,16,0.5))",
      }}
    >
      <ObjectView kind={piece.kind} size={Math.min(piece.w, piece.h) * 0.95} />
      {piece.label ? (
      <div
        dir="rtl"
        style={{
          marginTop: -6,
          maxWidth: piece.w - 8,
          boxSizing: "border-box",
          padding: "8px 18px",
          background: CARD,
          clipPath: tornClip(rng(piece.label.length * 97 + piece.x)),
          fontFamily: "Cairo, system-ui, sans-serif",
          fontWeight: 900,
          fontSize: piece.label.length > 9 ? 38 : 46,
          lineHeight: 1.2,
          color: INK,
          textAlign: "center",
          whiteSpace: "nowrap",
        }}
      >
        {piece.label}
      </div>
      ) : null}
    </div>
  );
};

export const PaperStage: React.FC<{
  styleId: string;
  sections: ScriptSection[];
  groups: CaptionGroup[];
}> = ({ sections, groups }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const t = frame / fps;

  const visible = sections.filter((s) => t >= s.start - 0.35 && t <= s.end + 0.2);
  const heroKinds = heroKindsFor(sections, groups);

  return (
    <AbsoluteFill>
      <PaperBackground />
      {visible.map((scene, idx) => {
        const words: Word[] = groups
          .filter((g) => g.section === scene.name)
          .reduce<Word[]>((acc, g) => acc.concat(g.words), []);
        const seed = Math.round(scene.start * 1000) + idx * 17 + scene.name.length * 31;
        const rand = rng(seed + 5);
        const isTextCardScene =
          scene.name === "hook" || scene.name === "cta" || idx === visible.length - 1;
        const slot = isTextCardScene ? HERO_SLOT_UPPER : HERO_SLOTS[idx % HERO_SLOTS.length];
        const pieces = buildPieces(scene, words, seed, slot, heroKinds[scene.name]);
        // خريطة حقيقية لو المشهد فيه اسم بلد، وإلا شكل ساحلي بديل
        const named = countryFor(scene.text);
        // بلد حقيقي لكل مشهد: المذكور، وإلا بلد من قائمة السفر بالترتيب
        const FALLBACK_MAPS = ["egy", "tur", "are", "grc", "ita"];
        const code = named && WORLD[named] ? named : FALLBACK_MAPS[idx % FALLBACK_MAPS.length];
        const win = windowFor(code, 0.4);
        const winW = win[2] - win[0];
        const winH = win[3] - win[1];
        const nearCodes = neighbours(win).filter((c) => c !== code);
        const plateRot = -2 + rand() * 4;
        const fadeOut = interpolate(t, [scene.end - 0.22, scene.end + 0.1], [1, 0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
        });
        // حركة كاميرا بطيئة (زوم + بان) — مفيش فريم ثابت
        const prog = interpolate(t, [scene.start, scene.end], [0, 1], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
        });
        const camScale = 1 + 0.055 * prog;
        const camX = (scene.name.length % 2 === 0 ? 1 : -1) * 22 * prog;
        const camY = -16 * prog;
        const draw = interpolate(
          t,
          [scene.start, scene.start + Math.max(1.2, (scene.end - scene.start) * 0.7)],
          [0, 1],
          { extrapolateLeft: "clamp", extrapolateRight: "clamp" }
        );

        const plateW = FRAME_W - MARGIN * 2;
        const plateH = 1060;
        const plateX = MARGIN;
        const plateY = 220;

        return (
          <AbsoluteFill key={scene.name} style={{ opacity: fadeOut }}>
            <AbsoluteFill
              style={{
                transform: `scale(${camScale}) translate(${camX}px, ${camY}px)`,
                transformOrigin: "50% 45%",
              }}
            >
            {/* ورقة الخريطة — شكل ساحلي مختلف لكل مشهد */}
            <div
              style={{
                position: "absolute",
                left: plateX,
                top: plateY,
                width: plateW,
                height: plateH,
                transform: `rotate(${plateRot}deg)`,
                clipPath: tornClip(rng(seed + 11)),
                background: "linear-gradient(150deg, #f7eed8 0%, #e6d7b6 55%, #cfbb98 100%)",
                boxShadow: "0 26px 50px rgba(58,40,16,0.30)",
              }}
            >
              <svg
                width={plateW}
                height={plateH}
                viewBox={`${win[0]} ${win[1]} ${winW} ${winH}`}
                preserveAspectRatio="xMidYMid slice"
                style={{ position: "absolute", inset: 0 }}
              >
                <defs>
                  <pattern id={`hatch-${scene.name}`} width="2.4" height="2.4" patternUnits="userSpaceOnUse" patternTransform="rotate(38)">
                    <line x1="0" y1="0" x2="0" y2="2.4" stroke="#9a7c4f" strokeWidth="0.32" opacity="0.55" />
                  </pattern>
                  <pattern id={`fiber-${scene.name}`} width="4" height="4" patternUnits="userSpaceOnUse">
                    <rect width="4" height="4" fill="#dbc49b" />
                    <path d="M0 1.6 H4" stroke="#cfb891" strokeWidth="0.22" opacity="0.5" />
                    <path d="M1.6 0 V4" stroke="#f2e3c4" strokeWidth="0.22" opacity="0.45" />
                  </pattern>
                </defs>
                <g>
                  {nearCodes.map((c) => (
                    <path key={c} d={WORLD[c].d} fill="#e9d9b6" stroke="#a58a5f" strokeWidth={0.7} opacity={0.85} />
                  ))}
                </g>
                <g>
                  <path d={WORLD[code].d} fill="#3a2610" opacity="0.28" transform={`translate(${winW * 0.012},${winH * 0.016})`} />
                  <path d={WORLD[code].d} fill={`url(#fiber-${scene.name})`} stroke="none" />
                  <path d={WORLD[code].d} fill={`url(#hatch-${scene.name})`} stroke="none" />
                  <path d={WORLD[code].d} fill="none" stroke="#4a3720" strokeWidth={1.5} strokeLinejoin="round" />
                  <path d={WORLD[code].d} fill="none" stroke="#faf2dd" strokeWidth={0.6} strokeLinejoin="round" opacity="0.7" transform={`translate(${-winW * 0.004},${-winH * 0.005})`} />
                </g>
                  <g>
                    {[
                      { fx: 0.34, fy: 0.42 },
                      { fx: 0.62, fy: 0.58 },
                      { fx: 0.46, fy: 0.72 },
                    ].map((c, i) => (
                      <g key={`city${i}`}>
                        <circle
                          cx={WORLD[code].b[0] + (WORLD[code].b[2] - WORLD[code].b[0]) * c.fx}
                          cy={WORLD[code].b[1] + (WORLD[code].b[3] - WORLD[code].b[1]) * c.fy}
                          r={Math.max(winW, winH) * 0.012}
                          fill="none"
                          stroke="#5c4526"
                          strokeWidth={Math.max(winW, winH) * 0.0022}
                          opacity="0.5"
                        />
                        <circle
                          cx={WORLD[code].b[0] + (WORLD[code].b[2] - WORLD[code].b[0]) * c.fx}
                          cy={WORLD[code].b[1] + (WORLD[code].b[3] - WORLD[code].b[1]) * c.fy}
                          r={Math.max(winW, winH) * 0.0045}
                          fill="#5c4526"
                          opacity="0.85"
                        />
                      </g>
                    ))}
                  </g>
              </svg>
              <div
                style={{
                  position: "absolute",
                  inset: 0,
                  opacity: 0.22,
                  mixBlendMode: "multiply",
                  backgroundImage:
                    "repeating-linear-gradient(0deg, rgba(140,110,70,0.10) 0px, rgba(140,110,70,0.10) 1px, transparent 1px, transparent 3px), repeating-linear-gradient(90deg, rgba(160,130,90,0.08) 0px, rgba(160,130,90,0.08) 1px, transparent 1px, transparent 5px)",
                }}
              />
            </div>

            {/* خط السفر المنقّط */}
            <svg
              width={FRAME_W}
              height={FRAME_H}
              viewBox={`0 0 ${FRAME_W} ${FRAME_H}`}
              style={{ position: "absolute", inset: 0 }}
            >
              <path
                d="M210 700 C 380 620, 560 780, 800 690"
                stroke="#8a6f47"
                strokeWidth="5"
                strokeDasharray="14 16"
                fill="none"
                strokeDashoffset={420 * (1 - draw)}
                opacity="0.85"
              />
              <circle cx="800" cy="690" r="9" fill="#8a6f47" opacity={draw} />
            </svg>

            {pieces.map((p) => (
              <PieceView key={p.key} piece={p} t={t} frame={frame} fps={fps} />
            ))}
            </AbsoluteFill>
          </AbsoluteFill>
        );
      })}
    </AbsoluteFill>
  );
};
