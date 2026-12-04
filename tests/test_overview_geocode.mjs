/*
 * Overview geocoding chain — local verification.
 *
 * Run from the repo root:
 *     node tests/test_overview_geocode.mjs
 *
 * Exercises the real static/js/views/overview.js in a headless VM with a
 * controllable fetch stub: slow responses, out-of-order responses, duplicate
 * coordinates, card rebuilds/page changes, slot switching and rate limiting.
 * Asserts the exact card text and the number of /api/geocode requests made.
 *
 * No third-party dependencies, no backend, no browser.
 */
import assert from 'node:assert/strict';
import { createHarness, makeNode } from './helpers/overview_harness.mjs';

const results = [];
async function test(name, fn) {
    try {
        await fn();
        results.push({ name, ok: true });
        console.log(`  PASS  ${name}`);
    } catch (err) {
        results.push({ name, ok: false, err });
        console.log(`  FAIL  ${name}`);
        console.log(String(err && err.stack || err).split('\n').map(l => '        ' + l).join('\n'));
    }
}

const GEO_URL = '/api/geocode';
const geoKey = h => h.ctx._geoKey(10.1234, 20.5678);      // 10.123,20.568

/* Two-node page with distinct coordinates. */
function twoNodes() {
    return {
        '!a1': makeNode('!a1', 10.1234, 20.5678),   // key 10.123,20.568
        '!b2': makeNode('!b2', 11.2222, 21.3333),   // key 11.222,21.333
    };
}

/* ── 1. Cache hit renders immediately, without any request ───────────── */
await test('preloaded disk cache renders immediately and issues no geocode request', async () => {
    const h = await createHarness({
        nodes: { '!a1': makeNode('!a1', 10.1234, 20.5678) },
        diskCache: {
            '10.123,20.568': { short: 'Cached Place', full: 'Cached Place, Earth' },
        },
    });
    // The preload is asynchronous; in a real browser the first render happens
    // after it (or is backfilled when it lands). Give it a couple of ticks.
    await h.tick(0);
    h.render();
    await h.tick(500);
    assert.equal(h.cardText('!a1'), 'Cached Place');
    assert.equal(h.geocodeCount, 0, 'no request for a cached coordinate');
    assert.equal(h.state().latLonCache['10.123,20.568'].ts != null, true, 'ts stamped on load');
});

/* ── 2. Same coordinate requested exactly once and shared across cards ── */
await test('two nodes sharing one 3dp coordinate make exactly one request', async () => {
    const nodes = {
        '!n1': makeNode('!n1', 10.1234, 20.5678),
        '!n2': makeNode('!n2', 10.1231, 20.5679),   // same 3dp key
    };
    const h = await createHarness({ nodes });
    h.render();
    await h.tick(500);
    assert.equal(h.geocodeCount, 1, 'one request for the shared coordinate');
    assert.deepEqual(h.pendingGeocode().map(r => r.url), ['/api/geocode?lat=10.1234&lon=20.5678']);

    await h.resolveByUrl('lat=10.1234', { short: 'Shared Place', full: 'Shared Place, Earth' });
    await h.tick(500);
    assert.equal(h.cardText('!n1'), 'Shared Place');
    assert.equal(h.cardText('!n2'), 'Shared Place', 'sibling card at the same key gets the result');
    assert.equal(h.geocodeCount, 1);
});

/* ── 3. Same node is never enqueued twice ─────────────────────────────── */
await test('repeated enqueue for one node does not duplicate the request', async () => {
    const h = await createHarness({ nodes: { '!a1': makeNode('!a1', 12.5, 22.5) } });
    h.render();
    await h.tick(500);             // first dispatch fires at 350ms
    assert.equal(h.geocodeCount, 1);
    h.call('_geoEnqueue', '!a1', 12.5, 22.5);
    h.call('_geoEnqueue', '!a1', 12.5, 22.5);
    await h.tick(500);
    assert.equal(h.geocodeCount, 1, 'extra enqueues are deduplicated');
});

/* ── 4. Out-of-order slow responses land on the right cards ───────────── */
await test('out-of-order responses update their own cards only', async () => {
    const h = await createHarness({ nodes: twoNodes() });
    h.render();
    await h.tick(500);          // first dispatch at 350ms; second one starts after it
    assert.equal(h.geocodeCount, 1, 'first coordinate dispatched');
    await h.tick(500);
    assert.equal(h.geocodeCount, 2, 'second coordinate dispatched on the stagger');

    // Resolve the SECOND coordinate first, then the first.
    await h.resolveByUrl('lat=11.2222', { short: 'Second Place', full: 'Second Place, Earth' });
    assert.equal(h.cardText('!b2'), 'Second Place');
    assert.equal(h.cardText('!a1'), 'Resolving location...', 'first card still waiting');

    await h.resolveByUrl('lat=10.1234', { short: 'First Place', full: 'First Place, Earth' });
    assert.equal(h.cardText('!a1'), 'First Place');
    assert.equal(h.cardText('!b2'), 'Second Place');
    await h.tick(1000);
    assert.equal(h.geocodeCount, 2, 'no extra requests from late callbacks');
});

/* ── 5. Full rebuild backfills cached values instead of Resolving ─────── */
await test('full card rebuild immediately backfills cached locations', async () => {
    const h = await createHarness({ nodes: twoNodes() });
    h.render();
    await h.tick(500);
    await h.resolveByUrl('lat=10.1234', { short: 'Home', full: 'Home, Earth' });
    await h.tick(500);                              // second dispatch window
    await h.resolveByUrl('lat=11.2222', { short: 'Work', full: 'Work, Earth' });
    assert.equal(h.cardText('!a1'), 'Home');

    const before = h.geocodeCount;
    h.render();                     // full innerHTML rebuild
    await h.tick(10);
    assert.equal(h.cardText('!a1'), 'Home', 'cache backfilled on rebuild');
    assert.equal(h.cardText('!b2'), 'Work');
    assert.equal(h.geocodeCount, before, 'rebuild does not re-request cached coordinates');
});

/* ── 6. A response arriving after page change never writes to removed card */
await test('a stale page card is never updated by a late response', async () => {
    const pageOne = { '!a1': makeNode('!a1', 10.1234, 20.5678) };
    const h = await createHarness({ nodes: pageOne });
    h.render();
    await h.tick(500);
    const oldCard = h.cardElement('!a1');
    assert.ok(oldCard);
    const oldTextEl = oldCard.querySelector('.ov-nc-loc-txt');

    // Page 2 contains a different node; the first card is torn down.
    h.setNodes({ '!z9': makeNode('!z9', 30.5, 40.5) });
    h.setPage(2);
    h.render();
    await h.tick(100);
    assert.equal(h.cardElement('!a1'), null, 'old card removed from the page');
    assert.equal(oldTextEl.textContent, 'Resolving location...');

    await h.resolveByUrl('lat=10.1234', { short: 'Late Place', full: 'Late Place, Earth' });
    await h.tick(100);
    assert.equal(oldTextEl.textContent, 'Resolving location...', 'detached card untouched');
    assert.equal(h.cardElement('!a1'), null, 'no resurrected card');
});

/* ── 7. Slot switch invalidates node cache and in-flight results ─────── */
await test('slot switch drops in-flight results and node-level cache', async () => {
    const h = await createHarness({ nodes: { '!a1': makeNode('!a1', 10.1234, 20.5678) } });
    h.render();
    await h.tick(500);
    assert.equal(h.geocodeCount, 1);
    const pending = h.pendingGeocode();
    assert.equal(pending.length, 1);

    // Switch slot; NODE ID is the same but the coordinates are a new place.
    h.setSlot('node_2');
    h.setNodes({ '!a1': makeNode('!a1', 50.1111, 60.2222) });
    h.render();
    await h.tick(500);

    // Old slot's in-flight response must not paint the new-slot card.
    await pending[0].resolve({ short: 'Old Slot Place', full: 'Old Slot Place, Earth' });
    await h.tick(500);
    assert.equal(h.cardText('!a1'), 'Resolving location...', 'old-slot result discarded');
    assert.equal(h.state().geoCache['!a1'], undefined, 'node-level cache cleared on switch');

    // New slot's own request resolves normally.
    const fresh = h.pendingGeocode();
    assert.equal(fresh.length, 1, 'a fresh request is issued for the new slot');
    await h.resolveByUrl('lat=50.1111', { short: 'New Slot Place', full: 'New Slot Place, Earth' });
    await h.tick(500);
    assert.equal(h.cardText('!a1'), 'New Slot Place');
});

/* ── 8. Rate limiting stops this session and shows a visible warning ──── */
await test('rate_limited stops further requests and shows one visible warning', async () => {
    const h = await createHarness({ nodes: twoNodes() });
    h.render();
    await h.tick(500);
    assert.equal(h.geocodeCount, 1, 'starts with one in-flight request');

    await h.resolveByUrl('lat=10.1234', { error: 'rate_limited' });
    assert.equal(h.cardText('!a1'), 'Rate limited');
    assert.equal(h.state().geoRateLimited, true);
    assert.equal(h.toastCalls.length, 1, 'one visible rate-limit notice');
    assert.match(h.toastCalls[0].msg, /rate limit/i);

    // Queue was drained; the second card never gets a request.
    await h.tick(1000);
    const afterDrain = h.geocodeCount;
    assert.equal(afterDrain, 1, 'the second coordinate is never requested after a 429');
    assert.equal(h.cardText('!b2'), 'Resolving location...', 'queued card stays unresolved, no retry');

    // Even an explicit enqueue must not queue or request anything new.
    h.call('_geoEnqueue', '!a1', 10.1234, 20.5678);
    h.call('_geoEnqueue', '!b2', 11.2222, 21.3333);
    await h.tick(1000);
    assert.equal(h.geocodeCount, afterDrain, 'no requests after rate limit');
    assert.equal(h.toastCalls.length, 1, 'warning not repeated');
});

/* ── 9. Cache size cap evicts oldest, keeps newest ────────────────────── */
await test('cache cap evicts oldest entries and keeps newer ones', async () => {
    const h = await createHarness({ nodes: {} });
    const cap = h.ctx.GEO_CACHE_MAX;
    assert.equal(typeof cap, 'number');
    const ll = h.state().latLonCache;
    for (let i = 0; i < cap + 10; i++) ll['k' + i] = { short: 's' + i, ts: i + 1 };
    h.call('_geoTrimCache');
    assert.equal(Object.keys(ll).length, cap, 'latLonCache capped');
    assert.equal(ll['k0'], undefined, 'oldest dropped');
    assert.equal(ll['k' + (cap + 9)].short, 's' + (cap + 9), 'newest kept');

    const gc = h.state().geoCache;
    for (let i = 0; i < cap + 10; i++) gc['n' + i] = { short: 's', ts: i + 1 };
    h.call('_geoTrimCache');
    assert.equal(Object.keys(gc).length, cap, 'node cache capped');
    assert.equal(gc['n0'], undefined, 'oldest node entry dropped');
    assert.ok(gc['n' + (cap + 9)], 'newest node entry kept');
});

/* ── 10. Slow response: an earlier fast card must not block others ────── */
await test('slow response does not prevent a later fast response for another node', async () => {
    const h = await createHarness({ nodes: twoNodes() });
    h.render();
    await h.tick(500);
    await h.tick(500);
    assert.equal(h.geocodeCount, 2, 'both coordinates dispatched');
    const [slow, fast] = h.geocodeRequests;
    assert.equal(slow.url.includes('lat=10.1234'), true, 'first request is the slow one');

    await h.resolveByUrl('lat=11.2222', { short: 'Fast Place', full: 'Fast Place, Earth' });
    assert.equal(h.cardText('!b2'), 'Fast Place');
    assert.equal(h.cardText('!a1'), 'Resolving location...');

    await slow.resolve({ short: 'Slow Place', full: 'Slow Place, Earth' });
    await h.tick(100);
    assert.equal(h.cardText('!a1'), 'Slow Place');
    assert.equal(h.geocodeCount, 2);
});

/* ── 11. Soft re-render while a request is in flight does not requeue ─── */
await test('re-rendering while a lookup is in flight does not add a request', async () => {
    const h = await createHarness({ nodes: twoNodes() });
    h.render();
    await h.tick(500);
    await h.tick(500);               // both distinct coordinates dispatched
    assert.equal(h.geocodeCount, 2);

    h.render(true);                  // soft re-render, same cards
    h.render();                      // full rebuild, same page
    await h.tick(500);
    assert.equal(h.geocodeCount, 2, 'in-flight coordinates are not re-enqueued');

    await h.resolveByUrl('lat=10.1234', { short: 'Late Place', full: 'Late Place, Earth' });
    await h.tick(100);
    assert.equal(h.cardText('!a1'), 'Late Place', 'result paints the rebuilt card');
});

/* ── 12. Errors are cached per coordinate and not retried ─────────────── */
await test('a failed lookup is cached and not requested again', async () => {
    const h = await createHarness({ nodes: { '!a1': makeNode('!a1', 13.4, 23.4) } });
    h.render();
    await h.tick(500);
    assert.equal(h.geocodeCount, 1);

    await h.resolveByUrl('lat=13.4', { error: 'boom' });
    assert.equal(h.cardText('!a1'), 'Location unavailable');

    h.render();                      // rebuild
    await h.tick(500);
    h.call('_geoEnqueue', '!a1', 13.4, 23.4);
    await h.tick(500);
    assert.equal(h.geocodeCount, 1, 'no retry for a coordinate already attempted');
});

/* ── 13. Slot switch drops the queue, then the new slot queues anew ──── */
await test('slot switch clears the pending queue, not just in-flight requests', async () => {
    const h = await createHarness({ nodes: twoNodes() });
    h.render();
    await h.tick(500);               // only first coordinate dispatched; second queued

    const pendingUrl = h.pendingGeocode()[0].url;
    h.setSlot('node_3');
    h.setNodes({
        '!c3': makeNode('!c3', 70.4, 80.4),
        '!d4': makeNode('!d4', 71.5, 81.5),
    });
    h.render();
    await h.tick(500);

    assert.equal(h.state().geoQueue.length <= 1, true, 'queue bounded to new-slot work');
    // The old in-flight request was aborted (so it is no longer pending);
    // what remains pending belongs only to the new slot's coordinates.
    const live = h.pendingGeocode();
    assert.equal(live.length >= 1, true);
    const liveUrls = live.map(r => r.url).join(' ');
    assert.equal(liveUrls.includes('lat=70.4') || liveUrls.includes('lat=71.5'), true,
        'only new-slot coordinates are pending: ' + liveUrls);
    assert.equal(liveUrls.includes('lat=10.1234'), false, 'old coordinate no longer pending');
    assert.equal(h.abortedRequests().length, 1, 'old in-flight request was aborted');

    // The old slot's queued coordinate is never requested.
    const oldUrl = pendingUrl;
    await h.tick(1000);
    const allUrls = h.geocodeRequests.map(r => r.url);
    assert.equal(allUrls.includes('/api/geocode?lat=11.2222&lon=21.3333'), false,
        'old slot queued coordinate was dropped: ' + allUrls.join(' '));
    assert.ok(oldUrl);
});

/* ── 14. Soft update picks up a moved node's new coordinate ───────────── */
await test('soft update re-keys a moved node and looks up the new coordinate', async () => {
    const h = await createHarness({
        nodes: { '!a1': makeNode('!a1', 14.1111, 24.2222) },
        diskCache: { '14.111,24.222': { short: 'Old Home', full: 'Old Home, Earth' } },
    });
    await h.tick(0);
    h.render();
    await h.tick(500);
    assert.equal(h.cardText('!a1'), 'Old Home');

    // Node reports a new position; soft re-render should not keep the old name.
    h.setNodes({ '!a1': makeNode('!a1', 15.3333, 25.4444) });
    h.render(true);
    await h.tick(500);
    const card = h.cardElement('!a1');
    assert.equal(card.dataset.geoKey, '15.333,25.444', 'card re-keyed to the new position');
    assert.equal(h.cardText('!a1'), 'Resolving location...', 'old location not shown');
    assert.equal(h.geocodeCount >= 1, true, 'a lookup for the new coordinate was queued');

    await h.resolveByUrl('lat=15.3333', { short: 'New Home', full: 'New Home, Earth' });
    await h.tick(100);
    assert.equal(h.cardText('!a1'), 'New Home');
});

/* ── 15. A node that moves while still queued is re-enqueued once ─────── */
await test('moving while queued replaces the queued entry, not duplicates', async () => {
    // Two nodes so the second one stays queued behind the 350ms stagger.
    const h = await createHarness({
        nodes: {
            '!a1': makeNode('!a1', 16.1111, 26.2222),
            '!b2': makeNode('!b2', 17.4444, 27.5555),
        },
    });
    h.render();
    await h.tick(500);                     // coordinate A dispatched, B still queued
    assert.equal(h.geocodeCount, 1);
    assert.equal(h.state().geoQueue.length, 1, 'one coordinate is still queued');

    // Node behind the queue moves before its request is dispatched.
    const queuedNode = h.state().geoQueue[0].id;
    assert.equal(queuedNode, '!b2');
    h.setNodes({
        '!a1': makeNode('!a1', 16.1111, 26.2222),
        '!b2': makeNode('!b2', 18.6666, 28.7777),
    });
    h.render(true);
    await h.tick(500);

    const urls = h.geocodeRequests.map(r => r.url);
    assert.equal(urls.includes('/api/geocode?lat=17.4444&lon=27.5555'), false,
        'stale queued coordinate was dropped: ' + urls.join(' '));
    assert.equal(urls.includes('/api/geocode?lat=18.6666&lon=28.7777'), true,
        'new coordinate requested exactly once');
    assert.equal(urls.filter(u => u.includes('lat=18.6666')).length, 1, 'no duplicate for the moved node');
});

/* ── summary ──────────────────────────────────────────────────────────── */
const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (failed.length) process.exitCode = 1;
