// Offline pronunciation check for the simulator pages.
// Microphone or a test recording -> 16 kHz PCM -> tpe.wasm, the engine the devices run.
import { setCapturing } from "./audio.js";

const RATE = 16000;
const DIAGNOSTIC_SAMPLES = 3 * RATE;
const DECISIONS = ["PASS", "RETRY", "UNCERTAIN"];
const VERDICT_TEXT = ["读对了", "需要重读", "不确定"];
const ERRORS = ["", "替换", "漏读", "多读", "证据不足"];
const FLAGS = ["没有声音", "太短", "爆音", "环境太吵", "录音被截断", "读了不止一次", "录音丢帧"];
const NONE = 255;
const decoder = new TextDecoder();

const WORKLET = `registerProcessor("pad-capture", class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;
    this.remaining = this.ratio;
    this.sum = 0;
  }
  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    if (this.ratio === 1) { this.port.postMessage(channel.slice()); return true; }
    // Integrate over each output sample, carrying the fractional boundary across callbacks.
    const output = [];
    for (const sample of channel) {
      let left = 1;
      while (left > 1e-8) {
        const part = Math.min(this.remaining, left);
        this.sum += part * sample;
        left -= part;
        this.remaining -= part;
        if (this.remaining < 1e-8) {
          output.push(this.sum / this.ratio);
          this.sum = 0;
          this.remaining = this.ratio;
        }
      }
    }
    if (output.length) this.port.postMessage(Float32Array.from(output));
    return true;
  }
});`;

export function toPcm(input) {
  return Int16Array.from(input, sample => Math.max(-32768, Math.min(32767, Math.round(sample * 32768))));
}

function download(name, content, type) {
  const url = URL.createObjectURL(new Blob(content, { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function wav(pcm) {
  const bytes = new ArrayBuffer(44 + pcm.length * 2);
  const view = new DataView(bytes);
  view.setUint32(0, 0x52494646); // RIFF
  view.setUint32(4, bytes.byteLength - 8, true);
  view.setUint32(8, 0x57415645); // WAVE
  view.setUint32(12, 0x666d7420); // fmt
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  view.setUint32(36, 0x64617461); // data
  view.setUint32(40, pcm.length * 2, true);
  pcm.forEach((sample, i) => view.setInt16(44 + i * 2, sample, true));
  return bytes;
}

async function fetchBytes(url, optional) {
  const response = await fetch(url);
  if (!response.ok) {
    if (optional && response.status === 404) return null;
    throw new Error(`${url} ${response.status}`);
  }
  return new Uint8Array(await response.arrayBuffer());
}

async function fingerprint(bytes) {
  if (!bytes || !globalThis.crypto?.subtle) return null;
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, "0")).join("");
}

export async function loadEngine() {
  const [code, lesson, model] = await Promise.all([
    fetchBytes("tpe.wasm"), fetchBytes("lesson.bin"), fetchBytes("model.bin", true),
  ]);
  const { instance } = await WebAssembly.instantiate(code, {});
  const tpe = instance.exports;
  tpe._initialize?.();
  if (model?.length === 0 || !lesson.length) throw new Error("评价模型或课包为空");
  if (model?.length > tpe.modelCapacity() || lesson.length > tpe.lessonCapacity()) {
    throw new Error("模型或课包超出评价引擎的容量");
  }
  const bytes = () => new Uint8Array(tpe.memory.buffer);
  if (model) bytes().set(model, tpe.modelBuffer());
  bytes().set(lesson, tpe.lessonBuffer());
  const status = tpe.init(model ? model.length : 0, lesson.length);
  if (status) throw new Error(`评价引擎初始化失败（${status}）`);
  const [engineSha256, lessonSha256, modelSha256] = await Promise.all([code, lesson, model].map(fingerprint));

  const readString = at => {
    if (!at) return null;
    const memory = bytes();
    return decoder.decode(memory.subarray(at, memory.indexOf(0, at)));
  };
  const phone = id => id === NONE ? "" : (readString(tpe.phoneName(id)) ?? String(id));
  const readPhone = (view, at) => ({
    index: view.getUint8(at), expected: phone(view.getUint8(at + 1)), observed: phone(view.getUint8(at + 2)),
    error: view.getUint8(at + 3), margin: view.getInt16(at + 4, true),
    startMs: view.getUint16(at + 6, true), endMs: view.getUint16(at + 8, true),
  });
  function readResult(at) {
      if (!at) return null;
      const view = new DataView(tpe.memory.buffer, at, tpe.resultBytes());
      const count = view.getUint8(8);
      const phones = Array.from({ length: count }, (_, i) => readPhone(view, 12 + 10 * i));
      const extra = readPhone(view, 332);
      const flags = view.getUint8(6);
      const score = tpe.practiceScore?.() ?? NONE;
      return {
        decision: view.getUint8(4), variant: view.getUint8(7), phones,
        insertion: extra.error ? extra : null,
        flags: FLAGS.filter((_, bit) => flags >> bit & 1),
        qualityFlags: flags,
        wordMargin: view.getInt16(342, true), rivalMargin: view.getInt16(344, true),
        speechMs: view.getUint16(346, true),
        practiceScore: score === NONE ? null : score,
        matchedPhones: tpe.matchedPhones ? tpe.matchedPhones() >>> 0 : null,
        decisionReason: tpe.decisionReason?.() ?? 0,
        activityStartMs: tpe.activityStart?.(), activityEndMs: tpe.activityEnd?.(),
      };
  }
  function writePcm(part) {
    new Int16Array(tpe.memory.buffer, tpe.pcmBuffer(), tpe.pcmCapacity()).set(part);
  }
  return {
    capability: model ? "phoneme_assessment" : "template_similarity",
    version: readString(tpe.engineVersion?.()),
    assets: { engineSha256, lessonSha256, modelSha256 },
    begin: word => tpe.begin(word),
    feed(pcm) {
      const capacity = tpe.pcmCapacity();
      let endpoint = false;
      for (let at = 0; at < pcm.length; at += capacity) {
        const part = pcm.subarray(at, at + capacity);
        writePcm(part);
        const status = tpe.feed(part.length);
        if (status < 0) throw new Error(`录音处理失败（${-status}）`);
        endpoint = status === 1 || endpoint;
      }
      return endpoint;
    },
    end(truncated = false) {
      if (truncated) tpe.noteTruncated?.();
      return readResult(tpe.end());
    },
    arm: (word, automatic) => tpe.captureArm(word, automatic),
    captureFeed(pcm) {
      writePcm(pcm);
      return tpe.captureFeed(pcm.length);
    },
    captureStop: reason => tpe.captureStop(reason),
    captureResult() {
      const result = readResult(tpe.captureResult());
      if (!result) return null;
      return {
        result, stopReason: tpe.captureReason(), onsetSamples: tpe.captureOnset(),
        prerollSamples: tpe.capturePreroll(),
        pcm: new Int16Array(tpe.memory.buffer, tpe.capturePcm(), tpe.captureSamples()).slice(),
      };
    },
    cancel: () => tpe.cancel(),
  };
}

export function requestMicrophone() {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("请通过 HTTPS 或本机 localhost 打开页面");
  return navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  });
}

export function stopTracks(stream) {
  stream?.getTracks().forEach(track => track.stop());
}

export function microphoneError(error) {
  if (error.name === "NotAllowedError") return "麦克风权限被拒绝，请在浏览器中允许后重试";
  if (error.name === "NotFoundError") return "未找到麦克风";
  return `无法使用麦克风：${error.message}`;
}

export async function loadWorklet(context) {
  const url = URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" }));
  try {
    await context.audioWorklet.addModule(url);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function decodeFile(file) {
  const context = new OfflineAudioContext(1, RATE, RATE);
  const audio = await context.decodeAudioData(await file.arrayBuffer());
  const mono = new OfflineAudioContext(1, audio.length, RATE);
  const source = mono.createBufferSource();
  source.buffer = audio;
  source.connect(mono.destination);
  source.start();
  return toPcm((await mono.startRendering()).getChannelData(0));
}

export async function createAssessor(card) {
  const $ = id => document.getElementById(id);
  const stateText = $("assess-state"), table = $("assess-phones"), fileInput = $("assess-file");
  const enableMic = $("assess-mic");
  const keepAudio = $("assess-keep-audio"), saveAudio = $("assess-save-audio"), saveLog = $("assess-save-log");
  keepAudio.checked = false;
  const setState = text => { stateText.textContent = text; };
  let engine;
  try {
    engine = await loadEngine();
  } catch (error) {
    setState(`发音评价不可用：${error.message}`);
    fileInput.disabled = enableMic.disabled = keepAudio.disabled = true;
    return { select() {}, listen() { card.listenStop(); }, judge() { card.verdict(5, 0); }, hush() {}, last: null };
  }
  const kind = engine.capability === "phoneme_assessment" ? "音素评价" : "模板相似度";
  const ready = `就绪 · 离线${kind}`;
  let take = null, word = null, injected = null, revision = 0, checkingMic = false;
  let lastPcm = null, diagnostic = null;

  function show(result, elapsed, fedMs) {
    const rows = result.phones.map(p => {
      const row = document.createElement("tr");
      if (result.decision === 1 && (p.error === 1 || p.error === 2)) row.className = "wrong";
      row.innerHTML = "<td></td><td></td><td></td><td></td>";
      const cells = row.children;
      cells[0].textContent = p.expected;
      const matched = result.matchedPhones === null ? Boolean(p.observed) : Boolean(result.matchedPhones & (1 << p.index));
      cells[1].textContent = result.qualityFlags ? "—" : p.error ? ERRORS[p.error] : matched ? "✓" : "证据不足";
      cells[2].textContent = result.decision === 1 && p.error === 1 ? p.observed : "";
      cells[3].textContent = (p.margin / 256).toFixed(2);
      return row;
    });
    if (result.decision === 1 && result.insertion) {
      const row = document.createElement("tr");
      row.className = "wrong";
      row.innerHTML = "<td>—</td><td>多读</td><td></td><td></td>";
      row.children[2].textContent = result.insertion.observed;
      rows.splice(result.insertion.index, 0, row);
    }
    table.replaceChildren(...rows);
    const notes = [result.practiceScore === null ? VERDICT_TEXT[result.decision] : "练习合格", ...result.flags];
    if (result.practiceScore !== null) notes.push(`练习分 ${result.practiceScore}/100`);
    if (result.decision === 2 && !result.qualityFlags) notes.push("音素证据不足");
    notes.push(`判定 ${elapsed.toFixed(1)} ms`, `录音期间处理 ${fedMs.toFixed(1)} ms`, kind);
    setState(notes.join(" · "));
  }

  function clearResult() {
    api.last = null;
    lastPcm = diagnostic = null;
    saveAudio.disabled = saveLog.disabled = true;
    table.replaceChildren();
  }

  function finishTake() {
    const finished = take;
    take = null;
    if (finished?.node) finished.node.port.close();
    stopTracks(finished?.stream);
    finished?.context?.close().catch(() => {});
    if (finished?.source === "microphone") setCapturing(false);
    enableMic.disabled = checkingMic;
    fileInput.disabled = word === null;
    keepAudio.disabled = false;
    return finished;
  }

  const api = {
    last: null,
    capability: engine.capability,
    inject(pcm) { injected = pcm; },
    select(target) {
      if (word === target) return;
      word = target;
      revision++;
      injected = null;
      fileInput.disabled = Boolean(take) || target === null;
      if (api.last) { clearResult(); setState(ready); }
    },
    async listen(target) {
      revision++;
      clearResult();
      const source = injected ? "file" : "microphone";
      const current = { word: target, source, samples: 0, fedMs: 0, endpoint: false };
      if (source === "microphone" && keepAudio.checked) current.pcm = new Int16Array(DIAGNOSTIC_SAMPLES);
      take = current;
      enableMic.disabled = true;
      fileInput.disabled = true;
      keepAudio.disabled = true;
      const fail = message => {
        if (take !== current) return;
        current.error = message;
        card.listenStop();
      };
      current.begun = engine.begin(target) === 0;
      if (!current.begun) { fail("这个单词不在课包里"); return; }

      const accept = pcm => {
        if (take !== current || !pcm.length) return;
        const t = performance.now();
        try {
          const endpoint = engine.feed(pcm);
          if (!current.samples) setState("正在听…");
          if (current.pcm && current.samples < current.pcm.length) {
            current.pcm.set(pcm.subarray(0, current.pcm.length - current.samples), current.samples);
          }
          current.samples += pcm.length;
          current.fedMs += performance.now() - t;
          if (endpoint) {
            current.endpoint = true;
            card.listenStop();
          }
        } catch (error) {
          fail(error.message);
        }
      };
      if (injected) {
        const pcm = injected;
        injected = null;
        accept(pcm);
        card.listenStop();
        return;
      }
      try {
        setState("正在连接麦克风…");
        setCapturing(true);
        const context = current.context = new AudioContext({ sampleRate: RATE });
        const streamReady = requestMicrophone().then(stream => {
          if (take === current) current.stream = stream;
          else stopTracks(stream);
        });
        await Promise.all([streamReady, context.resume(), loadWorklet(context)]);
        if (take !== current) return;

        const node = current.node = new AudioWorkletNode(context, "pad-capture", {
          channelCount: 1, channelCountMode: "explicit",
        });
        node.port.onmessage = event => accept(toPcm(event.data));
        node.onprocessorerror = () => fail("麦克风采集已中断，请重试");
        const track = current.stream.getAudioTracks()[0];
        if (!track || track.readyState === "ended") { fail("麦克风已断开"); return; }
        const { sampleRate, channelCount, echoCancellation, noiseSuppression, autoGainControl } = track.getSettings();
        current.input = { sampleRate, channelCount, echoCancellation, noiseSuppression, autoGainControl };
        track.addEventListener("ended", () => fail("麦克风已断开"), { once: true });
        context.createMediaStreamSource(current.stream).connect(node).connect(context.destination);
      } catch (error) {
        fail(microphoneError(error));
      }
    },
    judge() {
      const finished = finishTake();
      if (!finished) { card.verdict(5, 0); return; }
      if (finished.error || !finished.samples) {
        if (finished.begun) engine.cancel();
        setState(finished.error ?? "麦克风尚未采到声音，请重新开始");
        card.verdict(5, 0);
        return;
      }
      const t = performance.now();
      const result = engine.end();
      const elapsed = performance.now() - t;
      if (!result) { setState("评价引擎未返回结果，请重试"); card.verdict(5, 0); return; }
      // The card underlines phones of the reference pronunciation, so only that variant maps.
      let wrong = 0;
      if (result.decision === 1 && result.variant === 0) {
        result.phones.forEach(p => { if (p.error === 1 || p.error === 2) wrong |= 1 << p.index; });
      }
      api.last = { ...result, decisionName: DECISIONS[result.decision], word: finished.word, wrong, elapsed };
      lastPcm = finished.pcm?.subarray(0, finished.samples) ?? null;
      diagnostic = {
        schemaVersion: 1, time: new Date().toISOString(), target: card.wordName(finished.word),
        source: finished.source, input: finished.input, sampleRate: RATE, samples: finished.samples,
        wavSamples: lastPcm?.length ?? 0, automaticEndpoint: finished.endpoint, processingMs: finished.fedMs,
        capability: engine.capability, assets: engine.assets, result: api.last,
      };
      saveLog.disabled = false;
      saveAudio.disabled = !lastPcm;
      show(result, elapsed, finished.fedMs);
      card.verdict(3 + result.decision, wrong);
    },
    hush() {
      if (finishTake()?.begun) engine.cancel();
      revision++;
      injected = null;
      clearResult();
      setState("已取消");
    },
  };

  keepAudio.addEventListener("change", () => {
    if (keepAudio.checked) return;
    lastPcm = null;
    if (diagnostic) diagnostic.wavSamples = 0;
    saveAudio.disabled = true;
  });
  saveAudio.addEventListener("click", () => {
    if (lastPcm) download(`pad-${diagnostic.target}.wav`, [wav(lastPcm)], "audio/wav");
  });
  saveLog.addEventListener("click", () => {
    if (diagnostic) download(`pad-${diagnostic.target}.json`, [JSON.stringify(diagnostic, null, 2)], "application/json");
  });

  enableMic.addEventListener("click", async () => {
    const waiting = "等待麦克风授权…";
    checkingMic = enableMic.disabled = true;
    setState(waiting);
    try {
      stopTracks(await requestMicrophone());
      if (stateText.textContent === waiting) setState("麦克风已授权，可以开始跟读");
    } catch (error) {
      if (stateText.textContent === waiting) setState(microphoneError(error));
    } finally {
      checkingMic = false;
      enableMic.disabled = Boolean(take);
    }
  });
  fileInput.addEventListener("change", async () => {
    const file = fileInput.files[0];
    fileInput.value = "";
    if (!file) return;
    if (take) return;
    const request = ++revision;
    injected = null;
    clearResult();
    try {
      const pcm = await decodeFile(file);
      if (request !== revision) return;
      api.inject(pcm);
      if (card.listen) card.listen();
      else setState("已载入录音，按住 OK 开始评测");
    } catch (error) {
      if (request === revision) setState(`无法读取这段录音：${error.message}`);
    }
  });
  window.addEventListener("pagehide", () => { if (take) api.hush(); });
  setState(ready);
  return api;
}
