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

const DEFAULT_CLIPS = [{ id: uid(), label: "Clip 1", start: "0:00", end: "0:30", selected: true }];

export default function Home() {
  const [tab, setTab] = useState("file"); // file | url
  const [file, setFile] = useState(null);
  const [youtubeUrl, setYoutubeUrl] = useState("");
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
  const videoRef = useRef(null);
  const toastTimer = useRef(null);
  const ffmpegRef = useRef(null);
  const ffmpegLoadingRef = useRef(null);
  const clipLengthRef = useRef("30");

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
      // Auto-generate all clips for local video so the user can pick.
      // For long videos, pick a sensible default length to keep the workspace fast.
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
      setError("Load a local video file first so its duration is known (for YouTube links, set times manually).");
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

  async function ensureFfmpeg() {
    if (ffmpegRef.current) return ffmpegRef.current;
    if (ffmpegLoadingRef.current) return ffmpegLoadingRef.current;

    ffmpegLoadingRef.current = (async () => {
      setProgress("Loading video engine...");
      const { FFmpeg } = await import("@ffmpeg/ffmpeg");
      const { toBlobURL } = await import("@ffmpeg/util");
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
    })();

    try {
      return await ffmpegLoadingRef.current;
    } catch (e) {
      ffmpegLoadingRef.current = null;
      throw e;
    }
  }

  async function cutLocalClips(prepared) {
    const ffmpeg = await ensureFfmpeg();
    const { fetchFile } = await import("@ffmpeg/util");
    const ext = (file.name?.split(".").pop() || "mp4").toLowerCase().replace(/[^a-z0-9]/g, "") || "mp4";
    const inputName = `input.${ext}`;

    setProgress("Preparing video...");
    await ffmpeg.writeFile(inputName, await fetchFile(file));

    const out = [];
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

    try { await ffmpeg.deleteFile(inputName); } catch {}
    return out;
  }

  async function cutYoutubeClips(prepared) {
    const out = [];
    for (let i = 0; i < prepared.length; i++) {
      const p = prepared[i];
      setProgress(`Cutting clip ${i + 1} of ${prepared.length}...`);
      const fd = new FormData();
      fd.append("youtube_url", youtubeUrl.trim());
      fd.append("start", String(p.start));
      fd.append("end", String(p.end));
      fd.append("label", p.label);
      fd.append("format", format);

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

    if (tab === "file" && !file) {
      setError("Choose a video file first.");
      return;
    }
    if (tab === "url") {
      const trimmed = youtubeUrl.trim();
      if (!/^https?:\/\/(www\.|m\.)?(youtube\.com|youtu\.be)\//i.test(trimmed)) {
        setError("Paste a valid YouTube link (for example: https://youtube.com/watch?v=...).");
        return;
      }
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

    setBusy(true);
    try {
      const out = tab === "file" ? await cutLocalClips(prepared) : await cutYoutubeClips(prepared);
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
              A focused workspace for turning long videos into polished, share-ready clips. Upload your footage,
              define the segments that matter, and export with precision.
            </p>
          </div>
        </section>

        <section className="workspace">
          <div className="card panel">
            <div className="panel-head">
              <div>
                <h2 className="panel-title">1. Choose a video</h2>
                <p className="panel-sub">Use a local file for the most reliable results.</p>
              </div>
              {duration !== null && <span className="badge">Duration: {fmtSec(duration)}</span>}
            </div>

            <div className="tabs" role="tablist" aria-label="Video source">
              <button type="button" role="tab" aria-selected={tab === "file"} onClick={() => { setTab("file"); setError(""); }}>
                Upload file
              </button>
              <button type="button" role="tab" aria-selected={tab === "url"} onClick={() => { setTab("url"); setError(""); }}>
                YouTube link
              </button>
            </div>

            {tab === "file" ? (
              <>
                <label className="drop" htmlFor="video-file">
                  {file ? file.name : "Choose a video file"}
                </label>
                <input id="video-file" type="file" accept="video/*" className="hidden" onChange={onFileChange} />
                <p className="hint">Local files are cut in your browser for speed and reliability.</p>
              </>
            ) : (
              <div>
                <input
                  type="url"
                  value={youtubeUrl}
                  onChange={(e) => { setYoutubeUrl(e.target.value); setError(""); }}
                  placeholder="https://youtube.com/watch?v=..."
                  aria-label="YouTube link"
                />
                <p className="hint">
                  Note: some hosts (including Vercel/Render) may block YouTube downloads. If a link fails, download the video and use “Upload file”.
                </p>
              </div>
            )}

            {tab === "file" && videoUrl && (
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
                      <button type="button" className="mini" onClick={() => setClipFromPreview(c.id, "start")} disabled={busy || !videoUrl || tab !== "file"} title="Use current video time">Use time</button>
                    </div>
                  </label>
                  <label className="field">
                    <span>End</span>
                    <div className="time-input">
                      <input type="text" value={c.end} onChange={(e) => updateClip(c.id, { end: e.target.value })} placeholder="0:30" disabled={busy} />
                      <button type="button" className="mini" onClick={() => setClipFromPreview(c.id, "end")} disabled={busy || !videoUrl || tab !== "file"} title="Use current video time">Use time</button>
                    </div>
                  </label>
                  <div className="clip-row-end">
                    <span className="clip-len">
                      {(() => {
                        const s = parseTime(c.start);
                        const e = parseTime(c.end);
                        return Number.isFinite(s) && Number.isFinite(e) && e > s ? fmtSec(e - s) : "—";
                      })()}
                    </span>
                    <button type="button" className="icon-btn" onClick={() => removeClip(c.id)} disabled={busy || clips.length === 1} aria-label={`Remove clip ${idx + 1}`} title="Remove">×</button>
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
              </div>
              <button type="button" className="go" onClick={cutClips} disabled={busy}>
                {busy ? "Cutting..." : `Cut ${clips.filter((c) => c.selected !== false).length} clip${clips.filter((c) => c.selected !== false).length === 1 ? "" : "s"}`}
              </button>
            </div>

            {progress && <p className="hint" style={{ marginTop: 12 }}>{progress}</p>}
            <p className="err" role="alert">{error}</p>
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
