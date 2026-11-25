import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_SOURCES = Number(process.env.MAX_SOURCES || 10);
const SOURCE_MAX_MB = Number(process.env.SOURCE_MAX_MB || 200);
const OUTPUT_MAX_MB = Number(process.env.OUTPUT_MAX_MB || 150);
const MAX_TOTAL_DURATION_SEC = Number(process.env.MAX_TOTAL_DURATION_SEC || 600);

/** GET /api/config — حدود الخدمة + version */
export async function GET() {
  return NextResponse.json({
    version: "2.0.0",
    limits: {
      maxSources: MAX_SOURCES,
      sourceMaxMb: SOURCE_MAX_MB,
      outputMaxMb: OUTPUT_MAX_MB,
      maxTotalDurationSec: MAX_TOTAL_DURATION_SEC,
      uploadChunkBytes: 4 * 1024 * 1024,
      outputRetentionHours: 24,
    },
    videoOutput: {
      codec: "libx264",
      crf: 18,
      audioCodec: "aac",
      audioBitrate: "192k",
      audioSampleRate: 44100,
      maxResolution: "1920x1080",
      fps: 30,
      pixelFormat: "yuv420p",
      faststart: true,
    },
  });
}
