import test from 'node:test';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { startVoicePreview } from '../inspection-voice-preview.js';

// Feed the same 100 ms buffers as the audio worklet through WebKit's
// ScriptProcessor fallback. The only clock driving phrase cuts is the PCM.
async function microphone(t, respond = () => 200, suspended = false, options) {
    const rate = 16000;
    const track = new EventTarget();
    const processor = { connect() {}, disconnect() {} };
    const calls = [], captions = [], statuses = [];
    const window = Object.assign(new EventTarget(), {
        AudioContext: class {
            state = suspended ? 'suspended' : 'running';
            async resume() {
                if (!suspended) this.state = 'running';
            }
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
        calls.push({ file, signal, language: body.get('language'), prompt: body.get('prompt') });
        const response = await respond(calls.length, file);
        const status = typeof response === 'number' ? response : 200;
        const text = typeof response === 'number' ? 'phrase' + calls.length : response;
        return { ok: status === 200, status, json: async () => typeof text === 'string' ? { text } : text };
    }
    const globals = { window, fetch, document: new EventTarget(), navigator: { onLine: true } };
    let preview;
    t.after(() => preview?.stop());
    for (const [key, value] of Object.entries(globals)) {
        const previous = Object.getOwnPropertyDescriptor(globalThis, key);
        Object.defineProperty(globalThis, key, { value, configurable: true });
        t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key]);
    }
    preview = startVoicePreview(text => captions.push(text), status => statuses.push(status), undefined, options);
    await preview.attach({ getAudioTracks: () => [track] });
    function feed(samples) {
        processor.onaudioprocess({
            inputBuffer: { getChannelData: () => samples },
            outputBuffer: { getChannelData: () => new Float32Array(samples.length) }
        });
    }
    async function frames(count, amplitude = 0) {
        const samples = Float32Array.from({ length: rate / 10 }, (_, i) => amplitude * Math.sin(i * Math.PI / 25));
        for (let i = 0; i < count; ++i) feed(samples);
        await settle();
    }
    return { frames, feed, calls, captions, statuses, track, stop: preview.stop, unlock() { suspended = false; } };
}

test('a suspended live preview explains how to resume and recovers on the same mic', async t => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    let now = 0;
    t.mock.method(performance, 'now', () => now);
    const { frames, statuses, unlock, captions } = await microphone(t, undefined, true);
    now = 2000;
    t.mock.timers.tick(1500);
    assert.match(statuses.at(-1), /tap to resume live text/i);
    unlock();
    document.dispatchEvent(new Event('touchend'));
    await frames(9, 0.1);
    assert.equal(statuses.at(-1), 'Live dictation');
    assert.deepEqual(captions, ['phrase1']);
});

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

const phrase = 'This is a water loss.';
const rate = 16000;

async function checkOpening(t, speech) {
    const uploads = [];
    const { feed, frames, captions } = await microphone(t, async (n, file) => {
        const pcm = new Int16Array(await file.arrayBuffer(), 44);
        // Only a WAV carrying the whole utterance, within 16-bit quantization,
        // earns the full transcript. A split recreates the reported mishearing.
        const intact = speech.every((sample, i) => Math.abs(sample - pcm[i] / 32768) < 0.0001);
        uploads.push(intact);
        return intact ? phrase : n === 1 ? 'This is a wall.' : 'Water loss.';
    }, false, { opening: true });
    const frame = rate / 10;
    const input = new Float32Array(Math.ceil(speech.length / frame) * frame);
    input.set(speech);
    for (let i = 0; i < input.length; i += frame) {
        feed(input.subarray(i, i + frame));
        await settle();
    }
    await frames(30);
    assert.deepEqual(uploads, [true], 'One intact utterance and no second upload during the pause');
    assert.deepEqual(captions, [phrase]);
}

test('a short opening ending just before a live preview does not repeat during silence', t =>
    checkOpening(t, Float32Array.from({ length: 1.95 * rate }, (_, i) => 0.2 * Math.sin(i * 0.1))));

for (const voice of ['slt', 'kal', 'rms', 'awb']) {
    for (const speed of [0.85, 1, 1.15]) {
        test(`opening “${phrase}” reaches live transcription intact (${voice} at ${speed}×)`, t => {
            const { status, stdout, stderr, error } = spawnSync('ffmpeg', [
                '-loglevel', 'error', '-f', 'lavfi', '-i', `flite=text=This is a water loss:voice=${voice}`,
                '-af', 'atempo=' + speed, '-ar', String(rate), '-ac', '1', '-f', 'f32le', '-'
            ]);
            if (error?.code === 'ENOENT' || /No such filter|Could not find voice/i.test(stderr)) {
                return t.skip('FFmpeg with Flite voices is optional');
            }
            assert.equal(status, 0, String(stderr));
            assert.ok(stdout.length);
            return checkOpening(t, new Float32Array(stdout.buffer, stdout.byteOffset, stdout.length / 4));
        });
    }
}

test('an opening that crosses the preview deadline can revise the unfinished phrase before Stop', async t => {
    const replies = ['This is a wall.', 'This is a water loss.', 'The wall is wet.'];
    const { frames, captions, calls } = await microphone(t, n => replies[n - 1], false, { opening: true });
    await frames(20, 0.12);
    assert.deepEqual(captions, ['This is a wall.']);
    await frames(4, 0.16);
    await frames(3);
    assert.equal(captions.at(-1), 'This is a water loss.');
    const [early, complete] = await Promise.all(calls.map(async ({ file }) => new Uint8Array(await file.arrayBuffer(), 44)));
    assert.deepEqual(complete.slice(0, early.length), early);
    assert.ok(complete.length > early.length);
    assert.doesNotMatch(calls[1].prompt, /This is a wall/);
    await frames(15);
    await frames(8, 0.14);
    await frames(4);
    assert.equal(captions.at(-1), 'This is a water loss. The wall is wet.');
    assert.match(calls[2].prompt, /This is a water loss\./);
    assert.equal(calls.length, 3);
});

test('opening revisions preserve earlier observations and reject non-English replacements', async t => {
    const replies = ['This is a wall.', 'There is no water loss.', { language: 'es', text: 'No hay agua.' }];
    const { frames, captions } = await microphone(t, n => replies[n - 1], false, { opening: true });
    await frames(8, 0.11);
    await frames(5);
    await frames(15, 0.16);
    await frames(4, 0.15);
    await frames(3);
    assert.deepEqual(captions, ['This is a wall.', 'This is a wall. There is no water loss.']);
});

test('a gap before the deadline keeps the next word intact and carries context without echoing it', async t => {
    const { frames, calls, captions } = await microphone(t, n => n === 1
        ? 'This is the bathroom.' : 'This is the bathroom. These are overview shots.');
    await frames(7, 0.1);
    await frames(1, 0.008); // A pause with background sound, still above the mic threshold.
    await frames(2, 0.2);
    assert.deepEqual(captions, ['This is the bathroom.']);
    await frames(13, 0.2);
    assert.equal(calls.length, 2);
    const [first, second] = await Promise.all(calls.map(async call => new Int16Array(await call.file.arrayBuffer(), 44)));
    assert.ok(first.length > 7 * 1600 && first.length < 8 * 1600, 'the cut falls in the quiet gap');
    assert.equal(first.length + second.length, 23 * 1600);
    assert.ok(second.slice(0, 8 * 1600 - first.length).every(value => Math.abs(value) < 300));
    assert.ok(second[8 * 1600 - first.length + 1] > 0);
    assert.ok(calls.every(call => call.language === 'en' && call.prompt.includes('English')));
    assert.match(calls[1].prompt, /This is the bathroom\./);
    assert.equal(captions.at(-1), 'This is the bathroom. These are overview shots.');
});

test('a non-English response cannot replace live text or influence the next phrase', async t => {
    const replies = [
        { language: 'en-US', text: 'Bathroom overview.' },
        { language: 'es', text: 'Esta es la cocina.' },
        { language: 'English', text: 'I see no damage.' }
    ];
    const { frames, calls, captions, statuses } = await microphone(t, n => replies[n - 1]);
    await frames(9, 0.1);
    await frames(15, 0.1);
    assert.deepEqual(captions, ['Bathroom overview.']);
    assert.doesNotMatch(statuses.at(-1), /no words/i);
    await frames(15, 0.1);
    assert.doesNotMatch(calls[2].prompt, /cocina|Bathroom overview/);
    assert.equal(captions.at(-1), 'Bathroom overview. I see no damage.');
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

test('recording reports real input before live text and distinguishes an empty response', async t => {
    let release;
    const response = new Promise(resolve => { release = resolve; });
    const { frames, statuses, captions } = await microphone(t, n => n === 1 ? response : 'Bathroom overview.');
    await frames(6);
    await frames(1, 0.2); // A click is not sustained sound.
    await frames(4);
    assert.deepEqual(statuses, []);
    await frames(3, 0.001);
    assert.equal(statuses.at(-1), 'Recording · Sound detected');
    await frames(3);
    assert.equal(statuses.at(-1), 'Recording · Transcribing…');
    assert.deepEqual(captions, []);
    release('');
    await settle();
    assert.match(statuses.at(-1), /no words/i);
    assert.deepEqual(captions, []);
    await frames(12, 0.001);
    assert.deepEqual(captions, ['Bathroom overview.']);
    assert.equal(statuses.at(-1), 'Live dictation');
});

test('a continuous quiet voice does not become its own noise floor', async t => {
    const { frames, captions } = await microphone(t);
    await frames(9, 0.001);
    await frames(15, 0.001);
    await frames(15, 0.001);
    assert.equal(captions.at(-1), 'phrase1 phrase2 phrase3');
});

test('more input cannot hide a blocked transcription service', async t => {
    const { frames, calls, statuses, captions } = await microphone(t, () => 401);
    await frames(10, 0.02);
    await frames(5);
    await frames(20, 0.02);
    assert.equal(calls.length, 1);
    assert.deepEqual(captions, []);
    assert.match(statuses.at(-1), /key/i);
});

test('losing and recovering the live mic signal does not imply that words were heard', async t => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    let now = 0;
    t.mock.method(performance, 'now', () => now);
    const { frames, statuses, calls, captions } = await microphone(t);
    now = 7000;
    await frames(1);
    t.mock.timers.tick(750);
    assert.equal(statuses.at(-1), 'No live mic signal');
    await frames(2, 0.00001);
    assert.equal(statuses.at(-1), 'Recording · Waiting for speech');
    assert.equal(calls.length, 0);
    assert.deepEqual(captions, []);
    await frames(2, 0.03);
    assert.equal(statuses.at(-1), 'Recording · Sound detected');
});
