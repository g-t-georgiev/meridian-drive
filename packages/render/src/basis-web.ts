/**
 * The Basis Universal transcoder in the browser: Binomial's WebAssembly build from the `three`
 * package (Apache-2.0; credited in DATA_SOURCES.md). Vite emits both files as assets, fetched
 * only when the first KTX2 texture loads (about 58 KB of script and 527 KB of WebAssembly).
 *
 * Kept out of the package's main entry: the `?url` imports need a bundler.
 */
import transcoderScriptUrl from 'three/examples/jsm/libs/basis/basis_transcoder.js?url';
import transcoderWasmUrl from 'three/examples/jsm/libs/basis/basis_transcoder.wasm?url';
import { ktx2Decoder, startBasis, type BasisFactory, type BasisModule } from './ktx2.ts';
import { registerTextureDecoder } from './textures.ts';

declare global {
  // The transcoder is a classic script that defines this global.
  var BASIS: BasisFactory | undefined;
}

async function loadScript(url: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = url;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`could not load the Basis transcoder (${url})`));
    document.head.append(script);
  });
}

/** Loads and starts the transcoder. */
export async function loadBasisTranscoder(): Promise<BasisModule> {
  const [wasm] = await Promise.all([
    fetch(transcoderWasmUrl).then((r) => {
      if (!r.ok) throw new Error(`could not load the Basis transcoder (${transcoderWasmUrl}: ${r.status})`);
      return r.arrayBuffer();
    }),
    globalThis.BASIS ? undefined : loadScript(transcoderScriptUrl),
  ]);
  if (!globalThis.BASIS) throw new Error('the Basis transcoder script defined no BASIS');
  return startBasis(globalThis.BASIS, wasm);
}

let registered = false;

/** Lets glTF files carry KTX2 textures (`KHR_texture_basisu`). Call once at start-up. */
export function enableKtx2(): void {
  if (registered) return;
  registered = true;
  registerTextureDecoder(ktx2Decoder(loadBasisTranscoder));
}
