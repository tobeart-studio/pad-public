// Store the small PCM WAVs directly in a standard ZIP. No network or compression worker.
const utf8 = new TextEncoder();
const crcTable = Uint32Array.from({length: 256}, (_, byte) => {
  let crc = byte;
  for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  return crc >>> 0;
});

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}

function zip(files, created) {
  const contents = [], directory = [];
  let offset = 0, directorySize = 0;
  const date = ((created.getFullYear() - 1980) << 9) | ((created.getMonth() + 1) << 5) | created.getDate();
  const time = (created.getHours() << 11) | (created.getMinutes() << 5) | (created.getSeconds() >>> 1);
  for (const [path, data] of files) {
    const name = utf8.encode(path);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8 names, stored uncompressed
    local.setUint16(10, time, true);
    local.setUint16(12, date, true);
    local.setUint32(14, crc32(data), true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, name.length, true);
    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true);
    // The common fields, from version-needed through extra-field length.
    new Uint8Array(central.buffer, 6, 26).set(new Uint8Array(local.buffer, 4, 26));
    central.setUint32(42, offset, true);
    contents.push(local.buffer, name, data);
    directory.push(central.buffer, name);
    offset += 30 + name.length + data.length;
    directorySize += 46 + name.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, directorySize, true);
  end.setUint32(16, offset, true);
  return new Blob([...contents, ...directory, end.buffer], {type: 'application/zip'});
}

export function testPack(report, recordings) {
  const json = value => utf8.encode(JSON.stringify(value, null, 2) + '\n');
  const folder = 'round-' + report.id;
  // A restored round can predate engine versioning. Describe the recorded assets.
  const note = [
    report.engineVersion ? '算法内核 TPE ' + report.engineVersion : '算法内核版本未记录',
    '评分规则 ' + (report.scoringVersion ?? '未记录'),
    '内核 SHA-256 ' + (report.assets?.engineSha256 ?? '未记录'),
    '整词识别 SHA-256 ' + (report.assets?.lexicalSha256 ?? '未记录'),
  ].join('\n') + '\n';
  const files = [[folder + '.json', json(report)], ['VERSION.txt', utf8.encode(note)]];
  for (const take of report.attempts) {
    const stem = String(take.roundPosition).padStart(4, '0') + '-' + take.target;
    files.push([folder + '/' + stem + '.json', json(take)]);
    for (const name of [take.audioFile, take.windowAudioFile]) {
      if (name) files.push([folder + '/' + name, recordings.get(name)]);
    }
  }
  return zip(files, new Date(report.startedAt));
}
