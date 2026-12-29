"use client";

import { useEffect, useMemo, useRef, useState } from "react";

function uid() {
  return Math.random().toString(36).slice(2, 10);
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

function fmtSec(total) {
  if (!Number.isFinite(total) || total < 0) return "0:00";
  const s = Math.floor(total);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  return `${m}:${String(r).padStart(2, "0")}`;
}

function toInputTime(total) {
  if (!Number.isFinite(total) || total < 0) return "";
  const s = Math.floor(total);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, "0")}`;
}

function safeLabel(name) {
  return String(name || "clip")
    .replace(/[^a-zA-Z0-9-_ ]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 60) || "clip";
}

function parseSrt(text) {
  // Very small SRT parser (handles basic hh:mm:ss,ms format)
  const normalized = String(text || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
  if (!normalized) return [];
  const blocks = normalized.split(/\n\n+/);
  const out = [];
  for (const block of blocks) {
    const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
    if (lines.length < 2) continue;
    // find timing line
    let timeLineIdx = lines.findIndex((l) => l.includes("-->"));
    if (timeLineIdx === -1) continue;
    const timeLine = lines[timeLineIdx];
    const m = timeLine.match(/(\d{1,2}:\d{2}:\d{2}[,\.]\d{1,3}|\d{1,2}:\d{2}[,\.]\d{1,3})\s*-->\s*(\d{1,2}:\d{2}:\d{2}[,\.]\d{1,3}|\d{1,2}:\d{2}[,\.]\d{1,3})/);
    if (!m) continue;
    const start = parseSrtTime(m[1]);
    const end = parseSrtTime(m[2]);
    const textLines = lines.slice(timeLineIdx + 1);
    const captionText = textLines.join(" ").replace(/<[^>]+>/g, "").trim();
    if (!captionText || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    out.push({ id: uid(), start: toInputTime(start), end: toInputTime(end), text: captionText });
  }
  return out;
}

function parseSrtTime(v) {
  const s = String(v).trim().replace(",", ".");
  const parts = s.split(":");
  if (parts.length === 3) return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
  if (parts.length === 2) return Number(parts[0]) * 60 + Number(parts[1]);
  return NaN;
}

const DEFAULT_CLIPS = [{ id: uid(), label: "Clip 1", start: "0:00", end: "0:30", selected: true }];

const DEFAULT_CAPTIONS = [
  { id: uid(), start: "0:00", end: "0:03", text: "Your caption goes here" },
];

export default function Home() {
  const [file, setFile] = useState(null);
  const [videoUrl, setVideoUrl] = useState("");
  const [duration, setDuration] = useState(null);
  const [clips, setClips] = useState(DEFAULT_CLIPS);
  const [format, setFormat] = useState("original"); // original | vertical
  const [clipLength, setClipLength] = useState("30");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [results, setResults] = useState([]);
  const [toast, setToast] = useState("");

  // Captions (burned-in subtitles)
  const [captionsEnabled, setCaptionsEnabled] = useState(false);
  const [captionStyle, setCaptionStyle] = useState("bold"); // bold | clean | yellow | boxed | neon | impact | subtitle
  const [captionFont, setCaptionFont] = useState("Arial");
  const [captionFontSize, setCaptionFontSize] = useState("52");
  const [captionPosition, setCaptionPosition] = useState("bottom"); // bottom | middle | top
  const [captions, setCaptions] = useState(DEFAULT_CAPTIONS);
  const [transcribing, setTranscribing] = useState(false);
  const [transcribeMsg, setTranscribeMsg] = useState("");

  const videoRef = useRef(null);
  const toastTimer = useRef(null);
  const ffmpegRef = useRef(null);
  const ffmpegLoadingRef = useRef(null);
  const clipLengthRef = useRef("30");
  const srtInputRef = useRef(null);

  useEffect(() => {
    return () => {
      if (videoUrl) URL.revokeObjectURL(videoUrl);
      clearTimeout(toastTimer.current);
    };
  }, [videoUrl]);

  function showToast(msg) {
    setToast(msg);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(""), 2400);
  }

  function onFileChange(e) {
    const f = e.target.files && e.target.files[0];
    setError("");
    setResults((prev) => {
      prev.forEach((r) => { if (r.url?.startsWith("blob:")) URL.revokeObjectURL(r.url); });
      return [];
    });
    if (videoUrl) URL.revokeObjectURL(videoUrl);
    if (!f) {
      setFile(null);
      setVideoUrl("");
      setDuration(null);
      return;
    }
    setFile(f);
    const u = URL.createObjectURL(f);
    setVideoUrl(u);
    setDuration(null);
  }

  function buildAllClips(videoDuration, lenSeconds) {
    const len = Math.max(5, Math.min(60 * 30, parseFloat(lenSeconds) || 30));
    const next = [];
    let i = 0;
    for (let start = 0; start < videoDuration - 0.5; start += len) {
      const end = Math.min(videoDuration, start + len);
      if (end - start < 0.5) break;
      i += 1;
      next.push({
        id: uid(),
        label: `Clip ${i}`,
        start: toInputTime(start),
        end: toInputTime(end),
        selected: true,
      });
      if (next.length >= 60) break;
    }
    return next;
  }

  function onLoadedMetadata(e) {
    const d = e.currentTarget.duration;
    if (Number.isFinite(d)) {
      setDuration(d);
      let autoLen = parseFloat(clipLengthRef.current) || 30;
      if (d > 20 * 60 && autoLen < 60) autoLen = 60;
      if (d > 60 * 60 && autoLen < 90) autoLen = 90;
      const next = buildAllClips(d, autoLen);
      if (next.length > 0) {
        setClips(next);
        if (String(autoLen) !== String(clipLengthRef.current)) {
          setClipLength(String(autoLen));
          clipLengthRef.current = String(autoLen);
        }
      } else {
        setClips([{ id: uid(), label: "Clip 1", start: "0:00", end: toInputTime(Math.min(d, 30)), selected: true }]);
      }
    }
  }

  function updateClip(id, patch) {
    setClips((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  }

  function addClip() {
    setClips((prev) => {
      const last = prev[prev.length - 1];
      const lastEnd = last ? parseTime(last.end) : 0;
      const start = Number.isFinite(lastEnd) ? lastEnd : 0;
      const end = Number.isFinite(duration) ? Math.min(duration, start + 30) : start + 30;
      return [
        ...prev,
        { id: uid(), label: `Clip ${prev.length + 1}`, start: toInputTime(start), end: toInputTime(end), selected: true },
      ];
    });
  }

  function removeClip(id) {
    setClips((prev) => (prev.length === 1 ? prev : prev.filter((c) => c.id !== id)));
  }

  function setClipFromPreview(id, which) {
    const v = videoRef.current;
    if (!v) return;
    updateClip(id, { [which]: toInputTime(v.currentTime) });
  }

  function splitEvenly() {
    if (!Number.isFinite(duration) || duration <= 0) {
      setError("Load a local video file first so its duration is known.");
      return;
    }
    const countStr = window.prompt("How many equal clips do you want?", "4");
    if (!countStr) return;
    const count = Math.max(1, Math.min(40, parseInt(countStr, 10) || 0));
    if (!count) return;
    const len = duration / count;
    const next = Array.from({ length: count }, (_, i) => {
      const start = i * len;
      const end = i === count - 1 ? duration : (i + 1) * len;
      return { id: uid(), label: `Clip ${i + 1}`, start: toInputTime(start), end: toInputTime(end), selected: true };
    });
    setClips(next);
  }

  function makeAllClips() {
    if (!Number.isFinite(duration) || duration <= 0) {
      setError("Load a local video file first so its duration is known.");
      return;
    }
    const next = buildAllClips(duration, clipLength);
    if (next.length === 0) {
      setError("Could not generate clips for this video.");
      return;
    }
    setError("");
    setClips(next);
    showToast(`Generated ${next.length} clips`);
  }

  function toggleAllClips(checked) {
    setClips((prev) => prev.map((c) => ({ ...c, selected: checked })));
  }

  // ---------- Captions ----------
  function addCaption() {
    setCaptions((prev) => {
      const last = prev[prev.length - 1];
      const lastEnd = last ? parseTime(last.end) : 0;
      const start = Number.isFinite(lastEnd) ? lastEnd : 0;
      const end = start + 3;
      return [...prev, { id: uid(), start: toInputTime(start), end: toInputTime(end), text: "" }];
    });
  }

  function updateCaption(id, patch) {
    setCaptions((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  }

  function removeCaption(id) {
    setCaptions((prev) => (prev.length === 1 ? prev : prev.filter((c) => c.id !== id)));
  }

  function setCaptionFromPreview(id, which) {
    const v = videoRef.current;
    if (!v) return;
    updateCaption(id, { [which]: toInputTime(v.currentTime) });
  }

  function clearCaptions() {
    setCaptions([{ id: uid(), start: "0:00", end: "0:03", text: "" }]);
  }

  async function onImportSrt(e) {
    const f = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!f) return;
    try {
      const text = await f.text();
      const parsed = parseSrt(text);
      if (parsed.length === 0) {
        setError("Could not find any captions in that SRT file.");
        return;
      }
      setCaptions(parsed);
      setCaptionsEnabled(true);
      setError("");
      showToast(`Imported ${parsed.length} captions`);
    } catch (err) {
      setError("Failed to read the SRT file.");
    }
  }

  function getActiveCaptions() {
    if (!captionsEnabled) return [];
    return captions
      .map((c) => ({
        start: parseTime(c.start),
        end: parseTime(c.end),
        text: String(c.text || "").trim(),
      }))
      .filter((c) => c.text && Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start)
      .sort((a, b) => a.start - b.start);
  }

  function formatSrtTime(total) {
    const s = Math.max(0, Number(total) || 0);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = Math.floor(s % 60);
    const ms = Math.round((s - Math.floor(s)) * 1000);
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
  }

  function downloadSrt() {
    const active = getActiveCaptions();
    if (active.length === 0) {
      setError("No valid captions to export. Add captions first.");
      return;
    }
    const srt = active.map((c, i) => `${i + 1}\n${formatSrtTime(c.start)} --> ${formatSrtTime(c.end)}\n${c.text}\n`).join("\n");
    const blob = new Blob([srt], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "captions.srt";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast("SRT exported");
  }

  async function autoGenerateCaptions() {
    if (transcribing || busy) return;
    if (!file) {
      setError("Upload a local video file first to auto-generate captions.");
      return;
    }
    setError("");
    setTranscribeMsg("Preparing audio for transcription...");
    setTranscribing(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      setTranscribeMsg("Transcribing audio (using Groq if configured, otherwise local Whisper)...");
      const res = await fetch("/api/transcribe", { method: "POST", body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || `Transcription failed (${res.status})`);
      }
      const next = Array.isArray(data.captions) ? data.captions : [];
      if (next.length === 0) {
        throw new Error("No captions were detected.");
      }
      const mapped = next.map((c) => ({
        id: uid(),
        start: toInputTime(Number(c.start) || 0),
        end: toInputTime(Number(c.end) || 0),
        text: String(c.text || "").trim(),
      })).filter((c) => c.text);
      if (mapped.length === 0) throw new Error("No captions were detected.");
      setCaptions(mapped);
      setCaptionsEnabled(true);
      setTranscribeMsg("");
      showToast(`Generated ${mapped.length} captions`);
    } catch (err) {
      console.error(err);
      setError(err?.message || "Failed to auto-generate captions.");
      setTranscribeMsg("");
    } finally {
      setTranscribing(false);
    }
  }

  // ---------- FFmpeg (browser) ----------
  async function ensureFfmpeg() {
    if (ffmpegRef.current) return ffmpegRef.current;
    if (ffmpegLoadingRef.current) return ffmpegLoadingRef.current;

    ffmpegLoadingRef.current = (async () => {
      setProgress("Loading video engine (first time may take a moment)...");
      try {
        // Load from CDN at runtime to avoid Next.js bundling/chunk-load timeouts for this large ESM dep.
        const { FFmpeg } = await import(/* webpackIgnore: true */ "https://unpkg.com/@ffmpeg/ffmpeg@0.12.10/dist/esm/index.js");
        const { toBlobURL } = await import(/* webpackIgnore: true */ "https://unpkg.com/@ffmpeg/util@0.12.1/dist/esm/index.js");
        const ffmpeg = new FFmpeg();
        ffmpeg.on("log", () => {});
        const baseURL = "https://unpkg.com/@ffmpeg/core@0.12.6/dist/umd";
        await ffmpeg.load({
          coreURL: await toBlobURL(`${baseURL}/ffmpeg-core.js`, "text/javascript"),
          wasmURL: await toBlobURL(`${baseURL}/ffmpeg-core.wasm`, "application/wasm"),
        });
        ffmpegRef.current = ffmpeg;
        ffmpegLoadingRef.current = null;
        return ffmpeg;
      } catch (err) {
        ffmpegLoadingRef.current = null;
        const msg = err?.message || String(err);
        throw new Error(`Could not load the local video engine. Check your internet connection and try again. (${msg.slice(0, 200)})`);
      }
    })();

    try {
      return await ffmpegLoadingRef.current;
    } catch (e) {
      ffmpegLoadingRef.current = null;
      throw e;
    }
  }

  function getCanvasCaptionStyle() {
    const presets = {
      bold:     { color: "#FFFFFF", stroke: "#000000", strokeWidth: 4, fontWeight: "800", fontStyle: "normal", bg: null },
      capcut:   { color: "#FFFFFF", stroke: "#000000", strokeWidth: 4, fontWeight: "800", fontStyle: "normal", bg: null },
      clean:    { color: "#FFFFFF", stroke: "#000000", strokeWidth: 2, fontWeight: "500", fontStyle: "normal", bg: null },
      yellow:   { color: "#FFFF00", stroke: "#000000", strokeWidth: 4, fontWeight: "800", fontStyle: "normal", bg: null },
      boxed:    { color: "#FFFFFF", stroke: "#000000", strokeWidth: 2, fontWeight: "800", fontStyle: "normal", bg: "rgba(0,0,0,0.78)" },
      neon:     { color: "#66FFCC", stroke: "#222222", strokeWidth: 3, fontWeight: "800", fontStyle: "normal", bg: null },
      impact:   { color: "#FFFFFF", stroke: "#000000", strokeWidth: 5, fontWeight: "900", fontStyle: "normal", bg: null },
      subtitle: { color: "#FFFFFF", stroke: "#000000", strokeWidth: 2, fontWeight: "500", fontStyle: "normal", bg: "rgba(0,0,0,0.45)" },
    };
    const p = presets[captionStyle] || presets.bold;
    const allowedFonts = new Set(["Arial", "Impact", "Verdana", "Georgia", "Trebuchet MS", "Tahoma"]);
    const fontName = allowedFonts.has(captionFont) ? captionFont : "Arial";
    const size = Math.max(24, Math.min(96, parseInt(captionFontSize, 10) || 52));
    return { ...p, fontName, fontSize: size, position: captionPosition || "bottom" };
  }

  function wrapCaptionLines(ctx, text, maxWidth) {
    const words = String(text || "").trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) return [""];
    const lines = [];
    let line = "";
    for (const w of words) {
      const test = line ? `${line} ${w}` : w;
      if (ctx.measureText(test).width > maxWidth && line) {
        lines.push(line);
        line = w;
      } else {
        line = test;
      }
    }
    if (line) lines.push(line);
    return lines.slice(0, 4);
  }

  async function cutLocalClipsWithCaptions(prepared, activeCaptions) {
    if (!file || !videoUrl) throw new Error("Load a local video file first.");
    const out = [];
    const style = getCanvasCaptionStyle();

    for (let i = 0; i < prepared.length; i++) {
      const p = prepared[i];
      setProgress(`Rendering clip ${i + 1} of ${prepared.length} with captions...`);
      const blob = await renderClipWithCaptions({
        srcUrl: videoUrl,
        start: p.start,
        end: p.end,
        format,
        captions: activeCaptions,
        style,
      });
      const ext = (blob.type || "").includes("mp4") ? "mp4" : "webm";
      const url = URL.createObjectURL(blob);
      out.push({
        id: i + 1,
        name: `${safeLabel(p.label)}.${ext}`,
        label: p.label,
        startLabel: p.startLabel,
        endLabel: p.endLabel,
        durationLabel: p.durationLabel,
        url,
      });
      setResults([...out]);
    }
    return out;
  }

  function renderClipWithCaptions({ srcUrl, start, end, format: fmt, captions, style }) {
    return new Promise((resolve, reject) => {
      const video = document.createElement("video");
      video.src = srcUrl;
      video.muted = false;
      video.playsInline = true;
      video.preload = "auto";

      const cleanup = () => {
        try { video.pause(); } catch {}
        video.removeAttribute("src");
        video.load();
      };

      video.onerror = () => { cleanup(); reject(new Error("Could not load the video for caption rendering.")); };

      video.onloadedmetadata = async () => {
        try {
          const duration = Math.max(0.1, end - start);
          const srcW = video.videoWidth || 1280;
          const srcH = video.videoHeight || 720;
          let outW = srcW;
          let outH = srcH;
          let sx = 0, sy = 0, sw = srcW, sh = srcH;
          if (fmt === "vertical") {
            outW = 1080; outH = 1920;
            const targetRatio = 9 / 16;
            const srcRatio = srcW / srcH;
            if (srcRatio > targetRatio) {
              sh = srcH;
              sw = Math.round(srcH * targetRatio);
              sx = Math.round((srcW - sw) / 2);
              sy = 0;
            } else {
              sw = srcW;
              sh = Math.round(srcW / targetRatio);
              sx = 0;
              sy = Math.round((srcH - sh) / 2);
            }
          } else {
            // keep original but cap very large sizes for stability
            const maxW = 1920;
            if (outW > maxW) {
              const scale = maxW / outW;
              outW = Math.round(outW * scale);
              outH = Math.round(outH * scale);
            }
            // make even
            outW = outW % 2 === 0 ? outW : outW + 1;
            outH = outH % 2 === 0 ? outH : outH + 1;
          }

          const canvas = document.createElement("canvas");
          canvas.width = outW;
          canvas.height = outH;
          const ctx = canvas.getContext("2d");

          // Wait for seek
          const seeked = () => new Promise((res) => {
            const handler = () => { video.removeEventListener("seeked", handler); res(); };
            video.addEventListener("seeked", handler);
          });

          video.currentTime = Math.min(start, Math.max(0, (video.duration || start) - 0.05));
          await seeked();

          const canvasStream = canvas.captureStream(30);
          let audioTracks = [];
          try {
            const vs = video.captureStream ? video.captureStream() : null;
            if (vs) audioTracks = vs.getAudioTracks();
          } catch {}
          const combined = new MediaStream([...canvasStream.getVideoTracks(), ...audioTracks]);

          let mime = "video/webm;codecs=vp9,opus";
          if (!MediaRecorder.isTypeSupported(mime)) mime = "video/webm;codecs=vp8,opus";
          if (!MediaRecorder.isTypeSupported(mime)) mime = "video/webm";
          if (!MediaRecorder.isTypeSupported(mime)) mime = "";

          let recorder;
          try {
            recorder = mime ? new MediaRecorder(combined, { mimeType: mime }) : new MediaRecorder(combined);
          } catch (e) {
            cleanup();
            reject(new Error("This browser cannot record video here. Try Chrome/Edge, or turn captions off for a fast local cut."));
            return;
          }

          const chunks = [];
          recorder.ondataavailable = (ev) => { if (ev.data && ev.data.size > 0) chunks.push(ev.data); };
          recorder.onerror = () => { cleanup(); reject(new Error("Recording failed while rendering captions.")); };
          recorder.onstop = () => {
            cleanup();
            const type = recorder.mimeType || "video/webm";
            resolve(new Blob(chunks, { type }));
          };

          const drawFrame = () => {
            ctx.fillStyle = "#000";
            ctx.fillRect(0, 0, outW, outH);
            try { ctx.drawImage(video, sx, sy, sw, sh, 0, 0, outW, outH); } catch {}

            const t = video.currentTime - start;
            const active = captions.find((c) => (video.currentTime >= c.start && video.currentTime <= c.end));
            if (active && active.text) {
              const fontSize = Math.round((style.fontSize / 1080) * outW * (fmt === "vertical" ? 1 : 1.15));
              const pad = Math.round(fontSize * 0.35);
              ctx.font = `${style.fontStyle} ${style.fontWeight} ${fontSize}px ${style.fontName}, Arial, sans-serif`;
              ctx.textAlign = "center";
              ctx.textBaseline = "middle";
              const maxWidth = outW * 0.86;
              const lines = wrapCaptionLines(ctx, active.text, maxWidth);
              const lineH = Math.round(fontSize * 1.25);
              const blockH = lines.length * lineH;
              let baseY;
              if (style.position === "top") baseY = outH * 0.14;
              else if (style.position === "middle") baseY = outH * 0.5;
              else baseY = outH - (outH * (fmt === "vertical" ? 0.16 : 0.12));
              const startY = baseY - (blockH / 2) + (lineH / 2);

              lines.forEach((line, li) => {
                const y = startY + li * lineH;
                const tw = ctx.measureText(line).width;
                if (style.bg) {
                  ctx.fillStyle = style.bg;
                  const bx = (outW - tw) / 2 - pad;
                  const by = y - lineH / 2 - pad * 0.2;
                  ctx.fillRect(bx, by, tw + pad * 2, lineH);
                }
                ctx.lineJoin = "round";
                ctx.miterLimit = 2;
                ctx.strokeStyle = style.stroke;
                ctx.lineWidth = Math.max(2, style.strokeWidth * (fontSize / 52));
                ctx.strokeText(line, outW / 2, y);
                ctx.fillStyle = style.color;
                ctx.fillText(line, outW / 2, y);
              });
            }
          };

          let raf = 0;
          const tick = () => {
            drawFrame();
            if (video.paused || video.ended || video.currentTime >= end - 0.03) {
              try { recorder.stop(); } catch {}
              return;
            }
            raf = requestAnimationFrame(tick);
          };

          recorder.start(200);
          await video.play();
          // Stop at clip end
          const stopAtEnd = () => {
            if (video.currentTime >= end - 0.03) {
              video.pause();
              drawFrame();
              try { recorder.stop(); } catch {}
              video.removeEventListener("timeupdate", stopAtEnd);
              cancelAnimationFrame(raf);
            }
          };
          video.addEventListener("timeupdate", stopAtEnd);
          video.addEventListener("ended", () => { try { recorder.stop(); } catch {} }, { once: true });
          raf = requestAnimationFrame(tick);
        } catch (err) {
          cleanup();
          reject(err);
        }
      };
    });
  }

  async function cutLocalClips(prepared) {
    const ffmpeg = await ensureFfmpeg();
    const { fetchFile } = await import(/* webpackIgnore: true */ "https://unpkg.com/@ffmpeg/util@0.12.1/dist/esm/index.js");
    const ext = (file.name?.split(".").pop() || "mp4").toLowerCase().replace(/[^a-z0-9]/g, "") || "mp4";
    const inputName = `input.${ext}`;

    setProgress("Preparing video...");
    await ffmpeg.writeFile(inputName, await fetchFile(file));

    const out = [];
    try {
      for (let i = 0; i < prepared.length; i++) {
        const p = prepared[i];
        setProgress(`Cutting clip ${i + 1} of ${prepared.length}...`);
        const outName = `out-${i + 1}.mp4`;
        const args = ["-y", "-ss", String(p.start), "-i", inputName, "-t", String(p.end - p.start)];
        if (format === "vertical") {
          // vertical crop requires re-encoding
          args.push(
            "-vf", "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1",
            "-c:v", "libx264", "-preset", "ultrafast", "-crf", "23",
            "-c:a", "aac", "-b:a", "128k",
            "-movflags", "+faststart",
            outName
          );
        } else {
          // fast mode: stream copy (no re-encode)
          args.push("-c", "copy", "-avoid_negative_ts", "make_zero", "-movflags", "+faststart", outName);
        }

        await ffmpeg.exec(args);
        const data = await ffmpeg.readFile(outName);
        const blob = new Blob([data.buffer || data], { type: "video/mp4" });
        const url = URL.createObjectURL(blob);
        out.push({
          id: i + 1,
          name: `${safeLabel(p.label)}.mp4`,
          label: p.label,
          startLabel: p.startLabel,
          endLabel: p.endLabel,
          durationLabel: p.durationLabel,
          url,
        });
        setResults([...out]);
        try { await ffmpeg.deleteFile(outName); } catch {}
      }
    } finally {
      try { await ffmpeg.deleteFile(inputName); } catch {}
    }
    return out;
  }

  async function cutServerClips(prepared) {
    const out = [];
    const activeCaptions = getActiveCaptions();
    for (let i = 0; i < prepared.length; i++) {
      const p = prepared[i];
      setProgress(`Cutting clip ${i + 1} of ${prepared.length}${activeCaptions.length ? " (with captions)..." : "..."}`);
      const fd = new FormData();
      fd.append("file", file);
      fd.append("start", String(p.start));
      fd.append("end", String(p.end));
      fd.append("label", p.label);
      fd.append("format", format);
      if (activeCaptions.length > 0) {
        fd.append("caption_style", captionStyle);
        fd.append("caption_font", captionFont);
        fd.append("caption_font_size", String(captionFontSize || ""));
        fd.append("caption_position", captionPosition);
        fd.append("captions_json", JSON.stringify(activeCaptions));
      }

      const res = await fetch("/api/cut", { method: "POST", body: fd });
      const contentType = res.headers.get("content-type") || "";
      if (!res.ok) {
        let message = `Failed to cut clip ${i + 1} (${res.status})`;
        if (contentType.includes("application/json")) {
          const data = await res.json().catch(() => ({}));
          message = data?.error || message;
        } else {
          const text = await res.text().catch(() => "");
          if (text) message = text.slice(0, 300);
        }
        throw new Error(message);
      }

      const captionWarning = res.headers.get("x-captions-warning");
      if (captionWarning) {
        setError(captionWarning);
      }

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      out.push({
        id: i + 1,
        name: `${safeLabel(p.label)}.mp4`,
        label: p.label,
        startLabel: p.startLabel,
        endLabel: p.endLabel,
        durationLabel: p.durationLabel,
        url,
      });
      setResults([...out]);
    }
    return out;
  }

  async function cutClips() {
    if (busy) return;
    setError("");
    setProgress("");
    setResults((prev) => {
      prev.forEach((r) => { if (r.url?.startsWith("blob:")) URL.revokeObjectURL(r.url); });
      return [];
    });

    if (!file) {
      setError("Choose a local video file first.");
      return;
    }
    if (clips.length === 0) {
      setError("Add at least one clip.");
      return;
    }

    const selectedClips = clips.filter((c) => c.selected !== false);
    if (selectedClips.length === 0) {
      setError("Select at least one clip to cut.");
      return;
    }

    const prepared = [];
    for (let i = 0; i < selectedClips.length; i++) {
      const c = selectedClips[i];
      const start = parseTime(c.start);
      const end = parseTime(c.end);
      if (!Number.isFinite(start) || start < 0) {
        setError(`"${c.label || `Clip ${i + 1}`}": enter a valid start time (e.g. 0:30 or 90).`);
        return;
      }
      if (!Number.isFinite(end) || end <= start) {
        setError(`"${c.label || `Clip ${i + 1}`}": end time must be after start time.`);
        return;
      }
      if (end - start > 60 * 30) {
        setError(`"${c.label || `Clip ${i + 1}`}": clip is too long (max 30 minutes).`);
        return;
      }
      prepared.push({
        start,
        end,
        label: c.label || `Clip ${i + 1}`,
        startLabel: toInputTime(start),
        endLabel: toInputTime(end),
        durationLabel: fmtSec(end - start),
      });
    }

    const activeCaptions = getActiveCaptions();
    if (captionsEnabled && activeCaptions.length === 0) {
      setError("Captions are enabled, but no valid caption lines were found. Add at least one caption (with text and valid times), or turn captions off.");
      return;
    }

    setBusy(true);
    try {
      let out;
      if (activeCaptions.length > 0) {
        // Render locally in the browser (canvas) so captions+styles work everywhere, including Vercel, with no server ffmpeg.
        out = await cutLocalClipsWithCaptions(prepared, activeCaptions);
      } else {
        out = await cutLocalClips(prepared);
      }
      setProgress("");
      showToast(`Made ${out.length} clip${out.length === 1 ? "" : "s"}`);
    } catch (err) {
      console.error(err);
      const msg = err?.message || "Failed to cut clips.";
      setError(msg);
      setProgress("");
    } finally {
      setBusy(false);
    }
  }

  function download(url, name) {
    const a = document.createElement("a");
    a.href = url;
    a.download = name || "clip.mp4";
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function downloadAll() {
    results.forEach((r, i) => setTimeout(() => download(r.url, r.name), i * 300));
  }

  const totalSelected = useMemo(() => {
    return clips.reduce((sum, c) => {
      if (c.selected === false) return sum;
      const s = parseTime(c.start);
      const e = parseTime(c.end);
      if (Number.isFinite(s) && Number.isFinite(e) && e > s) return sum + (e - s);
      return sum;
    }, 0);
  }, [clips]);

  const activeCaptionCount = useMemo(() => getActiveCaptions().length, [captionsEnabled, captions]);

  return (
    <>
      <nav>
        <div className="wrap">
          <div className="logo">
            <span className="mark" aria-hidden="true">
              <svg viewBox="0 0 14 14">
                <path d="M3 1.5v11l9-5.5z" />
              </svg>
            </span>
            Anonymous AI
          </div>
          <div className="nav-r">
            <span className="pill">Workspace</span>
          </div>
        </div>
      </nav>

      <main className="wrap">
        <section className="hero hero-single">
          <div>
            <p className="eyebrow">Anonymous AI</p>
            <h1>Create clean clips from any video.</h1>
            <p className="lead">
              A focused local-video workspace for turning long footage into polished, share-ready clips.
              Cut the moments that matter, auto-generate English subtitles, style them, and export with precision.
            </p>
          </div>
        </section>

        <section className="workspace">
          <div className="card panel">
            <div className="panel-head">
              <div>
                <h2 className="panel-title">1. Choose a local video</h2>
                <p className="panel-sub">Upload a video from your device. Local files work best (and support auto captions).</p>
              </div>
              {duration !== null && <span className="badge">Duration: {fmtSec(duration)}</span>}
            </div>

            <label className="drop" htmlFor="video-file">
              {file ? file.name : "Choose a video file"}
            </label>
            <input id="video-file" type="file" accept="video/*" className="hidden" onChange={onFileChange} />
            <p className="hint">Local files only. Cutting runs on your system in the browser. Captions and CapCut-style fonts are burned in locally during export.</p>

            {videoUrl && (
              <div className="preview-wrap">
                <video ref={videoRef} className="preview-video" src={videoUrl} controls preload="metadata" onLoadedMetadata={onLoadedMetadata} />
              </div>
            )}
          </div>

          <div className="card panel">
            <div className="panel-head">
              <div>
                <h2 className="panel-title">2. Pick the clips</h2>
                <p className="panel-sub">Set times manually, or generate all clips automatically and choose which ones to cut.</p>
              </div>
              <div className="panel-actions">
                <button type="button" className="sec small" onClick={addClip} disabled={busy}>+ Add clip</button>
              </div>
            </div>

            <div className="auto-clips card-sub">
              <div className="auto-clips-left">
                <strong className="auto-title">All clips</strong>
                <span className="panel-sub">Split the whole video into clips and pick the ones you want.</span>
              </div>
              <div className="auto-clips-controls">
                <label className="inline-field">
                  <span>Clip length (sec)</span>
                  <input
                    type="number"
                    min="5"
                    max="1800"
                    value={clipLength}
                    onChange={(e) => { setClipLength(e.target.value); clipLengthRef.current = e.target.value; }}
                    disabled={busy}
                  />
                </label>
                <button type="button" className="sec small" onClick={makeAllClips} disabled={busy || !Number.isFinite(duration)}>Make all clips</button>
                <button type="button" className="sec small" onClick={splitEvenly} disabled={busy || !Number.isFinite(duration)}>Split evenly</button>
              </div>
            </div>

            <div className="clip-list-head">
              <label className="select-all">
                <input
                  type="checkbox"
                  checked={clips.length > 0 && clips.every((c) => c.selected !== false)}
                  onChange={(e) => toggleAllClips(e.target.checked)}
                  disabled={busy}
                />
                <span>Select all</span>
              </label>
              <span className="panel-sub">{clips.filter((c) => c.selected !== false).length} of {clips.length} selected</span>
            </div>

            <div className="clip-list">
              {clips.map((c, idx) => (
                <div className={`clip-row ${c.selected === false ? "is-muted" : ""}`} key={c.id}>
                  <label className="clip-check">
                    <input
                      type="checkbox"
                      checked={c.selected !== false}
                      onChange={(e) => updateClip(c.id, { selected: e.target.checked })}
                      disabled={busy}
                      aria-label={`Select clip ${idx + 1}`}
                    />
                    <span className="clip-row-index">{idx + 1}</span>
                  </label>
                  <label className="field">
                    <span>Label</span>
                    <input type="text" value={c.label} onChange={(e) => updateClip(c.id, { label: e.target.value })} placeholder={`Clip ${idx + 1}`} disabled={busy} />
                  </label>
                  <label className="field">
                    <span>Start</span>
                    <div className="time-input">
                      <input type="text" value={c.start} onChange={(e) => updateClip(c.id, { start: e.target.value })} placeholder="0:00" disabled={busy} />
                      <button type="button" className="mini" onClick={() => setClipFromPreview(c.id, "start")} disabled={busy || !videoUrl} title="Use current video time">Use time</button>
                    </div>
                  </label>
                  <label className="field">
                    <span>End</span>
                    <div className="time-input">
                      <input type="text" value={c.end} onChange={(e) => updateClip(c.id, { end: e.target.value })} placeholder="0:30" disabled={busy} />
                      <button type="button" className="mini" onClick={() => setClipFromPreview(c.id, "end")} disabled={busy || !videoUrl} title="Use current video time">Use time</button>
                    </div>
                  </label>
                  <div className="clip-row-end">
                    <span className="clip-len">
                      {(() => {
                        const s = parseTime(c.start);
                        const e = parseTime(c.end);
                        return Number.isFinite(s) && Number.isFinite(e) && e > s ? fmtSec(e - s) : "-";
                      })()}
                    </span>
                    <button type="button" className="icon-btn" onClick={() => removeClip(c.id)} disabled={busy || clips.length === 1} aria-label={`Remove clip ${idx + 1}`} title="Remove">x</button>
                  </div>
                </div>
              ))}
            </div>

            <div className="options-row">
              <label className="field format-field">
                <span>Output format</span>
                <select value={format} onChange={(e) => setFormat(e.target.value)} disabled={busy}>
                  <option value="original">Original size</option>
                  <option value="vertical">Vertical 9:16 (crop)</option>
                </select>
              </label>
              <div className="summary">
                <span>{clips.filter((c) => c.selected !== false).length} selected</span>
                <span className="dot-sep">•</span>
                <span>{fmtSec(totalSelected)} total</span>
                {captionsEnabled && (
                  <>
                    <span className="dot-sep">•</span>
                    <span>{activeCaptionCount} caption{activeCaptionCount === 1 ? "" : "s"}</span>
                  </>
                )}
              </div>
              <button type="button" className="go" onClick={cutClips} disabled={busy}>
                {busy ? "Cutting..." : `Cut ${clips.filter((c) => c.selected !== false).length} clip${clips.filter((c) => c.selected !== false).length === 1 ? "" : "s"}`}
              </button>
            </div>

            {progress && <p className="hint" style={{ marginTop: 12 }}>{progress}</p>}
            <p className="err" role="alert">{error}</p>
          </div>

          <div className="card panel">
            <div className="panel-head">
              <div>
                <h2 className="panel-title">3. Captions</h2>
                <p className="panel-sub">Burn subtitles into your clips. Captions are matched by time and applied to each clip automatically.</p>
              </div>
              <div className="panel-actions">
                <label className="toggle">
                  <input
                    type="checkbox"
                    checked={captionsEnabled}
                    onChange={(e) => setCaptionsEnabled(e.target.checked)}
                    disabled={busy}
                  />
                  <span>{captionsEnabled ? "Captions on" : "Captions off"}</span>
                </label>
              </div>
            </div>

            <div className="auto-clips card-sub caption-controls">
              <div className="auto-clips-left">
                <strong className="auto-title">Auto captions (English)</strong>
                <span className="panel-sub">Generate subtitles from your local video&apos;s speech, then edit them.</span>
              </div>
              <div className="auto-clips-controls">
                <button type="button" className="go small" onClick={autoGenerateCaptions} disabled={busy || transcribing || !file}>
                  {transcribing ? "Generating..." : "Auto-generate captions (AI)"}
                </button>
                <button type="button" className="sec small" onClick={() => srtInputRef.current?.click()} disabled={busy || transcribing}>Import SRT</button>
                <button type="button" className="sec small" onClick={downloadSrt} disabled={busy || transcribing}>Export SRT</button>
                <button type="button" className="sec small" onClick={addCaption} disabled={busy || transcribing}>+ Add caption</button>
                <button type="button" className="sec small" onClick={clearCaptions} disabled={busy || transcribing}>Clear</button>
                <input ref={srtInputRef} type="file" accept=".srt,text/plain" className="hidden" onChange={onImportSrt} />
              </div>
            </div>

            {transcribeMsg && <p className="hint" style={{ marginTop: 0, marginBottom: 12 }}>{transcribeMsg}</p>}

            <div className="caption-style-grid">
              <label className="field">
                <span>Style</span>
                <select value={captionStyle} onChange={(e) => setCaptionStyle(e.target.value)} disabled={busy || transcribing}>
                  <option value="bold">Bold (white)</option>
                  <option value="yellow">Pop Yellow</option>
                  <option value="boxed">Boxed (highlight)</option>
                  <option value="neon">Neon Green</option>
                  <option value="impact">Impact (big)</option>
                  <option value="subtitle">Classic Subtitle</option>
                  <option value="clean">Clean</option>
                </select>
              </label>
              <label className="field">
                <span>Font</span>
                <select value={captionFont} onChange={(e) => setCaptionFont(e.target.value)} disabled={busy || transcribing}>
                  <option value="Arial">Arial</option>
                  <option value="Impact">Impact</option>
                  <option value="Verdana">Verdana</option>
                  <option value="Georgia">Georgia</option>
                  <option value="Trebuchet MS">Trebuchet MS</option>
                  <option value="Tahoma">Tahoma</option>
                </select>
              </label>
              <label className="field">
                <span>Font size</span>
                <input type="number" min="24" max="96" value={captionFontSize} onChange={(e) => setCaptionFontSize(e.target.value)} disabled={busy || transcribing} />
              </label>
              <label className="field">
                <span>Position</span>
                <select value={captionPosition} onChange={(e) => setCaptionPosition(e.target.value)} disabled={busy || transcribing}>
                  <option value="bottom">Bottom</option>
                  <option value="middle">Middle</option>
                  <option value="top">Top</option>
                </select>
              </label>
            </div>

            <p className="hint" style={{ marginTop: 10, marginBottom: 12 }}>
              Tip: AI is used only for caption generation. Cutting and styling are handled by the system (ffmpeg). For local English videos, click <strong>Auto-generate captions (AI)</strong>, then adjust timing/text and style as needed.
            </p>

            <div className="caption-list">
              {captions.map((c, idx) => (
                <div className="caption-row" key={c.id}>
                  <span className="clip-row-index">{idx + 1}</span>
                  <label className="field caption-time">
                    <span>Start</span>
                    <div className="time-input">
                      <input type="text" value={c.start} onChange={(e) => updateCaption(c.id, { start: e.target.value })} placeholder="0:00" disabled={busy} />
                      <button type="button" className="mini" onClick={() => setCaptionFromPreview(c.id, "start")} disabled={busy || !videoUrl} title="Use current video time">Use time</button>
                    </div>
                  </label>
                  <label className="field caption-time">
                    <span>End</span>
                    <div className="time-input">
                      <input type="text" value={c.end} onChange={(e) => updateCaption(c.id, { end: e.target.value })} placeholder="0:03" disabled={busy} />
                      <button type="button" className="mini" onClick={() => setCaptionFromPreview(c.id, "end")} disabled={busy || !videoUrl} title="Use current video time">Use time</button>
                    </div>
                  </label>
                  <label className="field caption-text">
                    <span>Caption text</span>
                    <input type="text" value={c.text} onChange={(e) => updateCaption(c.id, { text: e.target.value })} placeholder="Type what should appear on screen..." disabled={busy} />
                  </label>
                  <div className="clip-row-end">
                    <button type="button" className="icon-btn" onClick={() => removeCaption(c.id)} disabled={busy || captions.length === 1} aria-label={`Remove caption ${idx + 1}`} title="Remove">x</button>
                  </div>
                </div>
              ))}
            </div>

            {captionsEnabled && (
              <p className="hint">Captions are burned in locally in your browser with your selected style and font. Rendering happens in real time for accurate timing.</p>
            )}
          </div>
        </section>

        {results.length > 0 && (
          <section className="results">
            <div className="rh">
              <div>
                <h2>Your clips</h2>
                <p className="panel-sub">{results.length} clip{results.length === 1 ? "" : "s"} ready</p>
              </div>
              <button type="button" className="sec" onClick={downloadAll}>Download all</button>
            </div>
            <div className="grid">
              {results.map((r) => (
                <article className="card clip" key={r.id}>
                  <div className="thumb thumb-video">
                    <span className="dur">{r.durationLabel}</span>
                    <video className="clip-video" src={r.url} controls preload="metadata" playsInline />
                  </div>
                  <div className="meta">
                    <h3>{r.label}</h3>
                    <span className="score">{r.startLabel} - {r.endLabel}</span>
                  </div>
                  <div className="act">
                    <button type="button" onClick={() => download(r.url, r.name)}>Download</button>
                  </div>
                </article>
              ))}
            </div>
          </section>
        )}
      </main>

      <footer>
        <div className="wrap">&copy; 2026 Anonymous AI. Built for precise video clipping.</div>
      </footer>

      {toast && <div className="toast" role="status">{toast}</div>}
    </>
  );
}
