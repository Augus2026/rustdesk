import Connection from "./connection";
import _sodium from "libsodium-wrappers";
import { CursorData } from "./message";
import * as message from "./message";
import { checkIfRetry, version, LANGS } from "./gen_js_from_hbb";
import { initZstd, translate } from "./common";
import PCMPlayer from "pcm-player";

window.curConn = undefined;
window.isMobile = () => {
  return /(android|bb\d+|meego).+mobile|avantgo|bada\/|blackberry|blazer|compal|elaine|fennec|hiptop|iemobile|ip(hone|od)|ipad|iris|kindle|Android|Silk|lge |maemo|midp|mmp|netfront|opera m(ob|in)i|palm( os)?|phone|p(ixi|re)\/|plucker|pocket|psp|series(4|6)0|symbian|treo|up\.(browser|link)|vodafone|wap|windows (ce|phone)|xda|xiino/i.test(navigator.userAgent)
    || /1207|6310|6590|3gso|4thp|50[1-6]i|770s|802s|a wa|abac|ac(er|oo|s\-)|ai(ko|rn)|al(av|ca|co)|amoi|an(ex|ny|yw)|aptu|ar(ch|go)|as(te|us)|attw|au(di|\-m|r |s )|avan|be(ck|ll|nq)|bi(lb|rd)|bl(ac|az)|br(e|v)w|bumb|bw\-(n|u)|c55\/|capi|ccwa|cdm\-|cell|chtm|cldc|cmd\-|co(mp|nd)|craw|da(it|ll|ng)|dbte|dc\-s|devi|dica|dmob|do(c|p)o|ds(12|\-d)|el(49|ai)|em(l2|ul)|er(ic|k0)|esl8|ez([4-7]0|os|wa|ze)|fetc|fly(\-|_)|g1 u|g560|gene|gf\-5|g\-mo|go(\.w|od)|gr(ad|un)|haie|hcit|hd\-(m|p|t)|hei\-|hi(pt|ta)|hp( i|ip)|hs\-c|ht(c(\-| |_|a|g|p|s|t)|tp)|hu(aw|tc)|i\-(20|go|ma)|i230|iac( |\-|\/)|ibro|idea|ig01|ikom|im1k|inno|ipaq|iris|ja(t|v)a|jbro|jemu|jigs|kddi|keji|kgt( |\/)|klon|kpt |kwc\-|kyo(c|k)|le(no|xi)|lg( g|\/(k|l|u)|50|54|\-[a-w])|libw|lynx|m1\-w|m3ga|m50\/|ma(te|ui|xo)|mc(01|21|ca)|m\-cr|me(rc|ri)|mi(o8|oa|ts)|mmef|mo(01|02|bi|de|do|t(\-| |o|v)|zz)|mt(50|p1|v )|mwbp|mywa|n10[0-2]|n20[2-3]|n30(0|2)|n50(0|2|5)|n7(0(0|1)|10)|ne((c|m)\-|on|tf|wf|wg|wt)|nok(6|i)|nzph|o2im|op(ti|wv)|oran|owg1|p800|pan(a|d|t)|pdxg|pg(13|\-([1-8]|c))|phil|pire|pl(ay|uc)|pn\-2|po(ck|rt|se)|prox|psio|pt\-g|qa\-a|qc(07|12|21|32|60|\-[2-7]|i\-)|qtek|r380|r600|raks|rim9|ro(ve|zo)|s55\/|sa(ge|ma|mm|ms|ny|va)|sc(01|h\-|oo|p\-)|sdk\/|se(c(\-|0|1)|47|mc|nd|ri)|sgh\-|shar|sie(\-|m)|sk\-0|sl(45|id)|sm(al|ar|b3|it|t5)|so(ft|ny)|sp(01|h\-|v\-|v )|sy(01|mb)|t2(18|50)|t6(00|10|18)|ta(gt|lk)|tcl\-|tdg\-|tel(i|m)|tim\-|t\-mo|to(pl|sh)|ts(70|m\-|m3|m5)|tx\-9|up(\.b|g1|si)|utst|v400|v750|veri|vi(rg|te)|vk(40|5[0-3]|\-v)|vm40|voda|vulc|vx(52|53|60|61|70|80|81|83|85|98)|w3c(\-| )|webc|whit|wi(g |nc|nw)|wmlb|wonu|x700|yas\-|your|zeto|zte\-/i.test(navigator.userAgent.substr(0, 4));
}

export function isDesktop() {
  return !isMobile();
}

export function msgbox(type, title, text, link = '') {
  const safeType = type ?? '';
  const safeTitle = title ?? '';
  const safeText = text ?? '';
  const safeLink = link ?? '';
  if (!safeType || (safeType == 'error' && !safeText)) return;
  var hasRetry = checkIfRetry(safeType, safeTitle, safeText) ? 'true' : '';
  onGlobalEvent(JSON.stringify({
    name: 'msgbox',
    type: safeType,
    title: safeTitle,
    text: safeText,
    link: safeLink,
    hasRetry
  }));
}

function jsonfyForDart(payload) {
  var tmp = {};
  for (const [key, value] of Object.entries(payload)) {
    if (!key) continue;
    if (value instanceof Uint8Array) {
      tmp[key] = '[' + value.toString() + ']';
    } else if (typeof value === 'string') {
      tmp[key] = value;
    } else {
      tmp[key] = JSON.stringify(value);
    }
  }
  return tmp;
}

export function pushEvent(name, payload) {
  payload = jsonfyForDart(payload);
  payload.name = name;
  onGlobalEvent(JSON.stringify(payload));
}

let yuvWorker;
let yuvCanvas;
let gl;
let pixels;
let flipPixels;
let oldSize;
let canvas;
let lastFrameWidth = 0;
let lastFrameHeight = 0;
function resetWebGlRenderer(width, height) {
  console.log(`resetWebGlRenderer: ${lastFrameWidth}x${lastFrameHeight} -> ${width}x${height}`);
  canvas = document.createElement('canvas');
  yuvCanvas = YUVCanvas.attach(canvas, { webGL: true });
  gl = canvas.getContext("webgl");
  pixels = undefined;
  flipPixels = undefined;
  oldSize = undefined;
  lastFrameWidth = width || 0;
  lastFrameHeight = height || 0;
  if (gl && width > 0 && height > 0) {
    canvas.width = width;
    canvas.height = height;
    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }
}
if (YUVCanvas.WebGLFrameSink.isAvailable()) {
  resetWebGlRenderer(0, 0);
} else {
  yuvWorker = new Worker("./yuv.js");
}
let testSpeed = [0, 0];

export function draw(frame) {
  if (frame?.rgba) {
    const tm0 = new Date().getTime();
    onRgba(0, frame.rgba, frame.width, frame.height);

    const totalElapsed = new Date().getTime() - tm0;
    testSpeed[1] += totalElapsed;
    testSpeed[0] += 1;
    if (testSpeed[0] > 30) {
      console.log("draw video frame speed: " + parseInt("" + testSpeed[1] / testSpeed[0]));
      testSpeed = [0, 0];
    }
    return;
  }
  if (yuvWorker) {
    // frame's (y/u/v).bytes already detached, can not transferrable any more.
    yuvWorker.postMessage(frame);
  } else {
    const tm0 = new Date().getTime();
    const frameWidth = frame?.format?.displayWidth || 0;
    const frameHeight = frame?.format?.displayHeight || 0;
    if (
      frameWidth > 0 &&
      frameHeight > 0 &&
      (frameWidth !== lastFrameWidth || frameHeight !== lastFrameHeight)
    ) {
      resetWebGlRenderer(frameWidth, frameHeight);
    }
    const drawFrameStart = new Date().getTime();
    yuvCanvas.drawFrame(frame);
    const drawFrameElapsed = new Date().getTime() - drawFrameStart;
    var width = canvas.width;
    var height = canvas.height;
    var size = width * height * 4;
    if (size != oldSize) {
      pixels = new Uint8Array(size);
      flipPixels = new Uint8Array(size);
      oldSize = size;
    }
    const readPixelsStart = new Date().getTime();
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    const readPixelsElapsed = new Date().getTime() - readPixelsStart;
    const flipPixelsStart = new Date().getTime();
    const row = width * 4;
    const end = (height - 1) * row;
    for (let i = 0; i < size; i += row) {
      flipPixels.set(pixels.subarray(i, i + row), end - i);
    }
    const flipPixelsElapsed = new Date().getTime() - flipPixelsStart;
    const onRgbaStart = new Date().getTime();
    onRgba(0, flipPixels);
    const onRgbaElapsed = new Date().getTime() - onRgbaStart;
    const totalElapsed = new Date().getTime() - tm0;
    testSpeed[1] += totalElapsed;
    testSpeed[0] += 1;
    if (testSpeed[0] > 30) {
      console.log('gl: ' + parseInt('' + testSpeed[1] / testSpeed[0]));
      testSpeed = [0, 0];
    }
    console.log(
      `draw breakdown: total=${totalElapsed} ms, drawFrame=${drawFrameElapsed} ms, readPixels=${readPixelsElapsed} ms, flipPixels=${flipPixelsElapsed} ms, onRgba=${onRgbaElapsed} ms, frame=${width}x${height}`
    );
  }
  /*
  var testCanvas = document.getElementById("test-yuv-decoder-canvas");
  if (testCanvas && currentFrame) {
    var ctx = testCanvas.getContext("2d");
    testCanvas.width = frame.format.displayWidth;
    testCanvas.height = frame.format.displayHeight;
    var img = ctx.createImageData(testCanvas.width, testCanvas.height);
    img.data.set(currentFrame);
    ctx.putImageData(img, 0, 0);
  }
  */
}

export function sendOffCanvas(c) {
  let canvas = c.transferControlToOffscreen();
  yuvWorker.postMessage({ canvas }, [canvas]);
}

export function setConn(conn) {
  window.curConn = conn;
}

export function getConn() {
  return window.curConn;
}

export async function startConn(id) {
  setByName('remote_id', id);
  await curConn.start(id);
}

export function close() {
  getConn()?.close();
  setConn(undefined);
}

export function newConn() {
  window.curConn?.close();
  const conn = new Connection();
  setConn(conn);
  return conn;
}

let sodium;
let pendingSession = null;
let localFileHandleIndex = 0;
const localFileSelections = new Map();
const USB_HID_TO_KEY = {
  4: 'KeyA',
  5: 'KeyB',
  6: 'KeyC',
  7: 'KeyD',
  8: 'KeyE',
  9: 'KeyF',
  10: 'KeyG',
  11: 'KeyH',
  12: 'KeyI',
  13: 'KeyJ',
  14: 'KeyK',
  15: 'KeyL',
  16: 'KeyM',
  17: 'KeyN',
  18: 'KeyO',
  19: 'KeyP',
  20: 'KeyQ',
  21: 'KeyR',
  22: 'KeyS',
  23: 'KeyT',
  24: 'KeyU',
  25: 'KeyV',
  26: 'KeyW',
  27: 'KeyX',
  28: 'KeyY',
  29: 'KeyZ',
  30: 'Num1',
  31: 'Num2',
  32: 'Num3',
  33: 'Num4',
  34: 'Num5',
  35: 'Num6',
  36: 'Num7',
  37: 'Num8',
  38: 'Num9',
  39: 'Num0',
  40: 'Return',
  41: 'Escape',
  42: 'Backspace',
  43: 'Tab',
  44: 'Space',
  45: 'Minus',
  46: 'Equal',
  47: 'LeftBracket',
  48: 'RightBracket',
  49: 'BackSlash',
  51: 'SemiColon',
  52: 'Quote',
  53: 'BackQuote',
  54: 'Comma',
  55: 'Dot',
  56: 'Slash',
  57: 'CapsLock',
  58: 'F1',
  59: 'F2',
  60: 'F3',
  61: 'F4',
  62: 'F5',
  63: 'F6',
  64: 'F7',
  65: 'F8',
  66: 'F9',
  67: 'F10',
  68: 'F11',
  69: 'F12',
  70: 'PrintScreen',
  71: 'ScrollLock',
  73: 'Insert',
  74: 'Home',
  75: 'PageUp',
  76: 'Delete',
  77: 'End',
  78: 'PageDown',
  79: 'RightArrow',
  80: 'LeftArrow',
  81: 'DownArrow',
  82: 'UpArrow',
  83: 'NumLock',
  84: 'KpDivide',
  85: 'KpMultiply',
  86: 'KpMinus',
  87: 'KpPlus',
  88: 'KpReturn',
  89: 'Kp1',
  90: 'Kp2',
  91: 'Kp3',
  92: 'Kp4',
  93: 'Kp5',
  94: 'Kp6',
  95: 'Kp7',
  96: 'Kp8',
  97: 'Kp9',
  98: 'Kp0',
  99: 'KpDecimal',
  103: 'KpEqual',
  104: 'F13',
  105: 'F14',
  106: 'F15',
  107: 'F16',
  108: 'F17',
  109: 'F18',
  110: 'F19',
  111: 'F20',
  112: 'F21',
  113: 'F22',
  114: 'F23',
  115: 'F24',
  116: 'Execute',
  117: 'Help',
  119: 'Select',
  127: 'VolumeMute',
  128: 'VolumeUp',
  129: 'VolumeDown',
  136: 'Kana',
  145: 'Hanja',
  155: 'Cancel',
  156: 'Clear',
  159: 'Separator',
  224: 'ControlLeft',
  225: 'ShiftLeft',
  226: 'Alt',
  227: 'MetaLeft',
  228: 'ControlRight',
  229: 'ShiftRight',
  230: 'RAlt',
  231: 'MetaRight',
};
const STORAGE_KEYS = {
  ab: 'ab',
  group: 'group',
  flutterPrefix: 'flutter:',
  userDefaults: 'user-default-options',
};
export async function verify(signed, pk) {
  if (!sodium) {
    await _sodium.ready;
    sodium = _sodium;
  }
  if (typeof pk == 'string') {
    pk = decodeBase64(pk);
  }
  return sodium.crypto_sign_open(signed, pk);
}

export function decodeBase64(pk) {
  if (!sodium) {
    throw new Error("libsodium is not initialized");
  }
  return sodium.from_base64(pk, sodium.base64_variants.ORIGINAL);
}

export function genBoxKeyPair() {
  if (!sodium) {
    throw new Error("libsodium is not initialized");
  }
  const pair = sodium.crypto_box_keypair();
  const sk = pair.privateKey;
  const pk = pair.publicKey;
  return [sk, pk];
}

export function genSecretKey() {
  if (!sodium) {
    throw new Error("libsodium is not initialized");
  }
  return sodium.crypto_secretbox_keygen();
}

export function seal(unsigned, theirPk, ourSk) {
  if (!sodium) {
    throw new Error("libsodium is not initialized");
  }
  const nonce = Uint8Array.from(Array(24).fill(0));
  return sodium.crypto_box_easy(unsigned, nonce, theirPk, ourSk);
}

function makeOnce(value) {
  var byteArray = Array(24).fill(0);

  for (var index = 0; index < byteArray.length && value > 0; index++) {
    var byte = value & 0xff;
    byteArray[index] = byte;
    value = (value - byte) / 256;
  }

  return Uint8Array.from(byteArray);
};

export function encrypt(unsigned, nonce, key) {
  if (!sodium) {
    throw new Error("libsodium is not initialized");
  }
  return sodium.crypto_secretbox_easy(unsigned, makeOnce(nonce), key);
}

export function decrypt(signed, nonce, key) {
  if (!sodium) {
    throw new Error("libsodium is not initialized");
  }
  return sodium.crypto_secretbox_open_easy(signed, makeOnce(nonce), key);
}

function pushRegisteredEvent(name, payload) {
  payload = jsonfyForDart(payload);
  payload.name = name;
  if (typeof onRegisteredEvent === 'function') {
    onRegisteredEvent(JSON.stringify(payload));
  }
}

function boolFromValue(value) {
  return value === true || value === 'true' || value === 'Y' || value === '1';
}

function storePeerOption(id, name, value) {
  if (!id || !name) return;
  const peers = getPeers();
  peers[id] = peers[id] || {};
  if (value === undefined || value === null || value === '') {
    delete peers[id][name];
  } else {
    peers[id][name] = value;
  }
  peers[id].tm = Date.now();
  localStorage.setItem('peers', JSON.stringify(peers));
}

function setLocalOption(name, value) {
  if (!name) return;
  if (value === undefined || value === null) {
    localStorage.removeItem(name);
  } else {
    localStorage.setItem(name, String(value));
  }
}

function setFlutterLocalOption(name, value) {
  if (!name) return;
  localStorage.setItem(`${STORAGE_KEYS.flutterPrefix}${name}`, value ?? '');
}

function setUserDefaultOption(name, value) {
  if (!name) return;
  const options = safeJsonParse(localStorage.getItem(STORAGE_KEYS.userDefaults) || '{}', {});
  if (value === undefined || value === null || value === '') {
    delete options[name];
  } else {
    options[name] = value;
  }
  localStorage.setItem(STORAGE_KEYS.userDefaults, JSON.stringify(options));
}

function setSessionOption(name, value) {
  if (!name) return;
  if (curConn) {
    curConn.setOption(name, value);
  }
  if (pendingSession) {
    pendingSession[name] = value;
  }
}

function sendMisc(partial) {
  if (!curConn?._ws) return;
  const misc = message.Misc.fromPartial(partial);
  curConn._ws.sendMessage({ misc });
}

function setCursorStyle(value) {
  let cursor = 'auto';
  if (value !== 'auto') {
    try {
      const data = safeJsonParse(value, null);
      if (data?.url) {
        cursor = `url(${data.url}) ${data.hotx || 0} ${data.hoty || 0}, auto`;
      }
    } catch (e) {
      console.error('Failed to set cursor:', e);
      return;
    }
  }
  for (const child of document.body.children) {
    if (child.tagName === 'FLUTTER-VIEW') {
      child.style.cursor = cursor;
    }
  }
}

function enterFullscreen() {
  const root = document.documentElement;
  root.requestFullscreen?.();
}

function leaveFullscreen() {
  document.exitFullscreen?.();
}

function changePreferCodec() {
  const codecOrder = ['auto', 'vp9', 'h264', 'h265', 'vp8', 'av1'];
  const current = getUserDefaultOption('codec-preference') || 'auto';
  const index = codecOrder.indexOf(current);
  const next = codecOrder[(index + 1) % codecOrder.length];
  setUserDefaultOption('codec-preference', next);
  setSessionOption('codec-preference', next);
}

function toRustdeskKeyName(keyName) {
  if (!keyName) return '';
  if (keyName.startsWith('Key') && keyName.length === 4) {
    return keyName.substring(3).toLowerCase();
  }
  if (keyName.startsWith('Num') && keyName.length === 4) {
    return keyName.substring(3);
  }
  switch (keyName) {
    case 'Minus':
      return '-';
    case 'Equal':
      return '=';
    case 'LeftBracket':
      return '[';
    case 'RightBracket':
      return ']';
    case 'BackSlash':
      return '\\';
    case 'SemiColon':
      return ';';
    case 'Quote':
      return '\'';
    case 'BackQuote':
      return '`';
    case 'Comma':
      return ',';
    case 'Dot':
      return '.';
    case 'Slash':
      return '/';
    case 'ControlLeft':
      return 'VK_CONTROL';
    case 'ControlRight':
      return 'RControl';
    case 'ShiftLeft':
      return 'VK_SHIFT';
    case 'ShiftRight':
      return 'RShift';
    case 'MetaLeft':
      return 'Meta';
    case 'MetaRight':
      return 'RWin';
    default:
      return keyName;
  }
}

function printableCharFromCode(code) {
  if (!code) return '';
  if (code.startsWith('Key') && code.length === 4) {
    return code.substring(3).toLowerCase();
  }
  if (code.startsWith('Num') && code.length === 4) {
    return code.substring(3);
  }
  switch (code) {
    case 'Space':
      return ' ';
    case 'Minus':
      return '-';
    case 'Equal':
      return '=';
    case 'LeftBracket':
      return '[';
    case 'RightBracket':
      return ']';
    case 'BackSlash':
      return '\\';
    case 'SemiColon':
      return ';';
    case 'Quote':
      return '\'';
    case 'BackQuote':
      return '`';
    case 'Comma':
      return ',';
    case 'Dot':
      return '.';
    case 'Slash':
      return '/';
    case 'Kp0':
      return '0';
    case 'Kp1':
      return '1';
    case 'Kp2':
      return '2';
    case 'Kp3':
      return '3';
    case 'Kp4':
      return '4';
    case 'Kp5':
      return '5';
    case 'Kp6':
      return '6';
    case 'Kp7':
      return '7';
    case 'Kp8':
      return '8';
    case 'Kp9':
      return '9';
    case 'KpDecimal':
      return '.';
    case 'KpDivide':
      return '/';
    case 'KpMultiply':
      return '*';
    case 'KpMinus':
      return '-';
    case 'KpPlus':
      return '+';
    default:
      return '';
  }
}

function handleFlutterKeyEvent(value) {
  const evt = safeJsonParse(value, {});
  const isDown = boolFromValue(evt.down);
  const text = typeof evt.name === 'string' ? evt.name : '';
  if (isDown && text && text !== 'flutter_key') {
    curConn?.inputString(text);
    return;
  }
  const hidCode = USB_HID_TO_KEY[evt.usb_hid];
  const printable = printableCharFromCode(hidCode);
  if (isDown && printable) {
    curConn?.inputString(printable);
    return;
  }
  const keyName = toRustdeskKeyName(hidCode);
  if (keyName) {
    curConn?.inputKey(keyName, isDown, false, false, false, false, false);
    return;
  }
}

function finishLoadAb() {
  const value = localStorage.getItem(STORAGE_KEYS.ab) || '{}';
  onLoadAbFinished?.(value);
}

function finishLoadGroup() {
  const value = localStorage.getItem(STORAGE_KEYS.group) || '{}';
  onLoadGroupFinished?.(value);
}

function queryOnlines(value) {
  const ids = safeJsonParse(value, []);
  if (!Array.isArray(ids) || ids.length === 0) return;
  const onlines = [];
  const offlines = [];
  for (const id of ids) {
    if (curConn?._id && curConn._id === id) {
      onlines.push(id);
    } else {
      offlines.push(id);
    }
  }
  pushRegisteredEvent('callback_query_onlines', {
    onlines: onlines.join(','),
    offlines: offlines.join(','),
  });
}

function rememberSelectedFiles(files) {
  const handleIndex = ++localFileHandleIndex;
  localFileSelections.set(handleIndex, files);
  return handleIndex;
}

function toEntryJson(file, fallbackName) {
  return JSON.stringify({
    entry_type: 4,
    modified_time: Math.floor(((file?.lastModified || Date.now()) / 1000)),
    name: file?.name || fallbackName || '',
    size: file?.size || 0,
  });
}

function triggerFilePicker(isFolder) {
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  if (isFolder) {
    input.setAttribute('webkitdirectory', '');
  }
  input.addEventListener('change', () => {
    const files = Array.from(input.files || []);
    if (files.length === 0) return;
    const handleIndex = rememberSelectedFiles(files);
    const first = files[0];
    pushEvent('selected_files', {
      handleIndex: String(handleIndex),
      file: toEntryJson(first, first?.webkitRelativePath || first?.name),
    });
    if (isFolder) {
      const dirs = Array.from(new Set(
        files
          .map((file) => file.webkitRelativePath || '')
          .filter(Boolean)
          .map((path) => path.split('/').slice(0, -1).join('/'))
          .filter(Boolean)
      ));
      if (dirs.length > 0) {
        pushEvent('send_emptry_dirs', { dirs: JSON.stringify(dirs) });
      }
    }
  }, { once: true });
  input.click();
}

window.setByName = (name, value) => {
  switch (name) {
    case 'remote_id':
      localStorage.setItem('remote-id', value);
      break;
    case 'connect':
      newConn();
      startConn(value);
      break;
    case 'login':
      value = safeJsonParse(value, {});
      curConn?.setRemember(boolFromValue(value.remember));
      curConn?.login(value.password);
      break;
    case 'close':
      close();
      break;
    case 'refresh':
      curConn?.refresh();
      break;
    case 'reconnect':
      curConn?.reconnect();
      break;
    case 'toggle_option':
    case 'option:toggle':
      value = typeof value === 'string' ? safeJsonParse(value, { value }) : value;
      curConn?.toggleOption(value?.value || value);
      break;
    case 'toggle_virtual_display':
      value = safeJsonParse(value, {});
      sendMisc({
        toggle_virtual_display: message.ToggleVirtualDisplay.fromPartial({
          display: value.index ?? value.display ?? 0,
          on: boolFromValue(value.on),
        }),
      });
      break;
    case 'toggle_privacy_mode':
      value = safeJsonParse(value, {});
      sendMisc({
        toggle_privacy_mode: message.TogglePrivacyMode.fromPartial({
          impl_key: value.impl_key || '',
          on: boolFromValue(value.on),
        }),
      });
      break;
    case 'image_quality':
      value = safeJsonParse(value, { value });
      curConn?.setImageQuality(value?.value || value);
      break;
    case 'custom_image_quality':
      curConn?.setCustomImageQuality(value);
      break;
    case 'custom-fps':
      value = typeof value === 'string' ? safeJsonParse(value, { fps: value }) : value;
      curConn?.setCustomFps(value?.fps ?? value, true);
      break;
    case 'low_bitrate_preset':
      curConn?.applyLowBitratePreset();
      break;
    case 'lock_screen':
      curConn?.lockScreen();
      break;
    case 'ctrl_alt_del':
      curConn?.ctrlAltDel();
      break;
    case 'switch_display':
      value = safeJsonParse(value, value);
      if (Array.isArray(value?.value) && value.value.length > 0) {
        curConn?.switchDisplay(parseInt(value.value[0], 10) || 0);
      } else {
        curConn?.switchDisplay(parseInt(value, 10) || 0);
      }
      break;
    case 'remove':
    case 'remove_peer':
      const peers = getPeers();
      delete peers[value];
      localStorage.setItem('peers', JSON.stringify(peers));
      break;
    case 'input_key':
      value = JSON.parse(value);
      curConn?.inputKey(value.name, value.down == 'true', value.press == 'true', value.alt == 'true', value.ctrl == 'true', value.shift == 'true', value.command == 'true');
      break;
    case 'flutter_key_event':
      handleFlutterKeyEvent(value);
      break;
    case 'input_string':
      curConn?.inputString(value);
      break;
    case 'send_mouse':
      let mask = 0;
      value = JSON.parse(value);
      switch (value.type) {
        case 'down':
          mask = 1;
          break;
        case 'up':
          mask = 2;
          break;
        case 'wheel':
          mask = 3;
          break;
      }
      switch (value.buttons) {
        case 'left':
          mask |= 1 << 3;
          break;
        case 'right':
          mask |= 2 << 3;
          break;
        case 'wheel':
          mask |= 4 << 3;
      }
      curConn?.inputMouse(mask, parseInt(value.x || '0'), parseInt(value.y || '0'), value.alt == 'true', value.ctrl == 'true', value.shift == 'true', value.command == 'true');
      break;
    case 'option':
      value = JSON.parse(value);
      setLocalOption(value.name, value.value);
      break;
    case 'options':
      value = safeJsonParse(value, {});
      Object.entries(value).forEach(([key, itemValue]) => setLocalOption(key, itemValue));
      break;
    case 'option:local':
      value = safeJsonParse(value, {});
      setLocalOption(value.name, value.value);
      break;
    case 'option:flutter:local':
      value = safeJsonParse(value, {});
      setFlutterLocalOption(value.key || value.name, value.value);
      break;
    case 'option:flutter:peer':
      value = safeJsonParse(value, {});
      setSessionOption(value.name, value.value);
      break;
    case 'option:user:default':
      value = safeJsonParse(value, {});
      setUserDefaultOption(value.name || value.key, value.value);
      break;
    case 'option:session':
      value = safeJsonParse(value, {});
      setSessionOption(value.name, value.value);
      break;
    case 'option:peer':
      value = safeJsonParse(value, {});
      storePeerOption(value.id, value.name, value.value);
      break;
    case 'peer_option':
      value = JSON.parse(value);
      curConn?.setOption(value.name, value.value);
      break;
    case 'input_os_password':
      value = safeJsonParse(value, { value });
      curConn?.inputOsPassword(value?.value || value);
      break;
    case 'session_add_sync':
      value = safeJsonParse(value, {});
      pendingSession = value;
      if (pendingSession?.id) {
        localStorage.setItem('remote-id', pendingSession.id);
      }
      return '';
    case 'session_start':
      value = safeJsonParse(value, {});
      if (pendingSession?.id && pendingSession.id === value.id) {
        newConn();
        startConn(pendingSession.id);
      } else if (value?.id) {
        newConn();
        startConn(value.id);
      }
      break;
    case 'session_close':
      close();
      pendingSession = null;
      break;
    case 'elevate_direct':
    case 'elevate_with_logon':
      sendMisc({ uac: true });
      break;
    case 'restart':
      sendMisc({ restart_remote_device: true });
      break;
    case 'fav':
      localStorage.setItem('fav', value);
      break;
    case 'query_onlines':
      queryOnlines(value);
      break;
    case 'change_prefer_codec':
      changePreferCodec();
      break;
    case 'cursor':
      setCursorStyle(value);
      break;
    case 'enter_or_leave':
      break;
    case 'fullscreen':
      boolFromValue(value) ? enterFullscreen() : leaveFullscreen();
      break;
    case 'send_note':
      localStorage.setItem('last-note', value);
      break;
    case 'send_local_files':
      value = safeJsonParse(value, {});
      if (!localFileSelections.has(value.handle_index)) {
        console.warn('send_local_files: missing selected file handle', value.handle_index);
      }
      break;
    case 'select_files':
      triggerFilePicker(boolFromValue(value));
      break;
    case 'send_chat':
      value = safeJsonParse(value, {});
      sendMisc({
        chat_message: message.ChatMessage.fromPartial({
          text: value.text || '',
        }),
      });
      break;
    case 'load_ab':
      finishLoadAb();
      break;
    case 'save_ab':
      localStorage.setItem(STORAGE_KEYS.ab, value || '{}');
      break;
    case 'clear_ab':
      localStorage.removeItem(STORAGE_KEYS.ab);
      break;
    case 'load_group':
      finishLoadGroup();
      break;
    case 'save_group':
      localStorage.setItem(STORAGE_KEYS.group, value || '{}');
      break;
    case 'clear_group':
      localStorage.removeItem(STORAGE_KEYS.group);
      break;
    case 'selected_sid':
      value = safeJsonParse(value, {});
      if (!Number.isNaN(parseInt(value.sid, 10))) {
        sendMisc({ selected_sid: parseInt(value.sid, 10) });
      }
      break;
    case 'change_resolution':
      curConn?.changeResolution(value);
      break;
    default:
      break;
  }
  return '';
}

window.getByName = (name, arg) => {
  let v = _getByName(name, arg);
  if (typeof v == 'string' || v instanceof String) return v;
  if (v == undefined || v == null) return '';
  return JSON.stringify(v);
}

function getPeersForDart() {
  const peers = [];
  for (const [id, value] of Object.entries(getPeers())) {
    if (!id) continue;
    const tm = value['tm'];
    const info = value['info'];
    if (!tm || !info) continue;
    peers.push([tm, id, info]);
  }
  return peers.sort().reverse().map(x => x.slice(1));
}

function safeJsonParse(value, fallback) {
  try {
    return JSON.parse(value);
  } catch (e) {
    return fallback;
  }
}

function getStoredOptions() {
  const keys = [
    'custom-rendezvous-server',
    'relay-server',
    'api-server',
    'key'
  ];
  const options = {};
  keys.forEach((key) => {
    const value = localStorage.getItem(key);
    if (value) {
      options[key] = value;
    }
  });
  return options;
}

function getUserDefaultOption(name) {
  const defaults = {
    view_style: 'adaptive',
    scroll_style: 'scrollauto',
    image_quality: 'balanced',
    'codec-preference': 'auto',
    custom_image_quality: '50',
    'custom-fps': '30'
  };
  const saved = safeJsonParse(localStorage.getItem('user-default-options') || '{}', {});
  return saved[name] ?? defaults[name] ?? '';
}

function getPeerOption(id, name) {
  const peer = getPeers()[id] || {};
  return peer[name] ?? '';
}

function getApiServer() {
  const apiServer = localStorage.getItem('api-server');
  if (apiServer) return apiServer;
  const customServer = localStorage.getItem('custom-rendezvous-server');
  if (!customServer) return '';
  if (customServer.includes(':')) {
    const [host, portText] = customServer.split(':');
    const port = parseInt(portText, 10);
    if (!Number.isNaN(port)) {
      return `http://${host}:${port - 2}`;
    }
  }
  return `http://${customServer}:21114`;
}

function getVersionNumber(v) {
  try {
    const parts = String(v).split('-');
    let res = 0;
    if (parts.length > 0) {
      let last = 0;
      for (const piece of parts[0].split('.')) {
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
    console.error('Failed to parse version number:', e);
    return 0;
  }
}

function getLangs() {
  return Object.keys(LANGS)
    .sort((a, b) => a.localeCompare(b))
    .map((code) => [code, code]);
}

function getLocalOs() {
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes('windows')) return 'Windows';
  if (ua.includes('mac os') || ua.includes('macintosh')) return 'Mac OS';
  if (ua.includes('linux')) return 'Linux';
  if (ua.includes('android')) return 'Android';
  if (ua.includes('iphone') || ua.includes('ipad') || ua.includes('ios')) return 'iOS';
  return navigator.platform || 'Web';
}

function getUuid() {
  let uuid = localStorage.getItem('uuid');
  if (!uuid) {
    uuid = globalThis.crypto?.randomUUID?.() || `web-${Date.now()}`;
    localStorage.setItem('uuid', uuid);
  }
  return uuid;
}

function _getByName(name, arg) {
  switch (name) {
    case 'peers':
      return getPeersForDart();
    case 'remote_id':
      return localStorage.getItem('remote-id');
    case 'remember':
      return curConn.getRemember();
    case 'toggle_option':
    case 'option:toggle':
      return curConn?.getOption(arg) || false;
    case 'option':
      return localStorage.getItem(arg);
    case 'options':
      return getStoredOptions();
    case 'option:local':
      return localStorage.getItem(arg) || '';
    case 'option:flutter:local':
      return localStorage.getItem(`flutter:${arg}`) || '';
    case 'option:flutter:peer':
      return curConn?.getOption(arg) ?? '';
    case 'image_quality':
      return curConn?.getImageQuality() || '';
    case 'custom_image_quality':
      return curConn?.getOption('custom_image_quality') ?? getUserDefaultOption('custom_image_quality');
    case 'custom-fps':
      return curConn?.getOption('custom-fps') ?? getUserDefaultOption('custom-fps');
    case 'low_bitrate_preset':
      return curConn?.isLowBitratePreset() ? 'true' : '';
    case 'translate':
      arg = JSON.parse(arg);
      return translate(arg.locale, arg.text);
    case 'peer_option':
      return curConn?.getOption(arg);
    case 'option:user:default':
      return getUserDefaultOption(arg);
    case 'option:session':
      return curConn?.getOption(arg) ?? getUserDefaultOption(arg);
    case 'option:peer':
      arg = safeJsonParse(arg, {});
      return getPeerOption(arg.id, arg.name);
    case 'get_conn_status':
      return { status_num: 0 };
    case 'test_if_valid_server':
      break;
    case 'version':
      return version;
    case 'load_recent_peers':
      return '';
    case 'load_fav_peers':
      return '';
    case 'fav':
      return localStorage.getItem('fav') || '[]';
    case 'load_recent_peers_sync':
      return { peers: JSON.stringify(getPeersForDart()) };
    case 'api_server':
      return getApiServer();
    case 'is_using_public_server':
      return !localStorage.getItem('custom-rendezvous-server');
    case 'get_version_number':
      return getVersionNumber(arg);
    case 'audit_server':
      return '';
    case 'alternative_codecs':
      return {};
    case 'screen_info':
      return {
        frame: {
          l: window.screenX,
          t: window.screenY,
          r: window.screenX + window.innerWidth,
          b: window.screenY + window.innerHeight
        },
        visibleFrame: {
          l: window.screen.availLeft || 0,
          t: window.screen.availTop || 0,
          r: (window.screen.availLeft || 0) + window.screen.availWidth,
          b: (window.screen.availTop || 0) + window.screen.availHeight
        },
        scaleFactor: window.devicePixelRatio || 1
      };
    case 'main_display':
      return {
        w: window.screen.availWidth,
        h: window.screen.availHeight,
        scaleFactor: window.devicePixelRatio || 1
      };
    case 'langs':
      return getLangs();
    case 'build_date':
      return '';
    case 'my_id':
      return 'web';
    case 'my_name':
      return localStorage.getItem('my_name') || 'Web Client';
    case 'uuid':
      return getUuid();
    case 'local_os':
      return getLocalOs();
    case 'peer_has_password':
      return ((getPeers()[arg] || {}).password || '') !== '';
    case 'fullscreen':
      return document.fullscreenElement ? 'Y' : 'N';
    case 'platform':
      return curConn?._peerInfo?.platform || '';
    case 'enable_trusted_devices':
      return 'N';
  }
  return '';
}

let opusWorker = new Worker("./libopus.js");
let pcmPlayer;

export function initAudio(channels, sampleRate) {
  pcmPlayer = newAudioPlayer(channels, sampleRate);
  opusWorker.postMessage({ channels, sampleRate });
}

export function playAudio(packet) {
  opusWorker.postMessage(packet, [packet.buffer]);
}

window.init = async () => {
  await _sodium.ready;
  sodium = _sodium;
  if (yuvWorker) {
    yuvWorker.onmessage = (e) => {
      onRgba(0, e.data.rgba, e.data.width, e.data.height);
    }
  }
  opusWorker.onmessage = (e) => {
    pcmPlayer.feed(e.data);
  }
  await initZstd();
  if (typeof onInitFinished === 'function') {
    onInitFinished();
  }

  setLocalOption('input-source', 'Input source 2');
  setLocalOption('last_remote_id', 'NXA66CN003144025B23400');
  setLocalOption('key', 'bdWxFz16pJmye4LqaM9LX5o3VrILiVptzdjmfOkyswU=');
  setLocalOption('id_server_key', 'bdWxFz16pJmye4LqaM9LX5o3VrILiVptzdjmfOkyswU=');

  console.log('init done');
}

export function getPeers() {
  try {
    return JSON.parse(localStorage.getItem('peers')) || {};
  } catch (e) {
    return {};
  }
}

function newAudioPlayer(channels, sampleRate) {
  return new PCMPlayer({
    channels,
    sampleRate,
    flushingTime: 2000
  });
}

export function copyToClipboard(text) {
  if (window.clipboardData && window.clipboardData.setData) {
    // Internet Explorer-specific code path to prevent textarea being shown while dialog is visible.
    return window.clipboardData.setData("Text", text);

  }
  else if (document.queryCommandSupported && document.queryCommandSupported("copy")) {
    var textarea = document.createElement("textarea");
    textarea.textContent = text;
    textarea.style.position = "fixed";  // Prevent scrolling to bottom of page in Microsoft Edge.
    document.body.appendChild(textarea);
    textarea.select();
    try {
      return document.execCommand("copy");  // Security exception may be thrown by some browsers.
    }
    catch (ex) {
      console.warn("Copy to clipboard failed.", ex);
      // return prompt("Copy to clipboard: Ctrl+C, Enter", text);
    }
    finally {
      document.body.removeChild(textarea);
    }
  }
}
