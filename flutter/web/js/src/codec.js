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

  codecToNumber(codec) {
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

  async decode(codecFormat, data, key, pts) {
    const codec = this.codecToNumber(codecFormat);
    if (codec < 0) {
      return Promise.reject(`Unsupported FFmpeg codec: ${codecFormat}`);
    }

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
    this.codecConfigCache = new Map();
    this.pending = new Map();
    this.lastTimestamp = -1;
    this.rgbaBuffers = [];
    this.rgbaBufferIndex = 0;
  }

  getReusableRgbaView(width, height) {
    const size = width * height * 4;
    const poolSize = 8;
    const index = this.rgbaBufferIndex;
    this.rgbaBufferIndex = (this.rgbaBufferIndex + 1) % poolSize;
    let buffer = this.rgbaBuffers[index];
    if (!buffer || buffer.byteLength !== size) {
      buffer = new ArrayBuffer(size);
      this.rgbaBuffers[index] = buffer;
    }
    return new Uint8Array(buffer);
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
    this.pending.forEach(p => p.reject(new Error("WebCodecs decoder closed")));
    this.pending.clear();
    try {
      this.decoder?.close?.();
    } catch (_) {}
    this.decoder = null;
    this.codec = "";
    this.lastTimestamp = -1;
    this.rgbaBuffers = [];
    this.rgbaBufferIndex = 0;
  }

  async getCodecConfig(codec, codecString) {
    if (this.codecConfigCache.has(codecString)) {
      return this.codecConfigCache.get(codecString);
    }
    const supported = await VideoDecoder.isConfigSupported({
      codec: codecString,
      hardwareAcceleration: "prefer-hardware",
      optimizeForLatency: true,
      latencyMode: "realtime",
    });
    if (!supported?.supported) {
      throw new Error(`WebCodecs codec not supported: ${codecString}`);
    }
    const config = supported.config || {
      codec: codecString,
      hardwareAcceleration: "prefer-hardware",
      optimizeForLatency: true,
    };
    this.codecConfigCache.set(codecString, config);
    return config;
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
    const config = await this.getCodecConfig(codec, codecString);
    this.close();
    this.codec = codecString;
    this.decoder = new VideoDecoder({
      output: (frame) => {
        const timestamp = frame.timestamp;
        const pending = this.pending.get(timestamp);
        if (!pending) {
          frame.close();
          return;
        }
        this.pending.delete(timestamp);

        const width = frame.displayWidth || frame.codedWidth || 0;
        const height = frame.displayHeight || frame.codedHeight || 0;
        const rgba = this.getReusableRgbaView(width, height);
        
        frame.copyTo(rgba, { format: "RGBA" }).then(() => {
          pending.resolve({ data: { rgba, width, height } });
        }).catch(err => {
          pending.reject(err);
        }).finally(() => {
          frame.close();
        });
      },
      error: (err) => {
        console.error("WebCodecs error:", err);
        this.pending.forEach(p => p.reject(err));
        this.pending.clear();
      },
    });
    this.decoder.configure(config);
    return codecString;
  }

  async decode(codec, data, key, pts) {
    await this.ensureDecoder(codec);
    
    let timestamp = (Number.isFinite(pts) && pts > 0) ? pts : (this.lastTimestamp + 1);
    if (timestamp <= this.lastTimestamp) {
        timestamp = this.lastTimestamp + 1;
    }
    this.lastTimestamp = timestamp;

    const chunkData = new Uint8Array(data);
    return new Promise((resolve, reject) => {
      this.pending.set(timestamp, { resolve, reject });
      try {
        const chunk = new EncodedVideoChunk({
          type: key ? "key" : "delta",
          timestamp,
          data: chunkData,
        });
        this.decoder.decode(chunk);
      } catch (err) {
        this.pending.delete(timestamp);
        reject(err);
      }
    });
  }
}

function buildRgbaFrame(decoded) {
  const width = decoded.width ?? decoded.displayWidth ?? 0;
  const height = decoded.height ?? decoded.displayHeight ?? 0;
  const rgba = decoded.rgba instanceof Uint8Array
    ? decoded.rgba
    : new Uint8Array(decoded.data || new ArrayBuffer(0));

  const expectedLength = width * height * 4;
  if (width > 0 && height > 0 && rgba.length !== expectedLength) {
    console.warn(
      `Unexpected RGBA size: got=${rgba.length}, expected=${expectedLength}, frame=${width}x${height}`
    );
  }

  return {
    rgba,
    width,
    height,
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

export async function decodeVideoFrame(codecFormat, data, key, pts) {
  if (webCodecs) {
    try {
      const decoded = await webCodecs.decode(codecFormat, data, key, pts);
      return { data: buildRgbaFrame(decoded.data) };
    } catch (e) {
      console.warn(`WebCodecs decode failed for ${codecFormat}`, e);
    }
  }
  
  if(ffmpeg) {
    try {
      const decoded = await ffmpeg.decode(codecFormat, data, key, pts);
      return { data: buildRgbaFrame(decoded.data) };
    } catch (e) {
      console.warn(`FFmpeg decode failed for ${codecFormat}`, e);
      return Promise.reject(e);
    }
  }

  return Promise.reject("No video decoder backend is initialized");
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
