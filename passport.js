import { sfx, speak, unlock, setMuted } from "./audio.js";

const $ = id => document.getElementById(id);
const screen = $("screen");
const context = screen.getContext("2d", { alpha: false });
const width = screen.width;
const height = screen.height;
const stride = width / 2;
const image = context.createImageData(width, height);
const styleIds = ["dither", "woodcut", "marker"];
const verbs = [
  ["按", "OK 就是手指：短按是点一下，按住是蓄力，松开才生效。"],
  ["提", "按住 OK，手指带着东西走向目的地；走到头自动放下，中途松手就掉回去。"],
  ["瞄", "光圈自己来回扫，看准了按 OK，点在光圈所在的位置。"],
  ["握", "OK 握住后，UP / DOWN 变成操纵；再按 OK 松开。8 秒不动会自动松开。"],
];
const decoder = new TextDecoder();
const keyButtons = new Map();
const held = new Set();
let wasm;
let words;
let shown = "";
let frames = 0;

const now = () => Math.floor(performance.now());
const setText = (target, value) => {
  if (target.textContent !== value) target.textContent = value;
};

function cString(start) {
  const bytes = new Uint8Array(wasm.memory.buffer);
  return decoder.decode(bytes.subarray(start, bytes.indexOf(0, start)));
}

function getWords() {
  return Array.from({ length: wasm.wordCount() }, (_, word) => ({
    id: cString(wasm.label(word, 0, 0)),
    ipa: cString(wasm.label(word, 0, 1)),
    zh: cString(wasm.label(word, 0, 2)),
    modes: Array.from({ length: 4 }, (_, mode) => ({
      id: cString(wasm.label(word, mode, 3)),
      label: cString(wasm.label(word, mode, 4)),
      zh: cString(wasm.label(word, mode, 5)),
    })),
  }));
}

function state() {
  const value = wasm.selection();
  return {
    word: value & 15, page: (value >> 4) & 15, style: (value >> 8) & 15,
    verb: (value >> 12) & 15, grabbed: Boolean(value & 65536), down: Boolean(value & 131072),
  };
}

function palette() {
  return new Uint32Array(wasm.memory.buffer, wasm.palette(), 16);
}


function sync() {
  const s = state();
  const stamps = words.map((_, word) => wasm.stamps(word));
  const legends = [0, 1, 2].map(key => cString(wasm.legend(key)));
  const key = JSON.stringify([s, stamps, legends]);
  if (key === shown) return;
  shown = key;
  try { localStorage.setItem("pad-passport-stamps", JSON.stringify(stamps)); } catch { /* private mode */ }
  const entry = words[s.word];
  setText($("verb"), s.page ? `${verbs[s.verb][0]}${s.grabbed ? " · 握着" : ""}` : "封面");
  setText($("verb-note"), s.page ? verbs[s.verb][1] : "OK 短按朗读单词，按住 0.7 秒换一种画风。UP / DOWN 翻页，按住连续跳到上一个或下一个单词。");
  legends.forEach((text, i) => setText($(`legend-${i}`), text));
  $("style").value = s.style;
  $("swatches").replaceChildren(...Array.from(palette(), color => {
    const swatch = document.createElement("span");
    swatch.style.background = `#${color.toString(16).padStart(6, "0")}`;
    return swatch;
  }));
  for (const button of $("pages").querySelectorAll("button")) {
    const word = Number(button.dataset.word), page = Number(button.dataset.page);
    const current = word === s.word && page === s.page;
    if (current) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
    const done = page ? stamps[word] & (1 << (page - 1)) : stamps[word] === 15;
    button.querySelector("i").textContent = done ? "●" : "○";
  }
  const mode = s.page ? entry.modes[s.page - 1] : null;
  screen.setAttribute("aria-label", `AI Passport 彩屏，${entry.id} ${entry.zh}，${mode ? mode.zh : "封面"}`);
  const url = new URL(location.href);
  url.searchParams.set("word", entry.id);
  url.searchParams.set("page", mode ? mode.id : "cover");
  url.searchParams.set("style", styleIds[s.style]);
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
  const started = performance.now();
  const frame = new Uint8Array(wasm.memory.buffer, wasm.draw(), stride * height);
  const colors = palette();
  const pixels = image.data;
  for (let i = 0; i < width * height; ++i) {
    const byte = frame[i >> 1];
    const color = colors[i & 1 ? byte & 15 : byte >> 4];
    pixels[i * 4] = color >> 16;
    pixels[i * 4 + 1] = (color >> 8) & 255;
    pixels[i * 4 + 2] = color & 255;
    pixels[i * 4 + 3] = 255;
  }
  context.putImageData(image, 0, 0);
  setText($("frames"), `${++frames} · ${(performance.now() - started).toFixed(1)} ms`);
}

function tick() {
  wasm.update(now());
  audio();
  sync();
  const moving = wasm.wantsFrame();
  if (moving) paint();
  setText($("display-state"), moving ? "正在重绘" : "静止 · 等待按键");
  requestAnimationFrame(tick);
}

function press(key, down) {
  if (down === held.has(key)) return;
  if (down) held.add(key);
  else held.delete(key);
  keyButtons.get(key).classList.toggle("held", down);
  unlock();
  wasm.key(key, down, now());
  audio();
}

function releaseAll() {
  for (const key of [...held]) press(key, false);
}

function open(word, page, style) {
  releaseAll();
  unlock();
  wasm.open(word, page, style, now());
}

function attachControls() {
  const keys = { ArrowUp: 0, ArrowDown: 1, Enter: 2, " ": 2 };
  window.addEventListener("keydown", event => {
    if (!(event.key in keys) || event.target.closest("select, input")) return;
    event.preventDefault();
    if (!event.repeat) press(keys[event.key], true);
  });
  window.addEventListener("keyup", event => {
    if (event.key in keys) press(keys[event.key], false);
  });
  window.addEventListener("blur", releaseAll);
  for (const button of document.querySelectorAll(".side-keys button")) {
    const key = Number(button.dataset.key);
    keyButtons.set(key, button);
    button.addEventListener("pointerdown", event => {
      event.preventDefault();
      button.setPointerCapture(event.pointerId);
      press(key, true);
    });
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
      button.addEventListener(type, () => press(key, false));
    }
    button.addEventListener("contextmenu", event => event.preventDefault());
  }
  $("style").addEventListener("change", event => {
    const s = state();
    open(s.word, s.page, Number(event.target.value));
  });
  $("zoom").addEventListener("change", event => {
    screen.style.width = `${240 * Number(event.target.value)}px`;
  });
  $("mute").addEventListener("change", event => setMuted(event.target.checked));
  $("clear-stamps").addEventListener("click", () => words.forEach((_, word) => wasm.setStamps(word, 0)));
  $("pages").replaceChildren(...words.flatMap((entry, word) => {
    const title = document.createElement("strong");
    title.textContent = `${entry.id} ${entry.zh}`;
    return [title, ...Array.from({ length: 5 }, (_, page) => {
      const button = document.createElement("button");
      const mode = page ? entry.modes[page - 1] : null;
      button.type = "button";
      button.dataset.word = word;
      button.dataset.page = page;
      button.innerHTML = "<i>○</i><span></span><small></small>";
      button.querySelector("span").textContent = mode ? mode.zh : "封面";
      button.querySelector("small").textContent = mode ? mode.label : "Cover";
      button.addEventListener("click", () => open(word, page, state().style));
      return button;
    })];
  }));
}

try {
  const response = await fetch("card-passport.wasm");
  if (!response.ok) throw new Error(`WASM ${response.status}`);
  const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), {
    env: { sinf: Math.sin, cosf: Math.cos, atan2f: Math.atan2 },
  });
  wasm = instance.exports;
  wasm._initialize?.();
  wasm.start(now());
  words = getWords();
  try {
    JSON.parse(localStorage.getItem("pad-passport-stamps") ?? "[]")
      .forEach((stamps, word) => wasm.setStamps(word, stamps));
  } catch { /* start with an empty booklet */ }
  const query = new URLSearchParams(location.search);
  const word = Math.max(0, words.findIndex(item => item.id === query.get("word")));
  const page = 1 + words[word].modes.findIndex(item => item.id === query.get("page"));
  wasm.open(word, page, Math.max(0, styleIds.indexOf(query.get("style"))), now());
  attachControls();
  $("settings").disabled = false;
  tick();
} catch (error) {
  setText($("display-state"), "启动失败");
  $("error").hidden = false;
  setText($("error"), `无法启动词卡模拟器。请构建 WASM 并通过 HTTP 打开此页面。${error.message}`);
}
