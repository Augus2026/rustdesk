import Websock from "./websock";
import * as message from "./message.js";
import * as rendezvous from "./rendezvous.js";
import { loadCodec, closeCodecs, decodeVideoFrame } from "./codec";
import * as sha256 from "fast-sha256";
import * as globals from "./globals";
import { decompress, mapKey, sleep } from "./common";

const PORT = 21116;
const HOSTS = [
  "dev-id-rd.7x-networks.net",
];
let HOST = localStorage.getItem("rendezvous-server") || HOSTS[0];
const SCHEMA = "ws://";
const INPUT_SOURCE_1 = "Input source 1";

function versionToNumber(v: string): number {
  try {
    const parts = String(v).split("-");
    let res = 0;
    if (parts.length > 0) {
      let last = 0;
      for (const piece of parts[0].split(".")) {
        last = parseInt(piece, 10) || 0;
        res = res * 1000 + last;
      }
      res -= last;
      res += last * 10;
    }
    if (parts.length > 1) {
      res += parseInt(parts[1], 10) || 0;
    }
    return res;
  } catch (e) {
    return 0;
  }
}

type MsgboxCallback = (type: string, title: string, text: string) => void;
type DrawCallback = (data: Uint8Array) => void;
//const cursorCanvas = document.createElement("canvas");

function makeDisplaysMsg(displays: message.DisplayInfo[]): string {
  const payload = displays.map((display) => {
    const item: any = {
      x: display.x,
      y: display.y,
      width: display.width,
      height: display.height,
      cursor_embedded: display.cursor_embedded ? 1 : 0,
      scale: Math.floor((display.scale || 0) * 100),
    };
    if (display.original_resolution) {
      item.original_width = display.original_resolution.width;
      item.original_height = display.original_resolution.height;
    }
    return item;
  });
  return JSON.stringify(payload);
}

export default class Connection {
  _msgs: any[];
  _ws: Websock | undefined;
  _interval: any;
  _id: string;
  _hash: message.Hash | undefined;
  _msgbox: MsgboxCallback;
  _draw: DrawCallback;
  _peerInfo: message.PeerInfo | undefined;
  _firstFrame: Boolean | undefined;
  _password: Uint8Array | undefined;
  _options: any;
  _videoTestSpeed: number[];
  _frameCount: { [key: string]: number };
  _updateTs: number;
  _codecFormat: string | undefined;
  _chroma: string | undefined;
  _lastChangeDisplay: any;
  _pendingSyncPeerInfo: message.PeerInfo | undefined;
  _pendingSyncFrames: number;
  _videoQueue: message.VideoFrame[];
  _decodingVideo: boolean;
  _keyboardListenerStarted: boolean;
  _hiddenInput: HTMLDivElement | undefined;
  _onKeyboardEvent: ((evt: KeyboardEvent) => void) | undefined;
  _onHiddenInput: (() => void) | undefined;
  //_cursors: { [name: number]: any };

  constructor() {
    this._msgbox = globals.msgbox;
    this._draw = globals.draw;
    this._msgs = [];
    this._id = "";
    this._videoTestSpeed = [0, 0];
    this._frameCount = {};
    this._updateTs = new Date().getTime();
    this._codecFormat = undefined;
    this._chroma = undefined;
    this._lastChangeDisplay = undefined;
    this._pendingSyncPeerInfo = undefined;
    this._pendingSyncFrames = 0;
    this._videoQueue = [];
    this._decodingVideo = false;
    this._keyboardListenerStarted = false;
    this._hiddenInput = undefined;
    this._onKeyboardEvent = undefined;
    this._onHiddenInput = undefined;
    //this._cursors = {};
  }

  async start(id: string) {
    try {
      await this._start(id);
    } catch (e: any) {
      this.msgbox(
        "error",
        "Connection Error",
        e.type == "close" ? "Reset by the peer" : String(e)
      );
    }
  }

  async _start(id: string) {
    if (!this._options) {
      this._options = globals.getPeers()[id] || {};
    }
    if (!this._password) {
      const p = this.getOption("password");
      if (p) {
        try {
          this._password = Uint8Array.from(JSON.parse("[" + p + "]"));
        } catch (e) {
          console.error(e);
        }
      }
    }
    this._interval = setInterval(() => {
      while (this._msgs.length) {
        this._ws?.sendMessage(this._msgs[0]);
        this._msgs.splice(0, 1);
      }
    }, 1);
    await this.loadVideoDecoder();
    const uri = getDefaultUri();
    const ws = new Websock(uri, true);
    this._ws = ws;
    this._id = id;
    console.log(
      new Date() + ": Connecting to rendezvous server: " + uri + ", for " + id
    );
    await ws.open();
    console.log(new Date() + ": Connected to rendezvous server");
    const conn_type = rendezvous.ConnType.DEFAULT_CONN;
    const nat_type = rendezvous.NatType.SYMMETRIC;
    const punch_hole_request = rendezvous.PunchHoleRequest.fromPartial({
      id,
      licence_key: localStorage.getItem("key") || undefined,
      conn_type,
      nat_type,
      token: localStorage.getItem("access_token") || undefined,
    });
    ws.sendRendezvous({ punch_hole_request });
    const msg = (await ws.next()) as rendezvous.RendezvousMessage;
    ws.close();
    console.log(new Date() + ": Got relay response");
    const phr = msg.punch_hole_response;
    const rr = msg.relay_response;
    if (phr) {
      if (phr?.other_failure) {
        this.msgbox("error", "Error", phr?.other_failure);
        return;
      }
      if (phr.failure != rendezvous.PunchHoleResponse_Failure.UNRECOGNIZED) {
        switch (phr?.failure) {
          case rendezvous.PunchHoleResponse_Failure.ID_NOT_EXIST:
            this.msgbox("error", "Error", "ID does not exist");
            break;
          case rendezvous.PunchHoleResponse_Failure.OFFLINE:
            this.msgbox("error", "Error", "Remote desktop is offline");
            break;
          case rendezvous.PunchHoleResponse_Failure.LICENSE_MISMATCH:
            this.msgbox("error", "Error", "Key mismatch");
            break;
          case rendezvous.PunchHoleResponse_Failure.LICENSE_OVERUSE:
            this.msgbox("error", "Error", "Key overuse");
            break;
        }
      }
    } else if (rr) {
      if (!rr.version) {
        this.msgbox("error", "Error", "Remote version is low, not support web");
        return;
      }
      await this.connectRelay(rr);
    }
  }

  async connectRelay(rr: rendezvous.RelayResponse) {
    const pk = rr.pk;
    let uri = rr.relay_server;
    if (uri) {
      uri = getrUriFromRs(uri, true, 2);
    } else {
      uri = getDefaultUri(true);
    }
    const uuid = rr.uuid;
    console.log(new Date() + ": Connecting to relay server: " + uri);
    const ws = new Websock(uri, false);
    await ws.open();
    console.log(new Date() + ": Connected to relay server");
    this._ws = ws;
    const request_relay = rendezvous.RequestRelay.fromPartial({
      licence_key: localStorage.getItem("key") || undefined,
      uuid,
    });
    ws.sendRendezvous({ request_relay });
    const secure = (await this.secure(pk)) || false;
    globals.pushEvent("connection_ready", { secure, direct: false });
    await this.msgLoop();
  }

  async secure(pk: Uint8Array | undefined) {
    if (pk) {
      const RS_PK = "bdWxFz16pJmye4LqaM9LX5o3VrILiVptzdjmfOkyswU=";
      try {
        pk = await globals.verify(pk, localStorage.getItem("key") || RS_PK);
        if (pk) {
          const idpk = message.IdPk.decode(pk);
          if (idpk.id == this._id) {
            pk = idpk.pk;
          }
        }
        if (pk?.length != 32) {
          pk = undefined;
        }
      } catch (e) {
        console.error(e);
        pk = undefined;
      }
      if (!pk)
        console.error(
          "Handshake failed: invalid public key from rendezvous server"
        );
    }
    if (!pk) {
      // send an empty message out in case server is setting up secure and waiting for first message
      const public_key = message.PublicKey.fromPartial({});
      this._ws?.sendMessage({ public_key });
      return;
    }
    const msg = (await this._ws?.next()) as message.Message;
    let signedId: any = msg?.signed_id;
    if (!signedId) {
      console.error("Handshake failed: invalid message type");
      const public_key = message.PublicKey.fromPartial({});
      this._ws?.sendMessage({ public_key });
      return;
    }
    try {
      signedId = await globals.verify(signedId.id, Uint8Array.from(pk!));
    } catch (e) {
      console.error(e);
      // fall back to non-secure connection in case pk mismatch
      console.error("pk mismatch, fall back to non-secure");
      const public_key = message.PublicKey.fromPartial({});
      this._ws?.sendMessage({ public_key });
      return;
    }
    const idpk = message.IdPk.decode(signedId);
    const id = idpk.id;
    const theirPk = idpk.pk;
    if (id != this._id!) {
      console.error("Handshake failed: sign failure");
      const public_key = message.PublicKey.fromPartial({});
      this._ws?.sendMessage({ public_key });
      return;
    }
    if (theirPk.length != 32) {
      console.error(
        "Handshake failed: invalid public box key length from peer"
      );
      const public_key = message.PublicKey.fromPartial({});
      this._ws?.sendMessage({ public_key });
      return;
    }
    const [mySk, asymmetric_value] = globals.genBoxKeyPair();
    const secret_key = globals.genSecretKey();
    const symmetric_value = globals.seal(secret_key, theirPk, mySk);
    const public_key = message.PublicKey.fromPartial({
      asymmetric_value,
      symmetric_value,
    });
    this._ws?.sendMessage({ public_key });
    this._ws?.setSecretKey(secret_key);
    console.log("secured");
    return true;
  }

  async msgLoop() {
    while (true) {
      const msg = (await this._ws?.next()) as message.Message;
      if (msg?.hash) {
        this._hash = msg?.hash;
        if (!this._password)
          this.msgbox("input-password", "Password Required", "");
        this.login();
      } else if (msg?.test_delay) {
        const test_delay = msg?.test_delay;
        if (!test_delay.from_client) {
          globals.pushEvent("update_quality_status", {
            delay: `${test_delay.last_delay}`,
            target_bitrate: `${test_delay.target_bitrate}`,
          });
          this._ws?.sendMessage({ test_delay });
        }
      } else if (msg?.login_response) {
        const r = msg?.login_response;
        if (r.error) {
          if (r.error == "Wrong Password") {
            this._password = undefined;
            this.msgbox(
              "re-input-password",
              r.error,
              "Do you want to enter again?"
            );
          } else {
            this.msgbox("error", "Login Error", r.error);
          }
        } else if (r.peer_info) {
          this._firstFrame = false;
          this.handlePeerInfo(r.peer_info);
        }
      } else if (msg?.video_frame) {
        this.handleVideoFrame(msg?.video_frame!);
      } else if (msg?.clipboard) {
        const cb = msg?.clipboard;
        if (cb.compress) {
          const c = await decompress(cb.content);
          if (!c) continue;
          cb.content = c;
        }
        try {
          globals.copyToClipboard(new TextDecoder().decode(cb.content));
        } catch (e) {
          console.error(e);
        }
        // globals.pushEvent("clipboard", cb);
      } else if (msg?.cursor_data) {
        const cd = msg?.cursor_data;
        const c = await decompress(cd.colors);
        if (!c) continue;
        cd.colors = c;
        globals.pushEvent("cursor_data", cd);
        /*
        let ctx = cursorCanvas.getContext("2d");
        cursorCanvas.width = cd.width;
        cursorCanvas.height = cd.height;
        let imgData = new ImageData(
          new Uint8ClampedArray(c),
          cd.width,
          cd.height
        );
        ctx?.clearRect(0, 0, cd.width, cd.height);
        ctx?.putImageData(imgData, 0, 0);
        let url = cursorCanvas.toDataURL();
        const img = document.createElement("img");
        img.src = url;
        this._cursors[cd.id] = img;
        //cursorCanvas.width /= 2.;
        //cursorCanvas.height /= 2.;
        //ctx?.drawImage(img, cursorCanvas.width, cursorCanvas.height);
        url = cursorCanvas.toDataURL();
        document.body.style.cursor =
          "url(" + url + ")" + cd.hotx + " " + cd.hoty + ", default";
        console.log(document.body.style.cursor);
        */
      } else if (msg?.cursor_id) {
        globals.pushEvent("cursor_id", { id: msg?.cursor_id });
      } else if (msg?.cursor_position) {
        globals.pushEvent("cursor_position", msg?.cursor_position);
      } else if (msg?.misc) {
        if (!this.handleMisc(msg?.misc)) break;
      } else if (msg?.audio_frame) {
        globals.playAudio(msg?.audio_frame.data);
      } else if (msg?.peer_info) {
        this.handleSyncPeerInfo(msg.peer_info);
      }
    }
  }

  msgbox(type_: string, title: string, text: string) {
    this._msgbox?.(type_, title, text);
  }

  draw(frame: any) {
    this._draw?.(frame);
    globals.draw(frame);
  }

  close() {
    this._msgs = [];
    clearInterval(this._interval);
    this._ws?.close();
    closeCodecs();
    this.stopKeyboardListener();
    this.resetCursorStyle();
  }

  refresh() {
    const misc = message.Misc.fromPartial({ refresh_video: true });
    this._ws?.sendMessage({ misc });
  }

  changeResolution(value: string) {
    try {
      const evt = JSON.parse(value);
      const width = parseInt(evt.width, 10);
      const height = parseInt(evt.height, 10);
      const display = parseInt(evt.display, 10) || 0;
      if (Number.isNaN(width) || Number.isNaN(height)) {
        return;
      }
      const resolution = message.Resolution.fromPartial({ width, height });
      let misc;
      if (
        this._peerInfo?.version &&
        versionToNumber(this._peerInfo.version) >= versionToNumber("1.2.4")
      ) {
        misc = message.Misc.fromPartial({
          change_display_resolution: message.DisplayResolution.fromPartial({
            display,
            resolution,
          }),
        });
      } else {
        misc = message.Misc.fromPartial({
          change_resolution: resolution,
        });
      }
      this._ws?.sendMessage({ misc });
      this._lastChangeDisplay = {
        display,
        width,
        height,
        time: Date.now(),
      };
    } catch (e) {
      console.error("Failed to change resolution:", e);
    }
  }

  setMsgbox(callback: MsgboxCallback) {
    this._msgbox = callback;
  }

  setDraw(callback: DrawCallback) {
    this._draw = callback;
  }

  login(password: string | undefined = undefined) {
    if (password) {
      const salt = this._hash?.salt;
      let p = hash([password, salt!]);
      this._password = p;
      const challenge = this._hash?.challenge;
      p = hash([p, challenge!]);
      this.msgbox("connecting", "Connecting...", "Logging in...");
      this._sendLoginMessage(p);
    } else {
      let p = this._password;
      if (p) {
        const challenge = this._hash?.challenge;
        p = hash([p, challenge!]);
      }
      this._sendLoginMessage(p);
    }
  }

  async reconnect() {
    this.close();
    await this.start(this._id);
  }

  _sendLoginMessage(password: Uint8Array | undefined = undefined) {
    const login_request = message.LoginRequest.fromPartial({
      username: this._id!,
      my_id: "web", // to-do
      my_name: "web", // to-do
      password,
      option: this.getOptionMessage(),
      video_ack_required: true,
    });
    this._ws?.sendMessage({ login_request });
  }

  getOptionMessage(): message.OptionMessage | undefined {
    let n = 0;
    const msg = message.OptionMessage.fromPartial({});
    const q = this.getImageQualityEnum(this.getImageQuality(), true);
    const yes = message.OptionMessage_BoolOption.Yes;
    if (q != undefined) {
      msg.image_quality = q;
      n += 1;
    } else if (this.getImageQuality() === "custom") {
      let quality = 50;
      const storedQuality = this.getOption("custom_image_quality");
      if (storedQuality) {
        try {
          quality = parseInt(storedQuality, 10) || quality;
        } catch (_) {}
      }
      msg.custom_image_quality = quality << 8;
      n += 1;
      const storedFps = this.getOption("custom-fps");
      if (storedFps) {
        try {
          msg.custom_fps = parseInt(storedFps, 10) || 0;
          if (msg.custom_fps > 0) {
            n += 1;
          }
        } catch (_) {}
      }
    }
    if (this._options["show-remote-cursor"]) {
      msg.show_remote_cursor = yes;
      n += 1;
    }
    if (this._options["lock-after-session-end"]) {
      msg.lock_after_session_end = yes;
      n += 1;
    }
    if (this._options["privacy-mode"]) {
      msg.privacy_mode = yes;
      n += 1;
    }
    if (this._options["disable-audio"]) {
      msg.disable_audio = yes;
      n += 1;
    }
    if (this._options["disable-clipboard"]) {
      msg.disable_clipboard = yes;
      n += 1;
    }
    return n > 0 ? msg : undefined;
  }

  sendVideoReceived() {
    const misc = message.Misc.fromPartial({ video_received: true });
    this._ws?.sendMessage({ misc });
  }

  handleVideoFrame(vf: message.VideoFrame) {
    this._videoQueue.push(vf);
    if (!this._decodingVideo) {
      this.processVideoQueue();
    }
    if (!this._firstFrame) {
      this.msgbox("", "", "");
      this._firstFrame = true;
      this.enableKeyboardListener();
      this.sendVideoReceived();
    }
  }

  enableKeyboardListener() {
    const inputSource = localStorage.getItem("input-source") || INPUT_SOURCE_1;
    if (inputSource === INPUT_SOURCE_1) {
      this.startKeyboardListener();
    } else {
      this.stopKeyboardListener();
    }
  }

  resetCursorStyle() {
    document.body.style.cursor = "";
    document.documentElement.style.cursor = "";
    document.querySelectorAll("flutter-view").forEach((el) => {
      (el as HTMLElement).style.cursor = "";
    });
  }

  enterOrLeave(enter: boolean) {
    if (enter) {
      this.resetCursorStyle();
      this.enableKeyboardListener();
    } else {
      this.stopKeyboardListener();
      this.resetCursorStyle();
    }
  }

  normalizeKeyboardCode(code: string, key: string) {
    if (!code) return "";
    if (code.startsWith("Key") && code.length === 4) {
      return code.substring(3).toLowerCase();
    }
    if (code.startsWith("Digit") && code.length === 6) {
      return code.substring(5);
    }
    if (code.startsWith("Numpad")) {
      const suffix = code.substring(6);
      switch (suffix) {
        case "Decimal":
          return "KpDecimal";
        case "Divide":
          return "KpDivide";
        case "Multiply":
          return "KpMultiply";
        case "Subtract":
          return "KpMinus";
        case "Add":
          return "KpPlus";
        case "Enter":
          return "KpReturn";
        default:
          return /^[0-9]$/.test(suffix) ? `Kp${suffix}` : code;
      }
    }
    switch (code) {
      case "ArrowLeft":
        return "LeftArrow";
      case "ArrowRight":
        return "RightArrow";
      case "ArrowUp":
        return "UpArrow";
      case "ArrowDown":
        return "DownArrow";
      case "Enter":
        return "Return";
      case "Escape":
        return "Escape";
      case "Backspace":
        return "Backspace";
      case "Tab":
        return "Tab";
      case "Space":
        return "Space";
      case "Minus":
        return "Minus";
      case "Equal":
        return "Equal";
      case "BracketLeft":
        return "LeftBracket";
      case "BracketRight":
        return "RightBracket";
      case "Backslash":
        return "BackSlash";
      case "Semicolon":
        return "SemiColon";
      case "Quote":
        return "Quote";
      case "Backquote":
        return "BackQuote";
      case "Comma":
        return "Comma";
      case "Period":
        return "Dot";
      case "Slash":
        return "Slash";
      case "CapsLock":
        return "CapsLock";
      case "Delete":
        return "Delete";
      case "Insert":
        return "Insert";
      case "Home":
        return "Home";
      case "End":
        return "End";
      case "PageUp":
        return "PageUp";
      case "PageDown":
        return "PageDown";
      case "ControlLeft":
      case "ControlRight":
      case "ShiftLeft":
      case "ShiftRight":
      case "AltLeft":
      case "AltRight":
      case "MetaLeft":
      case "MetaRight":
        return code;
      default:
        return key && key.length === 1 ? key.toLowerCase() : code;
    }
  }

  focusHiddenInput() {
    try {
      this._hiddenInput?.focus();
    } catch (_) {}
  }

  startKeyboardListener() {
    if (this._keyboardListenerStarted) {
      this.focusHiddenInput();
      return;
    }
    this._onKeyboardEvent = (evt: KeyboardEvent) => {
      if (evt.target instanceof HTMLInputElement || evt.target instanceof HTMLTextAreaElement) {
        return;
      }
      const name = this.normalizeKeyboardCode(evt.code, evt.key);
      if (!name) return;
      evt.preventDefault();
      this.inputKey(
        name,
        evt.type === "keydown",
        false,
        evt.altKey,
        evt.ctrlKey,
        evt.shiftKey,
        evt.metaKey
      );
      this.focusHiddenInput();
    };
    this._onHiddenInput = () => {
      const value = this._hiddenInput?.textContent || "";
      if (value) {
        this.inputString(value);
        if (this._hiddenInput) {
          this._hiddenInput.textContent = "";
        }
      }
      this.focusHiddenInput();
    };
    document.addEventListener("keydown", this._onKeyboardEvent);
    document.addEventListener("keyup", this._onKeyboardEvent);
    const hiddenInput = document.createElement("div");
    hiddenInput.setAttribute("contenteditable", "true");
    hiddenInput.setAttribute("aria-hidden", "true");
    hiddenInput.style.position = "absolute";
    hiddenInput.style.left = "-9999px";
    hiddenInput.style.top = "0";
    hiddenInput.style.width = "1px";
    hiddenInput.style.height = "1px";
    hiddenInput.style.opacity = "0";
    hiddenInput.addEventListener("input", this._onHiddenInput);
    hiddenInput.addEventListener("compositionend", this._onHiddenInput);
    document.body.appendChild(hiddenInput);
    this._hiddenInput = hiddenInput;
    this._keyboardListenerStarted = true;
    this.focusHiddenInput();
  }

  stopKeyboardListener() {
    if (!this._keyboardListenerStarted) {
      return;
    }
    if (this._onKeyboardEvent) {
      document.removeEventListener("keydown", this._onKeyboardEvent);
      document.removeEventListener("keyup", this._onKeyboardEvent);
    }
    if (this._hiddenInput && this._onHiddenInput) {
      this._hiddenInput.removeEventListener("input", this._onHiddenInput);
      this._hiddenInput.removeEventListener("compositionend", this._onHiddenInput);
    }
    this._hiddenInput?.remove();
    this._hiddenInput = undefined;
    this._onKeyboardEvent = undefined;
    this._onHiddenInput = undefined;
    this._keyboardListenerStarted = false;
  }

  async processVideoQueue() {
    this._decodingVideo = true;
    try {
      while (this._videoQueue.length > 0) {
        const frame = this._videoQueue.shift();
        if (frame) {
          await this.handleOneVideoFrame(frame);
        }
      }
    } catch (e) {
      console.error("deal video queue failed", e);
    }
    this._decodingVideo = false;
  }

  getCodecFormat(vf: message.VideoFrame): string | undefined {
    if (vf.vp8s) return "VP8";
    if (vf.vp9s) return "VP9";
    if (vf.av1s) return "AV1";
    if (vf.h264s) return "H264";
    if (vf.h265s) return "H265";
    return undefined;
  }

  async handleOneVideoFrame(vf: message.VideoFrame) {
    const codecFormat = this.getCodecFormat(vf);
    if (!codecFormat) {
      console.log("unknown codec");
      return;
    }
    const handleStartAt = Date.now();
    const encodedFrames = vf.vp8s || vf.vp9s || vf.av1s || vf.h264s || vf.h265s;
    if (!encodedFrames) {
      console.log(`codec ${codecFormat} has no encoded frames`);
      return;
    }
    
    const n = encodedFrames.frames.length;
    this._frameCount[String(vf.display)] = (this._frameCount[String(vf.display)] || 0) + n;
    
    this.sendVideoReceived();

    try {
      for (let index = 0; index < n; index++) {
        const frame = encodedFrames.frames[index];
        const decodeStartAt = Date.now();
        
        decodeVideoFrame(
          codecFormat,
          frame.data.slice(0).buffer,
          frame.key,
          frame.pts
        ).then((decoded: any) => {
          const decodeElapsed = Date.now() - decodeStartAt;
          const decodedData = decoded?.data;
          const frameWidth = decodedData?.width || 0;
          const frameHeight = decodedData?.height || 0;

          if (!this.shouldAcceptVideoFrame(frameWidth, frameHeight)) {
            return;
          }

          const drawStartAt = Date.now();
          this.draw(decodedData);
          const drawElapsed = Date.now() - drawStartAt;
          
          this.updateQualityStatus(vf, decodedData);
          
          if (this._pendingSyncFrames > 0) {
            this._pendingSyncFrames -= 1;
            if (this._pendingSyncFrames <= 0) {
              this.flushPendingSyncPeerInfo();
            }
          }

          const totalElapsed = Date.now() - handleStartAt;
          this.calcVideoDecoderSpeed(totalElapsed);
          
          if (totalElapsed >= 40) {
            console.log(
              `video frame: codec=${codecFormat}, fps_reported=${Object.values(this._frameCount)[0]}, decode=${decodeElapsed} ms, draw=${drawElapsed} ms, total=${totalElapsed} ms`
            );
          }
        }).catch(e => {
          console.error("decode promise failed", e);
        });
      }
    } catch (e: any) {
      console.error("handleOneVideoFrame outer error:", e);
    }
  }

  calcVideoDecoderSpeed(elapsedMs: number) {
    if (!Number.isFinite(elapsedMs) || elapsedMs < 0) {
      return;
    }
    const elapsed = Math.round(elapsedMs);
    this._videoTestSpeed[1] += elapsed;
    this._videoTestSpeed[0] += 1;
    if (this._videoTestSpeed[0] >= 30) {
      const avgMs = this._videoTestSpeed[1] / this._videoTestSpeed[0];
      const avgFps = avgMs > 0 ? (1000 / avgMs) : 0;
      console.log(
        `video decoder avg: ${avgMs.toFixed(1)} ms/frame (~${avgFps.toFixed(1)} fps), samples=${this._videoTestSpeed[0]}`
      );
      this._videoTestSpeed = [0, 0];
    }
  }

  shouldAcceptVideoFrame(frameWidth: number, frameHeight: number) {
    const pending = this._lastChangeDisplay;
    if (!pending) return true;
    if (Date.now() - pending.time > 5000) {
      this._lastChangeDisplay = undefined;
      return true;
    }
    if (!frameWidth || !frameHeight) return true;
    return frameWidth == pending.width && frameHeight == pending.height;
  }

  updateQualityStatus(vf?: message.VideoFrame, frameBuffer?: any) {
    const payload: Record<string, string> = {};
    const codecFormat = vf ? this.getCodecFormat(vf) : undefined;
    if (codecFormat && codecFormat !== this._codecFormat) {
      this._codecFormat = codecFormat;
      payload.codec_format = codecFormat;
    }
    const yuvFormat = frameBuffer?.format?.yuvFormat;
    const chroma = yuvFormat == 5 ? "4:4:4" : yuvFormat != null ? "4:2:0" : undefined;
    if (chroma && chroma !== this._chroma) {
      this._chroma = chroma;
      payload.chroma = chroma;
    }

    const now = new Date().getTime();
    const elapsed = now - this._updateTs;
    if (elapsed >= 1000) {
      this._updateTs = now;
      const recv = this._ws?.getRecvDataCount() || 0;
      this._ws?.resetRecvDataCount();
      const speed = `${((8 * recv) / 1024 / elapsed * 1000).toFixed(2)} kbps`;
      const fps: { [key: string]: number } = {};
      for (const key in this._frameCount) {
        if (Object.prototype.hasOwnProperty.call(this._frameCount, key)) {
          fps[key] = Math.floor(this._frameCount[key] / (elapsed / 1000));
        }
      }
      this._frameCount = {};
      payload.speed = speed;
      payload.fps = JSON.stringify(fps);
    }

    if (Object.keys(payload).length > 0) {
      globals.pushEvent("update_quality_status", payload);
    }
  }

  handlePeerInfo(pi: message.PeerInfo) {
    this._peerInfo = pi;
    if (pi.displays.length == 0) {
      this.msgbox("error", "Remote Error", "No Display");
      return;
    }
    this.msgbox("success", "Successful", "Connected, waiting for image...");
    globals.pushEvent("peer_info", pi);
    const p = this.shouldAutoLogin();
    if (p) this.inputOsPassword(p);
    const username = this.getOption("info")?.username;
    if (username && !pi.username) pi.username = username;
    this.setOption("info", pi);
    if (this.getRemember()) {
      if (this._password?.length) {
        const p = this._password.toString();
        if (p != this.getOption("password")) {
          this.setOption("password", p);
          console.log("remember password of " + this._id);
        }
      }
    } else {
      this.setOption("password", undefined);
    }
  }

  handleSyncPeerInfo(pi: message.PeerInfo) {
    if (this._peerInfo) {
      this._peerInfo.displays = pi.displays;
      this._peerInfo.platform_additions = pi.platform_additions;
    } else {
      this._peerInfo = pi;
    }
    const pending = this._lastChangeDisplay;
    if (pending && this.shouldDelaySyncPeerInfo(pi, pending)) {
      this._pendingSyncPeerInfo = pi;
      this._pendingSyncFrames = 2;
      return;
    }
    this.pushSyncPeerInfo(pi);
  }

  shouldDelaySyncPeerInfo(pi: message.PeerInfo, pending: any) {
    if (!pending || Date.now() - pending.time > 5000) {
      this._lastChangeDisplay = undefined;
      return false;
    }
    const display = pi.displays[pending.display];
    if (!display) return false;
    return display.width == pending.width && display.height == pending.height;
  }

  pushSyncPeerInfo(pi: message.PeerInfo) {
    globals.pushEvent("sync_peer_info", {
      displays: makeDisplaysMsg(pi.displays),
    });
    globals.pushEvent("sync_platform_additions", {
      platform_additions: pi.platform_additions || "",
    });
  }

  flushPendingSyncPeerInfo() {
    if (!this._pendingSyncPeerInfo) return;
    this.pushSyncPeerInfo(this._pendingSyncPeerInfo);
    this._pendingSyncPeerInfo = undefined;
    this._pendingSyncFrames = 0;
    this._lastChangeDisplay = undefined;
  }

  shouldAutoLogin(): string {
    const l = this.getOption("lock-after-session-end");
    const a = !!this.getOption("auto-login");
    const p = this.getOption("os-password");
    if (p && l && a) {
      return p;
    }
    return "";
  }

  handleMisc(misc: message.Misc) {
    if (misc.audio_format) {
      globals.initAudio(
        misc.audio_format.channels,
        misc.audio_format.sample_rate
      );
    } else if (misc.chat_message) {
      globals.pushEvent("chat", { text: misc.chat_message.text });
    } else if (misc.permission_info) {
      const p = misc.permission_info;
      console.info("Change permission " + p.permission + " -> " + p.enabled);
      let name;
      switch (p.permission) {
        case message.PermissionInfo_Permission.Keyboard:
          name = "keyboard";
          break;
        case message.PermissionInfo_Permission.Clipboard:
          name = "clipboard";
          break;
        case message.PermissionInfo_Permission.Audio:
          name = "audio";
          break;
        default:
          return;
      }
      globals.pushEvent("permission", { [name]: p.enabled });
    } else if (misc.switch_display) {
      this.loadVideoDecoder();
      globals.pushEvent("switch_display", misc.switch_display);
    } else if (misc.close_reason) {
      this.msgbox("error", "Connection Error", misc.close_reason);
      this.close();
      return false;
    }
    return true;
  }

  getRemember(): Boolean {
    return this._options["remember"] || false;
  }

  setRemember(v: Boolean) {
    this.setOption("remember", v);
  }

  getOption(name: string): any {
    return this._options[name];
  }

  setOption(name: string, value: any) {
    if (value == undefined) {
      delete this._options[name];
    } else {
      this._options[name] = value;
    }
    this._options["tm"] = new Date().getTime();
    const peers = globals.getPeers();
    peers[this._id] = this._options;
    localStorage.setItem("peers", JSON.stringify(peers));
  }

  inputKey(
    name: string,
    down: boolean,
    press: boolean,
    alt: Boolean,
    ctrl: Boolean,
    shift: Boolean,
    command: Boolean
  ) {
    const key_event = mapKey(name, globals.isDesktop());
    if (!key_event) return;
    if (alt && (name == "VK_MENU" || name == "RAlt")) {
      alt = false;
    }
    if (ctrl && (name == "VK_CONTROL" || name == "RControl")) {
      ctrl = false;
    }
    if (shift && (name == "VK_SHIFT" || name == "RShift")) {
      shift = false;
    }
    if (command && (name == "Meta" || name == "RWin")) {
      command = false;
    }
    key_event.down = down;
    key_event.press = press;
    key_event.modifiers = this.getMod(alt, ctrl, shift, command);
    this._ws?.sendMessage({ key_event });
  }

  ctrlAltDel() {
    const key_event = message.KeyEvent.fromPartial({ down: true });
    if (this._peerInfo?.platform == "Windows") {
      key_event.control_key = message.ControlKey.CtrlAltDel;
    } else {
      key_event.control_key = message.ControlKey.Delete;
      key_event.modifiers = this.getMod(true, true, false, false);
    }
    this._ws?.sendMessage({ key_event });
  }

  inputString(seq: string) {
    const key_event = message.KeyEvent.fromPartial({ seq });
    this._ws?.sendMessage({ key_event });
  }

  switchDisplay(display: number) {
    const switch_display = message.SwitchDisplay.fromPartial({ display });
    const misc = message.Misc.fromPartial({ switch_display });
    this._ws?.sendMessage({ misc });
  }

  async inputOsPassword(seq: string) {
    this.inputMouse();
    await sleep(50);
    this.inputMouse(0, 3, 3);
    await sleep(50);
    this.inputMouse(1 | (1 << 3));
    this.inputMouse(2 | (1 << 3));
    await sleep(1200);
    const key_event = message.KeyEvent.fromPartial({ press: true, seq });
    this._ws?.sendMessage({ key_event });
  }

  lockScreen() {
    const key_event = message.KeyEvent.fromPartial({
      down: true,
      control_key: message.ControlKey.LockScreen,
    });
    this._ws?.sendMessage({ key_event });
  }

  getMod(alt: Boolean, ctrl: Boolean, shift: Boolean, command: Boolean) {
    const mod: message.ControlKey[] = [];
    if (alt) mod.push(message.ControlKey.Alt);
    if (ctrl) mod.push(message.ControlKey.Control);
    if (shift) mod.push(message.ControlKey.Shift);
    if (command) mod.push(message.ControlKey.Meta);
    return mod;
  }

  inputMouse(
    mask: number = 0,
    x: number = 0,
    y: number = 0,
    alt: Boolean = false,
    ctrl: Boolean = false,
    shift: Boolean = false,
    command: Boolean = false
  ) {
    const mouse_event = message.MouseEvent.fromPartial({
      mask,
      x,
      y,
      modifiers: this.getMod(alt, ctrl, shift, command),
    });
    this._ws?.sendMessage({ mouse_event });
  }

  toggleOption(name: string) {
    const v = !this._options[name];
    const option = message.OptionMessage.fromPartial({});
    const v2 = v
      ? message.OptionMessage_BoolOption.Yes
      : message.OptionMessage_BoolOption.No;
    switch (name) {
      case "show-remote-cursor":
        option.show_remote_cursor = v2;
        break;
      case "disable-audio":
        option.disable_audio = v2;
        break;
      case "disable-clipboard":
        option.disable_clipboard = v2;
        break;
      case "lock-after-session-end":
        option.lock_after_session_end = v2;
        break;
      case "privacy-mode":
        option.privacy_mode = v2;
        break;
      case "show-quality-monitor":
      case "allow_swap_key":
        break;
      case "block-input":
        option.block_input = message.OptionMessage_BoolOption.Yes;
        break;
      case "unblock-input":
        option.block_input = message.OptionMessage_BoolOption.No;
        break;
      default:
        return;
    }
    if (name.indexOf("block-input") < 0) this.setOption(name, v);
    const misc = message.Misc.fromPartial({ option });
    this._ws?.sendMessage({ misc });
  }

  getImageQuality() {
    return this.getOption("image-quality") || this.getOption("image_quality");
  }

  getImageQualityEnum(
    value: string,
    ignoreDefault: Boolean
  ): message.ImageQuality | undefined {
    switch (value) {
      case "low":
        return message.ImageQuality.Low;
      case "best":
        return message.ImageQuality.Best;
      case "balanced":
        return ignoreDefault ? undefined : message.ImageQuality.Balanced;
      default:
        return undefined;
    }
  }

  setImageQuality(value: string) {
    this.setOption("image-quality", value);
    this.setOption("image_quality", value);
    const image_quality = this.getImageQualityEnum(value, false);
    if (image_quality == undefined) return;
    const option = message.OptionMessage.fromPartial({ image_quality });
    const misc = message.Misc.fromPartial({ option });
    this._ws?.sendMessage({ misc });
  }

  setCustomImageQuality(value: number | string) {
    const parsed = typeof value === "number" ? value : parseInt(String(value), 10);
    if (Number.isNaN(parsed)) return;
    const option = message.OptionMessage.fromPartial({
      custom_image_quality: parsed << 8,
    });
    const misc = message.Misc.fromPartial({ option });
    this._ws?.sendMessage({ misc });
    this.setOption("custom_image_quality", parsed.toString());
    this.setOption("image-quality", "custom");
    this.setOption("image_quality", "custom");
  }

  setCustomFps(value: number | string, save: boolean = true) {
    const parsed = typeof value === "number" ? value : parseInt(String(value), 10);
    if (Number.isNaN(parsed)) return;
    const option = message.OptionMessage.fromPartial({
      custom_fps: parsed,
    });
    const misc = message.Misc.fromPartial({ option });
    this._ws?.sendMessage({ misc });
    if (save) {
      this.setOption("custom-fps", parsed.toString());
    }
  }

  applyLowBitratePreset() {
    this.setCustomImageQuality(30);
    this.setCustomFps(10, true);
    console.log("apply low bitrate preset: image_quality=custom, custom_image_quality=30, custom-fps=10");
  }

  isLowBitratePreset() {
    return (
      this.getImageQuality() === "custom" &&
      this.getOption("custom_image_quality") === "30" &&
      this.getOption("custom-fps") === "10"
    );
  }

  async loadVideoDecoder(codec_type = "webcodecs") {
    closeCodecs();
    const codecOrder = codec_type === "ffmpeg"
      ? ["ffmpeg", "webcodecs"]
      : ["webcodecs", "ffmpeg"];

    for (const decoder of codecOrder) {
      const codecOk = await loadCodec(decoder);
      if (codecOk) {
        console.log(`Using ${decoder} for video decoding`);
        return;
      }
    }

    console.warn("No video decoder available, video will not be displayed");
  }
}

function getDefaultUri(isRelay: Boolean = false): string {
  const host = localStorage.getItem("custom-rendezvous-server");
  return getrUriFromRs(host || HOST, isRelay);
}

function getrUriFromRs(
  uri: string,
  isRelay: Boolean = false,
  roffset: number = 0
): string {
  if (uri.indexOf(":") > 0) {
    const tmp = uri.split(":");
    const port = parseInt(tmp[1]);
    uri = tmp[0] + ":" + (port + (isRelay ? roffset || 3 : 2));
  } else {
    uri += ":" + (PORT + (isRelay ? 3 : 2));
  }
  return SCHEMA + uri;
}

function hash(datas: (string | Uint8Array)[]): Uint8Array {
  const hasher = new sha256.Hash();
  datas.forEach((data) => {
    if (typeof data == "string") {
      data = new TextEncoder().encode(data);
    }
    return hasher.update(data);
  });
  return hasher.digest();
}
