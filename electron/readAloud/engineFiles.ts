import type { ModelFile } from '../../src/features/readAloud/engines/types';

/**
 * The model files of the downloadable engines, kept in the main process so the renderer never
 * carries the list. Every file comes from the model maker's repository on Hugging Face at a pinned
 * revision, or from the maker's release on PyPI, with its size and SHA-256. Only the files the engine reads are listed. See
 * docs/READ_ALOUD.md, "Downloadable engines".
 */

/** One folder of an engine's files: a repository at a revision. The files are `[path, bytes, sha256]`. */
export interface EngineFolder {
  /** Folder name under the engine's model folder; the helper expects this name. */
  dir: string;
  /** Hugging Face repository, as `owner/name`, or the package name with `pypi`. */
  repo: string;
  revision: string;
  files: [path: string, bytes: number, sha256: string][];
  /**
   * For a release on PyPI in place of a Hugging Face repository: the hash path of its file
   * (`ab/cd/<60 hex>`), which pins the content. `repo` and `revision` then name the package and its version.
   */
  pypi?: string;
  /** Tests only: a loopback server in place of Hugging Face. */
  baseUrl?: string;
}

export interface DownloadableEngine {
  /** Mac processor types the engine runs on. */
  arch: string[];
  /**
   * The engine runs in the app window on WebAssembly (`engines/registry.ts`), so it needs no helper
   * and no lab folder. The main process serves its verified files to the window; see `modelFile` in `ipc.ts`.
   */
  renderer?: boolean;
  /**
   * The runtime seam for the other engines. No Python runtime ships with the app, so a downloaded
   * engine runs with the environment and helper of the first of these voice lab engines that a chosen lab folder offers.
   */
  runsWith: string[];
  /**
   * The page where each user accepts the model's terms before Hugging Face serves the files. The
   * download then sends the user's saved Hugging Face token; see `hfToken.ts`.
   */
  gated?: string;
  /** The first folder is the one a voice lab helper gets as `--model-dir`. */
  folders: EngineFolder[];
}

export const folderUrl = (f: EngineFolder) => (f.pypi ? `https://pypi.org/project/${f.repo}/${f.revision}/` : `https://huggingface.co/${f.repo}/tree/${f.revision}`);

/** The declared files of an engine, named `<folder>/<path>` inside its model folder. */
export function engineFiles(engine: DownloadableEngine): ModelFile[] {
  return engine.folders.flatMap((f) => f.files.map(([file, bytes, sha256]) => ({
    name: `${f.dir}/${file}`,
    url: f.pypi ? `https://files.pythonhosted.org/packages/${f.pypi}/${file}` : `${f.baseUrl ?? 'https://huggingface.co'}/${f.repo}/resolve/${f.revision}/${file}`,
    bytes,
    sha256,
  })));
}

export const NEUTTS_WHEEL = 'neutts-2.1.0-py3-none-macosx_11_0_arm64.whl';

export const DOWNLOADABLE_ENGINES: Record<string, DownloadableEngine> = {
  phonon: {
    arch: ['arm64', 'x64'],
    renderer: true,
    runsWith: [],
    folders: [
      {
        dir: 'phonon-31m-en',
        repo: 'gradium/phonon-31m-en',
        revision: '0a1604157a6c659480e779361a61f809451d0d49',
        files: [
          ['LICENSE', 11357, 'c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4'],
          ['config.json', 4634, 'b5d0f88353638370d94035b7d73d7d6577c0554d78f8d7ecfd40490aae39ae85'],
          ['default-voice.safetensors', 256136, 'dc537478eaadc1a5257fcda2e3501ab81e14c111a5d95a5838f350db2afd0f1a'],
          ['model.q8.gguf', 64512352, 'a7d9aad2cd6dc66473f24a08bc6d2939030ef4d751ef82349361fbef3272dbae'],
          ['tokenizer.json', 277967, '691a00068fa7b989f2f3e5ae5daa2d1a5bb319f2d5360deafcfb19a8bb6e7936'],
        ],
      },
      {
        dir: 'phonon-voices',
        repo: 'gradium/phonon-voices',
        revision: '0ee17205f254b5abc43b266c8a0f215565c352f7',
        files: [
          ['voices.jsonl', 33407, '874f34998ce581b94f2b8912aa015639f52b5fd62eba3ba11e1b64dcaed7d802'],
          ['voices/0zLApsZfVLLNaEGl.safetensors', 256136, 'dc1341c8937af5534e6bbcc5c0fc5e7c10312229b59061228074f93683fe2261'],
          ['voices/40QrMVgAxFiUnP9f.safetensors', 256136, '0de1098d1051686a138d068e83ff09deb5053328bc74ec9541a1fdb90bfc24da'],
          ['voices/4SZHfMpw-p46Ywgs.safetensors', 256136, '6b3da6e2d796a20c51af892c482bd6509fb88267a221aff83c870843dee2a123'],
          ['voices/6PWnV0Nq4wu7RVBT.safetensors', 256136, '56494ee67d533ad227ff0dfd0b1c13ff5aa91f1ad6e596e66c2986ba3005e844'],
          ['voices/GgfEkEJtxZR7gnpy.safetensors', 256136, 'eb3cd47418349e618408c16bea7153988b3ad04b41a6033039dd474a9a4dcd23'],
          ['voices/JOW0vchyswkQUMDS.safetensors', 256136, 'cc9ac1107b0ffce282374a19beb7bfa95847724e6b7afbac991b4ae4277d5e6d'],
          ['voices/LMDIYE0Oa377Qh6Z.safetensors', 256136, '45c582673cb20edb04ddcca2b5a8865ddfb0a82599efadb269021e87d20fbdd4'],
          ['voices/NIWIOv5vTi5eRMj8.safetensors', 256136, '444378eb06b7c492b86e8fc7d13e4db1a3c0cf3e68891a960bf6f0a41a13ef35'],
          ['voices/NbpkqMVS3CJeq2j8.safetensors', 256136, '97c7f8c253413574406ab80dd23f49c3ebb2517163b00a9bf86b9c4cf43e7e23'],
          ['voices/X6NceqF285Gr04gb.safetensors', 256136, '4de75497fff3030168e8aa6dca23ffeb332b1bc8c25d0bf3507ceadac953ae9c'],
          ['voices/YyKcxPG7iIgS3jsK.safetensors', 256136, '3169d74b47a54d1eb15e4c243f56393abe9fe90c7e1c308ecf96ee67618b152a'],
          ['voices/Zn7g6NxLqXlJb7Qi.safetensors', 256136, 'baea0ea9506f3237a5ebfc61afb7c72dbd189c5603b199ef42fbb00dbda379e0'],
          ['voices/_6Aslh2DxfmnRLmP.safetensors', 256136, 'beae9e4030efce0a935fcb0f807dc0784d598bcaa87ad4aacb047436b1eaa411'],
          ['voices/bXwrkHhURL1VFJdG.safetensors', 256136, 'a879938aa9a2df0a8220bdadef88137929f71e887bd91e7db205bd5fa11661d2'],
          ['voices/d9XCyhjo4JhkHF1d.safetensors', 256136, 'eab20e4f159b48cfbc01b1885804e24f681f80e7a64f909182763a4e3361bee8'],
          ['voices/dME3IWyZBvmh1n1q.safetensors', 256136, '09ab315c7f4b72b4d71e66cb756184cedfb1f14d222d096e115bf95bfe7b29dc'],
          ['voices/gDT1nz7Ie36ZhL-C.safetensors', 256136, '1980ab3c35fa98a25b5f3b5e643fd852e14ca8a12a4a26b06aaf1abf2a8c68b1'],
          ['voices/gfP44RlHwr2kEwk7.safetensors', 256136, 'bcc207a73b7885e45b49ab633d3377a10158292e3a7cef9cd6764ad107f1cb9b'],
          ['voices/m9MxpY6IUGXtWp76.safetensors', 256136, 'a906ebf17e43fded12b3d6bd077abb2df33bc86eff51c1beeb82e5d416527db3'],
          ['voices/nGzMHMPAWGaJFHOo.safetensors', 256136, 'a0c3dcb91b2247eca56536be9ae8e8becc1c807b1136c5fe101552d6a155b24a'],
          ['voices/qIxlZ7Ei8KvWlyQH.safetensors', 256136, '6e04b84d3ae8751b22bca0a4f63936f9cb648f4f2182b2d0788071ea1c0b68a1'],
          ['voices/uem82D50GRv2Dwma.safetensors', 256136, 'd41a8f01d6e33450f1ce062d332914da10beee99e585dab531750706f187c48a'],
          ['voices/vjFyp2BcCyTlUmYb.safetensors', 256136, '958ea94da14f46dd48c7f64adac11ed2ad2aa45f7ccd165dfebab5272664402e'],
          ['voices/y9bQqIDnyxwqK01t.safetensors', 256136, '21eade9d83b2e66b9364e1b6cd999a3a6704c000a71f27f34e05ace5cdfd58bb'],
          ['voices/zUCxzrOrugTSis03.safetensors', 256136, 'ff1d0735b8b45710462b1d1f846da040f970c6eb62c7c2f36dbfb8e5bde74f1e'],
        ],
      },
    ],
  },
  'neutts-mini': {
    arch: ['arm64'],
    // Its own helper runs it: see `neuttsHost.ts`.
    runsWith: [],
    gated: 'https://huggingface.co/neuphonic/neutts-mini-1',
    folders: [
      {
        dir: 'model',
        repo: 'neuphonic/neutts-mini-1',
        revision: '63e0677cc343cc022d7ed74c61530c768868de39',
        files: [
          ['LICENSE', 11078, 'bd94b97b12bd2f5f70a2d54b51e74a4a9cc057f18684f51492b51f2a8fef2fe9'],
          ['neutts-backbone-q8_0.gguf', 54083840, '03385d49ed39ff33cb560cb996b4d687c2bd504d9f9cc4bc1e829ee6deb7c119'],
          ['neutts-decoder-q8_0.gguf', 24452704, '3d08dd4dc9ba827b15aa14dc6e3f84bf5fee78d72f4e70ceb204090025bdc72d'],
        ],
      },
      {
        // The maker's Python package, used as an archive: it holds the engine library, the text data and the voices.
        dir: 'runtime',
        repo: 'neutts',
        revision: '2.1.0',
        pypi: 'e6/22/67c2cf8aa8804a9f613148eb25e2c89fae3fc2065f83087689a903ace57d',
        files: [
          [NEUTTS_WHEEL, 10864596, 'db99aa1ba974dfe898a57bd8793dee80a1e4dd4c4c0a1d87296bb3bff03327ff'],
        ],
      },
    ],
  },
  "kitten-nano": {
    arch: ['arm64'],
    runsWith: ['light-kitten-nano'],
    folders: [
      {
        dir: 'kitten-tts-nano-0.8-int8',
        repo: 'KittenML/kitten-tts-nano-0.8-int8',
        revision: '84781d74e29ee25217551556398b42f80593a813',
        files: [
          ['config.json', 688, 'b66006ccbeccd4de5fc3c9272059c47f5725df7215fd889785c03602652fab64'],
          ['kitten_tts_nano_v0_8.onnx', 24369971, 'f7b0afcbee92870b32b8e0276d855b954dc25470c9f051b376ac7eee537c76fc'],
          ['voices.npz', 3278902, '8aa7cee235abb0739cb51e6559685f65a4dacd95568833d05699b1633f519b3f'],
        ],
      },
    ],
  },
  "kitten-mini": {
    arch: ['arm64'],
    runsWith: ['light-kitten-mini'],
    folders: [
      {
        dir: 'kitten-tts-mini-0.8',
        repo: 'KittenML/kitten-tts-mini-0.8',
        revision: 'c02725660cea441db4c383af69f1f26f5cd00947',
        files: [
          ['config.json', 470, '6b160bc9b19e24ecb21e84bc14f8a7da21fdf47ec72d42450bc5cf514b61804a'],
          ['kitten_tts_mini_v0_8.onnx', 78268016, '0f5bbae4fc4800c98dbc544a87ecfa79510de2fb8222db30d12e5bfe9177df91'],
          ['voices.npz', 3278902, '40ad2638952b77b7b2f30127e2608e169fc69dd256b53bd8aaa3409a33193c42'],
        ],
      },
    ],
  },
  kokoro: {
    arch: ['arm64'],
    runsWith: ['light-kokoro'],
    folders: [
      {
        dir: 'kokoro-82m-onnx',
        repo: 'onnx-community/Kokoro-82M-v1.0-ONNX',
        revision: '1939ad2a8e416c0acfeecc08a694d14ef25f2231',
        files: [
          ['onnx/model.onnx', 325532232, '8fbea51ea711f2af382e88c833d9e288c6dc82ce5e98421ea61c058ce21a34cb'],
          ['tokenizer.json', 3497, '77a02c8e164413299b4b4c403b14f8e0e1c1b727db4d46a09d6327b861060a34'],
          ['voices/af_alloy.bin', 522240, 'c4a6b876047fd7fb472edf4ebd63cfac7c3b958a7cae7c106e8f038ca6308c45'],
          ['voices/af_aoede.bin', 522240, '4a004c33430762e2461eedb2013fad808ef4ab3121f5300f554476caf58d8361'],
          ['voices/af_bella.bin', 522240, 'f69d836209b78eb8c66e75e3cda491e26ea838a3674257e9d4e5703cbaf55c8b'],
          ['voices/af_heart.bin', 522240, 'd583ccff3cdca2f7fae535cb998ac07e9fcb90f09737b9a41fa2734ec44a8f0b'],
          ['voices/af_jessica.bin', 522240, 'a240a5e3c15b43563d6e923bdca8ef5613a23471d9b77653694012435df23bd8'],
          ['voices/af_kore.bin', 522240, '9be5221b6a941c04b561959b8ff0b06e809444dcc4ab7e75a7b23606f691819e'],
          ['voices/af_nicole.bin', 522240, 'cd2191ab31b914ed7b318416b0e4440fdf392ddad9106a060819aa600a64f59a'],
          ['voices/af_nova.bin', 522240, '18778272caa0d0eebaea251c35fd635f038434f9eee5e691d02a174bd328414f'],
          ['voices/af_river.bin', 522240, '00a2bcf82b1d86e8f19902ede58c65ccf6c0e43b44b7d74fad54e5d8933c9c30'],
          ['voices/af_sarah.bin', 522240, '4409fbc125afabacc615d94db5398d847006a737b0247d6892b7a9a0007a2f0a'],
          ['voices/af_sky.bin', 522240, '4435255c9744f3f31659e0d714ab7689bf65d9e77ec1cce060f083912614f0b9'],
          ['voices/am_adam.bin', 522240, '162b035ed91cfc48b6046982184c645f72edcdd1b82843347f605d7bf7b15716'],
          ['voices/am_echo.bin', 522240, '3968b92c3c4cd1c4416dbded36c13eaa388a90d5788d02a13e4d781f5f8cf3c3'],
          ['voices/am_eric.bin', 522240, 'e8b5be17edd1e3636901ce7598baafe2dc8dd8ff707a0c23bf9e461add7e2832'],
          ['voices/am_fenrir.bin', 522240, 'c27989f741f7ee34d273a39d8a595cc0837d35f5ced9a29b7cc162614616df43'],
          ['voices/am_liam.bin', 522240, '52403be32fd047c6a44517cb0bcd6b134f2a18baa73e70ef41651e0eab921ade'],
          ['voices/am_michael.bin', 522240, '1d1f21dd8da39c30705cd4c75d039d265e9bc4a2a93ed09bc9e1b1225eb95ba1'],
          ['voices/am_onyx.bin', 522240, 'da5d135b424164916d75a68ffb4c2abce3d7d5ccc82dd1ee6cf447ce286145e6'],
          ['voices/am_puck.bin', 522240, 'fcf73c989033e9233e0b98713eca600c8c74dcc1614b37009d5450ff4a2274a0'],
          ['voices/am_santa.bin', 522240, '61150cf726ab6c5ed7a99f90a304f91f5a72c00c592e89ec94e5df11c319227a'],
          ['voices/bf_alice.bin', 522240, '08afa6ba24da61ea5e8efa139e5aadc938d83f0a6da5a900adaf763ac1da5573'],
          ['voices/bf_emma.bin', 522240, '669fe0647f9dd04fcab92f1439a40eeb4c8b4ab1f82e4996fe3d918ce4a63b73'],
          ['voices/bf_isabella.bin', 522240, '3754352c4aaa46d17f27654ab7518d65b62ad6163a0f55a5f4330c2da2c4e94f'],
          ['voices/bf_lily.bin', 522240, '5e0ee32ebe64a467124976b14e69590746f1c4ce41a12b587a50c862edfea335'],
          ['voices/bm_daniel.bin', 522240, '6b3194bbceffb746733cbc22c8f593dd44e401a71d53895a2dca891bc595a1e8'],
          ['voices/bm_fable.bin', 522240, 'f889083196807b4adb15e9204252165f503b8d33d3982e681c52443c49d798f1'],
          ['voices/bm_george.bin', 522240, 'c4b235a4c1f2cd3b939fed08b899ce9385638b763f7b73a59616c4fc9bd6c9bc'],
          ['voices/bm_lewis.bin', 522240, 'b8f671cef828c30e66fdf0b0756a76bba58f6bb3398cbbf27058642acbcedb97'],
        ],
      },
    ],
  },
  pocket: {
    arch: ['arm64'],
    runsWith: ['light-pocket'],
    folders: [
      {
        dir: 'pocket-tts-without-voice-cloning',
        repo: 'kyutai/pocket-tts-without-voice-cloning',
        revision: 'a7056f505a4a8ca72d8b5fb1440071d6f1a35739',
        files: [
          ['languages/english/embeddings/alba.safetensors', 6244152, '5850f417028fb2bf6de31e5e395e56ee7a21ac0e52ef31aebd4a6a2847d72e9c'],
          ['languages/english/embeddings/anna.safetensors', 7620408, '626a19a37e3cbf5cac1e6893748c3f0dd2081b26b1ce787ae0deb42cb1ddb7f6'],
          ['languages/english/embeddings/azelma.safetensors', 7178040, '3073cbb90cd659fbfe15aa38449ddd4588c6d6c1a1de64fa36422bbb95f96b4e'],
          ['languages/english/embeddings/bill_boerst.safetensors', 6539064, 'a4510681c5ca6ac978b9fee83fc8a0d6569f7627b380caab0c5d23c53e4c0607'],
          ['languages/english/embeddings/caro_davy.safetensors', 5064504, '90309a130521328aa79f33b5ccc6008ba26163f621967455c0ed5c7b9e2854fd'],
          ['languages/english/embeddings/charles.safetensors', 6195000, '007c66f069aa3a564139974e5d4e1e1902ae95d91e76963bee64f4309a75cf8f'],
          ['languages/english/embeddings/daan.safetensors', 3884848, '7e9ecbae4bb8ec35e0b7ae2f29fa3e1791c53d6435c2033bce63c490ba0cdc18'],
          ['languages/english/embeddings/eponine.safetensors', 6932280, 'ea923ff050147966af1c7ebd0978fd16f099ead813dfcd1fd2f927d709307f50'],
          ['languages/english/embeddings/estelle.safetensors', 7571256, '20c008682e0ffff57fc642fa8c61f711b1789bd0f42c50d0d0c5e55ae09fbc67'],
          ['languages/english/embeddings/eve.safetensors', 6145848, '4444e6c2671a068ce385bba95fa6dd079e6432e51979ad1bfccd48d618363412'],
          ['languages/english/embeddings/fantine.safetensors', 6440760, '2c3cde0d2324a9bf4d77dc28f9bfb9fe78e8e1f8c29a412f035fb4855b09fda3'],
          ['languages/english/embeddings/george.safetensors', 5900088, '566330f66e20f95efd4fbea1e399e26dd84cf8e3ab1606e0114604e473dbc9fd'],
          ['languages/english/embeddings/jane.safetensors', 7325496, 'f802b7b0ce91578dc5448e1cdf4827695e64a34cc6b2f95989dc335082522887'],
          ['languages/english/embeddings/javert.safetensors', 6145848, '2bfe465c053195e9650cbdee889de3c941971ced3f2c69f71ad3e91cde202948'],
          ['languages/english/embeddings/marius.safetensors', 6244152, '05621a1fa88bfe110063dd6fd206d0262891e374a36a04edc309317e961f14c9'],
          ['languages/english/embeddings/mary.safetensors', 5949240, 'fc75f7c7cefa8c0b1957ac564037dfaac053dd067ceeffff27982f87314b5a35'],
          ['languages/english/embeddings/michael.safetensors', 7128888, '9f6538650ed3b664ab847d05244f51f04db22ce7ea00e2b285f51d91d6308ce0'],
          ['languages/english/embeddings/paul.safetensors', 6833976, '940ebd4c051aec0a9f7802f5ba36f3265be68029f5ae01c4b1322d50cfb4e03d'],
          ['languages/english/embeddings/peter_yearsley.safetensors', 3639088, 'f0eb3f23bb8e2ce5203a27ee4369ebeba07eda564cecebd84ccbdb4d9507cbca'],
          ['languages/english/embeddings/stuart_bell.safetensors', 5064504, '5f1131db588c711127179a65f9eaaeb23b1ff0f5d460352e066c447858abdeb8'],
          ['languages/english/embeddings/vera.safetensors', 6686520, 'fe136ebb9c88b65803e73ab8fc04fcc7faaa5aa790559bdab3d2382826eea44a'],
          ['languages/english/model.safetensors', 219029196, '4c56cbd171c63e8a26ea61f5d48b8a0cd8f3c51f4652c0ab9a19bfcced8c931d'],
          ['languages/english/tokenizer.json', 245020, 'f498428e1eafee50492f7be13dc9bfafcfc12e508cd0eb1b01c92ecd5d8c6687'],
        ],
      },
    ],
  },
  supertonic: {
    arch: ['arm64'],
    runsWith: ['light-supertonic'],
    folders: [
      {
        dir: 'supertonic-3',
        repo: 'Supertone/supertonic-3',
        revision: '3cadd1ee6394adea1bd021217a0e650ede09a323',
        files: [
          ['LICENSE', 15007, '0d944a9110fed9a9602d60e0423a272903e7bd21ab060490774efc77c2275e9f'],
          ['onnx/duration_predictor.onnx', 3700147, 'c3eb91414d5ff8a7a239b7fe9e34e7e2bf8a8140d8375ffb14718b1c639325db'],
          ['onnx/text_encoder.onnx', 36416150, 'c7befd5ea8c3119769e8a6c1486c4edc6a3bc8365c67621c881bbb774b9902ff'],
          ['onnx/tts.json', 8253, '42078d3aef1cd43ab43021f3c54f47d2d75ceb4e75f627f118890128b06a0d09'],
          ['onnx/unicode_indexer.json', 277676, '9bf7346e43883a81f8645c81224f786d43c5b57f3641f6e7671a7d6c493cb24f'],
          ['onnx/vector_estimator.onnx', 256534781, '883ac868ea0275ef0e991524dc64f16b3c0376efd7c320af6b53f5b780d7c61c'],
          ['onnx/vocoder.onnx', 101424195, '085de76dd8e8d5836d6ca66826601f615939218f90e519f70ee8a36ed2a4c4ba'],
          ['voice_styles/F1.json', 292046, 'bbdec6ee00231c2c742ad05483df5334cab3b52fda3ba38e6a07059c4563dbc2'],
          ['voice_styles/F2.json', 292423, '7c722c6a72707b1a77f035d67f0d1351ba187738e06f7683e8c72b1df3477fc6'],
          ['voice_styles/F3.json', 290794, '12f6ef2573baa2defa1128069cb59f203e3ab67c92af77b42df8a0e3a2f7c6ab'],
          ['voice_styles/F4.json', 291808, 'c2fa764c1225a76dfc3e2c73e8aa4f70d9ee48793860eb34c295fff01c2e032b'],
          ['voice_styles/F5.json', 291479, '45966e73316415626cf41a7d1c6f3b4c70dbc1ba2bee5c1978ef0ce33244fc8d'],
          ['voice_styles/M1.json', 291748, 'e35604687f5d23694b8e91593a93eec0e4eca6c0b02bb8ed69139ab2ea6b0a5b'],
          ['voice_styles/M2.json', 292055, 'b76cbf62bac707c710cf0ae5aba5e31eea1a6339a9734bfae33ab98499534a50'],
          ['voice_styles/M3.json', 290198, 'ea1ac35ccb91b0d7ecad533a2fbd0eec10c91513d8951e3b25fbba99954e159b'],
          ['voice_styles/M4.json', 291522, 'ca8eefad4fcd989c9379032ff3e50738adc547eeb5e221b82593a6d7b3bac303'],
          ['voice_styles/M5.json', 291469, 'dd22b92740314321f8ae11c5e87f8dd60d060f15dd3a632b5adf77f471f77af2'],
        ],
      },
    ],
  },
};
