import { spawn } from "child_process";
import { promises as fs } from "fs";
import path from "path";
import os from "os";
import {
  getJob,
  updateJob,
  listSources,
  appendSourceChunk,
  appendOutputChunk,
  deleteSourceChunks,
  outputSize,
} from "./turso";
import { formatBytes } from "./utils";

/**
 * محرك الدمج — يستخدم ffmpeg-static + ffprobe-static.
 *
 * تدفق المعالجة:
 * 1) ffprobe لكل مصدر (الدقة، معدل الإطارات، المدة، وجود صوت)
 * 2) تحميل المصادر URL إلى /tmp
 * 3) توحيد كل المصادر: scale+pad إلى أكبر دقة (حد 1920×1080، أبعاد زوجية)، fps=30، setsar=1، yuv420p
 * 4) concat:n=:v=1:a=1 (إضافة anullsrc للمصادر بلا صوت)
 * 5) libx264 CRF 18 + AAC 192k/44100Hz + faststart
 * 6) قراءة -progress pipe:1 لحساب النسبة من المدة الإجمالية
 * 7) تخزين الناتج في output_chunks (صفوف 2MB)
 */

// الثنائيات — يجب أن تكون متاحة في المسار
function ffmpegPath(): string {
  // ffmpeg-static يوفر المسار المطلق للثنائي
  return require("ffmpeg-static") as unknown as string;
}

function ffprobePath(): string {
  const p = require("ffprobe-static");
  // ffprobe-static يصدّر path على أنظمة POSIX، و path.win32 على ويندوز
  const pathStr = (p as any).path || (p as any).default?.path;
  if (!pathStr) throw new Error("ffprobe-static binary not found");
  return pathStr as string;
}

/** ضمان صلاحية تنفيذ الثنائي — قد يفقدها على بعض الاستضافات */
async function ensureExecutable(p: string): Promise<string> {
  try {
    await fs.access(p);
    // نسخ إلى /tmp مع صلاحية 755 إن لزم
    const tmp = path.join(os.tmpdir(), path.basename(p));
    try {
      await fs.copyFile(p, tmp);
      await fs.chmod(tmp, 0o755);
      return tmp;
    } catch {
      return p;
    }
  } catch {
    throw new Error(`binary not found: ${p}`);
  }
}

interface ProbeResult {
  width: number;
  height: number;
  fps: number;
  duration: number;
  hasAudio: boolean;
}

async function probe(file: string): Promise<ProbeResult> {
  const ff = await ensureExecutable(ffprobePath());
  const args = [
    "-v", "error",
    "-select_streams", "v:0",
    "-show_entries", "stream=width,height,r_frame_rate:format=duration",
    "-of", "json",
    file,
  ];
  const out = await runCmd(ff, args);
  let json: any = null;
  try {
    json = JSON.parse(out);
  } catch {
    // ignore
  }
  const stream = json?.streams?.[0] || {};
  const duration = Number(json?.format?.duration || stream.duration || 0);
  const width = Number(stream.width || 0);
  const height = Number(stream.height || 0);
  let fps = 30;
  if (stream.r_frame_rate && typeof stream.r_frame_rate === "string") {
    const [num, den] = stream.r_frame_rate.split("/").map((x: string) => Number(x));
    if (den && !isNaN(num)) fps = num / den;
  }
  // فحص وجود صوت
  const audioArgs = ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_type", "-of", "json", file];
  const audioOut = await runCmd(ff, audioArgs);
  let audioJson: any = null;
  try {
    audioJson = JSON.parse(audioOut);
  } catch {
    // ignore
  }
  const hasAudio = !!(audioJson?.streams?.[0]?.codec_type === "audio");
  return { width, height, fps: fps || 30, duration, hasAudio };
}

function runCmd(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    child.stdout.on("data", (c) => chunks.push(c));
    child.stderr.on("data", (c) => errChunks.push(c));
    child.on("error", reject);
    child.on("close", (code) => {
      const out = Buffer.concat(chunks).toString("utf8");
      if (code !== 0) {
        const err = Buffer.concat(errChunks).toString("utf8");
        reject(new Error(`${path.basename(cmd)} exit ${code}: ${err.slice(0, 400)}`));
      } else {
        resolve(out);
      }
    });
  });
}

/** تنزيل رابط إلى ملف مؤقت */
async function downloadToTmp(url: string, idx: number): Promise<string> {
  const tmp = path.join(os.tmpdir(), `merge-src-${idx}-${Date.now()}.mp4`);
  const resp = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!resp.ok) throw new Error(`Download failed (HTTP ${resp.status})`);
  const buf = Buffer.from(await resp.arrayBuffer());
  await fs.writeFile(tmp, buf);
  return tmp;
}

export interface MergeProgress {
  progress: number; // 0..100
  message?: string;
}

export interface MergeEngineResult {
  ok: boolean;
  videoUrl: string | null;
  downloadUrl: string | null;
  size: number | null;
  duration: number | null;
  resolution: string | null;
  error: string | null;
}

const MAX_SOURCES = Number(process.env.MAX_SOURCES || 10);
const SOURCE_MAX_MB = Number(process.env.SOURCE_MAX_MB || 200);
const OUTPUT_MAX_MB = Number(process.env.OUTPUT_MAX_MB || 150);
const MAX_TOTAL_DURATION_SEC = Number(process.env.MAX_TOTAL_DURATION_SEC || 600);
const PRESET = process.env.FFMPEG_PRESET || "medium";

/** تنفيذ الدمج الفعلي لمهمة موجودة في القاعدة */
export async function runMergeJob(jobId: string, onProgress?: (p: MergeProgress) => void): Promise<MergeEngineResult> {
  const job = await getJob(jobId);
  if (!job) {
    return { ok: false, videoUrl: null, downloadUrl: null, size: null, duration: null, resolution: null, error: "job not found" };
  }
  if (job.status === "done") {
    return { ok: true, videoUrl: job.video_url, downloadUrl: job.download_url, size: job.size, duration: job.duration, resolution: job.resolution, error: null };
  }
  if (job.status === "processing") {
    return { ok: false, videoUrl: null, downloadUrl: null, size: null, duration: null, resolution: null, error: "already processing" };
  }

  await updateJob(jobId, { status: "processing", progress: 0, error: null });
  onProgress?.({ progress: 0, message: "بدء المعالجة…" });

  const sources = await listSources(jobId);
  if (sources.length < 2) {
    await updateJob(jobId, { status: "failed", error: "الدمج يحتاج مقطعين على الأقل", progress: 0 });
    return { ok: false, videoUrl: null, downloadUrl: null, size: null, duration: null, resolution: null, error: "الدمج يحتاج مقطعين على الأقل" };
  }

  const tmpFiles: string[] = [];
  const workdir = path.join(os.tmpdir(), `merge-${jobId}`);
  try {
    await fs.mkdir(workdir, { recursive: true });

    // 1) تنزيل المصادر URL إلى /tmp
    const probes: ProbeResult[] = [];
    let totalDuration = 0;
    for (let i = 0; i < sources.length; i++) {
      const src = sources[i];
      let file: string;
      if (src.kind === "url" && src.url) {
        onProgress?.({ progress: Math.round((i / sources.length) * 40), message: `تنزيل المصدر ${i + 1}/${sources.length}` });
        file = await downloadToTmp(src.url, i);
        // فحص الحجم
        const stat = await fs.stat(file);
        if (stat.size > SOURCE_MAX_MB * 1024 * 1024) {
          throw new Error(`المصدر ${i + 1} يتجاوز الحد الأقصى ${SOURCE_MAX_MB}MB (${formatBytes(stat.size)})`);
        }
      } else if (src.kind === "file") {
        // اقرأ الأجزاء من source_chunks وأعد تركيبها
        file = path.join(workdir, `src-${i}.mp4`);
        await reconstructSource(jobId, src.id, file);
      } else {
        throw new Error(`مصدر غير مدعوم: ${src.kind}`);
      }
      tmpFiles.push(file);
      const p = await probe(file);
      probes.push(p);
      totalDuration += p.duration;
      if (totalDuration > MAX_TOTAL_DURATION_SEC) {
        throw new Error(`مجموع مدد المصادر يتجاوز الحد الأقصى ${MAX_TOTAL_DURATION_SEC} ثانية`);
      }
    }

    // 2) حساب الدقة الموحدة (أكبر دقة، حد 1920×1080، أبعاد زوجية)
    let maxW = 0, maxH = 0;
    for (const p of probes) {
      if (p.width > maxW) maxW = p.width;
      if (p.height > maxH) maxH = p.height;
    }
    if (maxW > 1920) { const ratio = 1920 / maxW; maxW = 1920; maxH = Math.round(maxH * ratio); }
    if (maxH > 1080) { const ratio = 1080 / maxH; maxH = 1080; maxW = Math.round(maxW * ratio); }
    // أبعاد زوجية
    maxW = Math.max(2, maxW - (maxW % 2));
    maxH = Math.max(2, maxH - (maxH % 2));
    const targetRes = `${maxW}x${maxH}`;

    // 3) بناء filter_complex: لكل مصدر scale+pad+fps+setsar+format، ثم concat
    // إن لم يوجد صوت نضيف anullsrc كمدخل منفصل
    const filterParts: string[] = [];
    const inputArgs: string[] = [];
    // عدد المدخلات الصوتية الإضافية (anullsrc)
    let audioExtraInputs = 0;
    for (let i = 0; i < sources.length; i++) {
      inputArgs.push("-i", tmpFiles[i]);
      if (!probes[i].hasAudio) {
        // نضيف anullsrc كمدخل إضافي
        inputArgs.push("-f", "lavfi", "-t", String(probes[i].duration || 1), "-i", `anullsrc=channel_layout=stereo:sample_rate=44100`);
        audioExtraInputs++;
      }
    }
    // بناء الـ filter: لكل مصدر
    // [v0] scale+pad+fps+setsar+format → [v0p]
    // [a0] or [anull0] → aformat → [a0p]
    const labelsV: string[] = [];
    const labelsA: string[] = [];
    let extraIdx = 0;
    for (let i = 0; i < sources.length; i++) {
      const inputIdx = i + extraIdx; // المؤشر الفعلي في قائمة inputArgs
      filterParts.push(
        `[${inputIdx}:v]scale=${maxW}:${maxH}:force_original_aspect_ratio=decrease,pad=${maxW}:${maxH}:(ow-iw)/2:(oh-ih)/2:black,fps=30,setsar=1,format=yuv420p[v${i}]`
      );
      if (probes[i].hasAudio) {
        filterParts.push(`[${inputIdx}:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo[a${i}]`);
      } else {
        const nullIdx = inputIdx + 1; // مدخل anullsrc التالي مباشرة
        filterParts.push(`[${nullIdx}:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo[a${i}]`);
        extraIdx++;
      }
      labelsV.push(`[v${i}]`);
      labelsA.push(`[a${i}]`);
    }
    filterParts.push(`${labelsV.join("")}concat=n=${sources.length}:v=1:a=0[vout]`);
    filterParts.push(`${labelsA.join("")}concat=n=${sources.length}:v=0:a=1[aout]`);

    const outFile = path.join(workdir, "out.mp4");
    const ffmpeg = await ensureExecutable(ffmpegPath());
    const ffArgs = [
      "-y",
      ...inputArgs,
      "-filter_complex", filterParts.join(";"),
      "-map", "[vout]",
      "-map", "[aout]",
      "-c:v", "libx264",
      "-preset", PRESET,
      "-crf", "18",
      "-pix_fmt", "yuv420p",
      "-c:a", "aac",
      "-b:a", "192k",
      "-ar", "44100",
      "-movflags", "+faststart",
      "-progress", "pipe:1",
      "-nostats",
      outFile,
    ];

    await runFfmpegWithProgress(ffmpeg, ffArgs, totalDuration, (p) => {
      // 40-90% للترميز
      const enc = 40 + Math.round(p * 0.5);
      onProgress?.({ progress: Math.min(90, enc), message: `ترميز… ${enc}%` });
      updateJob(jobId, { progress: Math.min(90, enc) }).catch(() => {});
    });

    // 4) فحص حجم الناتج
    const stat = await fs.stat(outFile);
    if (stat.size > OUTPUT_MAX_MB * 1024 * 1024) {
      throw new Error(`حجم الناتج يتجاوز الحد الأقصى ${OUTPUT_MAX_MB}MB (${formatBytes(stat.size)})`);
    }

    // 5) فحص الناتج: مدة + دقة
    const outProbe = await probe(outFile);
    onProgress?.({ progress: 95, message: "حفظ الناتج…" });

    // 6) تخزين الناتج في output_chunks (صفوف 2MB)
    await storeOutput(jobId, outFile);
    await deleteSourceChunks(jobId);

    const base = (process.env.MERGER_API_BASE || "").replace(/\/$/, "");
    const videoUrl = `${base}/api/jobs/${jobId}/video`;
    const downloadUrl = `${base}/api/jobs/${jobId}/video?download=1`;
    const size = stat.size;
    const duration = outProbe.duration;
    const resolution = outProbe.width && outProbe.height ? `${outProbe.width}x${outProbe.height}` : targetRes;

    await updateJob(jobId, {
      status: "done",
      progress: 100,
      video_url: videoUrl,
      download_url: downloadUrl,
      size,
      duration,
      resolution,
      error: null,
    });
    onProgress?.({ progress: 100, message: "اكتمل الدمج" });

    return { ok: true, videoUrl, downloadUrl, size, duration, resolution, error: null };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await updateJob(jobId, { status: "failed", error: msg, progress: 0 });
    return { ok: false, videoUrl: null, downloadUrl: null, size: null, duration: null, resolution: null, error: msg };
  } finally {
    // تنظيف /tmp
    for (const f of tmpFiles) {
      try { await fs.unlink(f); } catch {}
    }
    try {
      const workdir2 = path.join(os.tmpdir(), `merge-${jobId}`);
      await fs.rm(workdir2, { recursive: true, force: true });
    } catch {}
  }
}

function runFfmpegWithProgress(
  cmd: string,
  args: string[],
  totalDuration: number,
  onProgress: (p: number) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let buffer = "";
    const errChunks: Buffer[] = [];
    child.stdout.on("data", (c) => {
      buffer += c.toString("utf8");
      let idx;
      while ((idx = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;
        // ffmpeg -progress يكتب key=value
        if (line.startsWith("out_time_us=")) {
          const us = Number(line.split("=")[1]);
          const sec = us / 1_000_000;
          const ratio = totalDuration > 0 ? Math.min(1, sec / totalDuration) : 0;
          onProgress(Math.round(ratio * 100));
        }
      }
    });
    child.stderr.on("data", (c) => errChunks.push(c));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        const err = Buffer.concat(errChunks).toString("utf8");
        reject(new Error(`ffmpeg exit ${code}: ${err.slice(-600)}`));
      } else {
        resolve();
      }
    });
  });
}

/** إعادة تركيب ملف المصدر من الأجزاء في source_chunks */
async function reconstructSource(jobId: string, sourceId: string, outPath: string): Promise<void> {
  const db = (await import("./turso")).getDb();
  let seq = 0;
  const chunks: Buffer[] = [];
  while (true) {
    const r = await db.execute({
      sql: "SELECT chunk FROM source_chunks WHERE job_id = ? AND source_id = ? AND seq >= ? ORDER BY seq ASC LIMIT 8",
      args: [jobId, sourceId, seq],
    });
    if (r.rows.length === 0) break;
    for (const row of r.rows) {
      const c = (row as Record<string, unknown>).chunk;
      if (c === null || c === undefined) continue;
      if (c instanceof Uint8Array) chunks.push(Buffer.from(c));
      else if (typeof c === "string") chunks.push(Buffer.from(c, "base64"));
      else if (c instanceof ArrayBuffer) chunks.push(Buffer.from(c));
      else if (ArrayBuffer.isView(c as object)) {
        const view = c as ArrayBufferView;
        chunks.push(Buffer.from(view.buffer, view.byteOffset, view.byteLength));
      } else {
        try { chunks.push(Buffer.from(c as unknown as ArrayBuffer)); } catch { /* ignore */ }
      }
    }
    const lastSeq = Number((r.rows[r.rows.length - 1] as Record<string, unknown>).seq);
    if (isNaN(lastSeq)) break;
    seq = lastSeq + 1;
  }
  if (chunks.length === 0) throw new Error(`source ${sourceId} has no chunks`);
  await fs.writeFile(outPath, Buffer.concat(chunks));
}

/** تخزين الفيديو الناتج في output_chunks (صفوف 2MB) */
async function storeOutput(jobId: string, file: string): Promise<void> {
  const CHUNK = 2 * 1024 * 1024; // 2MB
  const buf = await fs.readFile(file);
  let seq = 0;
  for (let off = 0; off < buf.length; off += CHUNK) {
    const slice = buf.subarray(off, Math.min(off + CHUNK, buf.length));
    await appendOutputChunk(jobId, seq, new Uint8Array(slice));
    seq++;
  }
  const totalSize = await outputSize(jobId);
  if (totalSize !== buf.length) {
    // تحذير فقط
    console.warn(`[merge] size mismatch: expected ${buf.length}, got ${totalSize}`);
  }
}

export { MAX_SOURCES, SOURCE_MAX_MB, OUTPUT_MAX_MB, MAX_TOTAL_DURATION_SEC };
