import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // ffmpeg-static و ffprobe-static ثنائيات native يجب أن تُحزمَة مع serverless
  serverExternalPackages: ["ffmpeg-static", "ffprobe-static", "@libsql/client"],
  experimental: {
    serverActions: {
      bodySizeLimit: "8mb",
    },
  },
};

export default nextConfig;
