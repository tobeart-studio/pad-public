import { sfx, speak, unlock, setMuted } from "./audio.js";

const $ = id => document.getElementById(id);
const screen = $("screen");
const context = screen.getContext("2d", { alpha: false, willReadFrequently: true });
const width = screen.width;
const height = screen.height;
const stride = Math.ceil(width / 8);
const image = context.createImageData(width, height);
const previous = new Uint8Array(stride * height);
const selection = [$("word"), $("style"), $("mode")];
const styleIds = ["dither", "woodcut", "marker"];
const decoder = new TextDecoder();
let wasm;
let words;
let shown = [];
let pointer = null;
let ticket = null;
let frames = 0;

const now = () => Math.floor(performance.now());
const setText = (target, value) => {
  if (target.textContent !== value) target.textContent = value;
};

function readText(word, mode, field) {
  const bytes = new Uint8Array(wasm.memory.buffer);
  const start = wasm.label(word, mode, field);
  const end = bytes.indexOf(0, start);
  return decoder.decode(bytes.subarray(start, end));
}

function getWords() {
  return Array.from({ length: wasm.wordCount() }, (_, word) => ({
    id: readText(word, 0, 0),
    ipa: readText(word, 0, 1),
    zh: readText(word, 0, 2),
    modes: Array.from({ length: 4 }, (_, mode) => ({
      id: readText(word, mode, 3),
      label: readText(word, mode, 4),
      zh: readText(word, mode, 5),
      hint: readText(word, mode, 7),
    })),
  }));
}

function selected() {
  const value = wasm.selection();
  return [value & 15, (value >> 4) & 15, (value >> 8) & 15];
}

function syncSelection() {
  const [word, style, mode] = selected();
  if (shown[0] === word && shown[1] === style && shown[2] === mode) return;
  const entry = words[word];
  if (shown[0] !== word) {
    selection[2].replaceChildren(...entry.modes.map((item, i) => new Option(`${item.zh} · ${item.label}`, i)));
  }
  shown = [word, style, mode];
  shown.forEach((value, i) => { selection[i].value = value; });
  setText($("hint"), entry.modes[mode].hint);
  screen.setAttribute("aria-label", `英语单词卡触控屏，${entry.id} ${entry.ipa} ${entry.zh}，${entry.modes[mode].zh}`);
  const url = new URL(location.href);
  url.searchParams.set("word", entry.id);
  url.searchParams.set("style", styleIds[style]);
  url.searchParams.set("mode", entry.modes[mode].id);
  history.replaceState(null, "", url);
}

function audio() {
  for (let event = wasm.cue(); event; event = wasm.cue()) {
    const id = event & 255;
    const amount = (event >> 8) & 255;
    const pitch = (event >> 16) & 255;
    switch (id) {
      case 1: sfx.click(); break;
      case 2: sfx.pop(amount); break;
      case 3: sfx.ping(); break;
      case 4: sfx.boing(amount); break;
      case 5: sfx.splash(amount / 100); break;
      case 6: sfx.spout(amount / 100); break;
      case 7: sfx.hoot(amount / 100, pitch / 100); break;
      case 8: sfx.squeak(amount / 100); break;
      case 9: sfx.song(amount / 100); break;
      case 10: sfx.chime(); break;
      case 11: sfx.win(); break;
      case 12: speak(words[amount].id); break;
      case 13: sfx.note(amount); break;
      case 14: sfx.drum(); break;
      case 15: sfx.baa(); break;
    }
  }
}

function paint() {
  const offset = wasm.draw();
  const frame = new Uint8Array(wasm.memory.buffer, offset, previous.length);
  if (frames && frame.every((byte, i) => byte === previous[i])) return;
  previous.set(frame);
  const pixels = image.data;
  for (let y = 0; y < height; ++y) {
    for (let x = 0; x < width; ++x) {
      const shade = frame[y * stride + (x >> 3)] & (128 >> (x & 7)) ? 0 : 255;
      const i = (y * width + x) * 4;
      pixels[i] = pixels[i + 1] = pixels[i + 2] = shade;
      pixels[i + 3] = 255;
    }
  }
  context.putImageData(image, 0, 0);
  setText($("frames"), String(++frames));
  const output = context.getImageData(0, 0, width, height).data;
  let nonBW = 0;
  for (let i = 0; i < output.length; i += 4) {
    const v = output[i];
    if ((v !== 0 && v !== 255) || output[i + 1] !== v || output[i + 2] !== v || output[i + 3] !== 255) ++nonBW;
  }
  setText($("non-bw"), String(nonBW));
}

function tick() {
  ticket = null;
  wasm.update(now());
  syncSelection();
  audio();
  if (wasm.wantsFrame()) paint();
  const active = wasm.active();
  setText($("display-state"), active ? "模拟局刷" : "静止 · 等待触控");
  if (active) schedule();
}

function schedule() {
  if (ticket === null) ticket = requestAnimationFrame(tick);
}

function sendPointer(kind, event) {
  const box = screen.getBoundingClientRect();
  const x = Math.floor((event.clientX - box.left) * width / box.width);
  const y = Math.floor((event.clientY - box.top) * height / box.height);
  wasm.pointer(kind, x, y, now());
  audio();
  schedule();
}

function finishPointer(event, kind) {
  if (pointer !== event.pointerId) return;
  pointer = null;
  sendPointer(kind, event);
}

function cancelPointer() {
  if (pointer === null) return;
  const id = pointer;
  pointer = null;
  if (screen.hasPointerCapture(id)) screen.releasePointerCapture(id);
  wasm.pointer(3, 0, 0, now());
  schedule();
}

function attachControls() {
  screen.addEventListener("contextmenu", event => event.preventDefault());
  screen.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0 || pointer !== null) return;
    event.preventDefault();
    unlock();
    pointer = event.pointerId;
    screen.setPointerCapture(pointer);
    sendPointer(0, event);
  });
  screen.addEventListener("pointermove", event => {
    if (pointer === event.pointerId) sendPointer(1, event);
  });
  screen.addEventListener("pointerup", event => finishPointer(event, 2));
  screen.addEventListener("pointercancel", event => finishPointer(event, 3));
  screen.addEventListener("lostpointercapture", event => finishPointer(event, 3));
  window.addEventListener("blur", cancelPointer);
  selection.forEach((field, index) => field.addEventListener("change", () => {
    cancelPointer();
    unlock();
    const next = selected();
    if (index === 0) next[2] = 0;
    next[index] = Number(field.value);
    wasm.selectCard(...next, now());
    if (index === 0) wasm.pronounce();
    if (index === 2) sfx.pop(next[2]);
    audio();
    schedule();
  }));
  $("pronounce").addEventListener("click", () => {
    unlock();
    wasm.pronounce();
    audio();
  });
  $("mute").addEventListener("change", event => setMuted(event.target.checked));
}

try {
  const response = await fetch("card.wasm");
  if (!response.ok) throw new Error(`WASM ${response.status}`);
  const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), {
    env: { sinf: Math.sin, cosf: Math.cos, atan2f: Math.atan2 },
  });
  wasm = instance.exports;
  wasm._initialize?.();
  words = getWords();
  selection[0].replaceChildren(...words.map((word, i) => new Option(`${word.id} · ${word.zh}`, i)));
  const query = new URLSearchParams(location.search);
  const word = Math.max(0, words.findIndex(item => item.id === query.get("word")));
  const style = Math.max(0, styleIds.indexOf(query.get("style")));
  const mode = Math.max(0, words[word].modes.findIndex(item => item.id === query.get("mode")));
  wasm.selectCard(word, style, mode, now());
  attachControls();
  $("settings").disabled = false;
  tick();
} catch (error) {
  setText($("display-state"), "启动失败");
  $("error").hidden = false;
  setText($("error"), `无法启动词卡模拟器。请构建 WASM 并通过 HTTP 打开此页面。${error.message}`);
}
