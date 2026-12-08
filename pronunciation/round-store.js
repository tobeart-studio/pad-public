// A transaction commits the new attempt, its audio and the matching report together.
export function openRoundStore() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("pad-pronunciation-rounds", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("reports", {keyPath: "id"});
      request.result.createObjectStore("audio");
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

function completed(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error ?? new Error("录音保存被中断"));
  });
}

export function checkpoint(db, report, recordings) {
  const tx = db.transaction(["reports", "audio"], "readwrite");
  const done = completed(tx);
  const reports = tx.objectStore("reports");
  const previous = reports.get(report.id);
  const attempts = report.attempts.slice();
  previous.onsuccess = () => {
    // If an earlier transaction failed, include every missing take in this commit.
    for (const entry of attempts.slice(previous.result?.attempts.length ?? 0)) {
      for (const name of [entry.audioFile, entry.windowAudioFile].filter(Boolean)) {
        tx.objectStore("audio").put(recordings.get(name), [report.id, name]);
      }
    }
  };
  reports.put(report);
  return done;
}

function read(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function savedReports(db) {
  const reports = await read(db.transaction("reports").objectStore("reports").getAll());
  return reports.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export async function savedAudio(db, report) {
  const audio = db.transaction("audio").objectStore("audio");
  const names = report.attempts.flatMap(entry => [entry.audioFile, entry.windowAudioFile]).filter(Boolean);
  return new Map(await Promise.all(names.map(async name => {
    const value = await read(audio.get([report.id, name]));
    if (!value) throw new Error("本地备份缺少 " + name);
    return [name, value];
  })));
}

export function forgetRound(db, report) {
  const tx = db.transaction(["reports", "audio"], "readwrite");
  const done = completed(tx);
  tx.objectStore("reports").delete(report.id);
  tx.objectStore("audio").delete(IDBKeyRange.bound([report.id], [report.id, []]));
  return done;
}
