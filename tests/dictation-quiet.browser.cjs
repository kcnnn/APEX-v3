const assert = require('node:assert/strict');
const { chromium } = require('playwright');

(async () => {
    const browser = await chromium.launch({
        ...(process.env.APEX_CHROMIUM ? { executablePath: process.env.APEX_CHROMIUM } : { channel: 'chrome' }),
        args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']
    });
    try {
        const page = await browser.newPage({
            viewport: { width: 390, height: 740 }, isMobile: true, hasTouch: true,
            userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 Version/18.3 Mobile/15E148 Safari/604.1'
        });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.addInitScript(() => {
            localStorage.setItem('chatgpt_api_key', 'sk-test');
            Object.defineProperty(navigator, 'vendor', { value: 'Apple Computer, Inc.' });
            // Model a WebKit source that keeps supplying silent frames to the
            // preview while the original microphone is available to the recorder.
            const createSource = AudioContext.prototype.createMediaStreamSource;
            window.bindings = [];
            AudioContext.prototype.createMediaStreamSource = function (stream) {
                window.bindings.push(stream.getAudioTracks()[0].id);
                if (window.bindings.length === 1) {
                    window.silence = window.testMic.createMediaStreamDestination();
                    return createSource.call(this, window.silence.stream);
                }
                return createSource.call(this, stream);
            };
            window.requests = 0;
            const getMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
            navigator.mediaDevices.getUserMedia = async ({ video, audio }) => {
                const stream = video ? await getMedia({ video }) : new MediaStream();
                if (audio) {
                    window.requests++;
                    const context = window.testMic ||= new AudioContext();
                    const output = context.createMediaStreamDestination();
                    const gain = context.createGain();
                    const tone = context.createOscillator();
                    tone.frequency.value = 320;
                    gain.gain.value = 0.001;
                    tone.connect(gain).connect(output);
                    // The inspector starts speaking softly after framing a first photo.
                    window.speakQuietly = () => {
                        tone.start(context.currentTime);
                        tone.stop(context.currentTime + 0.7);
                    };
                    window.track = output.stream.getAudioTracks()[0];
                    stream.addTrack(window.track);
                }
                return stream;
            };
        });
        const preview = 'Here is the door.';
        const final = 'Here is the door casing.';
        const audible = [];
        await page.route('https://api.openai.com/v1/responses', route => route.fulfill({ status: 503 }));
        await page.route('https://api.openai.com/v1/audio/transcriptions', route => {
            const body = route.request().postDataBuffer();
            if (body.includes('live-voice.wav')) {
                const wave = body.indexOf('RIFF');
                const size = wave >= 0 ? body.readUInt32LE(wave + 40) : 0;
                let peak = 0;
                for (let i = wave + 44; i < wave + 44 + size; i += 2) peak = Math.max(peak, Math.abs(body.readInt16LE(i)));
                audible.push(peak);
                return route.fulfill({ json: { text: preview } });
            }
            return route.fulfill({ json: { text: final, segments: [{ start: 4.6, text: final }] } });
        });
        await page.goto((process.env.APEX_TEST_URL || 'http://127.0.0.1:8000') + '/inspection-capture.html');
        await page.locator('#typeOpeningNote').tap();
        await page.locator('#openingText').fill('Water loss in the bathroom.');
        await page.locator('#openingFallback button').tap();
        await page.locator('#openCamera').tap();
        const shutter = page.locator('#shutter:enabled');
        const recording = page.locator('#voice[data-recording]');
        const field = page.locator('#captureDock #voiceText');
        const camera = () => page.locator('#preview').evaluate(el => el.srcObject.getVideoTracks()[0].id);
        await recording.waitFor();
        await shutter.tap();
        const originalCamera = await camera();
        await page.waitForFunction(() => window.testMic?.currentTime > 4.5);
        assert.deepEqual(audible, [], 'Silence must not trigger live transcription');
        assert.doesNotMatch(await field.getAttribute('placeholder'), /check your microphone|speak closer/i);
        assert.doesNotMatch(await page.locator('#voiceStatus').innerText(), /no speech|no live mic|muted/i);
        // An actual interruption is distinct from framing a photo in silence.
        await page.evaluate(() => {
            Object.defineProperty(window.track, 'muted', { value: true, configurable: true });
            window.track.dispatchEvent(new Event('mute'));
        });
        await page.locator('#voiceStatus').filter({ hasText: /muted/i }).waitFor({ timeout: 3000 });
        await page.evaluate(() => {
            delete window.track.muted;
            window.track.dispatchEvent(new Event('unmute'));
            window.speakQuietly();
        });
        await shutter.tap();
        await page.waitForFunction(text => document.getElementById('voiceText').value.includes(text),
            preview, { timeout: 8000 });
        assert.ok(audible.length && audible.every(peak => peak > 100), 'The quiet preview should be amplified');
        assert.equal(await page.evaluate(() => window.requests), 1);
        assert.ok(await page.evaluate(() => window.bindings.length === 2 && window.bindings.every(id => id === window.track.id)));
        assert.doesNotMatch(await page.locator('#voiceStatus').innerText(), /muted|no live mic/i);
        assert.equal(await field.inputValue(), preview);
        assert.ok(await recording.isVisible() && await shutter.isVisible());
        assert.equal(await camera(), originalCamera);
        await recording.tap();
        await page.waitForFunction(text => document.getElementById('voiceText').value === text, final);
        const result = await page.evaluate(() => {
            const record = InspectionStore.get();
            const photos = Object.values(record.photos);
            const notes = Object.values(record.observations).filter(note => note.audioKey);
            return {
                photos: photos.length, notes: notes.map(note => note.details),
                linked: record.observations[photos[1].fieldCaptureNoteId]?.details
            };
        });
        assert.deepEqual(result, { photos: 2, notes: [final], linked: final });
        assert.deepEqual(errors, []);
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
