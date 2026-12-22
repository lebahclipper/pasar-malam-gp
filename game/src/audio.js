// All sound is synthesised with WebAudio at run time — no audio files.
// A tiny synth: engine hum that follows speed, countdown beeps, item chimes,
// drift hiss, a pop for the firecracker and a short fanfare at the finish.

export class SoundBank {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.engineOsc = null;
    this.engineGain = null;
  }

  // Browsers only allow audio after a user gesture, so this is called from
  // the first click / key press that starts a race.
  unlock() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.5;
    this.master.connect(this.ctx.destination);
    // Two detuned saws through a lowpass make a passable little engine.
    this.engineOsc = this.ctx.createOscillator();
    this.engineOsc.type = 'sawtooth';
    this.engineOsc.frequency.value = 70;
    const sub = this.ctx.createOscillator();
    sub.type = 'square';
    sub.frequency.value = 35;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 620;
    this.engineGain = this.ctx.createGain();
    this.engineGain.gain.value = 0;
    this.engineOsc.connect(filter);
    sub.connect(filter);
    filter.connect(this.engineGain);
    this.engineGain.connect(this.master);
    this.engineOsc.start();
    sub.start();
    this.engineSub = sub;
  }

  setEngine(speedRatio, racing) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const freq = 65 + speedRatio * 165;
    this.engineOsc.frequency.setTargetAtTime(freq, t, 0.06);
    this.engineSub.frequency.setTargetAtTime(freq / 2, t, 0.06);
    const gain = this.muted || !racing ? 0 : 0.035 + speedRatio * 0.05;
    this.engineGain.gain.setTargetAtTime(gain, t, 0.09);
  }

  tone(freq, dur, type = 'sine', vol = 0.16, when = 0, slideTo = null) {
    if (!this.ctx || this.muted) return;
    const t0 = this.ctx.currentTime + when;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
    gain.gain.setValueAtTime(vol, t0);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    osc.connect(gain);
    gain.connect(this.master);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  noise(dur, vol = 0.12, freq = 1800, when = 0) {
    if (!this.ctx || this.muted) return;
    const t0 = this.ctx.currentTime + when;
    const len = Math.max(1, Math.floor(this.ctx.sampleRate * dur));
    const buffer = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = freq;
    const gain = this.ctx.createGain();
    gain.gain.value = vol;
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.master);
    src.start(t0);
  }

  countBeep(final) {
    this.tone(final ? 880 : 440, final ? 0.45 : 0.18, 'square', 0.12);
  }

  pickup() {
    this.tone(660, 0.1, 'triangle', 0.16);
    this.tone(990, 0.14, 'triangle', 0.16, 0.07);
  }

  boost() {
    this.noise(0.5, 0.14, 900);
    this.tone(220, 0.45, 'sawtooth', 0.07, 0, 720);
  }

  slip() {
    this.tone(700, 0.4, 'sine', 0.15, 0, 160);
  }

  pop() {
    this.noise(0.22, 0.22, 2400);
    this.tone(180, 0.2, 'square', 0.1, 0, 60);
  }

  shield() {
    this.tone(520, 0.25, 'sine', 0.12, 0, 780);
  }

  lap() {
    this.tone(784, 0.12, 'triangle', 0.15);
    this.tone(1046, 0.2, 'triangle', 0.15, 0.1);
  }

  fanfare(won) {
    const notes = won ? [523, 659, 784, 1046, 784, 1046] : [392, 440, 523, 440];
    notes.forEach((f, i) => this.tone(f, 0.28, 'triangle', 0.17, i * 0.16));
  }

  toggleMute() {
    this.muted = !this.muted;
    return this.muted;
  }
}
