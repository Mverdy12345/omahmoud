/**
 * الكومبوزيشن الرئيسية — شورت عمودي 1080×1920 @ 30fps.
 *
 * البنية (نمط ShortGPT المبسط):
 *   - كارت Hook بخط كبير أثناء المقطع الافتتاحي
 *   - المتن: خلفية متدرجة متحركة + كابشن كاريوكي كلمة-كلمة (RTL عربي)
 *   - كارت CTA ختامي إن وُجد
 *   - شريط تقدم رفيع أسفل الشاشة
 *
 * الصوت: narration.mp3 مدمج داخل الكومبوزيشن (يُنسخ إلى public/ قبل الرندر).
 * بيانات الإدخال: props.json من worker/assemble.py (عقد ثابت — انظر props.ts).
 */

import React from "react";
import {
  AbsoluteFill,
  Audio,
  Easing,
  interpolate,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { loadFont } from "@remotion/google-fonts/Cairo";
import type { CaptionGroup, RenderProps } from "./props";
import { getStyle } from "./styles";
import { PaperStage } from "./Collage";

const { fontFamily } = loadFont("normal", {
  weights: ["400", "700", "900"],
  subsets: ["arabic", "latin"],
});

const CAPTION_SIZE = 76;
const HOOK_SIZE = 84;
const CTA_SIZE = 72;

/** المجموعة النشطة عند زمن معين */
function activeGroup(groups: CaptionGroup[], t: number): CaptionGroup | null {
  let found: CaptionGroup | null = null;
  for (const g of groups) {
    if (g.start <= t + 0.02) found = g;
    else break;
  }
  return found;
}

export const VerticalShort: React.FC<RenderProps> = ({
  style,
  durationSec,
  hook,
  cta,
  sections,
  groups,
}) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  const s = getStyle(style);
  const t = frame / fps;

  // حدود الأقسام
  const hookSection = sections.find((x) => x.name === "hook");
  const ctaSection = sections.find((x) => x.name === "cta");
  const inHook = Boolean(hookSection && t < hookSection.end + 0.15);
  const inCta = Boolean(ctaSection && t >= ctaSection.start);

  // الخلفية: كولاج ورقي للستايل "collage"، وإلا التدرج المتحرك القديم
  const isCollage = style === "collage";
  const bgScale = interpolate(t, [0, Math.max(durationSec, 1)], [1.02, 1.12], {
    extrapolateRight: "clamp",
  });
  const decoDrift = Math.sin(t * 0.9) * 40;

  // دخول كارت الهوك
  const hookSpring = spring({ frame, fps, config: { damping: 200, mass: 0.8 } });
  const hookOpacity = interpolate(hookSpring, [0, 1], [0, 1]);

  // دخول كارت الـCTA
  const ctaProgress = ctaSection
    ? interpolate(t, [ctaSection.start, ctaSection.start + 0.5], [0, 1], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
        easing: Easing.out(Easing.cubic),
      })
    : 0;

  // الكابشن النشط — ظهور سريع (0.17 ث) للقراءة الواضحة
  const group = activeGroup(groups, t);
  const groupStartFrame = Math.round((group?.start ?? 0) * fps);
  const groupOpacity = interpolate(frame - groupStartFrame, [0, 5], [0.35, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const activeWordIdx = group
    ? group.words.findIndex((w) => w.start <= t && t < w.end + 0.05)
    : -1;
  // إن لم يقع ضمن كلمة محددة → آخر كلمة مرّت
  const highlightIdx = (() => {
    if (!group) return -1;
    if (activeWordIdx >= 0) return activeWordIdx;
    let idx = -1;
    for (let i = 0; i < group.words.length; i++) {
      if (group.words[i].start <= t) idx = i;
    }
    return idx;
  })();

  // شريط التقدم
  const progress = interpolate(frame, [0, durationInFrames - 1], [0, 1]);

  return (
    <AbsoluteFill style={{ backgroundColor: "#000" }}>
      {/* الخلفية: كولاج ورقي أو التدرج المتحرك */}
      {isCollage ? (
        <PaperStage styleId={style} sections={sections} groups={groups} />
      ) : (
        <>
          <AbsoluteFill style={{ background: s.background, transform: `scale(${bgScale})` }} />
          <AbsoluteFill style={{ justifyContent: "center", alignItems: "center", overflow: "hidden" }}>
            <div
              style={{
                position: "absolute",
                width: 900,
                height: 900,
                borderRadius: "50%",
                background: s.decorationColor,
                filter: "blur(120px)",
                top: -260 - decoDrift,
                left: -180,
              }}
            />
            <div
              style={{
                position: "absolute",
                width: 700,
                height: 700,
                borderRadius: "50%",
                background: s.decorationColor,
                filter: "blur(140px)",
                bottom: -220 + decoDrift,
                right: -160,
              }}
            />
          </AbsoluteFill>
        </>
      )}

      {/* كارت الهوك */}
      {inHook && hook ? (
        <AbsoluteFill
          style={{
            justifyContent: "center",
            alignItems: "center",
            padding: "0 60px",
            opacity: hookOpacity,
          }}
        >
          <div
            dir="rtl"
            style={{
              display: "flex",
              flexDirection: "row",
              alignItems: "center",
              background: isCollage ? "rgba(14,18,26,0.92)" : "transparent",
              borderRadius: isCollage ? 34 : 0,
              padding: isCollage ? "52px 42px" : 0,
              boxShadow: isCollage ? "0 28px 60px rgba(30,20,8,0.45)" : "none",
              border: isCollage ? "1px solid rgba(255,255,255,0.10)" : "none",
              maxWidth: 960,
            }}
          >
          <div
            style={{
              width: 18,
              height: 200,
              borderRadius: 10,
              background: s.accentColor,
              marginInlineEnd: 36,
              alignSelf: "center",
            }}
          />
          <h1
            dir="rtl"
            style={{
              flex: 1,
              fontFamily,
              fontWeight: 900,
              fontSize: HOOK_SIZE,
              lineHeight: 1.35,
              color: s.textColor,
              textAlign: "right",
              textShadow: `0 4px 30px ${s.shadowColor}`,
              margin: 0,
            }}
          >
            {hook}
          </h1>
          </div>
        </AbsoluteFill>
      ) : null}

      {/* كارت الـCTA */}
      {inCta && cta ? (
        <AbsoluteFill
          style={{
            justifyContent: "center",
            alignItems: "center",
            padding: "0 90px",
            opacity: ctaProgress,
            transform: `scale(${interpolate(ctaProgress, [0, 1], [0.92, 1])})`,
          }}
        >
          <div
            dir="rtl"
            style={{
              fontFamily,
              fontWeight: 700,
              fontSize: CTA_SIZE,
              lineHeight: 1.4,
              color: s.textColor,
              textAlign: "center",
              background: s.shadowColor,
              border: `3px solid ${s.accentColor}`,
              borderRadius: 40,
              padding: "56px 64px",
              maxWidth: 900,
              textShadow: "none",
            }}
          >
            {cta}
          </div>
        </AbsoluteFill>
      ) : null}

      {/* الكابشن الكاريوكي (خارج الهوك/الـCTA) */}
      {!inHook && !inCta && group ? (
        <AbsoluteFill
          style={{
            justifyContent: "flex-end",
            alignItems: "center",
            paddingBottom: 260,
            paddingInline: 70,
            opacity: groupOpacity,
          }}
        >
          <div
            dir="rtl"
            style={{
              display: "flex",
              flexWrap: "wrap",
              justifyContent: "center",
              alignItems: "center",
              gap: "6px 18px",
              background: isCollage ? "rgba(12,16,24,0.82)" : "transparent",
              borderRadius: isCollage ? 26 : 0,
              padding: isCollage ? "22px 34px" : 0,
              boxShadow: isCollage ? "0 18px 40px rgba(30,20,8,0.35)" : "none",
              fontFamily,
              fontWeight: 700,
              fontSize: CAPTION_SIZE,
              lineHeight: 1.5,
              color: s.textColor,
              textAlign: "center",
              textShadow: `0 3px 22px ${s.shadowColor}, 0 1px 6px ${s.shadowColor}`,
            }}
          >
            {group.words.map((w, i) => {
              const isHi = i === highlightIdx;
              return (
                <span
                  key={`${w.start}-${i}`}
                  style={{
                    color: isHi ? s.accentColor : s.textColor,
                    transform: isHi ? "scale(1.08)" : "scale(1)",
                    transition: "none",
                    display: "inline-block",
                  }}
                >
                  {w.word}
                </span>
              );
            })}
          </div>
        </AbsoluteFill>
      ) : null}

      {/* شريط التقدم */}
      <div
        style={{
          position: "absolute",
          bottom: 0,
          left: 0,
          right: 0,
          height: 10,
          background: s.shadowColor,
        }}
      >
        <div
          style={{
            width: `${progress * 100}%`,
            height: "100%",
            background: s.accentColor,
          }}
        />
      </div>

      {/* التعليق الصوتي — يُنسخ إلى public/ قبل الرندر */}
      <Audio src={staticFile("narration.mp3")} />
    </AbsoluteFill>
  );
};
