/* ==========================================================================
   Seeded randomness.

   Every roll in the game -- the hat, river lengths, log layout, speeds, the
   50% special-jump chance and the grass decorations -- comes from a stream
   created here. The host's `seed` config value (a string, set per post) feeds
   a small string hash and then mulberry32, so two plays of the same post deal
   the same river. Nothing in the game touches Math.random().
   ========================================================================== */

/** xmur3 string hash -> 32-bit seed. */
function hashSeed(str) {
	let h = 1779033703 ^ str.length;
	for (let i = 0; i < str.length; i++) {
		h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
		h = (h << 13) | (h >>> 19);
	}
	h = Math.imul(h ^ (h >>> 16), 2246822507);
	h = Math.imul(h ^ (h >>> 13), 3266489909);
	return (h ^ (h >>> 16)) >>> 0;
}

/** mulberry32: tiny, fast, good enough for a one-minute arcade run. */
export function createRng(seed = 'beaver') {
	let a = hashSeed(String(seed));
	function next() {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	}
	next.range = (lo, hi) => lo + (hi - lo) * next();
	next.int = (n) => Math.floor(next() * n);
	next.pick = (arr) => arr[Math.floor(next() * arr.length)];
	return next;
}
