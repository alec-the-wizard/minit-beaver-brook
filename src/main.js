/* ==========================================================================
   Beaver Brook -- lifecycle, HUD, tutorial and audio glue.

   The host wraps every game in the same three-call contract:

     initializeSDK()   once, at startup
     loadingDone()     once the first interactive frame is on screen
     reportResult()    once, when the run ends

   A Minit drop is one session: load, play, result. No title screen, no "tap to
   begin", no replay menu -- the host owns both ends. One minute on the clock;
   the score is the furthest lane reached, counted in jumps.
   ========================================================================== */
import {
	initializeSDK, getConfigValue, reportResult, loadingDone,
} from '@minit-games/sdk';
import {
	createHeaderBar, showPositiveFeedback, showNeutralFeedback, showNegativeFeedback,
	preloadFeedbackFont, shouldShowTutorial, createTutorialOverlay,
} from '@minit-games/sdk/ui';

import { createWorld, ROUND_SECONDS } from './scene.js';
import { createAudio } from './audio.js';

initializeSDK();

/* ---- config ----------------------------------------------------------
   Config values always arrive as strings -- the host appends every declared
   key to the game URL. Coerce, and keep a default so `npm run dev` and a
   direct URL still work. The keys and their bounds are declared in
   public/meta.json; the two must stay in step. */
const SEED = (String(getConfigValue('seed', 'beaver') ?? 'beaver').trim() || 'beaver').slice(0, 64);
const SOUND_ON = getConfigValue('sound', 'true') === 'true';
const MUSIC_ON = getConfigValue('music', 'true') === 'true';

const canvas = document.getElementById('application-canvas');
const jumpBtn = document.getElementById('jump-button');

const audio = createAudio({ sound: SOUND_ON, music: MUSIC_ON });

/* ---- HUD -------------------------------------------------------------
   Layout only: the SDK ships the styling. Jumps on the top left, time left on
   the top right. No purple anywhere. */
const header = createHeaderBar({ y: 28, padding: 22 });
const distancePanel = header.addPanel({ label: 'Jumps', value: 0 });
const timePanel = header.addPanel({ label: 'Time', value: ROUND_SECONDS, align: 'right' });
preloadFeedbackFont();

/* ---- session state ---------------------------------------------------- */
let world = null;
let finished = false;
let ready = false;
let elapsed = 0;
let remaining = ROUND_SECONDS;
let shownSecond = ROUND_SECONDS;
let halfwayShown = false;

let score = 0;
let jumps = 0;
let specialJumps = 0;
let splashes = 0;
let riverStreak = 0;
let bestRiverStreak = 0;

/* ---- input: any touch on the screen jumps --------------------------------
   The JUMP bar is a visual affordance, not a hit target: every pointerdown on
   the screen (canvas, bar, anywhere) makes the beaver jump and wakes audio on
   the first gesture. After the second jump the bar is dismissed and slides
   down off-screen; the same whole-screen tap keeps working. */
let jumpBtnGone = false;

function unlockAudio() {
	if (audio) { audio.unlock(); }
}

function dismissJumpButton() {
	if (jumpBtnGone) { return; }
	jumpBtnGone = true;
	clearButtonHint();
	jumpBtn.classList.remove('pressed');
	jumpBtn.classList.add('away');
	setTimeout(() => { jumpBtn.classList.add('gone'); }, 380);
}

function onPointerDown(e) {
	if (e.pointerType === 'mouse' && e.button !== 0) { return; }
	unlockAudio();
	if (!jumpBtnGone) { jumpBtn.classList.add('pressed'); }
	if (finished || !world) { return; }
	world.tryJump();
}
function onPointerRelease() {
	jumpBtn.classList.remove('pressed');
}
window.addEventListener('pointerdown', onPointerDown, { passive: true });
window.addEventListener('pointerup', onPointerRelease, { passive: true });
window.addEventListener('pointercancel', onPointerRelease, { passive: true });
window.addEventListener('contextmenu', (e) => e.preventDefault());

/* ---- gesture-only tutorial (Minit SDK: highlight rings + pointing fingers)
   No dialog, no pill: rings mark the JUMP button / the log to aim for and
   fingers point the way.
     'button' -> ring + tapping finger on JUMP until the first hop
     'intro'  -> nothing; the three opening grass lanes are the practice
     'river'  -> on the last grass lane (the JUMP bar has already slid away):
                 ring on the best log ahead + a finger tapping under the beaver
     'ride'   -> briefly after the first log landing: ring around the beaver
                 + two fingers pointing left and right (the log carries you) */
let tut = null;

const uiScale = () => Math.max(0.8, Math.min(1.3, window.innerWidth / 390));

function ensureButtonHint() {
	if (!tut || jumpBtnGone) { return; }
	const s = uiScale();
	const r = jumpBtn.getBoundingClientRect();
	const cx = r.left + r.width / 2;
	if (!tut.btnRing) {
		tut.btnRing = tut.overlay.highlight({
			x: cx, y: r.top + r.height / 2, radius: Math.max(46, Math.min(66 * s, r.height * 0.62)),
			strokeMax: 7, periodMs: 1400,
		});
	}
	if (!tut.btnFinger) {
		tut.btnFinger = tut.overlay.showFinger({
			x: cx, y: r.top + 2, direction: 'down', gesture: 'tap',
			fontSize: Math.round(78 * s), hoverOffsetPx: 8,
		});
	}
}

function updateButtonHint() {
	if (!tut || !tut.btnRing) { return; }
	const r = jumpBtn.getBoundingClientRect();
	const cx = r.left + r.width / 2;
	tut.btnRing.setPosition(cx, r.top + r.height / 2);
	tut.btnFinger.setPosition(cx, r.top + 2);
}

function clearButtonHint() {
	if (!tut) { return; }
	if (tut.btnRing) { tut.btnRing.remove(); tut.btnRing = null; }
	if (tut.btnFinger) { tut.btnFinger.remove(); tut.btnFinger = null; }
}

function clearLogRing() {
	if (!tut) { return; }
	if (tut.logRing) { tut.logRing.remove(); tut.logRing = null; }
}

function clearTapFinger() {
	if (!tut) { return; }
	if (tut.tapFinger) { tut.tapFinger.remove(); tut.tapFinger = null; }
}

function enterRiverPhase() {
	if (!tut || tut.phase !== 'intro') { return; }
	tut.phase = 'river';
	if (jumpBtnGone) {
		// the bar has slid away: point a tapping finger at the beaver itself
		if (!tut.tapFinger) {
			tut.tapFinger = tut.overlay.showFinger({
				x: 0, y: 0, direction: 'up', gesture: 'tap',
				fontSize: Math.round(72 * uiScale()), hoverOffsetPx: 10,
			});
		}
	} else {
		ensureButtonHint();
	}
	if (!tut.logRing) {
		tut.logRing = tut.overlay.highlight({
			x: 0, y: 0, radius: 42 * uiScale(), strokeMax: 6, periodMs: 1450,
		});
	}
}

function enterRideHint() {
	if (!tut || tut.phase === 'ride' || tut.phase === 'done' || tut.rideShown) { return; }
	tut.phase = 'ride';
	tut.rideShown = true;
	tut.rideT = 0;
	clearButtonHint();
	clearLogRing();
	clearTapFinger();
	const s = uiScale();
	const p = world.playerScreen();
	tut.beaverRing = tut.overlay.highlight({
		x: p.x, y: p.y, radius: 56 * s, strokeMax: 7, periodMs: 1400,
	});
	tut.leftFinger = tut.overlay.showFinger({
		x: p.x - 92 * s, y: p.y + 6, direction: 'left', gesture: 'tap',
		fontSize: Math.round(62 * s), hoverOffsetPx: 6,
	});
	tut.rightFinger = tut.overlay.showFinger({
		x: p.x + 92 * s, y: p.y + 6, direction: 'right', gesture: 'tap',
		fontSize: Math.round(62 * s), hoverOffsetPx: 6,
	});
}

function finishTutorial() {
	if (!tut || tut.done) { return; }
	tut.done = true;
	tut.phase = 'done';
	try { tut.overlay.destroy(); } catch { /* already gone */ }
	tut.btnRing = tut.btnFinger = tut.logRing = tut.tapFinger = null;
	tut.beaverRing = tut.leftFinger = tut.rightFinger = null;
}

function updateTutorial(dt) {
	if (!tut || tut.done || !world) { return; }
	if (tut.phase === 'intro') {
		const st = world.getState();
		if (st.state === 'idle' && st.lane === 3 && st.laneType === 'grass' && st.nextType === 'river') {
			enterRiverPhase();
		}
		return;
	}
	if (tut.phase === 'river') {
		const st = world.getState();
		const splashing = st.state === 'splash';
		if (tut.tapFinger) {
			// the button is gone: the finger taps beneath the beaver instead
			tut.tapFinger.container.style.visibility = splashing ? 'hidden' : 'visible';
			if (!splashing) {
				const p = world.playerScreen();
				const fs = 72 * uiScale();
				// the SDK finger glyph is drawn to the right of its anchor, so
				// nudge it left to sit centred beneath the beaver
				tut.tapFinger.setPosition(p.x - 0.38 * fs, p.y + 34 * uiScale());
			}
		} else {
			updateButtonHint();
		}
		const pos = splashing ? null : world.targetLogScreen(elapsed);
		if (pos) {
			tut.logRing.container.style.visibility = 'visible';
			tut.logRing.setPosition(pos.x, pos.y);
		} else if (tut.logRing) {
			tut.logRing.container.style.visibility = 'hidden';
		}
		return;
	}
	if (tut.phase === 'ride') {
		tut.rideT += dt;
		const s = uiScale();
		const p = world.playerScreen();
		tut.beaverRing.setPosition(p.x, p.y);
		tut.leftFinger.setPosition(p.x - 92 * s, p.y + 6);
		tut.rightFinger.setPosition(p.x + 92 * s, p.y + 6);
		if (tut.rideT > 2.4) { finishTutorial(); }
	}
}

/* ---- world callbacks ---------------------------------------------------- */
function handleJumpStart(special) {
	jumps++;
	if (special) { specialJumps++; }
	// the bar is only needed for the first two hops; then it slides off-screen
	// and the whole screen becomes the jump button
	if (jumps === 2) { dismissJumpButton(); }
	if (audio) { audio.jump(special); }
	if (tut && !tut.done) {
		if (tut.phase === 'button') {
			clearButtonHint();
			tut.phase = 'intro';
		} else if (tut.phase === 'ride') {
			finishTutorial();
		}
	}
}

function handleLand(surface, info) {
	if (audio) { audio.land(surface); }
	if (surface === 'log') {
		riverStreak++;
		if (riverStreak > bestRiverStreak) { bestRiverStreak = riverStreak; }
		enterRideHint();
	} else if (info.checkpoint) {
		if (audio) { audio.checkpoint(); }
		showPositiveFeedback('Safe!');
	}
}

function handleSplash() {
	splashes++;
	riverStreak = 0;
	if (audio) { audio.splash(); }
	showNegativeFeedback('Splash!');
}

/* ---- ending the run ------------------------------------------------------ */
function endGame() {
	if (finished) { return; }
	finished = true;
	timePanel.setValue(0);
	finishTutorial();
	jumpBtn.classList.add('finished');
	jumpBtn.classList.remove('pressed');
	if (audio) { audio.finish(); }

	// flavorText: one memorable detail of the run, never the score again.
	let flavorText;
	if (jumps === 0) {
		flavorText = `Stayed on the bank wearing the ${world.hatName}`;
	} else if (bestRiverStreak >= 3) {
		flavorText = `Longest river ride: ${bestRiverStreak} jumps in a row`;
	} else if (splashes === 0) {
		flavorText = `Never splashed, wearing the ${world.hatName}`;
	} else {
		flavorText = `Splashed ${splashes} time${splashes === 1 ? '' : 's'} wearing the ${world.hatName}`;
	}

	// Persisting anything non-empty retires the tutorial for this player;
	// shouldShowTutorial() reads the same slot.
	reportResult(score, { flavorText: flavorText.slice(0, 64), userData: 'played' });

	// The host overlays its result screen and takes focus -- nothing left to render.
	world.app.timeScale = 0;
}

/* ---- boot ---------------------------------------------------------------- */
async function boot() {
	world = await createWorld(canvas, {
		seed: SEED,
		onScore(next) {
			score = next;
			distancePanel.setValue(score, { animate: true });
			if (audio) { audio.score(); }
		},
		onJumpStart: handleJumpStart,
		onLand: handleLand,
		onSplash: handleSplash,
	});

	const app = world.app;

	if (shouldShowTutorial()) {
		tut = {
			overlay: createTutorialOverlay({ container: document.body, zIndex: 9500 }),
			phase: 'button',
			btnRing: null, btnFinger: null, logRing: null, tapFinger: null,
			beaverRing: null, leftFinger: null, rightFinger: null,
			rideT: 0, rideShown: false, done: false,
		};
		ensureButtonHint();
	}

	// Small read-only handle for QA / automated checks of a built drop.
	window.__beaverBrook = {
		world: () => world,
		jump: () => (world && !finished ? world.tryJump() : false),
		getState: () => ({
			...world.getState(), score, remaining, elapsed, finished, jumps, specialJumps,
			splashes, bestRiverStreak, seed: SEED, tutorialPhase: tut ? tut.phase : 'off',
			tutorialDone: tut ? tut.done : true,
		}),
	};

	app.on('update', (dt) => {
		if (ready && !finished) {
			// A looser clamp than the simulation step: a slow frame must not hand
			// time back to the player, but a backgrounded tab returns a huge delta.
			elapsed = Math.min(ROUND_SECONDS, elapsed + Math.min(dt, 0.5));
			remaining = ROUND_SECONDS - elapsed;
			const whole = Math.max(0, Math.ceil(remaining));
			if (whole !== shownSecond) {
				shownSecond = whole;
				timePanel.setValue(whole);
				if (whole === 10) { showNeutralFeedback('10s Left!'); }
			}
			if (elapsed >= ROUND_SECONDS / 2 && !halfwayShown) {
				halfwayShown = true;
				showNeutralFeedback('Halfway!');
			}
			if (remaining <= 0) { endGame(); }
		}

		const simDt = finished ? 0 : Math.min(dt, 0.05);
		if (world && !finished) {
			world.step(simDt, elapsed);
			updateTutorial(simDt);
		}

		if (!ready) {
			ready = true;
			// The app holds a loading screen until this fires: go as soon as there
			// is a real interactive frame, never behind a start button.
			loadingDone();
		}
	});

	app.start();
}

boot();
