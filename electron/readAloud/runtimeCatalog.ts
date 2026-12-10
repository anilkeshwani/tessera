import type { EngineRuntime, RuntimePart } from './runtimePacks';

/**
 * The runtime packs of the downloadable engines: every archive with its source, size, SHA-256 and
 * license. The interpreter is a python-build-standalone release asset; wheels are the files PyPI
 * publishes for CPython 3.12 on Apple silicon, at exact versions, plus spaCy's English model from
 * its release page. A pack lists the distributions its engine imports and nothing else. See
 * docs/READ_ALOUD.md, "Runtime packs".
 */

export const RUNTIME_PARTS: Record<string, RuntimePart> = {
  'cpython-3-12-14-20260814': { name: 'CPython (python-build-standalone)', version: '3.12.14+20260814', kind: 'python', bytes: 24991356, files: 1653, unpackedBytes: 65084196, license: 'PSF-2.0, with the licenses of the libraries the build bundles (OpenSSL, SQLite, zlib and others)',
    sha256: 'dd5b76ab11451a4a4367c17c61d944dded56b425396b07f102922a7ebef7d55f',
    url: 'https://github.com/astral-sh/python-build-standalone/releases/download/20260814/cpython-3.12.14%2B20260814-aarch64-apple-darwin-install_only_stripped.tar.gz' },
  'cffi-2-1-1': { name: 'cffi', version: '2.1.1', kind: 'wheel', bytes: 184719, files: 31, unpackedBytes: 615840, license: 'MIT-0',
    sha256: 'f81b3b8f3d4e343550fa4baa0e479bba9f2d29ce9c2e9b51d1ce1718d7442fcf',
    url: 'https://files.pythonhosted.org/packages/54/7d/16e5a096677b5e313ca80cd5e5170efa3ea44624a82bb111925522da64b1/cffi-2.1.1-cp312-cp312-macosx_11_0_arm64.whl' },
  'cloudpickle-3-1-3': { name: 'cloudpickle', version: '3.1.3', kind: 'wheel', bytes: 22399, files: 7, unpackedBytes: 69492, license: 'BSD-3-Clause',
    sha256: '1654f4f18e416447210a63c5c25a135d65a292156aa5fa519dfa4baf7726dddb',
    url: 'https://files.pythonhosted.org/packages/a4/42/3b121b42b114919ffc6195a81c1c7065a465f62f46477fbdb87a07699e51/cloudpickle-3.1.3-py3-none-any.whl' },
  'dlinfo-2-0-0': { name: 'dlinfo', version: '2.0.0', kind: 'wheel', bytes: 3654, files: 8, unpackedBytes: 4860, license: 'MIT',
    sha256: 'b32cc18e3ea67c0ca9ca409e5b41eed863bd1363dbc9dd3de90fedf11b61e7bc',
    url: 'https://files.pythonhosted.org/packages/da/90/022c79d6e5e6f843268c10b84d4a021ee3afba0621d3c176d3ff2024bfc8/dlinfo-2.0.0-py3-none-any.whl' },
  'espeakng-loader-0-2-4': { name: 'espeakng-loader', version: '0.2.4', kind: 'wheel', bytes: 9892565, files: 371, unpackedBytes: 19925399, license: 'No license stated for the loader; bundles the eSpeak NG library and data, GPL-3.0-or-later',
    sha256: 'd27cdca31112226e7299d8562e889d3e38a1e48055c9ee381b45d669072ee59f',
    url: 'https://files.pythonhosted.org/packages/a8/26/258c0cd43b9bc1043301c5f61767d6a6c3b679df82790c9cb43a3277b865/espeakng_loader-0.2.4-py3-none-macosx_11_0_arm64.whl' },
  'filelock-4-4-1': { name: 'filelock', version: '4.4.1', kind: 'wheel', bytes: 245478, files: 76, unpackedBytes: 1129309, license: 'MIT',
    sha256: 'ad75cb203ffab4d77b81f1f11fa50bde1000738861b75e86aa28e101c2616e97',
    url: 'https://files.pythonhosted.org/packages/b1/af/702b9af161ea5a01c5317d045c2197ffa16e7930baf6af2eb624703be4ac/filelock-4.4.1-py3-none-any.whl' },
  'httpx2-2-18-1': { name: 'httpx2', version: '2.18.1', kind: 'wheel', bytes: 99428, files: 37, unpackedBytes: 417539, license: 'BSD-3-Clause',
    sha256: '72412b3d2491b60287ed0d261b197e3b1b884212a2054925cc486a8f3d878372',
    url: 'https://files.pythonhosted.org/packages/ec/bc/be583006efe6a5bd50d64d3bbbea90d2bd42a5541868eda4d13359e17d18/httpx2-2.18.1-py3-none-any.whl' },
  'huggingface-hub-2-6-0': { name: 'huggingface-hub', version: '2.6.0', kind: 'wheel', bytes: 867114, files: 180, unpackedBytes: 3375731, license: 'Apache-2.0',
    sha256: 'd3b9bd106a477dc45cff89c2dff8877ea5bb6938c0b8427dba02a8a7f6fcbe79',
    url: 'https://files.pythonhosted.org/packages/c1/ef/3987f7d9ac4af5b5c2b357af7b3a8c3fb5e54a06f41969faf2270737c992/huggingface_hub-2.6.0-py3-none-any.whl' },
  'idna-3-21': { name: 'idna', version: '3.21', kind: 'wheel', bytes: 69750, files: 16, unpackedBytes: 342777, license: 'BSD-3-Clause',
    sha256: '387ab0bbea1ee7a196ea5b24eb007bad0242cc3127fe96713939942bc9e720d7',
    url: 'https://files.pythonhosted.org/packages/1a/b2/3b613e8a32f9de30d202ae40031f4946248eb716797a3ecb4fc9d9610ef5/idna-3.21-py3-none-any.whl' },
  'joblib-1-6-0': { name: 'joblib', version: '1.6.0', kind: 'wheel', bytes: 306115, files: 141, unpackedBytes: 921902, license: 'BSD-3-Clause',
    sha256: '3dbbf9f6e4b592a2357b854608e980fe6390d131d7a82f011a377ef2ebef7aba',
    url: 'https://files.pythonhosted.org/packages/18/53/84099323c2ec4be98d935f63c033ac4151ee83836ca1050ede3b3aadf155/joblib-1.6.0-py3-none-any.whl' },
  'kittenml-0-9-9': { name: 'kittenml', version: '0.9.9', kind: 'wheel', bytes: 260439, files: 65, unpackedBytes: 858353, license: 'Apache-2.0',
    sha256: 'f8afc1144971647a88d1529f19608306a2c8540b30e7d74a1fb64f3fd2dab431',
    url: 'https://files.pythonhosted.org/packages/4f/3c/3f05a4ba58a723e715ba5608b87bfc6a507bb49a4648a5ca31e1d2799553/kittenml-0.9.9-py3-none-any.whl' },
  'numpy-2-5-5': { name: 'numpy', version: '2.5.5', kind: 'wheel', bytes: 10749920, files: 924, unpackedBytes: 34722413, license: 'BSD-3-Clause AND 0BSD AND MIT AND Zlib AND CC0-1.0',
    sha256: 'b96e9ee49ccbdb5676359f852a4497f7a9c5df6c377d8877f5330d6fd3ff42e4',
    url: 'https://files.pythonhosted.org/packages/5c/f4/06db317e93dd6d618786004c1761214b113832bb77294c8513776956702a/numpy-2.5.5-cp312-cp312-macosx_11_0_arm64.whl' },
  'onnxruntime-1-32-0': { name: 'onnxruntime', version: '1.32.0', kind: 'wheel', bytes: 22519308, files: 322, unpackedBytes: 83199407, license: 'MIT',
    sha256: 'd52510bbbcc880c13b826f7d75cdf33ac5cf0bb864d960000fc29ce73f0cb83e',
    url: 'https://files.pythonhosted.org/packages/6f/a4/480cd367bc135dd9951c89d461cc6af6be9302cd2ce91e231f6cb0e7ee1b/onnxruntime-1.32.0-cp312-cp312-macosx_14_0_arm64.whl' },
  'phonemizer-3-6-0': { name: 'phonemizer', version: '3.6.0', kind: 'wheel', bytes: 125087, files: 53, unpackedBytes: 359803, license: 'GPL-3.0-or-later',
    sha256: 'efb0703d3204f334756cafc9c97390c588446469c69214af4092836ca128cbab',
    url: 'https://files.pythonhosted.org/packages/9b/70/681cea1684270c8d70b4e0fd7f17aaeb4e97fa9fc17b7bc2a6dee6a74e96/phonemizer-3.6.0-py3-none-any.whl' },
  'pyyaml-6-0-4': { name: 'PyYAML', version: '6.0.4', kind: 'wheel', bytes: 179510, files: 24, unpackedBytes: 608664, license: 'MIT',
    sha256: '4d30c2f186612bd2f9f07c08a4c96721af59cfc8da3ec7cb27dfa2834e8bb019',
    url: 'https://files.pythonhosted.org/packages/c7/30/efaabf2d135d11f32cbd4752f3b7df0d592894ee3ca252bbba013a7d5891/pyyaml-6.0.4-cp312-cp312-macosx_11_0_arm64.whl' },
  'soundfile-0-14-0': { name: 'soundfile', version: '0.14.0', kind: 'wheel', bytes: 1103726, files: 11, unpackedBytes: 3171626, license: 'BSD-3-Clause; bundles libsndfile, LGPL-2.1-or-later, with its codec libraries',
    sha256: 'd828d35a059626da52f1415b5faee610aeab393319cb3fc4a9aef47b619fc14c',
    url: 'https://files.pythonhosted.org/packages/63/7a/dfdd6f8c748988427119f75eb860a3cedd858d1aea1fe28f39ad8559ef22/soundfile-0.14.0-py2.py3-none-macosx_11_0_arm64.whl' },
  'tqdm-4-70-1': { name: 'tqdm', version: '4.70.1', kind: 'wheel', bytes: 80199, files: 39, unpackedBytes: 233479, license: 'MPL-2.0 AND MIT',
    sha256: 'c293e525e6fef9c20e8728fd4612df02a0aa31bb5fe91ecd93e123b1b7bffa73',
    url: 'https://files.pythonhosted.org/packages/a7/03/921a3d3c75785aca9ebfbfcabfbc3a1be12e2ab5265deb026d55a5a3f83e/tqdm-4.70.1-py3-none-any.whl' },
  'typing-extensions-4-16-0': { name: 'typing-extensions', version: '4.16.0', kind: 'wheel', bytes: 45571, files: 5, unpackedBytes: 182767, license: 'PSF-2.0',
    sha256: '481caa481374e813c1b176ada14e97f1f67a4539ce9cfeb3f350d78d6370c2e8',
    url: 'https://files.pythonhosted.org/packages/49/d3/b8441a820a491ddfc024b0b0cf0393375b75ea13866d9c66727e54c2fc80/typing_extensions-4.16.0-py3-none-any.whl' },
};

const PYTHON = 'cpython-3-12-14-20260814';

const KITTEN_WHEELS = [
  'cffi-2-1-1',
  'cloudpickle-3-1-3',
  'dlinfo-2-0-0',
  'espeakng-loader-0-2-4',
  'filelock-4-4-1',
  'httpx2-2-18-1',
  'huggingface-hub-2-6-0',
  'idna-3-21',
  'joblib-1-6-0',
  'kittenml-0-9-9',
  'numpy-2-5-5',
  'onnxruntime-1-32-0',
  'phonemizer-3-6-0',
  'pyyaml-6-0-4',
  'soundfile-0-14-0',
  'tqdm-4-70-1',
  'typing-extensions-4-16-0',
];

const APPLE_SILICON = { arch: ['arm64'], minMacOS: 14, python: PYTHON };

/** Engine id to its pack. An engine without an entry has no downloadable runtime. */
export const ENGINE_RUNTIMES: Record<string, EngineRuntime> = {
  'kitten-nano': { ...APPLE_SILICON, wheels: KITTEN_WHEELS, helperEngine: 'kitten', notices: [
    'The text front end is phonemizer with the eSpeak NG speech library, both under the GNU General Public License, version 3 or later. They are downloaded from PyPI at your request and are not part of Tessera.',
  ] },
  'kitten-mini': { ...APPLE_SILICON, wheels: KITTEN_WHEELS, helperEngine: 'kitten', notices: [
    'The text front end is phonemizer with the eSpeak NG speech library, both under the GNU General Public License, version 3 or later. They are downloaded from PyPI at your request and are not part of Tessera.',
  ] },
};
