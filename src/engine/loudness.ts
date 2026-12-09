// Loudness metering (EBU R128 / ITU-R BS.1770, simplified but faithful):
//  - K-weighting is done with two Web Audio biquads (high shelf + high pass)
//  - an AudioWorklet sums squared samples into 100 ms blocks
//  - momentary = last 400 ms, short-term = last 3 s, integrated = gated
//    average of 400 ms windows (75% overlap) with the -70 LUFS absolute gate
//    and the -10 LU relative gate.

/** Loudness of a mean-square power (summed over channels) in LUFS. */
export const lufs = (power: number) => (power > 1e-12 ? -0.691 + 10 * Math.log10(power) : -Infinity);

/** Mean of the last n 100 ms blocks (or of all of them if there are fewer). */
export function windowPower(blocks: number[], n: number): number {
  if (!blocks.length) return 0;
  const k = Math.min(n, blocks.length);
  let s = 0;
  for (let i = blocks.length - k; i < blocks.length; i++) s += blocks[i];
  return s / k;
}

/** Gated integrated loudness from 100 ms block powers. */
export function integratedLoudness(blocks: number[]): number {
  if (blocks.length < 4) return -Infinity;
  const win: number[] = [];
  for (let i = 3; i < blocks.length; i++) win.push((blocks[i] + blocks[i - 1] + blocks[i - 2] + blocks[i - 3]) / 4);
  const abs = win.filter((p) => lufs(p) > -70);
  if (!abs.length) return -Infinity;
  const rel = lufs(abs.reduce((a, b) => a + b, 0) / abs.length) - 10;
  const gated = abs.filter((p) => lufs(p) > rel);
  if (!gated.length) return -Infinity;
  return lufs(gated.reduce((a, b) => a + b, 0) / gated.length);
}

const WORKLET = `
class MSBlocks extends AudioWorkletProcessor {
  constructor() { super(); this.acc = 0; this.n = 0; this.size = Math.round(sampleRate / 10); }
  process(inputs) {
    const inp = inputs[0];
    if (inp && inp.length) {
      const len = inp[0].length;
      for (let i = 0; i < len; i++) {
        let s = 0;
        for (let c = 0; c < inp.length; c++) { const x = inp[c][i]; s += x * x; }
        this.acc += s;
        if (++this.n >= this.size) { this.port.postMessage(this.acc / this.n); this.acc = 0; this.n = 0; }
      }
    }
    return true;
  }
}
registerProcessor('ms-blocks', MSBlocks);
`;

export class LoudnessMeter {
  blocks: number[] = [];
  peakShort = -Infinity;
  private ready = false;
  active = false; // only collect while the transport is playing

  constructor(ctx: AudioContext, source: AudioNode) {
    const shelf = ctx.createBiquadFilter();
    shelf.type = 'highshelf'; shelf.frequency.value = 1681; shelf.gain.value = 4;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass'; hp.frequency.value = 38; hp.Q.value = 0.5;
    source.connect(shelf).connect(hp);
    const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
    ctx.audioWorklet.addModule(url).then(() => {
      const node = new AudioWorkletNode(ctx, 'ms-blocks', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 2, channelCountMode: 'explicit' });
      node.port.onmessage = (e) => {
        if (!this.active) return;
        this.blocks.push(e.data as number);
        if (this.blocks.length > 36000) this.blocks.splice(0, 6000); // keep ~1 hour
        const st = lufs(windowPower(this.blocks, 30));
        if (st > this.peakShort) this.peakShort = st;
      };
      hp.connect(node);
      // a worklet only runs while connected to the destination: feed it through a muted gain
      const mute = ctx.createGain();
      mute.gain.value = 0;
      node.connect(mute).connect(ctx.destination);
      this.ready = true;
    }).catch((e) => console.warn('[MyVideo] loudness meter unavailable', e));
  }

  reset() { this.blocks = []; this.peakShort = -Infinity; }

  read() {
    return {
      ready: this.ready,
      momentary: lufs(windowPower(this.blocks, 4)),
      shortTerm: lufs(windowPower(this.blocks, 30)),
      integrated: integratedLoudness(this.blocks),
      maxShort: this.peakShort,
      seconds: this.blocks.length / 10,
    };
  }
}
