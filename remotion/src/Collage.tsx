/**
 * مشاهد الكولاج الورقي — بديل الخلفية المتدرجة في VerticalShort.
 *
 * كل قسم في السكريبت = لقطة كاملة لوحدها (مش خريطة ثابتة بتتراكم عليها صور):
 *   - ورقة قديمة (خريطة) كخلفية للشوت
 *   - قطعة أرض/خريطة ممزقة كبيرة تدخل في أول اللقطة
 *   - عناصر ورقية مقصوصة تدخل بترتيب الكلام (كلمة لكل عنصر) من جهات مختلفة
 *   - كاميرا مقفولة: مفيش زووم ولا بان، بس حياة ورق خفيفة
 *   - خط منقّط بيرسم نفسه بين العناصر
 *
 * مفيش أي صور خارجية — كله CSS/SVG، فالرندر على Actions مش محتاج تحميل أصول.
 * العناصر دي placeholders واضحة لحد ما عناصر Flow الحقيقية تتوفر.
 */

import React from "react";
import {
  AbsoluteFill,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import type { CaptionGroup, ScriptSection } from "./props";

const PAPER = "#ece0c6";
const PAPER_DEEP = "#d8c6a6";
const INK = "#2b2118";

type Word = { word: string; start: number; end: number };

type Piece = {
  key: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
  at: number;
  dir: number;
  icon: number;
  clip: string;
  land: boolean;
};

/** مولّد أرقام شبه عشوائي ثابت (نفس البذرة = نفس المشهد في كل رندر) */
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

/** حدود ممزقة للورقة (polygon عشوائي حول المحيط) */
function tornClip(rand: () => number): string {
  const pts: string[] = [];
  let i: number;
  let f: number;
  for (i = 0; i <= 4; i++) {
    f = (i / 4) * 100;
    pts.push(`${f.toFixed(1)}% ${(1 + rand() * 3.5).toFixed(1)}%`);
  }
  for (i = 0; i <= 4; i++) {
    f = (i / 4) * 100;
    pts.push(`${(96.5 + rand() * 3.5).toFixed(1)}% ${f.toFixed(1)}%`);
  }
  for (i = 4; i >= 0; i--) {
    f = (i / 4) * 100;
    pts.push(`${f.toFixed(1)}% ${(95.5 + rand() * 3.5).toFixed(1)}%`);
  }
  for (i = 4; i >= 0; i--) {
    f = (i / 4) * 100;
    pts.push(`${(1 + rand() * 3.5).toFixed(1)}% ${f.toFixed(1)}%`);
  }
  return `polygon(${pts.join(",")})`;
}

function nearestWord(words: Word[], at: number): string {
  if (!words.length) return "";
  let idx = 0;
  let bestD = Math.abs(words[0].start - at);
  for (let i = 0; i < words.length; i++) {
    const d = Math.abs(words[i].start - at);
    if (d < bestD) {
      bestD = d;
      idx = i;
    }
  }
  // كلمة أو كلمتين من نفس اللحظة — أوضح على الشاشة
  const first = words[idx].word;
  const second = words[idx + 1] ? words[idx + 1].word : "";
  const joined = second ? `${first} ${second}` : first;
  return joined.length <= 16 ? joined : first;
}

function shorten(s: string, max = 16): string {
  const clean = (s || "").replace(/[؟!.,،؛:]+$/g, "").trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

/** بناء عناصر مشهد واحد من كلمات القسم نفسه */
function buildScene(scene: ScriptSection, words: Word[], seed: number): Piece[] {
  const rand = rng(seed);
  const dur = Math.max(0.8, scene.end - scene.start);
  const n = Math.min(4, Math.max(2, Math.round(dur / 1.4)));
  const out: Piece[] = [];

  out.push({
    key: `${scene.name}-land`,
    label: "",
    x: 6 + rand() * 5,
    y: 13 + rand() * 5,
    w: 82 + rand() * 7,
    h: 48 + rand() * 7,
    rot: -2.5 + rand() * 5,
    at: scene.start + 0.02,
    dir: 190 + rand() * 50,
    icon: -1,
    clip: tornClip(rand),
    land: true,
  });

  const slots = [
    { x: 7, y: 17 },
    { x: 51, y: 16 },
    { x: 10, y: 40 },
    { x: 52, y: 38 },
    { x: 30, y: 29 },
  ];
  // ترتيب عشوائي ثابت للفتحات — عناصر من غير تراكب
  const order = [0, 1, 2, 3, 4];
  for (let k = order.length - 1; k > 0; k--) {
    const j = Math.floor(rand() * (k + 1));
    const tmp = order[k];
    order[k] = order[j];
    order[j] = tmp;
  }
  for (let i = 0; i < n; i++) {
    const at = scene.start + 0.3 + ((i + 1) * (dur * 0.6)) / n;
    const label = shorten(nearestWord(words, at) || scene.text);
    const quad = Math.floor(rand() * 4);
    const dir = [0, 90, 180, 270][quad] + (rand() * 30 - 15);
    const slot = slots[order[i % slots.length]];
    out.push({
      key: `${scene.name}-el${i}`,
      label,
      x: slot.x + rand() * 3,
      y: slot.y + rand() * 3,
      w: 300 + rand() * 90,
      h: 205 + rand() * 60,
      rot: -7 + rand() * 14,
      at,
      dir,
      icon: i % 4,
      clip: tornClip(rand),
      land: false,
    });
  }
  return out;
}

const ICONS: string[] = ["pin", "arrow", "ring", "star"];

const Icon: React.FC<{ kind: number; size: number }> = ({ kind, size }) => {
  const name = ICONS[kind % ICONS.length];
  const stroke = INK;
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none">
      {name === "pin" ? (
        <>
          <circle cx="32" cy="26" r="12" stroke={stroke} strokeWidth="5" />
          <path d="M32 38 L32 56" stroke={stroke} strokeWidth="5" strokeLinecap="round" />
        </>
      ) : null}
      {name === "arrow" ? (
        <>
          <path d="M10 46 L52 18" stroke={stroke} strokeWidth="5" strokeLinecap="round" />
          <path d="M52 18 L36 18 M52 18 L50 34" stroke={stroke} strokeWidth="5" strokeLinecap="round" />
        </>
      ) : null}
      {name === "ring" ? (
        <>
          <circle cx="32" cy="32" r="18" stroke={stroke} strokeWidth="5" />
          <circle cx="32" cy="32" r="6" fill={stroke} />
        </>
      ) : null}
      {name === "star" ? (
        <path
          d="M32 8 L39 25 L57 27 L43 39 L47 56 L32 47 L17 56 L21 39 L7 27 L25 25 Z"
          stroke={stroke}
          strokeWidth="4"
          strokeLinejoin="round"
        />
      ) : null}
    </svg>
  );
};

const PaperBackground: React.FC = () => (
  <AbsoluteFill style={{ backgroundColor: PAPER }}>
    <AbsoluteFill style={{ background: `radial-gradient(120% 90% at 50% 0%, ${PAPER} 0%, ${PAPER_DEEP} 100%)` }} />
    <svg width="1080" height="1920" viewBox="0 0 1080 1920" style={{ position: "absolute", inset: 0 }}>
      <defs>
        <filter id="grain">
          <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="3" stitchTiles="stitch" />
          <feColorMatrix type="saturate" values="0" />
        </filter>
      </defs>
      <g stroke="#b9a582" strokeWidth="2" fill="none" opacity="0.35">
        <path d="M-40 320 C 240 250, 520 400, 1120 300" />
        <path d="M-40 700 C 300 640, 700 780, 1120 690" />
        <path d="M-40 1180 C 260 1110, 640 1260, 1120 1150" />
        <path d="M-40 1600 C 320 1540, 720 1670, 1120 1580" />
        <path d="M240 -40 C 300 380, 200 900, 320 1960" />
        <path d="M700 -40 C 760 420, 660 980, 780 1960" />
      </g>
      <rect width="1080" height="1920" filter="url(#grain)" opacity="0.06" />
    </svg>
    <AbsoluteFill
      style={{
        background: "radial-gradient(80% 60% at 50% 45%, rgba(0,0,0,0) 40%, rgba(60,42,20,0.28) 100%)",
      }}
    />
  </AbsoluteFill>
);

const PieceView: React.FC<{ piece: Piece; t: number; frame: number; fps: number; accent: string }> = ({
  piece,
  t,
  frame,
  fps,
  accent,
}) => {
  const localFrame = frame - Math.round(piece.at * fps);
  const enter = spring({ frame: localFrame, fps, config: { damping: 200, mass: 0.75 } });
  const rad = (piece.dir * Math.PI) / 180;
  const dx = (1 - enter) * 1300 * Math.cos(rad);
  const dy = (1 - enter) * 1300 * Math.sin(rad);
  const wobble = Math.sin(t * 1.1 + piece.x) * 0.35;
  const rot = piece.rot + (1 - enter) * -14 + wobble;
  const opacity = interpolate(enter, [0, 0.35], [0, 1], { extrapolateRight: "clamp" });

  return (
    <div
      style={{
        position: "absolute",
        left: `${piece.x}%`,
        top: `${piece.y}%`,
        width: piece.land ? `${piece.w}%` : piece.w,
        height: piece.land ? `${piece.h}%` : piece.h,
        opacity,
        transform: `translate(${dx}px, ${dy}px) rotate(${rot}deg)`,
        clipPath: piece.clip,
        background: piece.land
          ? "linear-gradient(150deg, #f6ecd6 0%, #e3d3b2 55%, #cdb894 100%)"
          : "linear-gradient(160deg, #fffdf6 0%, #f3e8d1 70%, #e2d2b4 100%)",
        boxShadow: piece.land
          ? "0 26px 48px rgba(58,40,16,0.30)"
          : "0 20px 36px rgba(58,40,16,0.34)",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 10,
        padding: piece.land ? 30 : 18,
        boxSizing: "border-box",
      }}
    >
      {piece.land ? (
        <svg width="100%" height="100%" viewBox="0 0 700 500" style={{ position: "absolute", inset: 0, opacity: 0.5 }}>
          <g stroke="#a88f6a" strokeWidth="2.5" fill="none" strokeDasharray="10 12">
            <path d="M60 380 C 180 300, 220 200, 360 180 C 470 165, 560 240, 640 200" />
          </g>
          <g fill="#c7b08a" opacity="0.55">
            <circle cx="150" cy="300" r="7" />
            <circle cx="360" cy="180" r="7" />
            <circle cx="600" cy="230" r="7" />
          </g>
        </svg>
      ) : null}
      {!piece.land && piece.icon >= 0 ? <Icon kind={piece.icon} size={46} /> : null}
      {piece.label ? (
        <div
          dir="rtl"
          style={{
            fontFamily: "Cairo, system-ui, sans-serif",
            fontWeight: 900,
            fontSize: piece.land ? 40 : 44,
            lineHeight: 1.25,
            color: INK,
            textAlign: "center",
            textShadow: `0 2px 0 ${accent}22`,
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

  const accent = "#1f3b5c";
  const visible = sections.filter((s) => t >= s.start - 0.35 && t <= s.end + 0.2);

  return (
    <AbsoluteFill>
      <PaperBackground />
      {visible.map((scene, idx) => {
        const words: Word[] = groups
          .filter((g) => g.section === scene.name)
          .reduce<Word[]>((acc, g) => acc.concat(g.words), []);
        const seed = Math.round(scene.start * 1000) + idx * 17 + scene.name.length * 31;
        const pieces = buildScene(scene, words, seed);
        const fadeOut = interpolate(t, [scene.end - 0.22, scene.end + 0.1], [1, 0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
        });
        const draw = interpolate(t, [scene.start, scene.start + Math.max(1.2, (scene.end - scene.start) * 0.7)], [0, 1], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
        });
        return (
          <AbsoluteFill key={scene.name} style={{ opacity: fadeOut }}>
            <svg width="1080" height="1920" viewBox="0 0 1080 1920" style={{ position: "absolute", inset: 0 }}>
              <path
                d="M240 620 C 380 780, 560 700, 760 980"
                stroke="#8a6f47"
                strokeWidth="5"
                strokeDasharray="14 16"
                fill="none"
                strokeDashoffset={360 * (1 - draw)}
                opacity="0.85"
              />
            </svg>
            {pieces.map((p) => (
              <PieceView key={p.key} piece={p} t={t} frame={frame} fps={fps} accent={accent} />
            ))}
          </AbsoluteFill>
        );
      })}
    </AbsoluteFill>
  );
};
