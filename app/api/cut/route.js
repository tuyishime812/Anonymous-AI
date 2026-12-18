import { NextResponse } from "next/server";
import { spawn } from "child_process";
import fs from "fs";
import path from "path";
import os from "os";
import crypto from "crypto";
import { pipeline } from "stream/promises";
import { Readable } from "stream";
import ffmpegStatic from "ffmpeg-static";
import ytdl from "@distube/ytdl-core";

export const runtime = "nodejs";
export const maxDuration = 300;

function getFfmpegPath() {
  if (ffmpegStatic && fs.existsSync(ffmpegStatic)) return ffmpegStatic;
  return "ffmpeg";
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true });
    let stderr = "";
    child.stderr.on("data", (d) => {
      stderr += d.toString();
      if (stderr.length > 20000) stderr = stderr.slice(-20000);
    });
    child.on("error", (err) => reject(err));
    child.on("close", (code) => {
      if (code === 0) resolve({ stderr });
      else reject(new Error(`ffmpeg exited with code ${code}: ${stderr.slice(-800)}`));
    });
  });
}

function safeName(name) {
  return String(name || "clip")
    .replace(/[^a-zA-Z0-9-_ ]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 60) || "clip";
}

function parseTime(value) {
  // accepts seconds (number/string) or HH:MM:SS / MM:SS
  if (value === null || value === undefined || value === "") return NaN;
  const s = String(value).trim();
  if (/^\d+(\.\d+)?$/.test(s)) return parseFloat(s);
  const parts = s.split(":").map((p) => p.trim());
  if (parts.some((p) => p === "" || isNaN(Number(p)))) return NaN;
  if (parts.length === 3) return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
  if (parts.length === 2) return Number(parts[0]) * 60 + Number(parts[1]);
  return NaN;
}

function fmtSec(sec) {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, "0")}`;
}

function isYoutubeUrl(value) {
  return /^https?:\/\/(www\.|m\.)?(youtube\.com|youtu\.be)\//i.test(String(value || "").trim());
}

async function downloadYoutube(url, destPath) {
  let info;
  try {
    info = await ytdl.getInfo(url);
  } catch (err) {
    const msg = err?.message || String(err);
    if (/410|403|429|Sign in|unavailable|blocked/i.test(msg)) {
      throw new Error(
        "Could not download this YouTube video from the server. YouTube often blocks server IPs on hosts like Render/Vercel. Download the video yourself and use the file upload option instead."
      );
    }
    throw new Error(`Could not fetch YouTube video info: ${msg.slice(0, 300)}`);
  }

  // Prefer a single-file mp4 with audio+video. Fall back to highest with both.
  const formats = info.formats || [];
  const mp4WithBoth = formats
    .filter((f) => f.hasVideo && f.hasAudio && f.container === "mp4")
    .sort((a, b) => (b.height || 0) - (a.height || 0) || (b.bitrate || 0) - (a.bitrate || 0))[0];
  const anyWithBoth = formats
    .filter((f) => f.hasVideo && f.hasAudio)
    .sort((a, b) => (b.height || 0) - (a.height || 0) || (b.bitrate || 0) - (a.bitrate || 0))[0];
  const chosen = mp4WithBoth || anyWithBoth;

  if (!chosen) {
    throw new Error(
      "No downloadable YouTube format with both video and audio was found. Try a different link or upload the file directly."
    );
  }

  try {
    const stream = ytdl.downloadFromInfo(info, { format: chosen });
    await pipeline(stream, fs.createWriteStream(destPath));
  } catch (err) {
    const msg = err?.message || String(err);
    if (/410|403|429|Sign in|unavailable|blocked/i.test(msg)) {
      throw new Error(
        "YouTube blocked the download from this server (common on Render/Vercel). Please download the video yourself and use the file upload option instead."
      );
    }
    throw new Error(`Failed to download YouTube video: ${msg.slice(0, 300)}`);
  }
}

export async function POST(request) {
  let inputPath = null;
  let downloadedYoutube = false;
  try {
    const form = await request.formData();
    const file = form.get("file");
    const youtubeUrl = String(form.get("youtube_url") || "").trim();
    const clipsRaw = form.get("clips");
    const format = String(form.get("format") || "original");

    let clips;
    try {
      clips = JSON.parse(String(clipsRaw || "[]"));
    } catch {
      return NextResponse.json({ error: "Invalid clips data." }, { status: 400 });
    }
    if (!Array.isArray(clips) || clips.length === 0) {
      return NextResponse.json({ error: "Add at least one clip with a start and end time." }, { status: 400 });
    }
    if (clips.length > 20) {
      return NextResponse.json({ error: "Maximum 20 clips at a time." }, { status: 400 });
    }

    const jobId = crypto.randomUUID();
    const jobsRoot = path.join(process.cwd(), "jobs");
    const jobDir = path.join(jobsRoot, jobId);
    fs.mkdirSync(jobDir, { recursive: true });

    if (youtubeUrl) {
      if (!isYoutubeUrl(youtubeUrl)) {
        return NextResponse.json({ error: "Please enter a valid YouTube link." }, { status: 400 });
      }
      inputPath = path.join(os.tmpdir(), `clipper-input-${jobId}.mp4`);
      downloadedYoutube = true;
      await downloadYoutube(youtubeUrl, inputPath);
    } else if (file && typeof file !== "string") {
      const originalName = file.name || "upload.mp4";
      const ext = path.extname(originalName) || ".mp4";
      inputPath = path.join(os.tmpdir(), `clipper-input-${jobId}${ext}`);
      const buffer = Buffer.from(await file.arrayBuffer());
      fs.writeFileSync(inputPath, buffer);
    } else {
      return NextResponse.json({ error: "Upload a video file or paste a YouTube link." }, { status: 400 });
    }

    const ffmpeg = getFfmpegPath();
    const results = [];

    for (let i = 0; i < clips.length; i++) {
      const c = clips[i] || {};
      const start = parseTime(c.start);
      const end = parseTime(c.end);
      const label = safeName(c.label || `clip-${i + 1}`);

      if (!Number.isFinite(start) || start < 0) {
        return NextResponse.json({ error: `Clip ${i + 1}: invalid start time.` }, { status: 400 });
      }
      if (!Number.isFinite(end) || end <= start) {
        return NextResponse.json({ error: `Clip ${i + 1}: end time must be after start time.` }, { status: 400 });
      }
      const duration = end - start;
      if (duration < 0.5) {
        return NextResponse.json({ error: `Clip ${i + 1}: clip is too short.` }, { status: 400 });
      }
      if (duration > 60 * 30) {
        return NextResponse.json({ error: `Clip ${i + 1}: clip is too long (max 30 minutes).` }, { status: 400 });
      }

      const outName = `${String(i + 1).padStart(2, "0")}-${label}.mp4`;
      const outPath = path.join(jobDir, outName);

      const args = [
        "-y",
        "-ss", String(start),
        "-i", inputPath,
        "-t", String(duration),
      ];

      if (format === "vertical") {
        // 9:16 center crop then scale to 1080x1920, pad if needed
        args.push(
          "-vf",
          "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1",
        );
      }

      args.push(
        "-c:v", "libx264",
        "-preset", "veryfast",
        "-crf", "23",
        "-c:a", "aac",
        "-b:a", "128k",
        "-movflags", "+faststart",
        outPath,
      );

      try {
        await run(ffmpeg, args);
      } catch (err) {
        const msg = err?.message || String(err);
        if (msg.includes("ENOENT") || msg.toLowerCase().includes("not found")) {
          return NextResponse.json({
            error: "ffmpeg was not found. Install ffmpeg or ensure ffmpeg-static is available.",
          }, { status: 500 });
        }
        return NextResponse.json({ error: `Failed to cut clip ${i + 1}: ${msg.slice(0, 500)}` }, { status: 500 });
      }

      results.push({
        id: i + 1,
        name: outName,
        label: c.label || `Clip ${i + 1}`,
        start,
        end,
        duration,
        startLabel: fmtSec(start),
        endLabel: fmtSec(end),
        durationLabel: fmtSec(duration),
        download_url: `/api/jobs/${jobId}/${encodeURIComponent(outName)}`,
      });
    }

    return NextResponse.json({ jobId, clips: results });
  } catch (err) {
    console.error("cut error", err);
    const msg = err?.message || "Failed to cut clips.";
    return NextResponse.json({ error: msg }, { status: 500 });
  } finally {
    if (inputPath) {
      try { fs.unlinkSync(inputPath); } catch {}
    }
  }
}
