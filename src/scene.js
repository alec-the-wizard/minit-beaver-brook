/* ==========================================================================
   Beaver Brook -- the 3D world.

   A frogger-style river crossing with one button. The camera is orthographic
   and looks down the lane path at a 50 degree pitch, so low-poly tile art
   still reads as 3D. Lanes run across the screen (X) and the beaver advances
   into the screen (-Z), one lane per jump.

   There are no shadow maps: the vertex colours (darker bottoms, lighter tops,
   flat green / dark green grass checker, flat water blues) carry light/dark.
   The river is a semi-transparent ShaderMaterial (src/models.js) and logs sit
   centred on the waterline, so their lower half reads through the water.

   Lane script (seeded):
     3 grass lanes  ->  [ 2..5 river lanes -> 1 grass lane ] repeated.
   Inside a river run, consecutive lanes alternate log direction so a log-to-log
   jump always lands on a log moving the opposite way.

   Logs live on each river lane as an infinite periodic pattern with spacing
   S, where one wrap period 2P = nLogs * S. The beaver wraps at +-P too, so
   riding a log across the edge keeps it on the very same log and never pops
   on screen. Log positions are an analytic function of elapsed time, which
   keeps them deterministic for a seed regardless of frame rate.

   Everything visual is authored in Blender (tools/blender_build.py) and baked
   into src/assets/models.js.
   ========================================================================== */
import {
	AppBase, AppOptions, createGraphicsDevice, Entity, Color, Vec3,
	RenderComponentSystem, CameraComponentSystem, LightComponentSystem,
	FILLMODE_FILL_WINDOW, RESOLUTION_AUTO, PROJECTION_ORTHOGRAPHIC,
} from 'playcanvas';
import { createModelLibrary, createWaterMaterial } from './models.js';
import { createRng } from './rng.js';

export const ROUND_SECONDS = 60;

/* ---- tuning ------------------------------------------------------------ */
const LANE_DEPTH = 2.0;          // z distance between lanes
const GRASS_Y = 0.34;            // top surface of grass banks
const WATER_Y = 0.0;             // river surface
const LOG_Y = WATER_Y;           // log centre sits on the waterline: half in, half out
const LOG_TOP_Y = 0.315;         // top facet of a 0.34-radius octagonal log (feet rest here)
const PITCH_DEG = 50;
const PITCH = (PITCH_DEG * Math.PI) / 180;
const SIN_P = Math.sin(PITCH);
const COS_P = Math.cos(PITCH);
const ZOOM = 1.1;                // 10% wider view than the original framing
const ORTHO_H = 6.5 * ZOOM;      // half the vertical view (world units) on landscape
const HALF_W_DESIGN = 3.7 * ZOOM; // visible half-width kept on portrait screens
const WRAP_MARGIN = 0.55;        // how far past the screen edge before wrapping
const FOLLOW_FRAC = 0.28;        // beaver's screen offset below centre (fraction of half-height)
const CAM_DIST = 44;
const FLIP_CENTER_Y = 0.64;
const BEAVER_SCALE = 1.08;
const HAT_SCALE = 0.86;
const HAT_OFFSET = new Vec3(0, 1.20, -0.045);

const S_REF = 4.1;               // design log spacing for speed units/s
const LOG_SLOT_TARGET = 4.4;     // target spacing between log centres
const LEN_START = 0.68;          // first logs: long (fraction of the log spacing)
const LEN_END = 0.35;            // last logs: clearly shorter
const SPEED_START = 0.95;        // units/s at S_REF at t=0
const SPEED_END = 2.75;          // units/s at S_REF at t=60s (logs get faster)
const LAND_TOL = 0.18;           // extra foot overlap allowed when landing on a log
const JUMP_TIME = 0.36;          // ~10% faster hops than 0.40 s
const JUMP_TIME_SPECIAL = 0.45;  // ~10% faster than 0.50 s
const JUMP_HEIGHT = 0.64;
const SPLASH_TIME = 0.84;
const LOG_BOB_AMP = 0.022;
const TILE_WIDTH = 4.0;
const CAM_SMOOTH = 7.5;
const START_SHORE = 8;           // decorative grass lanes behind the start
const LOOKAHEAD = 10;            // lanes always built ahead of the beaver

const HATS = [
	{ model: 'hat_cap', name: 'green cap' },
	{ model: 'hat_cowboy', name: 'cowboy hat' },
	{ model: 'hat_tophat', name: 'top hat' },
	{ model: 'hat_hardhat', name: 'yellow hardhat' },
	{ model: 'hat_chicken', name: 'chicken hat' },
];

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (t) => t * t * (3 - 2 * t);
const easeInCubic = (t) => t * t * t;
const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
const easeOutBack = (t) => {
	const c1 = 1.70158, c3 = c1 + 1, u = t - 1;
	return 1 + c3 * u * u * u + c1 * u * u;
};
const mod = (a, m) => ((a % m) + m) % m;

export async function createWorld(canvas, {
	seed = 'beaver',
	onScore = () => {},
	onJumpStart = () => {},
	onLand = () => {},
	onSplash = () => {},
} = {}) {
	/* ---- device + app -------------------------------------------------- */
	const device = await createGraphicsDevice(canvas, {
		deviceTypes: ['webgl2'],
		antialias: true,
		alpha: false,
	});

	const options = new AppOptions();
	options.graphicsDevice = device;
	options.componentSystems = [RenderComponentSystem, CameraComponentSystem, LightComponentSystem];
	options.resourceHandlers = [];

	const app = new AppBase(canvas);
	app.init(options);
	app.setCanvasFillMode(FILLMODE_FILL_WINDOW);
	app.setCanvasResolution(RESOLUTION_AUTO);
	app.maxDeltaTime = 0.1;
	// No shadow maps. A bright, even ambient plus one gentle directional light
	// keeps facets readable while the vertex colours carry the light/dark.
	app.scene.ambientLight = new Color(0.80, 0.80, 0.78);

	// AppBase does not listen for viewport changes itself. The host can settle
	// the WebView size after load (and the device can rotate), so keep the
	// canvas at window size; step() notices the new client size and relays the
	// camera, tiles, log spacing and wrap width to match.
	const fitCanvas = () => {
		if (window.innerWidth > 0 && window.innerHeight > 0) {
			app.resizeCanvas(window.innerWidth, window.innerHeight);
		}
	};
	window.addEventListener('resize', fitCanvas);
	window.addEventListener('orientationchange', fitCanvas);
	window.visualViewport?.addEventListener('resize', fitCanvas);

	/* ---- camera (orthographic, looking down the path) ------------------ */
	const camera = new Entity('camera');
	camera.addComponent('camera', {
		clearColor: new Color(0.07, 0.25, 0.33),
		projection: PROJECTION_ORTHOGRAPHIC,
		orthoHeight: ORTHO_H,
		nearClip: 0.1,
		farClip: 160,
	});
	camera.setEulerAngles(-PITCH_DEG, 0, 0);
	app.root.addChild(camera);

	/* ---- light (no shadows) --------------------------------------------- */
	const light = new Entity('light');
	light.addComponent('light', {
		type: 'directional',           // string, never the numeric constant
		color: new Color(1.0, 0.97, 0.9),
		intensity: 0.85,
	});
	light.setEulerAngles(52, 28, 0);
	app.root.addChild(light);

	/* ---- models --------------------------------------------------------- */
	const lib = createModelLibrary(device);
	const waterMat = createWaterMaterial();

	function spawnModel(name, { mat = lib.material } = {}) {
		const e = new Entity(name);
		e.addComponent('render', {
			meshInstances: [lib.createInstance(name, { mat })],
		});
		return e;
	}

	/* ---- seeded streams -------------------------------------------------- */
	// Independent streams so the hat, the lane script, the jump rolls and the
	// scenery never disturb each other: the same seed always deals the same run.
	const hatRng = createRng(`${seed}|hat`);
	const laneRng = createRng(`${seed}|lanes`);
	const jumpRng = createRng(`${seed}|jumps`);

	/* ---- layout (recomputed when the viewport changes) ------------------- */
	let aspect = 1, H = ORTHO_H, halfW = 3.7, P = 4.25, wrapPeriod = 8.5;
	let P0 = P;
	let nLogs = 2, spacing = 4.25;
	let colsNeeded = 2;
	let followOff = 2;
	let viewW = 0, viewH = 0;

	function recomputeLayout() {
		const w = Math.max(1, canvas.clientWidth || window.innerWidth || 390);
		const h = Math.max(1, canvas.clientHeight || window.innerHeight || 844);
		viewW = w; viewH = h;
		aspect = w / h;
		H = Math.max(ORTHO_H, HALF_W_DESIGN / aspect);
		halfW = H * aspect;
		P = halfW + WRAP_MARGIN;
		wrapPeriod = 2 * P;
		nLogs = Math.max(1, Math.round(wrapPeriod / LOG_SLOT_TARGET));
		spacing = wrapPeriod / nLogs;
		colsNeeded = Math.max(1, Math.ceil((halfW + 0.4 - TILE_WIDTH / 2) / TILE_WIDTH) + 1);
		followOff = (FOLLOW_FRAC * H) / SIN_P;
		camera.camera.orthoHeight = H;
	}

	/* ---- lanes ------------------------------------------------------------ */
	const lanes = new Map();
	let builtMax = -START_SHORE - 1;
	let riverRemaining = 0;
	let camZ = 0;

	function makeLane(index, type, opts = {}) {
		const z = -index * LANE_DEPTH;
		const group = new Entity(`lane_${index}`);
		group.setLocalPosition(0, 0, z);
		app.root.addChild(group);
		const lane = {
			index, z, type, group,
			checkpoint: !!opts.checkpoint,
			tiles: [],
			logs: [],
			// river parameters (drawn in order from laneRng)
			dir: 1, vMul: 1, phaseFrac: 0, lenMul: 1,
			bob: index * 0.85,
		};
		if (type === 'river') {
			// log-to-log hops always go to a lane drifting the opposite way
			const prev = lanes.get(index - 1);
			if (prev && prev.type === 'river') {
				lane.dir = -prev.dir;
			} else {
				lane.dir = laneRng() < 0.5 ? -1 : 1;
			}
			lane.vMul = laneRng.range(0.88, 1.12);
			lane.phaseFrac = laneRng();
			lane.lenMul = laneRng.range(0.95, 1.05);
		}
		lanes.set(index, lane);
		if (index > builtMax) { builtMax = index; }
		syncLaneTiles(lane);
		addDecor(lane);
		return lane;
	}

	function syncLaneTiles(lane) {
		const modelName = lane.type === 'grass' ? 'grass_tile' : 'river_tile';
		const mat = lane.type === 'grass' ? lib.material : waterMat;
		const want = 2 * colsNeeded - 1;
		while (lane.tiles.length < want) {
			const e = new Entity('tile');
			e.addComponent('render', {
				meshInstances: [lib.createInstance(modelName, { mat })],
			});
			lane.group.addChild(e);
			lane.tiles.push(e);
		}
		for (let i = 0; i < lane.tiles.length; i++) {
			const e = lane.tiles[i];
			if (i < want) {
				if (!e.enabled) { e.enabled = true; }
				const k = i - (colsNeeded - 1);
				e.setLocalPosition(k * TILE_WIDTH, lane.type === 'grass' ? GRASS_Y : WATER_Y, 0);
			} else {
				e.enabled = false;
			}
		}
	}

	function addDecor(lane) {
		const r = createRng(`${seed}|decor|${lane.index}`);
		const span = Math.max(1.6, P0 - 0.35);
		if (lane.type === 'grass') {
			// grass clumps spread across the lane
			const tufts = 3 + r.int(3);
			for (let i = 0; i < tufts; i++) {
				const x = -span + (2 * span) * ((i + 0.15 + 0.7 * r()) / tufts);
				const dz = r.range(-0.72, 0.72);
				const e = spawnModel('grass_tuft');
				e.setLocalPosition(x, GRASS_Y - 0.01, dz);
				e.setLocalEulerAngles(0, r.range(0, 360), 0);
				const s = r.range(0.8, 1.25);
				e.setLocalScale(s, s, s);
				lane.group.addChild(e);
			}
			const flowers = r.int(3);
			for (let i = 0; i < flowers; i++) {
				const x = r.range(-span, span);
				const dz = r.range(-0.6, 0.66);
				const e = spawnModel('flower');
				e.setLocalPosition(x, GRASS_Y, dz);
				e.setLocalEulerAngles(0, r.range(0, 360), 0);
				const s = r.range(0.85, 1.2);
				e.setLocalScale(s, s, s);
				lane.group.addChild(e);
			}
			if (r() < 0.6) {
				const x = r.range(-span + 0.4, span - 0.4);
				const e = spawnModel('rock');
				e.setLocalPosition(x, GRASS_Y - 0.015, r.range(-0.55, 0.55));
				e.setLocalEulerAngles(0, r.range(0, 360), 0);
				const s = r.range(0.65, 1.0);
				e.setLocalScale(s, s, s);
				lane.group.addChild(e);
			}
		} else {
			const pads = r.int(2); // 0 or 1 lily pad per river lane
			for (let i = 0; i < pads; i++) {
				const e = spawnModel('lily_pad');
				e.setLocalPosition(r.range(-span + 0.3, span - 0.3), WATER_Y + 0.012, r.range(-0.55, 0.55));
				e.setLocalEulerAngles(0, r.range(0, 360), 0);
				const s = r.range(0.8, 1.08);
				e.setLocalScale(s, s, s);
				lane.group.addChild(e);
			}
		}
	}

	function extendTo(index) {
		while (builtMax < index) {
			const next = builtMax + 1;
			if (next < 0) {
				makeLane(next, 'grass');
			} else if (next <= 3) {
				makeLane(next, 'grass');
			} else if (riverRemaining > 0) {
				makeLane(next, 'river');
				riverRemaining--;
			} else {
				makeLane(next, 'grass', { checkpoint: true });
				riverRemaining = 2 + laneRng.int(4);   // 2..5 river jumps
			}
		}
	}

	/* ---- log maths --------------------------------------------------------- */
	function progressAt(elapsed) { return clamp01(elapsed / ROUND_SECONDS); }

	/** Log length (world units) at a given progress. The smoothstep keeps the
	 *  opening logs long and the closing logs short for longer at each end. */
	function logLengthAt(lane, elapsed) {
		const p = progressAt(elapsed);
		return spacing * lane.lenMul * lerp(LEN_START, LEN_END, smooth(p));
	}

	/** Signed displacement of the log pattern from its t=0 phase, in world units. */
	function logTravelAt(lane, elapsed) {
		const p = progressAt(elapsed);
		const speed = lerp(SPEED_START, SPEED_END, p);
		// integral of the linearly growing speed, scaled to the current spacing
		const travelled = (lane.vMul * (spacing / S_REF)) * (SPEED_START * elapsed +
			0.5 * (SPEED_END - SPEED_START) * elapsed * p);
		return lane.dir * travelled;
	}

	/** Current speed of the pattern (world units / second). */
	function laneVelocity(lane, elapsed) {
		return lane.dir * lane.vMul * (spacing / S_REF) * lerp(SPEED_START, SPEED_END, progressAt(elapsed));
	}

	/** World x of the log centre nearest to x (may be outside [-P, P)). */
	function nearestLogCenter(lane, x, elapsed) {
		const phaseW = lane.phaseFrac * spacing + logTravelAt(lane, elapsed);
		const d = mod(x - phaseW + spacing / 2, spacing) - spacing / 2;
		return x - d;
	}

	function logBob(lane, elapsed) {
		return Math.sin(elapsed * 2.0 + lane.bob) * LOG_BOB_AMP;
	}

	function wrapX(x) {
		return mod(x + P, wrapPeriod) - P;
	}

	function ensureLogPool(lane) {
		const want = 3 * nLogs;
		while (lane.logs.length < want) {
			const e = spawnModel('log');
			lane.group.addChild(e);
			lane.logs.push(e);
		}
	}

	function updateLaneVisuals(lane, elapsed) {
		if (lane.type !== 'river') { return; }
		ensureLogPool(lane);
		const L = logLengthAt(lane, elapsed);
		const phaseW = lane.phaseFrac * spacing + logTravelAt(lane, elapsed);
		const bob = logBob(lane, elapsed);
		const want = 3 * nLogs;
		const margin = 0.45;
		for (let d = 0; d < lane.logs.length; d++) {
			if (d >= want) { if (lane.logs[d].enabled) { lane.logs[d].enabled = false; } }
		}
		for (let k = 0; k < nLogs; k++) {
			const cx = mod(phaseW + k * spacing + P, wrapPeriod) - P;
			for (let copy = 0; copy < 3; copy++) {
				const e = lane.logs[k * 3 + copy];
				const x = cx + (copy - 1) * wrapPeriod;
				const on = (x + L / 2) > -halfW - margin && (x - L / 2) < halfW + margin;
				if (e.enabled !== on) { e.enabled = on; }
				if (on) {
					e.setLocalPosition(x, LOG_Y + bob, 0);
					e.setLocalScale(L, 1, 1);
				}
			}
		}
	}

	/* ---- beaver rig --------------------------------------------------------- */
	const playerRoot = new Entity('player');
	playerRoot.setLocalScale(BEAVER_SCALE, BEAVER_SCALE, BEAVER_SCALE);
	app.root.addChild(playerRoot);

	const flipPivot = new Entity('flipPivot');
	flipPivot.setLocalPosition(0, FLIP_CENTER_Y, 0);
	playerRoot.addChild(flipPivot);

	const yawPivot = new Entity('yawPivot');
	yawPivot.setLocalPosition(0, -FLIP_CENTER_Y, 0);
	flipPivot.addChild(yawPivot);

	const beaverMesh = spawnModel('beaver');
	yawPivot.addChild(beaverMesh);

	const hatIndex = hatRng.int(HATS.length);
	const hatDef = HATS[hatIndex];
	const hatMesh = spawnModel(hatDef.model);
	hatMesh.setLocalPosition(HAT_OFFSET.x, HAT_OFFSET.y, HAT_OFFSET.z);
	hatMesh.setLocalScale(HAT_SCALE, HAT_SCALE, HAT_SCALE);
	yawPivot.addChild(hatMesh);

	/* ---- splash ripples ------------------------------------------------------ */
	const ripples = [0, 1].map((i) => {
		const mat = lib.createFadeMaterial();
		const e = new Entity('ripple');
		e.addComponent('render', {
			meshInstances: [lib.createInstance('ripple_ring', { mat })],
		});
		e.enabled = false;
		app.root.addChild(e);
		return { e, mat, t: 0, delay: 0, active: false, x: 0, z: 0, dur: 0.6 };
	});

	function spawnSplash(x, z) {
		ripples[0].active = true; ripples[0].t = 0; ripples[0].delay = 0; ripples[0].x = x; ripples[0].z = z; ripples[0].dur = 0.58;
		ripples[1].active = true; ripples[1].t = 0; ripples[1].delay = 0.15; ripples[1].x = x; ripples[1].z = z; ripples[1].dur = 0.62;
	}

	function stepRipples(dt) {
		for (const r of ripples) {
			if (!r.active) { continue; }
			r.t += dt;
			const t = (r.t - r.delay) / r.dur;
			if (t < 0) { continue; }
			if (t >= 1) { r.active = false; r.e.enabled = false; continue; }
			if (!r.e.enabled) { r.e.enabled = true; }
			const s = 0.32 + 1.25 * easeOutCubic(t);
			r.e.setLocalPosition(r.x, WATER_Y + 0.07, r.z);
			r.e.setLocalScale(s, 1, s);
			r.mat.opacity = 0.72 * (1 - t);
			r.mat.update();
		}
	}

	/* ---- player state --------------------------------------------------------- */
	const player = {
		lane: 0, x: 0, z: 0, y: GRASS_Y,
		state: 'idle',                 // idle | jump | splash
		riding: false,
		dx: 0,
		jumpT: 0, jumpDur: JUMP_TIME,
		fromLane: 0, toLane: 1, fromZ: 0, toZ: 0, fromBaseY: GRASS_Y, toBaseY: GRASS_Y,
		special: null,                 // null | 'front' | 'back' | 'left' | 'right'
		splashT: 0,
		idleT: 0,
		respawnPop: 1,                 // 0..1 countdown phase, 1 = done
		flipDeg: 0, yawDeg: 0, rollDeg: 0,
	};
	let bestLane = 0;
	let lastGrass = 0;
	let bufferedJump = false;
	let lastElapsed = 0;

	function resetRotations() {
		player.flipDeg = 0; player.yawDeg = 0; player.rollDeg = 0; player.special = null;
	}

	function startJump() {
		const fromLane = lanes.get(player.lane);
		const toIndex = player.lane + 1;
		extendTo(toIndex + LOOKAHEAD);
		const toLane = lanes.get(toIndex);
		player.state = 'jump';
		player.jumpT = 0;
		player.fromLane = player.lane;
		player.toLane = toIndex;
		player.fromZ = fromLane.z;
		player.toZ = toLane.z;
		player.riding = false;
		player.respawnPop = 1;
		player.idleT = 0;
		// leaving a log keeps its sideways momentum through the hop
		player.dx = fromLane.type === 'river' ? laneVelocity(fromLane, lastElapsed) : 0;
		player.fromBaseY = fromLane.type === 'river' ? LOG_TOP_Y + logBob(fromLane, lastElapsed) : GRASS_Y;
		player.toBaseY = toLane.type === 'river' ? LOG_TOP_Y + logBob(toLane, lastElapsed) : GRASS_Y;
		// 50% of jumps are special: front flip, backflip, or a 360 spin either way
		player.special = null;
		if (jumpRng() < 0.5) {
			player.special = ['front', 'back', 'left', 'right'][Math.floor(jumpRng() * 4)];
		}
		player.jumpDur = player.special ? JUMP_TIME_SPECIAL : JUMP_TIME;
		onJumpStart(player.special);
	}

	function land(elapsed) {
		const lane = lanes.get(player.toLane);
		extendTo(player.toLane + LOOKAHEAD);
		player.lane = lane.index;
		player.z = lane.z;
		player.jumpT = 0;
		player.x = wrapX(player.x);
		player.state = 'idle';
		resetRotations();
		player.idleT = 0;
		const prevBest = bestLane;
		if (lane.type === 'grass') {
			player.y = GRASS_Y;
			player.riding = false;
			lastGrass = lane.index;
			if (lane.index > bestLane) {
				bestLane = lane.index;
				onScore(bestLane, bestLane - prevBest);
			}
			onLand('grass', { checkpoint: lane.checkpoint && lane.index > prevBest });
			if (bufferedJump) { bufferedJump = false; startJump(); }
			return;
		}
		// river: only a log catches the beaver
		const L = logLengthAt(lane, elapsed);
		const d = player.x - nearestLogCenter(lane, player.x, elapsed);
		if (Math.abs(d) <= L / 2 + LAND_TOL) {
			player.y = LOG_TOP_Y + logBob(lane, elapsed);
			player.riding = true;
			if (lane.index > bestLane) {
				bestLane = lane.index;
				onScore(bestLane, bestLane - prevBest);
			}
			onLand('log', {});
			if (bufferedJump) { bufferedJump = false; startJump(); }
		} else {
			player.state = 'splash';
			player.splashT = 0;
			player.riding = false;
			player.special = null;
			player.respawnPop = 1;
			bufferedJump = false;
			spawnSplash(clamp(player.x, -halfW + 0.25, halfW - 0.25), lane.z);
			onSplash(lane);
		}
	}

	function respawn() {
		const lane = lanes.get(lastGrass);
		player.lane = lastGrass;
		player.z = lane.z;
		player.x = 0;
		player.y = GRASS_Y;
		player.state = 'idle';
		player.riding = false;
		player.dx = 0;
		player.splashT = 0;
		player.idleT = 0;
		player.respawnPop = 0;
		resetRotations();
		bufferedJump = false;
	}

	/* ---- initial lanes + camera ------------------------------------------------ */
	recomputeLayout();
	P0 = P;
	riverRemaining = 2 + laneRng.int(4);   // first river run: 2..5 lanes
	extendTo(10);                           // shore (-8..-1), start + 3 grass, first river run...
	updateCameraTransform(true);
	applyPlayerTransform(0);

	function updateCameraTransform(snap = false) {
		if (snap) { camZ = player.z - followOff; }
		camera.setPosition(0, 0.25 + CAM_DIST * SIN_P, camZ + CAM_DIST * COS_P);
	}

	/* ---- stepping / rendering -------------------------------------------------- */
	function applyPlayerTransform(elapsed, dt = 0) {
		let y = player.y;
		let scale = 1;
		if (player.state === 'idle' && player.respawnPop < 1) {
			player.respawnPop = Math.min(1, player.respawnPop + dt / 0.26);
			const t = player.respawnPop;
			scale = 0.25 + 0.75 * easeOutBack(t);
			y += 0.55 * Math.sin(Math.PI * t);
		}
		playerRoot.setPosition(player.x, y, player.z);
		flipPivot.setLocalEulerAngles(player.flipDeg, 0, player.rollDeg);
		yawPivot.setLocalEulerAngles(0, player.yawDeg, 0);
		yawPivot.setLocalScale(scale, scale, scale);
	}

	function step(dt, elapsed) {
		lastElapsed = elapsed;
		waterMat.setParameter('uTime', elapsed);
		// layout can change when the host settles the viewport or the device rotates
		const cw = canvas.clientWidth || window.innerWidth;
		const ch = canvas.clientHeight || window.innerHeight;
		if (cw !== viewW || ch !== viewH) {
			recomputeLayout();
			for (const lane of lanes.values()) { syncLaneTiles(lane); }
			player.x = wrapX(player.x);
		}
		extendTo(player.lane + LOOKAHEAD);

		// camera + lane visibility + logs
		const visibleHalf = H / SIN_P + 2.4;
		for (const lane of lanes.values()) {
			const near = Math.abs(lane.z - camZ) <= visibleHalf;
			if (lane.group.enabled !== near) { lane.group.enabled = near; }
			if (near && lane.type === 'river') { updateLaneVisuals(lane, elapsed); }
		}

		// player
		if (player.state === 'idle') {
			const lane = lanes.get(player.lane);
			player.idleT += dt;
			if (lane.type === 'river') {
				player.x = wrapX(player.x + laneVelocity(lane, elapsed) * dt);
				player.y = LOG_TOP_Y + logBob(lane, elapsed);
				player.riding = true;
			} else {
				player.y = GRASS_Y;
				player.riding = false;
			}
			// idle wiggle: a gentle 3D sway so the low-poly beaver reads in depth
			const blend = Math.min(1, player.idleT * 5.0);
			player.yawDeg = (Math.sin(elapsed * 2.1 + 0.4) * 15 + Math.sin(elapsed * 1.13) * 5) * blend;
			player.rollDeg = Math.sin(elapsed * 2.1 + 1.5) * 2.4 * blend;
			player.flipDeg = 0;
		} else if (player.state === 'jump') {
			player.jumpT += dt / player.jumpDur;
			const t = Math.min(1, player.jumpT);
			const e = smooth(t);
			// sideways momentum from the log we left is carried the same horizontal
			// distance whether the hop is a quick one or a slower special flip
			player.x = wrapX(player.x + player.dx * JUMP_TIME * (dt / player.jumpDur));
			player.z = lerp(player.fromZ, player.toZ, e);
			player.y = lerp(player.fromBaseY, player.toBaseY, e) + JUMP_HEIGHT * 4 * t * (1 - t);
			player.rollDeg = 0;
			if (player.special === 'front') {
				player.flipDeg = -360 * e; player.yawDeg = 0;
			} else if (player.special === 'back') {
				player.flipDeg = 360 * e; player.yawDeg = 0;
			} else if (player.special === 'left') {
				player.flipDeg = 0; player.yawDeg = 360 * e;
			} else if (player.special === 'right') {
				player.flipDeg = 0; player.yawDeg = -360 * e;
			} else {
				// ordinary hop: a small forward tuck
				player.flipDeg = -16 * Math.sin(Math.PI * t); player.yawDeg = 0;
			}
			if (t >= 1) {
				land(elapsed);
			}
		} else if (player.state === 'splash') {
			player.splashT += dt;
			const t = clamp01(player.splashT / 0.55);
			player.y = LOG_TOP_Y - 3.2 * easeInCubic(t);
			player.flipDeg = -28 * t;
			player.yawDeg = 0;
			player.rollDeg = 0;
			if (player.splashT >= SPLASH_TIME) {
				respawn();
			}
		}

		stepRipples(dt);
		// camera eases after the beaver (including the scroll back after a splash)
		const camTarget = player.z - followOff;
		camZ += (camTarget - camZ) * (1 - Math.exp(-dt * CAM_SMOOTH));
		updateCameraTransform(false);
		applyPlayerTransform(elapsed, dt);
	}

	/* ---- screen-space helpers for the tutorial ------------------------------- */
	const tmp = new Vec3();
	function project(x, y, z) {
		const s = camera.camera.worldToScreen(tmp.set(x, y, z), new Vec3());
		return { x: s.x, y: s.y };
	}

	/** Screen position of the beaver's body centre. */
	function playerScreen() {
		return project(player.x, player.y + 0.86 * BEAVER_SCALE, player.z);
	}

	/** Screen position of the best log to aim for in the lane ahead (or null). */
	function targetLogScreen(elapsed) {
		const next = lanes.get(player.lane + 1);
		if (!next || next.type !== 'river') { return null; }
		const phaseW = next.phaseFrac * spacing + logTravelAt(next, elapsed);
		let best = null, bestD = Infinity;
		for (let k = 0; k < nLogs; k++) {
			const cx = mod(phaseW + k * spacing + P, wrapPeriod) - P;
			if (Math.abs(cx) > halfW - 0.15) { continue; }
			const d = Math.abs(cx - player.x);
			if (d < bestD) { bestD = d; best = cx; }
		}
		if (best === null) { return null; }
		return project(best, LOG_TOP_Y, next.z);
	}

	/* ---- public surface -------------------------------------------------------- */
	function tryJump() {
		if (player.state === 'idle') { startJump(); return true; }
		if (player.state === 'jump' && player.jumpT > 0.55) { bufferedJump = true; }
		return false;
	}

	return {
		app, camera, light, lanes,
		hatIndex, hatName: hatDef.name,
		step, tryJump, playerScreen, targetLogScreen,
		getState() {
			return {
				state: player.state, lane: player.lane, x: player.x, z: player.z, y: player.y,
				riding: player.riding, special: player.special, best: bestLane, lastGrass,
				nextType: lanes.get(player.lane + 1)?.type ?? null,
				laneType: lanes.get(player.lane)?.type ?? null,
				hat: hatDef.name, spacing, nLogs, P, halfW, H, camZ,
			};
		},
		layout: { get P() { return P; }, get spacing() { return spacing; }, get nLogs() { return nLogs; }, get halfW() { return halfW; } },
	};
}
