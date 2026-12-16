/**
 * sfxr / jsfxr sounds: renders the parameter set sfxr and jsfxr export (`p_base_freq`,
 * `p_env_attack`, …, values 0..1, ramps −1..1) to mono samples, following sfxr's synthesis
 * (8× supersampled oscillator, resonant low-pass, high-pass, phaser, attack-sustain-decay
 * envelope). Deterministic: the noise wave uses a seeded generator, not Math.random.
 *
 * `importSfxr` accepts what jsfxr's "Serialize" button gives (JSON, extra keys ignored) and
 * returns a bank source, so a sound made in jsfxr (sfxr.me) drops into a bank's `events`.
 */
import { noise } from './generators.ts';
import { SfxrParams, type SoundSource } from './schema.ts';

/** sfxr synthesises at 44.1 kHz. */
export const SFXR_SAMPLE_RATE = 44100;

export function renderSfxr(p: SfxrParams, seed = 1): Float32Array {
  const rand = noise(seed);
  const out: number[] = [];
  const maxSamples = SFXR_SAMPLE_RATE * 10;
  let playing = true;

  let phase = 0;
  let fperiod = 0;
  let fmaxperiod = 0;
  let fslide = 0;
  let fdslide = 0;
  let squareDuty = 0;
  let squareSlide = 0;
  let arpMod = 0;
  let arpTime = 0;
  let arpLimit = 0;
  let fltp = 0;
  let fltdp = 0;
  let fltw = 0;
  let fltwD = 0;
  let fltdmp = 0;
  let fltphp = 0;
  let flthp = 0;
  let flthpD = 0;
  let vibPhase = 0;
  let vibSpeed = 0;
  let vibAmp = 0;
  let envVol = 0;
  let envStage = 0;
  let envTime = 0;
  const envLength = [0, 0, 0];
  let fphase = 0;
  let fdphase = 0;
  let iphase = 0;
  let ipp = 0;
  const phaser = new Float32Array(1024);
  const noiseBuf = new Float32Array(32);
  let repTime = 0;
  let repLimit = 0;

  const reset = (restart: boolean) => {
    if (!restart) phase = 0;
    fperiod = 100 / (p.p_base_freq * p.p_base_freq + 0.001);
    fmaxperiod = 100 / (p.p_freq_limit * p.p_freq_limit + 0.001);
    fslide = 1 - Math.pow(p.p_freq_ramp, 3) * 0.01;
    fdslide = -Math.pow(p.p_freq_dramp, 3) * 0.000001;
    squareDuty = 0.5 - p.p_duty * 0.5;
    squareSlide = -p.p_duty_ramp * 0.00005;
    arpMod = p.p_arp_mod >= 0 ? 1 - Math.pow(p.p_arp_mod, 2) * 0.9 : 1 + Math.pow(p.p_arp_mod, 2) * 10;
    arpTime = 0;
    arpLimit = p.p_arp_speed === 1 ? 0 : Math.floor(Math.pow(1 - p.p_arp_speed, 2) * 20000 + 32);
    if (restart) return;
    fltp = 0;
    fltdp = 0;
    fltw = Math.pow(p.p_lpf_freq, 3) * 0.1;
    fltwD = 1 + p.p_lpf_ramp * 0.0001;
    fltdmp = Math.min(0.8, (5 / (1 + Math.pow(p.p_lpf_resonance, 2) * 20)) * (0.01 + fltw));
    fltphp = 0;
    flthp = Math.pow(p.p_hpf_freq, 2) * 0.1;
    flthpD = 1 + p.p_hpf_ramp * 0.0003;
    vibPhase = 0;
    vibSpeed = Math.pow(p.p_vib_speed, 2) * 0.01;
    vibAmp = p.p_vib_strength * 0.5;
    envVol = 0;
    envStage = 0;
    envTime = 0;
    envLength[0] = Math.max(1, Math.floor(p.p_env_attack * p.p_env_attack * 100000));
    envLength[1] = Math.max(1, Math.floor(p.p_env_sustain * p.p_env_sustain * 100000));
    envLength[2] = Math.max(1, Math.floor(p.p_env_decay * p.p_env_decay * 100000));
    fphase = Math.pow(p.p_pha_offset, 2) * 1020 * Math.sign(p.p_pha_offset || 1);
    fdphase = Math.pow(p.p_pha_ramp, 2) * Math.sign(p.p_pha_ramp || 1);
    iphase = Math.abs(Math.trunc(fphase));
    ipp = 0;
    phaser.fill(0);
    for (let i = 0; i < 32; i++) noiseBuf[i] = rand();
    repTime = 0;
    repLimit = p.p_repeat_speed === 0 ? 0 : Math.floor(Math.pow(1 - p.p_repeat_speed, 2) * 20000 + 32);
  };
  reset(false);

  const volume = 0.05 * 2 * (p.sound_vol ?? 0.5);
  while (playing && out.length < maxSamples) {
    repTime++;
    if (repLimit !== 0 && repTime >= repLimit) {
      repTime = 0;
      reset(true);
    }
    arpTime++;
    if (arpLimit !== 0 && arpTime >= arpLimit) {
      arpLimit = 0;
      fperiod *= arpMod;
    }
    fslide += fdslide;
    fperiod *= fslide;
    if (fperiod > fmaxperiod) {
      fperiod = fmaxperiod;
      if (p.p_freq_limit > 0) playing = false;
    }
    let rfperiod = fperiod;
    if (vibAmp > 0) {
      vibPhase += vibSpeed;
      rfperiod = fperiod * (1 + Math.sin(vibPhase) * vibAmp);
    }
    const period = Math.max(8, Math.trunc(rfperiod));
    squareDuty = Math.min(0.5, Math.max(0, squareDuty + squareSlide));
    envTime++;
    if (envTime > envLength[envStage]) {
      envTime = 0;
      envStage++;
      if (envStage === 3) break;
    }
    if (envStage === 0) envVol = envTime / envLength[0];
    else if (envStage === 1) envVol = 1 + (1 - envTime / envLength[1]) * 2 * p.p_env_punch;
    else envVol = 1 - envTime / envLength[2];
    fphase += fdphase;
    iphase = Math.min(1023, Math.abs(Math.trunc(fphase)));
    if (flthpD !== 0) flthp = Math.min(0.1, Math.max(0.00001, flthp * flthpD));

    let ssample = 0;
    for (let si = 0; si < 8; si++) {
      phase++;
      if (phase >= period) {
        phase %= period;
        if (p.wave_type === 3) for (let i = 0; i < 32; i++) noiseBuf[i] = rand();
      }
      const fp = phase / period;
      let sample =
        p.wave_type === 0
          ? fp < squareDuty
            ? 0.5
            : -0.5
          : p.wave_type === 1
            ? 1 - fp * 2
            : p.wave_type === 2
              ? Math.sin(fp * 2 * Math.PI)
              : noiseBuf[Math.floor((phase * 32) / period)];
      const pp = fltp;
      fltw = Math.min(0.1, Math.max(0, fltw * fltwD));
      if (p.p_lpf_freq !== 1) {
        fltdp += (sample - fltp) * fltw;
        fltdp -= fltdp * fltdmp;
      } else {
        fltp = sample;
        fltdp = 0;
      }
      fltp += fltdp;
      fltphp += fltp - pp;
      fltphp -= fltphp * flthp;
      sample = fltphp;
      phaser[ipp & 1023] = sample;
      sample += phaser[(ipp - iphase + 1024) & 1023];
      ipp = (ipp + 1) & 1023;
      ssample += sample * envVol;
    }
    out.push(Math.min(1, Math.max(-1, (ssample / 8) * volume)));
  }
  return Float32Array.from(out);
}

/** A jsfxr / sfxr export (JSON text or object) as a bank source; throws when it isn't one. */
export function importSfxr(json: unknown): Extract<SoundSource, { kind: 'sfxr' }> {
  const value = typeof json === 'string' ? (JSON.parse(json) as unknown) : json;
  const result = SfxrParams.safeParse(value);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new Error(`not an sfxr sound: ${issue.path.join('.')}: ${issue.message}`);
  }
  return { kind: 'sfxr', params: result.data };
}
