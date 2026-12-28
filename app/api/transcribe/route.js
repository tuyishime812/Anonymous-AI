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

async function transcribeWithGroq(audioPath) {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) return null;

  const model = process.env.GROQ_TRANSCRIBE_MODEL || "whisper-large-v3-turbo";
  const audio = fs.readFileSync(audioPath);
  const form = new FormData();
  form.append("file", new Blob([audio], { type: "audio/wav" }), "audio.wav");
  form.append("model", model);
  form.append("response_format", "verbose_json");
  form.append("timestamp_granularities[]", "segment");
  // language can be set via env; default to English for this project
  const language = process.env.GROQ_TRANSCRIBE_LANGUAGE || "en";
  if (language) form.append("language", language);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 120000);
  let res;
  try {
    res = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.message || data?.error || `Groq transcription failed (${res.status})`;
    throw new Error(typeof msg === "string" ? msg : JSON.stringify(msg));
  }

  const segments = Array.isArray(data?.segments) ? data.segments : [];
  if (segments.length > 0) {
    return {
      chunks: segments.map((s) => ({
        text: s.text || "",
        timestamp: [Number(s.start), Number(s.end)],
      })),
      text: data?.text || "",
    };
  }

  // Fallback: some responses may only include text
  return { text: data?.text || "", chunks: [] };
}

function cleanText(text) {
  return String(text || "")
    .replace(/\s+/g, " ")
    .trim();
}

async function readWavAsFloat32(filePath) {
  // Read a PCM WAV (16-bit or 32-bit float) and return mono Float32Array at the file's sample rate.
  const buf = fs.readFileSync(filePath);
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("Invalid WAV audio.");
  }
  let offset = 12;
  let fmt = null;
  let dataOffset = -1;
  let dataSize = 0;
  while (offset + 8 <= buf.length) {
    const id = buf.toString("ascii", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const chunkStart = offset + 8;
    if (id === "fmt ") {
      fmt = {
        audioFormat: buf.readUInt16LE(chunkStart),
        numChannels: buf.readUInt16LE(chunkStart + 2),
        sampleRate: buf.readUInt32LE(chunkStart + 4),
        bitsPerSample: buf.readUInt16LE(chunkStart + 14),
      };
    } else if (id === "data") {
      dataOffset = chunkStart;
      dataSize = size;
      break;
    }
    offset = chunkStart + size + (size % 2);
  }
  if (!fmt || dataOffset < 0) throw new Error("Invalid WAV audio (missing fmt/data).");
  const { audioFormat, numChannels, sampleRate, bitsPerSample } = fmt;
  const bytesPerSample = bitsPerSample / 8;
  const frameCount = Math.floor(dataSize / (bytesPerSample * numChannels));
  const out = new Float32Array(frameCount);
  for (let i = 0; i < frameCount; i++) {
    let sample = 0;
    // Mix down to mono by averaging channels
    for (let ch = 0; ch < numChannels; ch++) {
      const idx = dataOffset + (i * numChannels + ch) * bytesPerSample;
      if (idx + bytesPerSample > buf.length) break;
      let v = 0;
      if (audioFormat === 3 && bitsPerSample === 32) {
        v = buf.readFloatLE(idx);
      } else if (audioFormat === 1 && bitsPerSample === 16) {
        v = buf.readInt16LE(idx) / 32768;
      } else if (audioFormat === 1 && bitsPerSample === 32) {
        v = buf.readInt32LE(idx) / 2147483648;
      } else if (audioFormat === 1 && bitsPerSample === 8) {
        v = (buf.readUInt8(idx) - 128) / 128;
      } else {
        // Fallback: treat as 16-bit PCM
        v = bitsPerSample === 16 ? buf.readInt16LE(idx) / 32768 : 0;
      }
      sample += v;
    }
    out[i] = sample / numChannels;
  }
  return { audio: out, sampling_rate: sampleRate };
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

  // Merge tiny fragments into readable short subtitle lines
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
      const lower = msg.toLowerCase();
      const ffmpegMissing =
        (msg.includes("ENOENT") && lower.includes("ffmpeg")) ||
        lower.includes("spawn ffmpeg enoent") ||
        (lower.includes("not found") && lower.includes("ffmpeg"));
      if (ffmpegMissing) {
        return NextResponse.json({ error: "ffmpeg was not found on the server." }, { status: 500 });
      }
      return NextResponse.json({ error: `Failed to extract audio: ${msg.slice(0, 400)}` }, { status: 500 });
    }

    // Prefer Groq (fast/accurate) when GROQ_API_KEY is configured; fall back to local Whisper.
    let output;
    const useGroq = !!process.env.GROQ_API_KEY;
    if (useGroq) {
      try {
        output = await transcribeWithGroq(audioPath);
      } catch (err) {
        const msg = err?.message || String(err);
        return NextResponse.json({ error: `Groq transcription failed: ${msg.slice(0, 400)}` }, { status: 500 });
      }
    } else {
      let transcriber;
      try {
        transcriber = await getTranscriber();
      } catch (err) {
        const msg = err?.message || String(err);
        return NextResponse.json({
          error: `Could not load the local speech-to-text model: ${msg.slice(0, 300)}. Install dependencies (and allow model download on first run), or set GROQ_API_KEY to use Groq.`,
        }, { status: 500 });
      }

      // Read WAV and pass raw audio to the pipeline (Node has no AudioContext).
      let audioInput;
      try {
        audioInput = await readWavAsFloat32(audioPath);
      } catch (err) {
        const msg = err?.message || String(err);
        return NextResponse.json({ error: `Failed to read extracted audio: ${msg.slice(0, 300)}` }, { status: 500 });
      }

      // Run transcription. chunk_length_s/stride_length_s give timestamps for long audio.
      try {
        output = await transcriber(audioInput.audio, {
          sampling_rate: audioInput.sampling_rate,
          chunk_length_s: 30,
          stride_length_s: 5,
          return_timestamps: true,
          task: "transcribe",
        });
      } catch (err) {
        const msg = err?.message || String(err);
        return NextResponse.json({ error: `Transcription failed: ${msg.slice(0, 400)}` }, { status: 500 });
      }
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
