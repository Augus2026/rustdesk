export class FFmpegWorkerDecoder {
  constructor() {
    this.worker = null;
    this.resolvers = {};
    this.rejecters = {};
    this.nextId = 0;
    this.arrayBufferPool = [];
  }

  async createBlobUrl(path, mimeType) {
    const buffer = await (await fetch(path)).arrayBuffer();
    const blob = new Blob([buffer], { type: mimeType });
    return URL.createObjectURL(blob);
  }

  async load() {
    if (this.worker) {
      return;
    }
    this.worker = new Worker("./ffmpeg.js", { type: "module" });
    this.worker.onmessage = ({ data: { id, type, data } }) => {
      if (type === "LOAD") {
        console.log("FFmpeg loaded");
        this.resolvers[id]?.(data);
      } else if (type === "DECODE") {
        if (data?.data?.data) {
          this.arrayBufferPool.push(data.data.data);
          if (this.arrayBufferPool.length > 8) {
            this.arrayBufferPool.shift();
          }
        }
        this.resolvers[id]?.(data);
      } else if (type === "CLOSE") {
        this.arrayBufferPool = [];
        this.resolvers[id]?.(data);
      } else {
        this.rejecters[id]?.(new Error(typeof data === "string" ? data : JSON.stringify(data)));
      }
      delete this.resolvers[id];
      delete this.rejecters[id];
    };
    const coreURL = await this.createBlobUrl("./ffmpeg-core.js", "text/javascript");
    const wasmURL = await this.createBlobUrl("./ffmpeg-core.wasm", "application/wasm");
    await this.send({ type: "LOAD", data: { coreURL, wasmURL } });
  }

  async decode(codec, data) {
    const transferables = [data];
    let reusableBuffer = null;
    if (this.arrayBufferPool.length > 0) {
      reusableBuffer = this.arrayBufferPool.pop();
      transferables.push(reusableBuffer);
    }
    return this.send(
      {
        type: "DECODE",
        data: { codec, data, arrayBuffer: reusableBuffer },
      },
      transferables
    );
  }

  async send({ type, data }, transferables = []) {
    if (!this.worker) {
      return Promise.reject("FFmpeg not loaded");
    }
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.resolvers[id] = resolve;
      this.rejecters[id] = reject;
      this.worker.postMessage({ id, type, data }, transferables);
    });
  }

  close() {
    if (!this.worker) {
      return;
    }
    this.send({ type: "CLOSE", data: {} });
    this.worker.terminate();
    this.worker = null;
    this.arrayBufferPool = [];
  }
}

class WebCodecsDecoder {
  constructor() {
    this.decoder = null;
    this.codec = "";
    this.pending = [];
    this.lastTimestamp = 0;
  }

  buildI420Frame(frame, buffer, layouts) {
    const width = frame.codedWidth || frame.displayWidth || 0;
    const height = frame.codedHeight || frame.displayHeight || 0;
    const visibleRect = frame.visibleRect;
    const cropLeft = visibleRect?.x || 0;
    const cropTop = visibleRect?.y || 0;
    const cropWidth = visibleRect?.width || width;
    const cropHeight = visibleRect?.height || height;
    const displayWidth = frame.displayWidth || cropWidth || width;
    const displayHeight = frame.displayHeight || cropHeight || height;
    const chromaWidth = Math.ceil(width / 2);
    const chromaHeight = Math.ceil(height / 2);
    const [yLayout, uLayout, vLayout] = layouts;

    if (!yLayout || !uLayout || !vLayout) {
      throw new Error("Unexpected I420 plane layout");
    }

    const bytes = new Uint8Array(buffer);
    const slicePlane = (layout, rows) => {
      const offset = layout.offset || 0;
      const stride = layout.stride || 0;
      return {
        bytes: bytes.subarray(offset, offset + stride * rows),
        stride,
      };
    };

    return {
      format: {
        width,
        height,
        chromaWidth,
        chromaHeight,
        cropLeft,
        cropTop,
        cropWidth,
        cropHeight,
        displayWidth,
        displayHeight,
      },
      y: slicePlane(yLayout, height),
      u: slicePlane(uLayout, chromaHeight),
      v: slicePlane(vLayout, chromaHeight),
      width,
      height,
      displayWidth,
      displayHeight,
      yuvFormat: "I420",
    };
  }

  async copyFrameAsI420(frame) {
    const allocationSize = frame.allocationSize({ format: "I420" });
    const buffer = new ArrayBuffer(allocationSize);
    const layouts = await frame.copyTo(new Uint8Array(buffer), { format: "I420" });
    return this.buildI420Frame(frame, buffer, layouts);
  }

  async copyFrameAsRgba(frame) {
    const width = frame.displayWidth || frame.codedWidth || 0;
    const height = frame.displayHeight || frame.codedHeight || 0;
    const rgba = new Uint8Array(width * height * 4);
    await frame.copyTo(rgba, { format: "RGBA" });
    return {
      rgba,
      width,
      height,
      displayWidth: width,
      displayHeight: height,
      yuvFormat: undefined,
    };
  }

  static isAvailable() {
    return typeof VideoDecoder !== "undefined" && typeof EncodedVideoChunk !== "undefined";
  }

  codecToWebCodecs(codec) {
    switch (codec) {
      case "VP9":
        return "vp09.00.10.08";
      case "VP8":
        return "vp8";
      case "AV1":
        return "av01.0.08M.08";
      case "H264":
        return "avc1.42E01E";
      case "H265":
        return "hvc1.1.6.L93.B0";
      default:
        return "";
    }
  }

  close() {
    try {
      this.decoder?.close?.();
    } catch (_) {}
    this.decoder = null;
    this.codec = "";
    this.pending = [];
    this.lastTimestamp = 0;
  }

  async ensureDecoder(codec) {
    if (!WebCodecsDecoder.isAvailable()) {
      throw new Error("WebCodecs is not available");
    }
    const codecString = this.codecToWebCodecs(codec);
    if (!codecString) {
      throw new Error(`Unsupported WebCodecs codec: ${codec}`);
    }
    if (this.decoder && this.codec === codecString) {
      return codecString;
    }
    this.close();
    const supported = await VideoDecoder.isConfigSupported({
      codec: codecString,
      hardwareAcceleration: "prefer-hardware",
      optimizeForLatency: true,
    });
    if (!supported?.supported) {
      throw new Error(`WebCodecs codec not supported: ${codecString}`);
    }
    this.codec = codecString;
    this.decoder = new VideoDecoder({
      output: async (frame) => {
        const pending = this.pending.shift();
        if (!pending) {
          frame.close();
          return;
        }
        try {
          let decoded;
          try {
            decoded = await this.copyFrameAsI420(frame);
          } catch (i420Error) {
            console.warn("WebCodecs I420 copy failed, fallback to RGBA", i420Error);
            decoded = await this.copyFrameAsRgba(frame);
          }
          pending.resolve({ data: decoded });
        } catch (err) {
          pending.reject(err);
        } finally {
          try {
            frame.close();
          } catch (_) {}
        }
      },
      error: (err) => {
        const pending = this.pending.shift();
        if (pending) {
          pending.reject(err);
        }
      },
    });
    this.decoder.configure({
      codec: codecString,
      hardwareAcceleration: "prefer-hardware",
      optimizeForLatency: true,
    });
    return codecString;
  }

  async decode(codec, data, key = false, pts = 0) {
    await this.ensureDecoder(codec);
    const chunkData = new Uint8Array(data);
    let timestamp = Number.isFinite(pts) ? Number(pts) : 0;
    if (timestamp <= this.lastTimestamp) {
      timestamp = this.lastTimestamp + 33333;
    }
    this.lastTimestamp = timestamp;
    return new Promise((resolve, reject) => {
      this.pending.push({ resolve, reject });
      try {
        const chunk = new EncodedVideoChunk({
          type: key ? "key" : this.pending.length === 1 ? "key" : "delta",
          timestamp,
          data: chunkData,
        });
        this.decoder.decode(chunk);
      } catch (err) {
        this.pending.pop();
        reject(err);
      }
    });
  }
}

function codecToNumber(codec) {
  switch (codec) {
    case "VP9":
      return 1;
    case "H264":
      return 2;
    case "H265":
      return 3;
    case "VP8":
      return 4;
    case "AV1":
      return 5;
    default:
      return -1;
  }
}

function buildRgbaFrame(decoded) {
  if (decoded?.format && decoded?.y && decoded?.u && decoded?.v) {
    return decoded;
  }
  const width = decoded.width || decoded.displayWidth || 0;
  const height = decoded.height || decoded.displayHeight || 0;
  const displayWidth = decoded.displayWidth || width;
  const displayHeight = decoded.displayHeight || height;
  const rgba = decoded.rgba instanceof Uint8Array
    ? decoded.rgba
    : new Uint8Array(decoded.data || new ArrayBuffer(0));
  return {
    rgba,
    width,
    height,
    displayWidth,
    displayHeight,
    yuvFormat: decoded.yuvFormat,
  };
}

let webCodecs = null;
let ffmpeg = null;

export async function loadCodec(codec_type) {
  if (codec_type === "webcodecs") {
    try {
      if (WebCodecsDecoder.isAvailable()) {
        webCodecs = new WebCodecsDecoder();
        console.log("WebCodecs available");
      } else {
        webCodecs = null;
        console.log("WebCodecs not available");
      }
      return true;
    } catch (e) {
      console.log("Failed to load WebCodecs", e);
      webCodecs = null;
      return false;
    }
  }

  if (codec_type === "ffmpeg") {
    try {
      ffmpeg = new FFmpegWorkerDecoder();
      await ffmpeg.load();
      return true;
    } catch (e) {
      console.log("Failed to load FFmpeg", e);
      ffmpeg = null;
      return false;
    }
  }
}

export async function decodeVideoFrame(codec, data, key = false, pts = 0) {
  if (webCodecs) {
    try {
      const decoded = await webCodecs.decode(codec, data, key, pts);
      return { data: buildRgbaFrame(decoded.data) };
    } catch (e) {
      console.warn(`WebCodecs decode failed for ${codec}, fallback to FFmpeg`, e);
    }
  }

  if(ffmpeg) {
    const codecNumber = codecToNumber(codec);
    if (!ffmpeg || codecNumber < 0) {
      return Promise.reject("Decoder is not initialized");
    }
    const decoded = await ffmpeg.decode(codecNumber, data);
    return { data: buildRgbaFrame(decoded.data) };
  }
}

export function closeCodecs() {
  if (webCodecs) {
    webCodecs.close();
    webCodecs = null;
  }

  if (ffmpeg) {
    ffmpeg.close();
    ffmpeg = null;
  }
}
