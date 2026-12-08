Offline English whole-word verifier, intelligibility-v2.

decoder.mjs and soundswallower.web.wasm come from the published soundswallower 0.6.3 npm archive. The wrapper uses native Blob and skips the optional LDA transform, which this model does not use. See DECODER-LICENSE.txt.
https://github.com/ReadAlongs/SoundSwallower

Wideband 16 kHz en-us PTM acoustic weights are from the Debian pocketsphinx-en-us package. feat_params.json carries its feat.params settings. See MODEL-LICENSE.txt.
https://packages.debian.org/pocketsphinx-en-us

dict.txt contains the test vocabulary and its contrast words, selected from the CMU dictionary in SoundSwallower. Missing entries are filled from the lesson pronunciations. See DICTIONARY-LICENSE.txt.
https://github.com/cmusphinx/cmudict
