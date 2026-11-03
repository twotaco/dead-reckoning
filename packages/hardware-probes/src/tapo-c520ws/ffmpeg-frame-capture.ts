import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import type { CapturedFrame, FrameCaptureRequest, FrameCaptureRunner } from "./probe.js";

export class CaptureTimeoutError extends Error {
  constructor() {
    super("Frame capture timed out");
    this.name = "CaptureTimeoutError";
  }
}

export class FrameLimitError extends Error {
  constructor() {
    super("Frame capture exceeded its byte limit");
    this.name = "FrameLimitError";
  }
}

function abortError(): Error {
  const error = new Error("Frame capture was interrupted");
  error.name = "AbortError";
  return error;
}

export class FfmpegFrameCaptureRunner implements FrameCaptureRunner {
  constructor(
    private readonly executable = "ffmpeg",
    private readonly now: () => Date = () => new Date(),
  ) {}

  capture(request: FrameCaptureRequest): Promise<CapturedFrame> {
    const receiveStartedAt = this.now();
    return new Promise<CapturedFrame>((resolve, reject) => {
      if (request.signal?.aborted) {
        reject(abortError());
        return;
      }

      let child: ChildProcessWithoutNullStreams;
      try {
        child = spawn(
          this.executable,
          [
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-rtsp_transport",
            "tcp",
            "-i",
            request.rtspUrl,
            "-map",
            "0:v:0",
            "-frames:v",
            "1",
            "-an",
            "-sn",
            "-dn",
            "-f",
            "image2pipe",
            "-vcodec",
            "mjpeg",
            "pipe:1",
          ],
          { stdio: ["pipe", "pipe", "pipe"] },
        );
        child.stdin.end();
      } catch {
        reject(new Error("Unable to start frame capture process"));
        return;
      }

      const chunks: Buffer[] = [];
      let byteLength = 0;
      let terminalError: Error | undefined;
      let settled = false;

      const stop = (error: Error): void => {
        if (terminalError) return;
        terminalError = error;
        child.kill("SIGKILL");
      };
      const timeout = setTimeout(() => stop(new CaptureTimeoutError()), request.timeoutMs);
      const onAbort = (): void => stop(abortError());
      request.signal?.addEventListener("abort", onAbort, { once: true });

      child.stdout.on("data", (chunk: Buffer) => {
        if (terminalError) return;
        byteLength += chunk.byteLength;
        if (byteLength > request.maximumFrameBytes) {
          stop(new FrameLimitError());
          return;
        }
        chunks.push(chunk);
      });
      // Consume stderr so ffmpeg cannot block. It may contain private endpoint details and is never retained or returned.
      child.stderr.on("data", () => undefined);
      child.on("error", () => {
        terminalError ??= new Error("Unable to start frame capture process");
      });
      child.on("close", (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        request.signal?.removeEventListener("abort", onAbort);
        if (terminalError) {
          reject(terminalError);
          return;
        }
        if (code !== 0) {
          reject(new Error("Frame capture process failed"));
          return;
        }
        resolve({
          bytes: Buffer.concat(chunks, byteLength),
          receiveStartedAt,
          receivedAt: this.now(),
        });
      });
    });
  }
}
