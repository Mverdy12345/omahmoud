import React from "react";
import { Composition } from "remotion";
import { VerticalShort } from "./VerticalShort";
import type { RenderProps } from "./props";

/**
 * تسجيل الكومبوزيشن — المدة والخصائص تأتي من --props أثناء الرندر،
 * وهنا نضع قيمًا افتراضية آمنة (يستبدلها Remotion وقت الرندر بالكامل).
 */

const defaultProps: RenderProps = {
  style: "clean-dark",
  durationSec: 10,
  fps: 30,
  hook: "نص افتتاحي تجريبي",
  cta: "",
  sections: [{ name: "hook", text: "نص افتتاحي تجريبي", start: 0, end: 3 }],
  groups: [
    {
      section: "hook",
      start: 0.2,
      end: 1.2,
      words: [
        { word: "نص", start: 0.2, end: 0.7 },
        { word: "افتتاحي", start: 0.7, end: 1.2 },
      ],
    },
  ],
};

export const RemotionRoot: React.FC = () => {
  return (
    <Composition
      id="VerticalShort"
      component={VerticalShort}
      width={1080}
      height={1920}
      fps={30}
      durationInFrames={Math.ceil(defaultProps.durationSec * 30) + 1}
      defaultProps={defaultProps}
      calculateMetadata={({ props }) => ({
        durationInFrames: Math.max(1, Math.ceil(props.durationSec * 30) + 1),
      })}
    />
  );
};
