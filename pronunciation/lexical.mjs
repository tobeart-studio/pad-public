// The same unprompted search is used for every question, including offline replay.
export async function loadLexical(words, base = new URL("lexical/", import.meta.url)) {
  const {default: create} = await import(new URL("decoder.mjs", base).href);
  const code = await fetch(new URL("soundswallower.web.wasm", base));
  if (!code.ok) throw new Error("整词识别引擎加载失败");
  const module = await create({wasmBinary: new Uint8Array(await code.arrayBuffer())});
  const decoder = new module.Decoder({
    hmm: base.href.replace(/\/$/, ""), dict: new URL("dict.txt", base).href,
    fdict: new URL("noisedict.txt", base).href, samprate: 16000, loglevel: "ERROR",
  });
  await decoder.initialize();
  const vocabulary = new Set(words.flatMap(word => [word.text, ...Object.keys(word.contrasts)]));
  decoder.set_grammar("#JSGF V1.0; grammar vocabulary; public <word> = " + [...vocabulary].join(" | ") + ";");
  function decode(samples) {
    decoder.start();
    decoder.process_audio(samples, false, true);
    decoder.stop();
    return decoder.get_text().trim();
  }
  return pcm => {
    const samples = Float32Array.from(pcm, sample => sample / 32768);
    const wordsAtRates = [decode(samples)];
    // Small changes in speaking rate and pitch can move an isolated word across a decision boundary.
    for (const rate of [0.92, 1.08]) {
      const adjusted = new Float32Array(Math.floor(samples.length / rate));
      for (let i = 0; i < adjusted.length; ++i) {
        const position = i * rate, left = Math.floor(position), fraction = position - left;
        adjusted[i] = samples[left] * (1 - fraction) + (samples[left + 1] ?? 0) * fraction;
      }
      wordsAtRates.push(decode(adjusted));
    }
    return wordsAtRates;
  };
}

export function reviewWord(word, result, heard) {
  if (result.qualityFlags || !result.phones.length) return result;
  const [original, slower] = heard;
  const review = {...result, recognizedWord: original, lexicalReadings: heard, phonemeDecision: result.decision};
  const near = spelling => Object.hasOwn(word.contrasts, spelling);
  const votes = heard.filter(spelling => spelling === word.text).length;
  const {wordMargin, rivalMargin} = result;
  const strongPhonemes = rivalMargin >= 100 && wordMargin >= -500;
  // When a close rival explains the phones better, require a sustained word and
  // corroboration across all rates if that rival already fits the audio very well.
  const disputed = rivalMargin < -100;
  const stable = votes >= 2 && !heard.some(near) && (!disputed ||
    (result.speechMs >= 220 && (votes === 3 || wordMargin - rivalMargin < -120)));
  if (original === word.text && result.decision !== 0 && wordMargin >= -900 && rivalMargin >= -450 &&
      (strongPhonemes || stable)) {
    review.decision = 0;
    review.decisionReason = 7;
    review.practiceScore = 70 + Math.round(18 * Math.max(0, 1 + wordMargin / 900));
  } else if (result.decision === 0 && near(original) && original === slower && rivalMargin < 80) {
    review.decision = 2;
    review.decisionReason = 8;
    review.practiceScore = null;
  }
  return review;
}
