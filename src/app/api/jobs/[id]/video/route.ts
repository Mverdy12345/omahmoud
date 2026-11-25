import { NextRequest } from "next/server";
import { ensureSchema, getJob, readOutputBlob } from "@/lib/turso";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/jobs/{id}/video — بث الفيديو الناتج بدعم Range.
 * ?download=1 لفرض التحميل (Content-Disposition: attachment).
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await ensureSchema();
  } catch (err) {
    console.error("[jobs/[id]/video] ensureSchema failed:", err);
  }
  const { id } = await params;
  if (!id) {
    return new Response(JSON.stringify({ error: "id مطلوب" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }
  const job = await getJob(id);
  if (!job) {
    return new Response(JSON.stringify({ error: "المهمة غير موجودة" }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    });
  }
  if (job.status !== "done") {
    return new Response(JSON.stringify({ error: "الفيديو غير جاهز بعد" }), {
      status: 409,
      headers: { "Content-Type": "application/json" },
    });
  }

  const buf = await readOutputBlob(id);
  if (!buf || buf.length === 0) {
    return new Response(JSON.stringify({ error: "الفيديو غير موجود (قد يكون حُذف)" }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    });
  }

  const download = req.nextUrl.searchParams.get("download") === "1";
  const rangeHeader = req.headers.get("range");

  const headers = new Headers();
  headers.set("Content-Type", "video/mp4");
  headers.set("Accept-Ranges", "bytes");
  headers.set("Cache-Control", "private, max-age=3600");
  if (download) {
    headers.set("Content-Disposition", `attachment; filename="merged-${id}.mp4"`);
  } else {
    headers.set("Content-Disposition", `inline; filename="merged-${id}.mp4"`);
  }

  // دعم Range
  if (rangeHeader) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
    if (m) {
      let start = m[1] ? parseInt(m[1], 10) : 0;
      let end = m[2] ? parseInt(m[2], 10) : buf.length - 1;
      if (isNaN(start)) start = 0;
      if (isNaN(end) || end >= buf.length) end = buf.length - 1;
      if (start > end || start >= buf.length) {
        return new Response("Range Not Satisfiable", {
          status: 416,
          headers: { "Content-Range": `bytes */${buf.length}` },
        });
      }
      const chunk = buf.subarray(start, end + 1);
      headers.set("Content-Range", `bytes ${start}-${end}/${buf.length}`);
      headers.set("Content-Length", String(chunk.length));
      return new Response(new Uint8Array(chunk), { status: 206, headers });
    }
  }

  headers.set("Content-Length", String(buf.length));
  return new Response(new Uint8Array(buf), { status: 200, headers });
}
