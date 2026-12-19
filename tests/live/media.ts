import { spawnSync } from "node:child_process";

export function ffmpeg(args: string[], input?: Buffer) {
  const result = spawnSync("ffmpeg", ["-v", "error", "-xerror", "-nostdin", "-protocol_whitelist", "cache,pipe",
    ...args, "pipe:1"], { input, timeout: 15_000, maxBuffer: 8_000_000 });
  if (result.status !== 0 || !result.stdout.length) throw new Error("Media encode/decode failed");
  return result.stdout;
}

// Compare decoded pixels, ignoring metadata and container differences.
export function pixels(bytes: Buffer, video = false) {
  const count = video ? 2 : 1;
  const frame = ffmpeg(["-read_ahead_limit", "-1", "-i", "cache:pipe:0", "-map", "0:v:0",
    "-frames:v", String(count), "-vf", "scale=64:64", "-pix_fmt", "rgb24", "-fps_mode", "passthrough", "-f", "rawvideo"], bytes);
  if (frame.length !== count * 64 * 64 * 3) throw new Error("Missing decoded frames");
  return frame;
}

export function assertEdited(source: Buffer, result: Buffer) {
  if (pixels(source).equals(pixels(result))) throw new Error("No visible edit observed");
}
