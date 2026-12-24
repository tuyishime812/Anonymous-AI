/** @type {import('next').NextConfig} */
const nextConfig = {
  // Keep heavy/native deps out of the Next.js bundler (used by /api/transcribe and /api/cut).
  experimental: {
    serverComponentsExternalPackages: ["@xenova/transformers", "onnxruntime-node", "sharp", "ffmpeg-static"],
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          { key: "Cross-Origin-Embedder-Policy", value: "credentialless" },
        ],
      },
    ];
  },
};

export default nextConfig;

