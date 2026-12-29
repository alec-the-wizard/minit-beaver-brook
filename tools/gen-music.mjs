// Generates Beaver Brook's background music and inlines it into the bundle.
//
//   node tools/gen-music.mjs
//
// "Beaver Brook Rapids" -- an original, driving adventure-hoedown loop written
// for this game and synthesised from scratch below (no samples, no downloads,
// no third-party licence). Faster and bolder than a calm brook: 144 BPM, 12 bars
// of D minor heroics (i-VI-III-VII ... i-V), a galloping eighth-note bass, a
// 16th-note mandolin/banjo ostinato, a brassy lead with a lower-octave doubling
// on the long notes, and kick / snare / 16th shaker / tom fills / crash accents.
// The loop is exactly 20.0 s and note tails (and the final tom fill) wrap around
// the end so the seam is continuous.
//
// Delivery matches the template: 16 kHz mono, G.711 mu-law, base64 in
// src/assets/music.js, decoded by muLawDecode() in src/audio.js. The bytes
// travel inside the JS bundle because the sandbox forbids network requests.
import { writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = join(ROOT, '.cache');

const SR = 16000;
const BPM = 144;
const BEAT = 60 / BPM;             // 0.41667 s
const BAR = BEAT * 4;              // 1.66667 s
const BARS = 12;
const LOOP = BAR * BARS;           // 20.0 s
const N = Math.round(LOOP * SR);
const PEAK = 0.8;

const TAU = Math.PI * 2;
const midi = (m) => 440 * Math.pow(2, (m - 69) / 12);
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);

/* ---- stems -------------------------------------------------------------- */
const stems = {
	bass: new Float32Array(N),
	banjo: new Float32Array(N),
	lead: new Float32Array(N),
	drums: new Float32Array(N),
};

/** Mix one voice into a stem at time t0; anything past the loop end wraps. */
function mix(stem, t0, dur, voice) {
	const buf = stems[stem];
	const start = Math.round(t0 * SR);
	const n = Math.round(dur * SR);
	const fade = Math.round(0.012 * SR);
	for (let i = 0; i < n; i++) {
		const t = i / SR;
		const tail = Math.min(1, (n - i) / fade);
		buf[(((start + i) % N) + N) % N] += voice(t, dur) * tail;
	}
}

// deterministic white noise for the percussion
let noiseState = 0x1a2b3c4d;
function noise() {
	noiseState ^= noiseState << 13; noiseState ^= noiseState >>> 17; noiseState ^= noiseState << 5;
	return ((noiseState >>> 0) / 4294967296) * 2 - 1;
}

/* ---- voices ------------------------------------------------------------- */
function bassVoice(freq) {
	return (t) => {
		const env = (1 - Math.exp(-t * 260)) * Math.exp(-t * 7.5);
		const ph = TAU * freq * t;
		const s = Math.sin(ph) + 0.55 * Math.sin(2 * ph) * Math.exp(-t * 11) + 0.22 * Math.sin(3 * ph) * Math.exp(-t * 18);
		return Math.tanh(s * 1.2) * env;
	};
}

function mandoVoice(freq, bright = 1) {
	return (t) => {
		let s = 0;
		for (let k = 1; k <= 8; k++) {
			const fk = freq * k * (1 + 0.0004 * k * k);
			if (fk > SR * 0.46) break;
			s += (1 / Math.pow(k, 0.78)) * Math.sin(TAU * fk * t) * Math.exp(-t * (4.0 + k * 2.2));
		}
		s += 0.45 * Math.sin(TAU * freq * 2.006 * t) * Math.exp(-t * 90);   // pick transient
		s += 0.35 * Math.sin(TAU * freq * 1.004 * t) * Math.exp(-t * 5.5);   // detuned twin string
		return s * 0.5 * bright * (1 - Math.exp(-t * 1800));
	};
}

function leadVoice(freq, dur) {
	const wobble = 5.8, depth = 0.0068;
	const harm = [[1, 1.0, 1.2], [2, 0.6, 2.0], [3, 0.42, 2.8], [4, 0.24, 3.8], [5, 0.16, 5.0], [6, 0.09, 6.4], [7, 0.05, 8.0]];
	return (t) => {
		const atk = 0.014, rel = 0.065;
		const env = Math.min(1, t / atk) * clamp01((dur - t) / rel) * (0.86 + 0.14 * Math.exp(-t * 4));
		const ramp = clamp01((t - 0.07) / 0.10);
		const phase = TAU * freq * (t + depth * ramp * (1 - Math.cos(TAU * wobble * t)) / (TAU * wobble));
		let s = 0;
		for (const [k, a, d] of harm) {
			if (freq * k > SR * 0.46) continue;
			s += a * Math.sin(k * phase) * Math.exp(-t * (d - 1.2) * 0.55);
		}
		if (freq * 8.017 < SR * 0.45) {
			s += 0.03 * (1 - Math.exp(-t * 120)) * Math.sin(8.017 * phase) * Math.exp(-t * 10);
		}
		// mild saturation gives the reed/brass its bite
		return Math.tanh(s * 1.35) * env * 0.62;
	};
}

function kickVoice(level = 1) {
	return (t) => {
		const phase = TAU * (46 * t + (112 / 33) * (1 - Math.exp(-t * 33)));
		return Math.sin(phase) * Math.exp(-t * 15) * level;
	};
}

function snareVoice(level = 1) {
	let lp = 0;
	return (t) => {
		const n = noise();
		const hp = n - lp; lp += 0.5 * (n - lp);
		const body = Math.sin(TAU * 190 * t) * Math.exp(-t * 55) * 0.36 + Math.sin(TAU * 335 * t) * Math.exp(-t * 70) * 0.2;
		const atk = Math.min(1, t / 0.0015);
		return (hp * 0.72 + n * 0.2 + body) * atk * Math.exp(-t * 24) * level;
	};
}

function shakerVoice(level = 1) {
	let prev = 0;
	return (t) => {
		const n = noise();
		const hp = n - prev; prev = n;
		const env = Math.min(1, t / 0.004) * Math.exp(-t * 95);
		return hp * env * level;
	};
}

function crashVoice(level = 1) {
	let p1 = 0, p2 = 0;
	return (t) => {
		const n = noise();
		const h1 = n - p1; p1 = n;
		const h2 = h1 - p2; p2 = h1;
		return (h1 * 0.6 + h2 * 0.55) * Math.min(1, t / 0.002) * Math.exp(-t * 4.2) * level;
	};
}

function tomVoice(freq, level = 1) {
	return (t) => {
		const phase = TAU * freq * (0.72 * t + (0.5 / 24) * (1 - Math.exp(-t * 24)));
		return Math.sin(phase) * Math.exp(-t * 15) * level;
	};
}

/* ---- the tune ----------------------------------------------------------- */
// 12 bars in D minor (harmonic minor colour on the V: A7), a heroic adventure
// progression:  Dm Bb F C | Dm Bb F A | Bb C Dm A  -> loops back to Dm.
const CH = {
	Dm: { root: 38, fifth: 45, tones: [62, 65, 69, 74, 77] },
	Bb: { root: 34, fifth: 41, tones: [62, 65, 70, 74, 77] },
	F: { root: 41, fifth: 48, tones: [65, 69, 72, 77, 81] },
	C: { root: 36, fifth: 43, tones: [64, 67, 72, 76, 79] },
	A: { root: 45, fifth: 52, tones: [61, 64, 69, 73, 76] },
};
const PROG = ['Dm', 'Bb', 'F', 'C', 'Dm', 'Bb', 'F', 'A', 'Bb', 'C', 'Dm', 'A'];

// [bar, startBeat, durationBeats, midiNote]
const MELODY = [
	// A: Dm  -- rising arpeggio motif
	[0, 0, 0.5, 69], [0, 0.5, 0.5, 74], [0, 1, 0.75, 77], [0, 1.75, 0.25, 76], [0, 2, 0.5, 74], [0, 2.5, 0.5, 77], [0, 3, 1, 81],
	// Bb
	[1, 0, 0.5, 70], [1, 0.5, 0.5, 74], [1, 1, 0.75, 77], [1, 1.75, 0.25, 76], [1, 2, 0.5, 74], [1, 2.5, 0.5, 77], [1, 3, 1, 82],
	// F
	[2, 0, 0.5, 72], [2, 0.5, 0.5, 77], [2, 1, 0.75, 81], [2, 1.75, 0.25, 79], [2, 2, 0.5, 77], [2, 2.5, 0.5, 79], [2, 3, 1, 81],
	// C
	[3, 0, 0.5, 79], [3, 0.5, 0.5, 76], [3, 1, 0.5, 72], [3, 1.5, 0.5, 76], [3, 2, 0.75, 79], [3, 2.75, 0.25, 76], [3, 3, 0.5, 74], [3, 3.5, 0.5, 76],
	// Dm  -- B section answers with longer, bolder steps
	[4, 0, 0.75, 74], [4, 0.75, 0.75, 81], [4, 1.5, 0.5, 79], [4, 2, 0.5, 77], [4, 2.5, 0.5, 76], [4, 3, 0.5, 74], [4, 3.5, 0.5, 76],
	// Bb
	[5, 0, 0.5, 74], [5, 0.5, 0.5, 77], [5, 1, 1, 82], [5, 2, 0.5, 81], [5, 2.5, 0.5, 79], [5, 3, 1, 77],
	// F
	[6, 0, 0.5, 81], [6, 0.5, 0.5, 79], [6, 1, 0.5, 77], [6, 1.5, 0.5, 76], [6, 2, 0.5, 77], [6, 2.5, 0.5, 81], [6, 3, 0.5, 79], [6, 3.5, 0.5, 81],
	// A (dominant, A7):  climbs and turns around
	[7, 0, 0.5, 69], [7, 0.5, 0.5, 73], [7, 1, 0.5, 76], [7, 1.5, 0.5, 81], [7, 2, 0.5, 79], [7, 2.5, 0.5, 76], [7, 3, 0.5, 73], [7, 3.5, 0.5, 76],
	// C section: climax
	// Bb
	[8, 0, 0.5, 74], [8, 0.5, 0.5, 77], [8, 1, 0.75, 82], [8, 1.75, 0.25, 81], [8, 2, 0.5, 79], [8, 2.5, 0.5, 77], [8, 3, 0.5, 74], [8, 3.5, 0.5, 77],
	// C
	[9, 0, 0.5, 76], [9, 0.5, 0.5, 79], [9, 1, 0.75, 84], [9, 1.75, 0.25, 79], [9, 2, 0.5, 76], [9, 2.5, 0.5, 79], [9, 3, 1, 84],
	// Dm
	[10, 0, 0.5, 81], [10, 0.5, 0.5, 77], [10, 1, 0.5, 74], [10, 1.5, 0.5, 77], [10, 2, 0.5, 81], [10, 2.5, 0.5, 79], [10, 3, 0.5, 77], [10, 3.5, 0.5, 76],
	// A -> resolves back to Dm at the loop point
	[11, 0, 0.5, 76], [11, 0.5, 0.5, 73], [11, 1, 0.5, 69], [11, 1.5, 0.5, 73], [11, 2, 0.5, 76], [11, 2.5, 0.5, 79], [11, 3, 0.5, 76], [11, 3.5, 0.5, 73],
];

const BASS_PATTERN = ['root', 'root', 'fifth', 'root', 'octave', 'fifth', 'root', 'fifth'];
const ROLL_PATTERN = [0, 1, 2, 3, 4, 3, 2, 1, 0, 1, 2, 3, 4, 3, 2, 1];

for (let bar = 0; bar < BARS; bar++) {
	const c = CH[PROG[bar]];
	const t0 = bar * BAR;
	const isFill = bar === 3 || bar === 7 || bar === 11;
	const isCrash = bar === 0 || bar === 4 || bar === 8;

	// galloping bass: straight 8ths, accents on the beats, octave as a lift
	for (let e = 0; e < 8; e++) {
		const which = BASS_PATTERN[e];
		const note = which === 'octave' ? c.root + 12 : c[which];
		const vel = e % 2 === 0 ? 1.0 : 0.84;
		mix('bass', t0 + e * (BEAT / 2), 0.22, (t, d) => bassVoice(midi(note))(t) * vel);
	}

	// 16th-note mandolin/banjo roll over the chord tones
	for (let s = 0; s < 16; s++) {
		const vel = s % 4 === 0 ? 1.0 : s % 4 === 2 ? 0.8 : 0.62;
		mix('banjo', t0 + s * (BEAT / 4), 0.19, (t, d) => mandoVoice(midi(c.tones[ROLL_PATTERN[s]]), vel)(t));
	}

	// drums: kick on 1 and 3 (+ pickup), snare on 2 and 4, 16th shaker
	mix('drums', t0, 0.28, kickVoice(1.0));
	mix('drums', t0 + 2 * BEAT, 0.28, (t) => kickVoice(0.92)(t));
	mix('drums', t0 + 2.5 * BEAT, 0.2, (t) => kickVoice(0.5)(t));
	mix('drums', t0 + 1 * BEAT, 0.24, snareVoice(0.82));
	if (!isFill) { mix('drums', t0 + 3 * BEAT, 0.24, snareVoice(0.88)); }
	for (let s = 0; s < 16; s++) {
		const lvl = s % 4 === 0 ? 0.95 : s % 2 === 0 ? 0.6 : 0.38;
		mix('drums', t0 + s * (BEAT / 4), 0.07, (t, d) => shakerVoice(lvl)(t));
	}
	if (isCrash) { mix('drums', t0, 1.1, crashVoice(0.6)); }

	// tom fills close phrases 1 and 2; the last bar gets toms plus a snare roll
	if (isFill) {
		const toms = bar === 11 ? [205, 172, 142, 118] : [185, 158, 134, 112];
		for (let s = 0; s < 4; s++) {
			const at = t0 + 3 * BEAT + s * (BEAT / 4);
			mix('drums', at, 0.2, (t) => tomVoice(toms[s], 0.74)(t));
			if (bar === 11) { mix('drums', at, 0.11, (t) => snareVoice(0.3 + 0.14 * s)(t)); }
		}
	}
}

// lead: the tune, with a lower-octave doubling on the long notes for weight
for (const [bar, beat, dur, note] of MELODY) {
	const t0 = bar * BAR + beat * BEAT;
	const d = dur * BEAT;
	mix('lead', t0, d, leadVoice(midi(note), d));
	if (dur >= 0.75) {
		mix('lead', t0, d, (t, dd) => leadVoice(midi(note - 12), dd)(t) * 0.36);
	}
}

/* ---- mixdown, master, seam check ---------------------------------------- */
const GAINS = { bass: 0.5, banjo: 0.34, lead: 0.62, drums: 0.46 };
const buf = new Float32Array(N);
const stemRms = {};
const stemPeak = {};
for (const name of Object.keys(stems)) {
	const s = stems[name];
	let sum = 0, pk = 0;
	for (let i = 0; i < N; i++) { sum += s[i] * s[i]; if (Math.abs(s[i]) > pk) pk = Math.abs(s[i]); }
	stemRms[name] = Math.sqrt(sum / N);
	stemPeak[name] = pk * GAINS[name];
	for (let i = 0; i < N; i++) { buf[i] += s[i] * GAINS[name]; }
}

let lp = 0;
let peak = 0;
for (let i = 0; i < N; i++) {
	// very gentle top roll-off so 16 kHz mu-law stays clean
	lp += 0.82 * (buf[i] - lp);
	buf[i] = lp;
	if (Math.abs(buf[i]) > peak) peak = Math.abs(buf[i]);
}
const gain = PEAK / (peak || 1);
let sumSq = 0;
for (let i = 0; i < N; i++) { buf[i] *= gain; sumSq += buf[i] * buf[i]; }

const steps = [];
for (let i = 1; i < N; i++) steps.push(Math.abs(buf[i] - buf[i - 1]));
steps.sort((a, b) => a - b);
const p95 = steps[Math.floor(steps.length * 0.95)];
const seam = Math.abs(buf[N - 1] - buf[0]);
console.log(`  "Beaver Brook Rapids" ${BPM} BPM, ${BARS} bars, ${LOOP.toFixed(1)}s loop, ${SR} Hz`);
console.log(`  stem RMS (raw): ${Object.entries(stemRms).map(([k, v]) => `${k} ${v.toFixed(3)} x${GAINS[k]} = ${(v * GAINS[k]).toFixed(3)}`).join(' | ')}`);
console.log(`  stem peaks   : ${Object.entries(stemPeak).map(([k, v]) => `${k} ${v.toFixed(3)}`).join(' | ')}`);
console.log(`  peak ${peak.toFixed(3)} -> normalised to ${PEAK}, RMS ${Math.sqrt(sumSq / N).toFixed(3)}`);
console.log(`  loop seam ${seam.toFixed(4)} vs p95 adjacent step ${p95.toFixed(4)} -> ` +
	(seam <= p95 ? 'continuous' : 'AUDIBLE SEAM'));

/* ---- G.711 mu-law + inline module --------------------------------------- */
function muLawEncode(sample) {
	const BIAS = 0x84, CLIP = 32635;
	let s = Math.max(-32768, Math.min(32767, Math.round(sample * 32767)));
	let sign = (s >> 8) & 0x80;
	if (sign) s = -s;
	if (s > CLIP) s = CLIP;
	s += BIAS;
	let exponent = 7;
	for (let mask = 0x4000; (s & mask) === 0 && exponent > 0; exponent--, mask >>= 1);
	const mantissa = (s >> (exponent + 3)) & 0x0f;
	return ~(sign | (exponent << 4) | mantissa) & 0xff;
}

function muLawDecode(u) {
	u = ~u & 0xff;
	const sign = u & 0x80, exponent = (u >> 4) & 0x07, mantissa = u & 0x0f;
	const s = (((mantissa << 3) + 0x84) << exponent) - 0x84;
	return (sign ? -s : s) / 32768;
}

const encoded = Buffer.alloc(N);
for (let i = 0; i < N; i++) encoded[i] = muLawEncode(buf[i]);

let err = 0;
for (let i = 0; i < N; i++) { const d = muLawDecode(encoded[i]) - buf[i]; err += d * d; }
let sig = 0;
for (let i = 0; i < N; i++) sig += buf[i] * buf[i];
const snr = 20 * Math.log10(Math.sqrt(sig / N) / Math.sqrt(err / N));
console.log(`  mu-law round trip: ${snr.toFixed(1)} dB SNR`);

const b64 = encoded.toString('base64');
await writeFile(join(ROOT, 'src/assets/music.js'),
	`// GENERATED by tools/gen-music.mjs -- do not edit by hand.\n` +
	`// "Beaver Brook Rapids": original procedural adventure-hoedown loop written for this game.\n` +
	`// Mono ${SR} Hz, G.711 mu-law, decoded by muLawDecode() in ../audio.js.\n` +
	`export const MUSIC_RATE = ${SR};\n` +
	`export const MUSIC_MULAW_BASE64 =\n  '${b64}';\n`);

console.log(`  wrote src/assets/music.js - mono ${SR} Hz, ${LOOP.toFixed(1)}s, ` +
	`${(b64.length / 1024).toFixed(0)} KB of base64 (${(encoded.length / 1024).toFixed(0)} KB decoded)`);

// Keep a WAV copy in .cache/ for auditioning outside the game.
await mkdir(CACHE, { recursive: true });
const wav = Buffer.alloc(44 + N * 2);
wav.write('RIFF', 0); wav.writeUInt32LE(36 + N * 2, 4); wav.write('WAVE', 8);
wav.write('fmt ', 12); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(SR, 24); wav.writeUInt32LE(SR * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
wav.write('data', 36); wav.writeUInt32LE(N * 2, 40);
for (let i = 0; i < N; i++) wav.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(buf[i] * 32767))), 44 + i * 2);
await writeFile(join(CACHE, 'beaver-brook-rapids.wav'), wav);
