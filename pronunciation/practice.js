import { loadLexical, reviewWord } from "./lexical.mjs";
import { testPack } from "./test-pack.js";
import { checkpoint, forgetRound, openRoundStore, savedAudio, savedReports } from "./round-store.js";
import {
  decodeFile, loadEngine, loadWorklet, microphoneError, requestMicrophone, stopTracks, toPcm, wav,
} from "./assess.js";

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const tester = params.get("mode") !== "diagnostics";
document.body.dataset.view = tester ? "tester" : "diagnostics";
const passport = params.get("board") === "passport";
const profile = passport ? "ai-passport" : "e-ink4-plus";
const reportKey = `pad:pronunciation:last-round:${profile}`;
const verdicts = ["合格", "明显偏差", "未能确定"];
const decisions = ["PASS", "RETRY", "UNCERTAIN"];
const reasons = ["none", "audio_quality", "word_margin", "confirmed_edit", "vowel", "consonant", "pass", "whole_word_match", "competing_word"];
const endReasons = ["manual", "endpoint", "no_speech", "limit", "cancelled", "input_error"];
const errors = ["", "替换", "漏读", "多读", "证据不足"];
const table = $("evidence");
const status = $("status");
const selector = $("word");
const manual = $("assess");
const random = $("random");
let engine, recognize, words, index = 0, microphone, active, round, session, busy = false, nextTimer;
let orderIndex = 0, generation = 0, report, localCollector = false;
let db, lessonId, scoringVersion, engineVersion;
document.body.dataset.board = passport ? "passport" : "eink";
const boardLinks = document.querySelectorAll("nav a");
boardLinks[passport ? 1 : 0].setAttribute("aria-current", "page");
if (!tester) boardLinks.forEach(link => { link.search += "&mode=diagnostics"; });

function updateControls() {
  selector.disabled = $("prev").disabled = $("next").disabled = Boolean(round);
  manual.disabled = Boolean(round) || (busy && !active);
  random.disabled = busy && !active && !round;
  $("authorize").disabled = Boolean(round || active || busy);
  $("file").disabled = Boolean(round || active || busy);
  $("session").disabled = Boolean(round || active || busy);
  $("save-round-audio").disabled = Boolean(round);
  $("record-pack").disabled = Boolean(round && !round.recordings) || (!round && (busy || Boolean(active)));
  $("record-pack").textContent = round?.recordings ? "提前结束" : "开始测试";

  manual.textContent = passport ? "按住跟读" : active ? "结束录音" : "开始录音";
  random.textContent = round ? "结束随机连读" : "开始随机连读";
}

function showWord(next) {
  index = (next + words.length) % words.length;
  const word = words[index];
  selector.value = String(index);
  $("target").textContent = word.text;
  $("ipa").textContent = `/${word.ipa}/`;
  $("meaning").textContent = word.zh;
  $("position").textContent = round ? `${tester ? "第 " : "随机连读 · "}${orderIndex + 1} / ${round.order.length}${tester ? " 词" : ""}`
    : `${index + 1} / ${words.length}`;
  table.hidden = true;
  status.textContent = round ? "准备中…" : tester ? "允许麦克风，按提示依次读词，完成后自动下载。" : "就绪";
  if (!tester) {
    params.set("word", word.text);
    history.replaceState(null, "", `?${params}`);
  }
}

function gradeRecording(word, pcm, result) {
  if (result.qualityFlags || !result.phones.length) return result;
  try {
    return reviewWord(word, result, recognize(pcm));
  } catch (error) {
    console.error("整词识别未完成", error);
    return {...result, lexicalStatus: "unavailable", phonemeDecision: result.decision};
  }
}

function display(result) {
  const notes = [verdicts[result.decision], ...result.flags];
  if (result.practiceScore !== null) notes.push(`练习分 ${result.practiceScore}/100`);
  if (result.decision === 2 && !result.qualityFlags) notes.push("音素证据不足");
  status.textContent = notes.join(" · ");
  const rows = result.phones.map(phone => {
    const row = document.createElement("tr");
    const hit = result.matchedPhones & (1 << phone.index);
    for (const text of [phone.expected, result.qualityFlags ? "—" : errors[phone.error] || (hit ? "✓" : "证据不足"),
      result.decision === 1 && phone.error === 1 ? phone.observed : "", (phone.margin / 256).toFixed(2)]) {
      row.insertCell().textContent = text;
    }
    return row;
  });
  if (result.decision === 1 && result.insertion) {
    const row = document.createElement("tr");
    for (const value of ["—", "多读", result.insertion.observed, "—"]) row.insertCell().textContent = value;
    rows.splice(result.insertion.index, 0, row);
  }
  table.tBodies[0].replaceChildren(...rows);
  table.hidden = !rows.length;
}

function summarize(attempts) {
  let passed = 0, retry = 0, uncertain = 0, streak = 0, best = 0, points = 0, scored = 0;
  for (const {result} of attempts) {
    if (result.practiceScore !== null) { points += result.practiceScore; ++scored; }
    if (result.decision === 0) {
      ++passed;
      best = Math.max(best, ++streak);
    } else {
      streak = 0;
      if (result.decision === 1) ++retry;
      else ++uncertain;
    }
  }
  const completed = attempts.length;
  const average = (total, count) => count ? Math.round(total * 10 / count) / 10 : null;
  return {completed, passed, retry, uncertain, streak, best, scored, score: average(points, scored),
    passRate: average(passed * 100, completed), gradedPassRate: average(passed * 100, passed + retry)};
}

function takeText(take) {
  const r = take.result;
  const verdict = take.stopReason === "no_speech" ? "未录到" :
    r.qualityFlags ? r.flags.join("、") : verdicts[r.decision];
  return `${take.target} · ${verdict} · ${r.practiceScore === null ? "无分" : r.practiceScore + " 分"}`;
}

function renderReport(current) {
  const {completed, passed, retry, uncertain, streak, best, score} = current.summary;
  const gradedRate = passed + retry ? Math.round(1000 * passed / (passed + retry)) / 10 : null;
  if (tester) {
    $("tester-progress").max = current.order.length;
    $("tester-progress").value = completed;
    $("tester-count").textContent = `${completed} / ${current.order.length}`;
    $("tester-passed").textContent = `${passed} 词`;
    $("tester-score").textContent = score === null ? "—" : `${score} 分`;
    $("tester-scored").textContent = `${current.summary.scored} 词有分 · ${uncertain} 词未判定`;
    const last = current.attempts.at(-1);
    $("tester-latest").textContent = last ? `上一词 ${takeText(last)}` : "首词待评";
    const details = $("tester-details");
    details.hidden = current.state === "active" || !completed;
    if (!details.hidden) details.replaceChildren(...current.attempts.map(take => {
      const li = document.createElement("li"); li.textContent = takeText(take); return li;
    }));
  }
  const latest = current.attempts.at(-1);
  const live = round?.report === current;
  $("round-report").hidden = false;
  $("round-state").textContent = live ? "本轮联测" : {
    completed: "联测结果", stopped: "联测已提前结束", interrupted: "联测中断", active: "上次未完成的联测",
  }[current.state];
  $("round-progress").max = current.order.length;
  $("round-progress").value = completed;
  $("round-count").textContent = `${completed} / ${current.order.length}`;
  $("round-latest").textContent = latest
    ? `刚读完 ${latest.target} · ${latest.result.practiceScore === null ? "无练习分" : `${latest.result.practiceScore} / 100`} · ${verdicts[latest.result.decision]}`
    : live ? "首词待评" : "没有已评单词";
  $("round-score-label").textContent = live ? "当前得分" : "最终得分";
  $("round-rate-label").textContent = "已判定词合格率";
  $("round-score").textContent = score === null ? "—" : `${score} / 100`;
  $("round-rate").textContent = gradedRate === null ? "—" : `${gradedRate}%`;
  $("round-streak").textContent = `${streak} 次`;
  $("round-best").textContent = `${best} 次`;
  $("round-breakdown").textContent = `合格 ${passed} · 明显偏差 ${retry} · 未能确定 ${uncertain}`;
  $("download-round").disabled = live && !completed;
  renderAudioStatus(current);
}

function renderAudioStatus(current) {
  const counts = current.attempts.reduce((counts, take) => {
    counts[take.audioStatus] = (counts[take.audioStatus] ?? 0) + 1;
    return counts;
  }, {});
  $("round-audio-status").textContent = current.saveAudio
    ? `本机 WAV ${counts.complete ?? 0} 段` + (counts.pending ? ` · 正在保存 ${counts.pending} 段` : "")
      + (counts.incomplete ? ` · 写入失败 ${counts.incomplete} 段` : "")
      + (counts.missing ? ` · 无音频 ${counts.missing} 次` : "")
    : "本轮未启用自动保存 WAV";
}

function storeReport(current, keepalive = false) {
  const revision = current.revision = (current.revision ?? 0) + 1;
  const body = JSON.stringify(current);
  let local = true;
  try { if (current === report) localStorage.setItem(reportKey, body); }
  catch { local = false; }
  if (!localCollector || current.testPack) {
    if (current === report) $("round-storage").textContent = local ? "判定记录已保存在此浏览器" : "可下载判定记录";
    return;
  }
  if (current === report) {
    $("round-storage").textContent = local ? "已保存到浏览器，正在写入本机日志" : "正在写入本机日志";
  }
  fetch("round-log", {method: "POST", headers: {"Content-Type": "application/json"}, body, keepalive})
    .then(response => {
      if (!response.ok) throw new Error(response.status);
      if (current === report && revision === current.revision) {
        $("round-storage").textContent = "已写入本机联测日志";
      }
    }).catch(() => {
      if (current === report && revision === current.revision) {
        $("round-storage").textContent = local ? "联测日志已保存在浏览器，可下载" : "日志无法自动保存，请下载备份";
      }
    });
}

function saveRoundAudio(current, entry, pcm) {
  if (!current.saveAudio) return;
  entry.audioStatus = pcm?.length ? "pending" : "missing";
  entry.audioFile = null;
  if (!pcm?.length) return;
  const name = `${String(entry.roundPosition).padStart(4, "0")}-${entry.target}.wav`;
  fetch(`round-audio/${current.id}/${name}`, {
    method: "POST", headers: {"Content-Type": "audio/wav"}, body: wav(pcm),
  }).then(response => {
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    entry.audioFile = name;
    entry.audioStatus = "complete";
  }).catch(error => {
    entry.audioStatus = "incomplete";
    entry.audioError = error.message;
  }).finally(() => {
    if (current === report) renderAudioStatus(current);
    storeReport(current);
  });
}

function setPackLink(link, current, recordings) {
  if (link.href) URL.revokeObjectURL(link.href);
  link.href = URL.createObjectURL(testPack(current, recordings));
  link.download = `pad-test-${current.id}.zip`;
  link.textContent = "保存测试包";
  link.hidden = false;
}

function backup(current, recordings) {
  if (!db || !recordings || !current.attempts.length) return;
  checkpoint(db, current, recordings).catch(() => {
    $("backup-state").textContent = "本机存储写入失败，请保持页面打开并保存测试包。";
  });
}

async function showBackups() {
  const box = $("past-rounds"), list = box.querySelector("ul");
  for (const current of await savedReports(db)) {
    if (current.state === "active") {
      current.state = "interrupted";
      current.endReason = "page_closed";
      current.endedAt = current.attempts.at(-1)?.recordedAt ?? current.startedAt;
    }
    const line = document.createElement("li"), prepare = document.createElement("button");
    const link = document.createElement("a"), remove = document.createElement("button");
    line.append(new Date(current.startedAt).toLocaleString() + ` · ${current.attempts.length}/${current.order.length} 词`);
    prepare.type = remove.type = "button"; prepare.textContent = "取回"; remove.textContent = "删除备份";
    link.hidden = true;
    prepare.onclick = async () => {
      try { setPackLink(link, current, await savedAudio(db, current)); prepare.hidden = true; link.click(); }
      catch { $("backup-state").textContent = "无法读取本机测试包。"; }
    };
    remove.onclick = async () => {
      if (!confirm("从此浏览器删除这份测试包备份？")) return;
      try {
        await forgetRound(db, current);
        if (link.href) URL.revokeObjectURL(link.href);
        line.remove(); box.hidden = !list.children.length;
      } catch { $("backup-state").textContent = "删除备份失败。"; }
    };
    line.append(prepare, link, remove); list.append(line);
  }
  box.hidden = !list.children.length;
}

function endRound(state, reason, keepalive = false) {
  const current = round?.report;
  if (!current) return;
  const recordings = round.recordings;
  round = null;
  current.state = state;
  current.endReason = reason;
  current.endedAt = new Date().toISOString();
  renderReport(current);
  storeReport(current, keepalive);
  backup(current, recordings);
  if (recordings && current.attempts.length && !keepalive) {
    const link = $("pack-download");
    setPackLink(link, current, recordings);
    if (tester) {
      document.body.dataset.phase = "done";
      $("title").textContent = state === "completed" ? "测试完成" : "测试已结束";
      const recorded = current.attempts.filter(take => take.audioStatus === "complete").length;
      status.textContent = `已录到 ${recorded} 条，请将 ZIP 发给测试负责人。`;
    }
    link.click();
  }
}

async function write(directory, name, data) {
  const file = await directory.getFileHandle(name, {create: true});
  const output = await file.createWritable();
  try {
    await output.write(data);
    await output.close();
  } catch (error) {
    await output.abort().catch(() => {});
    throw error;
  }
}

function save(take, captured, stopReason) {
  const recording = session;
  const word = words[take.index];
  const n = recording ? ++recording.count : null;
  const stem = `${String(n).padStart(4, "0")}-${word.text}`;
  const pcm = captured?.pcm;
  const result = captured?.result;
  const entry = {
    schemaVersion: 1, sessionId: recording?.id, takeId: n, source: "browser",
    profile, lessonId, scoringVersion, engineVersion, wordId: word.word_id, target: word.text, syllables: word.syllables,
    mode: take.automatic ? "random" : "manual", roundId: take.roundId, roundSeed: take.seed, roundPosition: take.position,
    recordedAt: take.recordedAt, timingMs: take.timing, stopReason, sampleRate: 16000, input: take.deviceInput,
    samples: pcm?.length ?? 0, audioStatus: recording ? pcm?.length ? "complete" : "missing" : "not_saved",
    audioFile: recording && pcm?.length ? `${stem}.wav` : null, assets: engine.assets,
    onsetSamples: captured?.onsetSamples, prerollSamples: captured?.prerollSamples,
    result: result ? {...result, decisionName: decisions[result.decision],
      decisionReasonName: reasons[result.decisionReason]} : null,
  };
  if (!recording) return entry;
  const diagnostic = {...entry};
  recording.pending = recording.pending.then(async () => {
    if (entry.audioFile) {
      try {
        await write(recording.directory, entry.audioFile, wav(pcm));
      } catch (error) {
        diagnostic.audioStatus = "incomplete";
        diagnostic.audioError = error.message;
      }
    }
    await write(recording.directory, `${stem}.json`, JSON.stringify(diagnostic, null, 2));
    if (session === recording) $("saved").textContent = `已保存 ${n} 条${diagnostic.audioError ? " · 音频写入失败" : ""}`;
  }).catch(error => {
    $("saved").textContent = `日志写入失败 · ${error.message}`;
  });
  return {...entry, audioStatus: entry.audioFile ? "diagnostic_session" : entry.audioStatus};
}

function closeMic() {
  const mic = microphone;
  microphone = null;
  if (!mic) return;
  mic.node?.port.close();
  stopTracks(mic.stream);
  mic.context.close().catch(() => {});
}

async function openMic() {
  if (microphone) return microphone.ready;
  const start = performance.now();
  const mic = { context: new AudioContext(), start };
  microphone = mic;
  const streamReady = requestMicrophone().then(stream => {
    if (microphone !== mic) { stopTracks(stream); throw new Error("已取消"); }
    mic.stream = stream;
  });
  mic.ready = (async () => {
    await Promise.all([mic.context.resume(), loadWorklet(mic.context), streamReady]);
    if (microphone !== mic) throw new Error("已取消");
    const node = mic.node = new AudioWorkletNode(mic.context, "pad-capture", {
      channelCount: 1, channelCountMode: "explicit",
    });
    mic.opened = performance.now();
    const first = new Promise(resolve => {
      node.port.onmessage = event => {
        if (microphone !== mic) return;
        if (mic.first === undefined) { mic.first = performance.now(); resolve(mic); }
        consume(toPcm(event.data));
      };
    });
    const lost = () => {
      if (microphone !== mic) return;
      if (active) finish(5);
      stopRound("input_error");
      closeMic();
      status.textContent = "麦克风连接已中断";
    };
    node.onprocessorerror = lost;
    mic.stream.getAudioTracks()[0]?.addEventListener("ended", lost, {once: true});
    mic.context.createMediaStreamSource(mic.stream).connect(node).connect(mic.context.destination);
    let watchdog;
    try {
      return await Promise.race([first, new Promise((_, reject) => {
        watchdog = setTimeout(() => reject(new Error("麦克风未提供音频")), 2500);
      })]);
    } finally { clearTimeout(watchdog); }
  })();
  return mic.ready;
}

function consume(pcm) {
  if (!active) return;
  if (active.timing.firstPcm === undefined) active.timing.firstPcm = performance.now() - active.ready;
  const state = engine.captureFeed(pcm);
  if (state === 2 && status.textContent !== "正在录音…") status.textContent = "正在录音…";
  if (state === 3) finish();
}

function finish(reason) {
  if (!active) return;
  const take = active;
  active = null;
  clearTimeout(take.watchdog);
  if (reason !== undefined) engine.captureStop(reason);
  const captured = engine.captureResult();
  take.timing.end = performance.now() - take.ready;
  if (captured && captured.stopReason !== 4) {
    captured.result = gradeRecording(words[take.index], captured.pcm, captured.result);
    if (tester) status.textContent = captured.pcm.length ? "已录制" : "未录到声音";
    else display(captured.result);
  }
  else status.textContent = "已取消";
  const entry = save(take, captured?.stopReason === 4 ? null : captured, endReasons[captured?.stopReason ?? reason ?? 4]);
  if (!round && !session) closeMic();
  updateControls();
  if (!round || !entry.result) return;
  const current = round.report;
  if (round.recordings) {
    const filename = String(entry.roundPosition).padStart(4, "0") + "-" + entry.target + ".wav";
    entry.sessionId = current.id;
    entry.takeId = entry.roundPosition;
    entry.audioFile = captured.pcm.length ? filename : null;
    entry.audioStatus = entry.audioFile ? "complete" : "missing";
    entry.windowAudioFile = null;
    if (entry.audioFile) {
      round.recordings.set(filename, new Uint8Array(wav(captured.pcm)));
      const start = entry.result.activityStartMs * 16, end = entry.result.activityEndMs * 16;
      if (0 <= start && start < end && end <= captured.pcm.length) {
        entry.windowAudioFile = "segments/" + filename;
        round.recordings.set(entry.windowAudioFile, new Uint8Array(wav(captured.pcm.subarray(start, end))));
      }
    }
  } else {
    saveRoundAudio(current, entry, captured.pcm);
  }
  current.attempts.push(entry);
  current.summary = summarize(current.attempts);
  backup(current, round.recordings);
  if (captured.stopReason === 5) return;
  if (++orderIndex === round.order.length) {
    endRound("completed", "all_words");
    closeMic();
    if (!tester) status.textContent += " · 本轮完成";
    updateControls();
  } else {
    renderReport(current);
    storeReport(current);
    nextTimer = setTimeout(() => {
      if (round) { showWord(round.order[orderIndex]); void arm(true); }
    }, 750);
  }
}

function stopRound(reason = "manual", keepalive = false) {
  ++generation;
  clearTimeout(nextTimer);
  finish(4);
  endRound(reason === "manual" ? "stopped" : "interrupted", reason, keepalive);
  if (tester && document.body.dataset.phase !== "done") document.body.dataset.phase = "ready";
  closeMic();
  busy = false;
  updateControls();
}

async function arm(automatic) {
  if (active || busy) return;
  const id = ++generation;
  const initiated = performance.now();
  busy = true;
  updateControls();
  status.textContent = microphone ? "准备中…" : "请允许浏览器使用麦克风…";
  try {
    const mic = await openMic();
    if (id !== generation) return;
    if (tester) document.body.dataset.phase = "reading";
    // Paint the selected word before accepting any PCM for it.
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    if (id !== generation || (automatic && !round)) return;
    const ready = performance.now();
    if (engine.arm(words[index].word_id, automatic)) throw new Error("课包无法评测该词");
    const {sampleRate, channelCount, noiseSuppression, echoCancellation, autoGainControl} =
      mic.stream.getAudioTracks()[0].getSettings();
    const take = { index, automatic, ready, seed: round?.report.seed, roundId: round?.report.id,
      position: round && orderIndex + 1,
      recordedAt: new Date().toISOString(),
      deviceInput: {sampleRate, channelCount, noiseSuppression, echoCancellation, autoGainControl},
      timing: { requestToReady: ready - initiated, micRequest: mic.start, micOpen: mic.opened - mic.start,
        streamFirstPcm: mic.first - mic.start, wordReady: ready } };
    active = take;
    take.watchdog = setTimeout(() => {
      if (active !== take) return;
      finish(5);
      stopRound("input_error");
      closeMic();
      status.textContent = "麦克风音频中断";
    }, 10500);
    status.textContent = tester ? "请读出这个词" : "可以读了";
  } catch (error) {
    if (id === generation) {
      stopRound("input_error");
      closeMic();
      status.textContent = microphoneError(error);
    }
  } finally {
    if (id === generation) { busy = false; updateControls(); }
  }
}

function releaseManual() {
  if (active) finish(0);
  else if (busy && !round) {
    stopRound();
    status.textContent = "松开时麦克风还未就绪，请重新按住";
  }
}

async function mount() {
  const response = await fetch("lesson.json");
  if (!response.ok) throw new Error(`课包词表 ${response.status}`);
  localCollector = ["localhost", "127.0.0.1"].includes(location.hostname)
    && response.headers.get("X-PAD-Local-Collector") === "1";
  $("save-round-audio").closest("label").hidden = !localCollector;
  ({words, lesson_id: lessonId, scoring_version: scoringVersion} = await response.json());
  const fingerprint = fetch("lexical.sha256").then(async response => {
    if (!response.ok) throw new Error("整词识别版本加载失败");
    return (await response.text()).trim();
  });
  const [phonemes, lexical, digest] = await Promise.all([loadEngine(), loadLexical(words), fingerprint]);
  engine = phonemes;
  recognize = lexical;
  engine.assets.lexicalSha256 = digest;
  engineVersion = engine.version;
  if (engineVersion && engine.assets.engineSha256) {
    engineVersion += `+${engine.assets.engineSha256.slice(0, 8)}.${digest.slice(0, 8)}`;
  }
  $("engine-version").textContent = engineVersion ? "算法内核 TPE " + engineVersion : "算法内核版本未记录";
  $("scoring-version").textContent = "评分 " + scoringVersion;
  if (engine.capability !== "phoneme_assessment") throw new Error("缺少离线音素模型");
  if (tester) {
    try { db = await openRoundStore(); await showBackups(); }
    catch { $("backup-state").textContent = "本机备份不可用，请保持页面打开并保存测试包。"; }
    offlineReady();
  }
  selector.replaceChildren(...words.map((w, i) => new Option(`${w.text} · ${w.zh}`, i)));
  $("instruction").textContent = passport ? "按住 OK 或 Enter，看到「可以读了」后读词，松开结束。" :
    "点开始录音，看到「可以读了」后读词。再点一次或停顿后结束。";
  const change = next => {
    if (round) return;
    ++generation;
    finish(4);
    busy = false;
    showWord(next);
    updateControls();
  };
  selector.addEventListener("change", () => change(Number(selector.value)));
  $("authorize").addEventListener("click", async () => {
    const id = ++generation;
    busy = true;
    updateControls();
    status.textContent = "等待麦克风授权…";
    try {
      await openMic();
      if (id === generation) status.textContent = "麦克风已就绪";
    } catch (error) {
      if (id === generation) status.textContent = microphoneError(error);
    } finally {
      if (id === generation) {
        closeMic();
        busy = false;
        updateControls();
      }
    }
  });
  $("prev").addEventListener("click", () => change(index - 1));
  $("next").addEventListener("click", () => change(index + 1));
  if (passport) {
    manual.textContent = "按住跟读";
    manual.addEventListener("pointerdown", event => {
      event.preventDefault(); manual.setPointerCapture(event.pointerId); void arm(false);
    });
    manual.addEventListener("pointerup", releaseManual);
    manual.addEventListener("pointercancel", () => { if (!round) stopRound(); });
    window.addEventListener("keydown", event => {
      if (tester) return;
      if (event.repeat || round || event.target.closest("button:not(#assess), input, select, summary, a")) return;
      if (event.key === "Enter") { event.preventDefault(); void arm(false); }
      if (event.key === "ArrowUp" || event.key === "ArrowDown") {
        event.preventDefault(); change(index + (event.key === "ArrowUp" ? -1 : 1));
      }
    });
    window.addEventListener("keyup", event => { if (!tester && event.key === "Enter" && !round && (active || busy)) releaseManual(); });
  } else {
    manual.addEventListener("click", () => active ? finish(0) : void arm(false));
  }
  function startRound(withPack) {
    finish(4);
    const seed = crypto.getRandomValues(new Uint32Array(1))[0] || 1;
    let state = seed;
    function shuffle(items) {
      for (let i = items.length; i > 1; --i) {
        state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
        const j = (state >>> 0) % i;
        [items[i - 1], items[j]] = [items[j], items[i - 1]];
      }
      return items;
    }
    const order = shuffle([8, 6, 6].flatMap((quota, group) => {
      const indices = words.flatMap((word, i) => word.syllables === group + 1 ? [i] : []);
      if (indices.length < quota) throw new Error("词库不足，无法抽取 20 词");
      return shuffle(indices).slice(0, quota);
    }));
    report = {
      schemaVersion: 1, id: crypto.randomUUID(), startedAt: new Date().toISOString(), source: "browser",
      profile, lessonId, scoringVersion, engineVersion, seed, order: order.map(i => words[i].text), state: "active", assets: engine.assets,
      attempts: [], summary: summarize([]), testPack: withPack, saveAudio: withPack || (localCollector && $("save-round-audio").checked),
    };
    round = {order, report, recordings: withPack ? new Map() : null};
    orderIndex = 0;
    $("round-storage").textContent = "每词评完后自动记录判定";
    renderReport(report);
    showWord(order[0]); void arm(true);
  }
  function toggleRound(withPack) {
    if (round) {
      stopRound();
      if (!tester || document.body.dataset.phase !== "done") status.textContent = "连读已结束";
    } else {
      startRound(withPack);
    }
  }
  random.addEventListener("click", () => toggleRound(false));
  $("record-pack").addEventListener("click", () => toggleRound(true));
  $("download-round").addEventListener("click", () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], {type: "application/json"}));
    const link = document.createElement("a");
    link.href = url;
    link.download = `round-${report.id}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  $("file").addEventListener("change", async event => {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file || round || active || busy) return;
    const id = ++generation;
    busy = true; updateControls();
    try {
      const pcm = await decodeFile(file);
      if (id !== generation) return;
      if (engine.begin(words[index].word_id)) throw new Error("课包无法评测该词");
      engine.feed(pcm);
      const result = engine.end(pcm.length >= 4 * 16000);
      if (!result) throw new Error("评价引擎未返回结果");
      display(gradeRecording(words[index], pcm, result));
    } catch (error) {
      engine.cancel();
      if (id === generation) status.textContent = `无法评测文件 · ${error.message}`;
    } finally {
      if (id === generation) { busy = false; updateControls(); }
    }
  });
  $("session").addEventListener("click", async () => {
    if (session) {
      await session.pending;
      session = null;
      closeMic();
      $("session").textContent = "开始保存会话";
      return;
    }
    try {
      const parent = await window.showDirectoryPicker({mode: "readwrite"});
      const id = crypto.randomUUID();
      const directory = await parent.getDirectoryHandle(`pad-${id}`, {create: true});
      session = { id, directory, count: 0, pending: Promise.resolve() };
      $("session").textContent = "结束保存会话";
      $("saved").textContent = "会话已开始";
    } catch (error) {
      if (error.name !== "AbortError") $("saved").textContent = window.showDirectoryPicker
        ? error.message : "此浏览器不支持选择本地保存文件夹";
    }
  });
  window.addEventListener("pagehide", () => stopRound("page_closed", true));
  window.addEventListener("blur", () => { if (!tester && passport && !round && (active || busy)) releaseManual(); });
  showWord(Math.max(0, words.findIndex(w => w.text === params.get("word"))));
  try {
    const saved = JSON.parse(localStorage.getItem(reportKey));
    if (!tester && saved?.schemaVersion === 1 && saved.profile === profile) {
      renderReport(saved);
      report = saved;
      $("round-storage").textContent = "已载入此浏览器最近一轮的联测日志";
    }
  } catch { /* Storage can be disabled. */ }
  $("settings").disabled = false;
  updateControls();
}

mount().catch(error => { status.textContent = `无法加载离线评测 · ${error.message}`; });

async function offlineReady() {
  const label = $("offline-state");
  label.textContent = "正在准备离线资源…";
  try {
    const registration = await navigator.serviceWorker.register("./sw.js");
    const worker = registration.installing;
    if (worker) await new Promise((resolve, reject) => {
      const check = () => {
        if (worker.state === "redundant") reject(new Error());
        if (worker.state === "installed" || worker.state === "activated") resolve();
      };
      worker.addEventListener("statechange", check); check();
    });
    await navigator.serviceWorker.ready;
    label.textContent = "离线可用";
  } catch { label.textContent = "离线缓存暂不可用，本次请保持页面打开。"; }
}
