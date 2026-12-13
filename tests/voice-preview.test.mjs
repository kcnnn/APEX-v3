import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { startVoicePreview } from '../inspection-voice-preview.js';

// Feed the same 100 ms buffers as the audio worklet through WebKit's
// ScriptProcessor fallback. The only clock driving phrase cuts is the PCM.
async function microphone(t, respond = () => 200) {
    const rate = 16000;
    const track = new EventTarget();
    const processor = { connect() {}, disconnect() {} };
    const calls = [], captions = [];
    const window = Object.assign(new EventTarget(), {
        AudioContext: class {
            state = 'running';
            sampleRate = rate;
            createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
            createScriptProcessor() { return processor; }
            async close() {}
        },
        isAPIKeyConfigured: () => true,
        getAPIKey: () => 'sk-test',
        InspectionStore: { cleanFieldTranscript: text => text }
    });
    async function fetch(url, { body, signal }) {
        const file = body.get('file');
        calls.push({ file, signal });
        const status = await respond(calls.length);
        const text = 'phrase' + calls.length;
        return { ok: status === 200, status, json: async () => ({ text }) };
    }
    const globals = { window, fetch, document: new EventTarget(), navigator: { onLine: true } };
    let preview;
    t.after(() => preview?.stop());
    for (const [key, value] of Object.entries(globals)) {
        const previous = Object.getOwnPropertyDescriptor(globalThis, key);
        Object.defineProperty(globalThis, key, { value, configurable: true });
        t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key]);
    }
    preview = startVoicePreview(text => captions.push(text));
    await preview.attach({ getAudioTracks: () => [track] });
    async function frames(count, amplitude = 0) {
        const samples = Float32Array.from({ length: rate / 10 }, (_, i) => amplitude * Math.sin(i * Math.PI / 25));
        for (let i = 0; i < count; ++i) processor.onaudioprocess({
            inputBuffer: { getChannelData: () => samples },
            outputBuffer: { getChannelData: () => new Float32Array(samples.length) }
        });
        await settle();
    }
    return { frames, calls, captions, track, stop: preview.stop };
}

test('a soft first phrase needs no calibration silence and short phrases survive pauses', async t => {
    const { frames, calls, captions, track } = await microphone(t);
    await frames(8, 0.001);
    await frames(3);
    assert.deepEqual(captions, ['phrase1']);
    const pcm = new Int16Array(await calls[0].file.arrayBuffer(), 44);
    assert.ok(pcm.some(value => value > 100), 'the quiet preview was amplified');
    await frames(20);
    track.muted = true;
    await frames(15, 0.2);
    track.muted = false;
    await frames(1, 0.2);
    await frames(10);
    assert.equal(calls.length, 1, 'silence, muted frames and a single click produce no requests');
    await frames(3, 0.1);
    await frames(3);
    assert.deepEqual(captions, ['phrase1', 'phrase1 phrase2']);
});

test('continuous speech produces successive live captions without reusing audio', async t => {
    const { frames, captions, calls } = await microphone(t);
    await frames(9, 0.1);
    assert.deepEqual(captions, ['phrase1']);
    await frames(15, 0.1);
    assert.deepEqual(captions, ['phrase1', 'phrase1 phrase2']);
    assert.deepEqual(calls.map(({ file }) => file.size), [44 + 14400 * 2, 44 + 24000 * 2]);
});

test('a transient failure retries a short clip once during the pause, without repeating its caption', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { frames, calls, captions } = await microphone(t, n => n === 1 ? 503 : 200);
    await frames(9, 0.1);
    assert.equal(calls.length, 1);
    t.mock.timers.tick(350);
    await settle();
    assert.equal(calls.length, 2);
    assert.deepEqual(await calls[0].file.arrayBuffer(), await calls[1].file.arrayBuffer());
    assert.deepEqual(captions, ['phrase2']);
    t.mock.timers.tick(10000);
    assert.equal(calls.length, 2);
});

test('stop cancels a scheduled retry and ignores reconnects', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { frames, calls, captions, stop } = await microphone(t, () => 503);
    await frames(9, 0.1);
    stop();
    t.mock.timers.tick(10000);
    window.dispatchEvent(new Event('online'));
    await settle();
    assert.equal(calls.length, 1);
    assert.deepEqual(captions, []);
});

test('a failed retry does not loop, and a stopped request cannot change the next note', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let resolve;
    const response = new Promise(done => { resolve = done; });
    const { frames, calls, captions, stop } = await microphone(t, n => n < 3 ? 503 : response);
    await frames(9, 0.1);
    t.mock.timers.tick(350);
    await settle();
    t.mock.timers.tick(10000);
    assert.equal(calls.length, 2);
    await frames(9, 0.1);
    assert.equal(calls.length, 3);
    stop();
    assert.equal(calls[2].signal.aborted, true);
    resolve(200);
    await settle();
    assert.deepEqual(captions, []);
});
