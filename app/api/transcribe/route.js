import { NextResponse } from "next/server";
import { spawn } from "child_process";
import fs from "fs";
import path from "path";
import os from "os";
import crypto from "crypto";
import ffmpegStatic from "ffmpeg-static";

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

let transcriberPromise = null;

async function getTranscriber() {
  if (!transcriberPromise) {
    transcriberPromise = (async () => {
      const { pipeline, env } = await import("@xenova/transformers");
      // Cache models locally so they are only downloaded once.
      env.cacheDir = path.join(os.homedir(), ".cache", "anonymous-ai-whisper");
      env.allowLocalModels = true;
      // Use a small English-only model for speed/size (good for "English words like subtitles").
      const transcriber = await pipeline("automatic-speech-recognition", "Xenova/whisper-tiny.en", {
        quantized: true,
      });
      return transcriber;
    })().catch((err) => {
      transcriberPromise = null;
      throw err;
    });
  }
  return transcriberPromise;
}

function cleanText(text) {
  return String(text || "")
    .replace(/\s+/g, " ")
    .trim();
}

function toCaptionChunks(output) {
  // transformers.js whisper returns { text, chunks: [{text, timestamp: [start, end]}] } when return_timestamps is set
  const chunks = Array.isArray(output?.chunks) ? output.chunks : [];
  const out = [];
  for (const ch of chunks) {
    const text = cleanText(ch?.text);
    const ts = Array.isArray(ch?.timestamp) ? ch.timestamp : null;
    const start = Number(ts?.[0]);
    const end = Number(ts?.[1]);
    if (!text) continue;
    if (!Number.isFinite(start) || start < 0) continue;
    // Some last chunks may have null end; give it a small default.
    const safeEnd = Number.isFinite(end) && end > start ? end : start + 2;
    out.push({
      start: Number(start.toFixed(2)),
      end: Number(safeEnd.toFixed(2)),
      text,
    });
  }

  // Fallback: if no chunks, return the whole text as one block.
  if (out.length === 0) {
    const text = cleanText(output?.text);
    if (text) out.push({ start: 0, end: 5, text });
  }

  // Merge tiny fragments into readable captions (CapCut-like short lines)
  const merged = [];
  const MAX_CHARS = 70;
  const MAX_DUR = 6;
  for (const c of out) {
    const last = merged[merged.length - 1];
    if (last) {
      const gap = c.start - last.end;
      const combined = `${last.text} ${c.text}`.trim();
      const dur = c.end - last.start;
      if (gap <= 0.6 && combined.length <= MAX_CHARS && dur <= MAX_DUR) {
        last.text = combined;
        last.end = c.end;
        continue;
      }
    }
    merged.push({ ...c });
  }

  // Limit to a reasonable number
  return merged.slice(0, 500).map((c) => ({
    start: c.start,
    end: Math.max(c.end, c.start + 0.5),
    text: c.text.slice(0, 200),
  }));
}

export async function POST(request) {
  let inputPath = null;
  let audioPath = null;
  try {
    const form = await request.formData();
    const file = form.get("file");

    if (!file || typeof file === "string") {
      return NextResponse.json({ error: "Upload a local video/audio file to transcribe." }, { status: 400 });
    }

    const jobId = crypto.randomUUID();
    const tmp = os.tmpdir();
    const originalName = file.name || "upload.mp4";
    const ext = path.extname(originalName) || ".mp4";
    const safeExt = /^\.[a-zA-Z0-9]{2,5}$/.test(ext) ? ext.toLowerCase() : ".mp4";
    inputPath = path.join(tmp, `transcribe-input-${jobId}${safeExt}`);
    audioPath = path.join(tmp, `transcribe-audio-${jobId}.wav`);

    const buffer = Buffer.from(await file.arrayBuffer());
    // Guard against huge uploads (basic)
    const maxBytes = 1024 * 1024 * 1024; // 1GB
    if (buffer.length > maxBytes) {
      return NextResponse.json({ error: "File is too large to transcribe on this server." }, { status: 413 });
    }
    fs.writeFileSync(inputPath, buffer);

    const ffmpeg = getFfmpegPath();
    // Extract mono 16kHz WAV for Whisper. Limit to 30 minutes for safety.
    const extractArgs = [
      "-y",
      "-i", inputPath,
      "-t", "1800",
      "-vn",
      "-ac", "1",
      "-ar", "16000",
      "-f", "wav",
      audioPath,
    ];

    try {
      await run(ffmpeg, extractArgs);
    } catch (err) {
      const msg = err?.message || String(err);
      if (msg.includes("ENOENT") || msg.toLowerCase().includes("not found")) {
        return NextResponse.json({ error: "ffmpeg was not found on the server." }, { status: 500 });
      }
      return NextResponse.json({ error: `Failed to extract audio: ${msg.slice(0, 400)}` }, { status: 500 });
    }

    let transcriber;
    try {
      transcriber = await getTranscriber();
    } catch (err) {
      const msg = err?.message || String(err);
      return NextResponse.json({
        error: `Could not load the speech-to-text model: ${msg.slice(0, 300)}. Make sure dependencies are installed and (on first run) the model can be downloaded.`,
      }, { status: 500 });
    }

    // Run transcription. chunk_length_s/stride_length_s give timestamps for long audio.
    let output;
    try {
      output = await transcriber(audioPath, {
        chunk_length_s: 30,
        stride_length_s: 5,
        return_timestamps: true,
        task: "transcribe",
      });
    } catch (err) {
      const msg = err?.message || String(err);
      return NextResponse.json({ error: `Transcription failed: ${msg.slice(0, 400)}` }, { status: 500 });
    }

    const captions = toCaptionChunks(output);
    if (captions.length === 0) {
      return NextResponse.json({ error: "No speech was detected in this video." }, { status: 422 });
    }

    return NextResponse.json({
      ok: true,
      language: "en",
      captions,
      count: captions.length,
    });
  } catch (err) {
    console.error("transcribe error", err);
    const msg = err?.message || "Failed to transcribe video.";
    return NextResponse.json({ error: msg }, { status: 500 });
  } finally {
    try { if (inputPath && fs.existsSync(inputPath)) fs.unlinkSync(inputPath); } catch {}
    try { if (audioPath && fs.existsSync(audioPath)) fs.unlinkSync(audioPath); } catch {}
  }
}
