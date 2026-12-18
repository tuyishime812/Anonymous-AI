import { NextResponse } from "next/server";
import fs from "fs";
import path from "path";

export const runtime = "nodejs";

function contentType(name) {
  const ext = path.extname(name).toLowerCase();
  if (ext === ".mp4") return "video/mp4";
  if (ext === ".webm") return "video/webm";
  if (ext === ".mp3") return "audio/mpeg";
  return "application/octet-stream";
}

export async function GET(_request, { params }) {
  try {
    const parts = (params?.path || []).map((p) => String(p));
    if (parts.length < 2) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    // parts: [jobId, filename]
    const jobId = parts[0];
    const fileName = parts.slice(1).join("/");

    // basic sanitization: no traversal
    if (!/^[a-zA-Z0-9-]+$/.test(jobId) || fileName.includes("..") || fileName.includes("\\") || fileName.includes(":")) {
      return NextResponse.json({ error: "Invalid path" }, { status: 400 });
    }

    const jobsRoot = path.join(process.cwd(), "jobs");
    const filePath = path.join(jobsRoot, jobId, path.basename(fileName));

    if (!fs.existsSync(filePath)) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    const stat = fs.statSync(filePath);
    const data = fs.readFileSync(filePath);
    return new NextResponse(data, {
      status: 200,
      headers: {
        "Content-Type": contentType(filePath),
        "Content-Length": String(stat.size),
        "Cache-Control": "private, max-age=3600",
        "Content-Disposition": `inline; filename="${path.basename(filePath)}"`,
        "Accept-Ranges": "bytes",
      },
    });
  } catch (err) {
    return NextResponse.json({ error: "Failed to read file" }, { status: 500 });
  }
}
