import { NextResponse } from "next/server";
import { spawn } from "child_process";
import fs from "fs";
import path from "path";
import os from "os";
import crypto from "crypto";
import { pipeline } from "stream/promises";
import ffmpegStatic from "ffmpeg-static";
import { Ytdl } from "@distube/ytdl-core";

export const runtime = "nodejs";
export const maxDuration = 300;

function getFfmpegPath() {
  if (ffmpegStatic && fs.existsSync(ffmpegStatic)) return ffmpegStatic;
  return "ffmpeg";
}

function run(cmd, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true, cwd: options.cwd || undefined });
    let stderr = "";
    child.stderr.on("data", (d) => {
      stderr += d.toString();
      if (stderr.length > 20000) stderr = stderr.slice(-20000);
    });
    child.on("error", (err) => reject(err));
    child.on("close", (code) => {
      if (code === 0) resolve({ stderr });
      else reject(new Error(`ffmpeg exited with code ${code}: ${stderr.slice(-1200)}`));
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
  if (value === null || value === undefined || value === "") return NaN;
  const s = String(value).trim();
  if (/^\d+(\.\d+)?$/.test(s)) return parseFloat(s);
  const parts = s.split(":").map((p) => p.trim());
  if (parts.some((p) => p === "" || isNaN(Number(p)))) return NaN;
  if (parts.length === 3) return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
  if (parts.length === 2) return Number(parts[0]) * 60 + Number(parts[1]);
  return NaN;
}

function isYoutubeUrl(value) {
  return /^https?:\/\/(www\.|m\.)?(youtube\.com|youtu\.be)\//i.test(String(value || "").trim());
}

async function downloadYoutube(url, destPath) {
  const yt = new Ytdl();
  let info;
  try {
    info = await yt.getInfo(url);
  } catch (err) {
    const msg = err?.message || String(err);
    if (/410|403|429|Sign in|unavailable|blocked/i.test(msg)) {
      throw new Error(
        "Could not download this YouTube video from the server. YouTube often blocks server IPs on hosts like Render/Vercel. Download the video yourself and use the file upload option instead."
      );
    }
    throw new Error(`Could not fetch YouTube video info: ${msg.slice(0, 300)}`);
  }

  try {
    // Prefer mp4 with both audio+video; fall back to any muxed format.
    let stream;
    try {
      stream = yt.download(info, { filter: (f) => f.hasVideo && f.hasAudio && f.container === "mp4" });
    } catch {
      stream = yt.download(info, { filter: (f) => f.hasVideo && f.hasAudio });
    }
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

function assTime(sec) {
  const s = Math.max(0, sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = Math.floor(s % 60);
  const cs = Math.floor((s - Math.floor(s)) * 100);
  return `${h}:${String(m).padStart(2, "0")}:${String(ss).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}

function escapeAssText(text) {
  return String(text || "")
    .replace(/\r/g, "")
    .replace(/\n+/g, "\\N")
    .replace(/[{}]/g, "") // strip override blocks to prevent ASS injection
    .replace(/\\/g, "\\\\")
    .replace(/\\\\N/g, "\\N"); // restore intentional line breaks
}

function normalizeCaptionText(text) {
  return String(text || "")
    .replace(/\r/g, "")
    .trim()
    .slice(0, 300);
}

function getCaptionStylePreset(name) {
  const presets = {
    bold: {
      fontName: "Arial",
      fontSize: 52,
      primary: "&H00FFFFFF",
      outline: "&H00000000",
      back: "&H80000000",
      bold: -1,
      italic: 0,
      outlineWidth: 3,
      shadow: 1,
      alignment: 2, // bottom-center
      marginV: 70,
      borderStyle: 1,
    },
    capcut: { // legacy alias
      fontName: "Arial",
      fontSize: 52,
      primary: "&H00FFFFFF",
      outline: "&H00000000",
      back: "&H80000000",
      bold: -1,
      italic: 0,
      outlineWidth: 3,
      shadow: 1,
      alignment: 2, // bottom-center
      marginV: 70,
      borderStyle: 1,
    },
    clean: {
      fontName: "Arial",
      fontSize: 44,
      primary: "&H00FFFFFF",
      outline: "&H00000000",
      back: "&H80000000",
      bold: 0,
      italic: 0,
      outlineWidth: 2,
      shadow: 0,
      alignment: 2,
      marginV: 60,
      borderStyle: 1,
    },
    yellow: {
      fontName: "Arial",
      fontSize: 54,
      primary: "&H0000FFFF", // ASS BGR: yellow
      outline: "&H00000000",
      back: "&H80000000",
      bold: -1,
      italic: 0,
      outlineWidth: 3,
      shadow: 1,
      alignment: 2,
      marginV: 70,
      borderStyle: 1,
    },
    boxed: {
      fontName: "Arial",
      fontSize: 48,
      primary: "&H00FFFFFF",
      outline: "&H00000000",
      back: "&HCC000000", // opaque-ish box
      bold: -1,
      italic: 0,
      outlineWidth: 2,
      shadow: 0,
      alignment: 2,
      marginV: 70,
      borderStyle: 3, // opaque box
    },
    neon: {
      fontName: "Arial",
      fontSize: 52,
      primary: "&H00FFFF66", // neon green-cyan (BGR)
      outline: "&H00333333",
      back: "&H80000000",
      bold: -1,
      italic: 0,
      outlineWidth: 3,
      shadow: 2,
      alignment: 2,
      marginV: 70,
      borderStyle: 1,
    },
    impact: {
      fontName: "Impact",
      fontSize: 60,
      primary: "&H00FFFFFF",
      outline: "&H00000000",
      back: "&H80000000",
      bold: 0,
      italic: 0,
      outlineWidth: 4,
      shadow: 1,
      alignment: 2,
      marginV: 70,
      borderStyle: 1,
    },
    subtitle: {
      fontName: "Arial",
      fontSize: 42,
      primary: "&H00FFFFFF",
      outline: "&H00000000",
      back: "&H64000000",
      bold: 0,
      italic: 0,
      outlineWidth: 2,
      shadow: 0,
      alignment: 2,
      marginV: 55,
      borderStyle: 1,
    },
  };
  return presets[name] || presets.bold;
}

function resolveCaptionStyle(styleName, options = {}) {
  const base = { ...getCaptionStylePreset(styleName) };
  const allowedFonts = new Set(["Arial", "Impact", "Verdana", "Georgia", "Trebuchet MS", "Tahoma", "Comic Sans MS"]);
  if (options.fontName && allowedFonts.has(options.fontName)) base.fontName = options.fontName;
  const size = Number(options.fontSize);
  if (Number.isFinite(size)) base.fontSize = Math.max(24, Math.min(96, Math.round(size)));
  const pos = String(options.position || "").toLowerCase();
  if (pos === "top") { base.alignment = 8; base.marginV = 60; }
  else if (pos === "middle") { base.alignment = 5; base.marginV = 0; }
  else if (pos === "bottom") { base.alignment = 2; base.marginV = 70; }
  return base;
}

function buildAss(captions, styleName, playResX = 1080, playResY = 1920, styleOptions = {}) {
  const s = resolveCaptionStyle(styleName, styleOptions);
  const header = [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${playResX}`,
    `PlayResY: ${playResY}`,
    "ScaledBorderAndShadow: yes",
    "WrapStyle: 2",
    "",
    "[V4+ Styles]",
    "Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding",
    `Style: Default,${s.fontName},${s.fontSize},${s.primary},&H000000FF,${s.outline},${s.back},${s.bold},${s.italic},0,0,100,100,0,0,${s.borderStyle},${s.outlineWidth},${s.shadow},${s.alignment},60,60,${s.marginV},1`,
    "",
    "[Events]",
    "Format: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text",
  ];
  const events = captions.map((c) => {
    const text = escapeAssText(c.text);
    return `Dialogue: 0,${assTime(c.start)},${assTime(c.end)},Default,,0,0,0,,${text}`;
  });
  return header.concat(events).join("\n") + "\n";
}

function parseCaptionsJson(raw) {
  if (!raw) return [];
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Invalid captions data.");
  }
  if (!Array.isArray(parsed)) throw new Error("Invalid captions data.");
  const out = [];
  for (const item of parsed.slice(0, 500)) {
    const start = parseTime(item?.start);
    const end = parseTime(item?.end);
    const text = normalizeCaptionText(item?.text);
    if (!text) continue;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    out.push({ start, end, text });
  }
  return out;
}

function captionsForClip(captions, clipStart, clipEnd) {
  const out = [];
  for (const c of captions) {
    const s = Math.max(c.start, clipStart);
    const e = Math.min(c.end, clipEnd);
    if (e - s < 0.05) continue;
    out.push({
      start: s - clipStart,
      end: e - clipStart,
      text: c.text,
    });
  }
  return out;
}

function ffmpegFilterPath(p) {
  // Escape for ffmpeg filter argument
  return p
    .replace(/\\/g, "/")
    .replace(/^([A-Za-z]):\//, "$1\\:/")
    .replace(/'/g, "'\\''")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");
}

export async function POST(request) {
  let inputPath = null;
  let outputPath = null;
  let subsPath = null;
  try {
    const form = await request.formData();
    const file = form.get("file");
    const youtubeUrl = String(form.get("youtube_url") || "").trim();
    const format = String(form.get("format") || "original");
    const start = parseTime(form.get("start"));
    const end = parseTime(form.get("end"));
    const label = safeName(form.get("label") || "clip");
    const captionStyle = String(form.get("caption_style") || "bold");
    const captionFont = String(form.get("caption_font") || "");
    const captionFontSize = Number(form.get("caption_font_size") || "");
    const captionPosition = String(form.get("caption_position") || "bottom");
    const styleOptions = { fontName: captionFont, fontSize: captionFontSize, position: captionPosition };
    const captionsRaw = String(form.get("captions_json") || "");
    const captions = parseCaptionsJson(captionsRaw);

    if (!Number.isFinite(start) || start < 0) {
      return NextResponse.json({ error: "Invalid start time." }, { status: 400 });
    }
    if (!Number.isFinite(end) || end <= start) {
      return NextResponse.json({ error: "End time must be after start time." }, { status: 400 });
    }
    const duration = end - start;
    if (duration < 0.5) {
      return NextResponse.json({ error: "Clip is too short." }, { status: 400 });
    }
    if (duration > 60 * 30) {
      return NextResponse.json({ error: "Clip is too long (max 30 minutes)." }, { status: 400 });
    }

    const jobId = crypto.randomUUID();
    const tmp = os.tmpdir();

    if (youtubeUrl) {
      if (!isYoutubeUrl(youtubeUrl)) {
        return NextResponse.json({ error: "Please enter a valid YouTube link." }, { status: 400 });
      }
      inputPath = path.join(tmp, `clipper-input-${jobId}.mp4`);
      await downloadYoutube(youtubeUrl, inputPath);
    } else if (file && typeof file !== "string") {
      const originalName = file.name || "upload.mp4";
      const ext = path.extname(originalName) || ".mp4";
      // Basic guard: only allow common video extensions to avoid odd inputs.
      const safeExt = /^\.[a-zA-Z0-9]{2,5}$/.test(ext) ? ext.toLowerCase() : ".mp4";
      inputPath = path.join(tmp, `clipper-input-${jobId}${safeExt}`);
      const buffer = Buffer.from(await file.arrayBuffer());
      fs.writeFileSync(inputPath, buffer);
    } else {
      return NextResponse.json({ error: "Upload a video file or paste a YouTube link." }, { status: 400 });
    }

    outputPath = path.join(tmp, `clipper-out-${jobId}-${label}.mp4`);
    const ffmpeg = getFfmpegPath();

    const clipCaptions = captionsForClip(captions, start, end);
    const hasCaptions = clipCaptions.length > 0;

    const args = [
      "-y",
      "-ss", String(start),
      "-i", inputPath,
      "-t", String(duration),
    ];

    if (format === "vertical") {
      const vfParts = ["scale=1080:1920:force_original_aspect_ratio=increase", "crop=1080:1920", "setsar=1"];
      if (hasCaptions) {
        // Use a resolution that matches the vertical output so captions sit correctly.
        const assContent = buildAss(clipCaptions, captionStyle, 1080, 1920, styleOptions);
        subsPath = path.join(tmp, `clipper-subs-${jobId}.ass`);
        fs.writeFileSync(subsPath, assContent, "utf8");
        vfParts.push(`ass='${ffmpegFilterPath(subsPath)}'`);
      }
      args.push(
        "-vf", vfParts.join(","),
        "-c:v", "libx264",
        "-preset", "ultrafast",
        "-crf", "23",
        "-c:a", "aac",
        "-b:a", "128k",
        "-movflags", "+faststart",
        outputPath,
      );
    } else if (hasCaptions) {
      // Original size but we must re-encode to burn captions.
      // Assume 16:9-ish playres; ASS renderer will scale to video. Use 1920x1080 as base.
      const assContent = buildAss(clipCaptions, captionStyle, 1920, 1080, styleOptions);
      subsPath = path.join(tmp, `clipper-subs-${jobId}.ass`);
      fs.writeFileSync(subsPath, assContent, "utf8");
      args.push(
        "-vf", `ass='${ffmpegFilterPath(subsPath)}'`,
        "-c:v", "libx264",
        "-preset", "ultrafast",
        "-crf", "23",
        "-c:a", "aac",
        "-b:a", "128k",
        "-movflags", "+faststart",
        outputPath,
      );
    } else {
      // Fast mode: no re-encode, just copy streams.
      args.push("-c", "copy", "-avoid_negative_ts", "make_zero", "-movflags", "+faststart", outputPath);
    }

    try {
      await run(ffmpeg, args);
    } catch (err) {
      const msg = err?.message || String(err);
      // If subtitle filter failed (e.g. ffmpeg build without libass), fall back to no-captions copy
      if (hasCaptions && /No such filter|ass|subtitles|libass/i.test(msg)) {
        // Retry without captions
        const fallbackArgs = [
          "-y",
          "-ss", String(start),
          "-i", inputPath,
          "-t", String(duration),
        ];
        if (format === "vertical") {
          fallbackArgs.push(
            "-vf", "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1",
            "-c:v", "libx264", "-preset", "ultrafast", "-crf", "23",
            "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", outputPath,
          );
        } else {
          fallbackArgs.push("-c", "copy", "-avoid_negative_ts", "make_zero", "-movflags", "+faststart", outputPath);
        }
        try {
          await run(ffmpeg, fallbackArgs);
          // Return with a header indicating captions were skipped
          const data = fs.readFileSync(outputPath);
          return new NextResponse(data, {
            status: 200,
            headers: {
              "Content-Type": "video/mp4",
              "Content-Length": String(data.length),
              "Content-Disposition": `attachment; filename="${label}.mp4"`,
              "X-Captions-Warning": "Captions could not be burned in (ffmpeg missing subtitle support). Clip exported without captions.",
              "Cache-Control": "no-store",
            },
          });
        } catch (e2) {
          // fall through to normal error
        }
      }
      const lower = msg.toLowerCase();
      const ffmpegMissing =
        (msg.includes("ENOENT") && lower.includes("ffmpeg")) ||
        lower.includes("spawn ffmpeg enoent") ||
        (lower.includes("not found") && lower.includes("ffmpeg"));
      if (ffmpegMissing) {
        return NextResponse.json({
          error: "ffmpeg was not found on the server. On Vercel, ffmpeg-static may not be available in serverless functions; use local hosting or a server with ffmpeg installed.",
        }, { status: 500 });
      }
      return NextResponse.json({ error: `Failed to cut clip: ${msg.slice(0, 500)}` }, { status: 500 });
    }

    const data = fs.readFileSync(outputPath);
    return new NextResponse(data, {
      status: 200,
      headers: {
        "Content-Type": "video/mp4",
        "Content-Length": String(data.length),
        "Content-Disposition": `attachment; filename="${label}.mp4"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    console.error("cut error", err);
    const msg = err?.message || "Failed to cut clips.";
    return NextResponse.json({ error: msg }, { status: 500 });
  } finally {
    try { if (inputPath && fs.existsSync(inputPath)) fs.unlinkSync(inputPath); } catch {}
    try { if (outputPath && fs.existsSync(outputPath)) fs.unlinkSync(outputPath); } catch {}
    try { if (subsPath && fs.existsSync(subsPath)) fs.unlinkSync(subsPath); } catch {}
  }
}
