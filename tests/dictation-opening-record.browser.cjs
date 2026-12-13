const assert = require('node:assert/strict');
const { chromium } = require('playwright');

(async () => {
    const browser = await chromium.launch({
        ...(process.env.APEX_CHROMIUM ? { executablePath: process.env.APEX_CHROMIUM } : { channel: 'chrome' }),
        args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']
    });
    try {
        const base = process.env.APEX_TEST_URL || 'http://127.0.0.1:8000';
        const openingDraft = 'Water loss in the bathroom.';
        const opening = 'Water loss under the hall bathroom sink.';
        const cameraDraft = 'Here is the vanity.';
        const cameraNote = 'Here is the vanity under the sink.';
        for (const failFinal of [false, true]) {
            const page = await browser.newPage({
                viewport: { width: 390, height: 740 }, isMobile: true, hasTouch: true,
                userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 Version/18.3 Mobile/15E148 Safari/604.1'
            });
            const errors = [];
            page.on('pageerror', error => errors.push(error.message));
            await page.addInitScript(() => {
                localStorage.setItem('chatgpt_api_key', 'sk-test');
                Object.defineProperty(navigator, 'vendor', { value: 'Apple Computer, Inc.' });
                window.SpeechRecognition = window.webkitSpeechRecognition = undefined;
                window.microphones = [];
                const getMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
                navigator.mediaDevices.getUserMedia = async ({ video, audio }) => {
                    const stream = video ? await getMedia({ video }) : new MediaStream();
                    if (!audio) return stream;
                    // One short audible burst per take, through real Web Audio and MediaRecorder.
                    const source = window.source ||= new AudioContext();
                    const tone = source.createOscillator();
                    const output = source.createMediaStreamDestination();
                    tone.connect(output);
                    tone.start(source.currentTime + 0.45);
                    tone.stop(source.currentTime + 1.15);
                    const track = output.stream.getAudioTracks()[0];
                    window.microphones.push(track);
                    stream.addTrack(track);
                    return stream;
                };
            });
            let camera = false;
            let finalRequests = 0;
            const audible = [];
            await page.route('https://api.openai.com/**', route => {
                if (!route.request().url().endsWith('/audio/transcriptions')) return route.fulfill({ status: 503 });
                const body = route.request().postDataBuffer();
                if (body.includes('live-voice.wav')) {
                    const wave = body.indexOf('RIFF');
                    const size = wave >= 0 ? body.readUInt32LE(wave + 40) : 0;
                    audible.push(size > 0 && body.subarray(wave + 44, wave + 44 + size).some(byte => byte !== 0));
                    return route.fulfill({ json: { text: camera ? cameraDraft : openingDraft } });
                }
                finalRequests++;
                if (failFinal) return route.fulfill({ status: 503 });
                return route.fulfill({ json: { text: camera ? cameraNote : opening } });
            });

            await page.goto(base + '/inspection-capture.html');
            const mic = page.locator('#openingVoice');
            const editor = page.locator('#openingText');
            const tracks = () => page.evaluate(() => window.microphones.map(track => track.readyState));
            const notes = () => page.evaluate(() => Object.values(InspectionStore.get().observations)
                .map(note => [note.location, note.details]));
            assert.ok(await mic.isEnabled(), 'A configured recorder can dictate the opening without browser speech');
            if (!failFinal) {
                await page.context().setOffline(true);
                await page.locator('#openingVoice:disabled').waitFor();
                assert.ok(await editor.isEditable());
                await page.context().setOffline(false);
                await page.locator('#openingVoice:enabled').waitFor();
            }
            await mic.tap();
            await page.waitForFunction(text => document.getElementById('openingText').value === text,
                openingDraft, { timeout: 12000 });
            assert.ok(await editor.isVisible());
            assert.equal(await mic.innerText(), 'Stop dictation');
            assert.deepEqual(await tracks(), ['live']);
            assert.deepEqual(audible, [true]);
            assert.deepEqual(await notes(), [], 'A live preview is not a saved observation');
            await mic.tap();

            if (failFinal) {
                await page.locator('#openingText:read-write').waitFor({ timeout: 8000 });
                assert.ok(await mic.isEnabled());
                assert.equal(await editor.inputValue(), openingDraft);
                assert.deepEqual(await notes(), []);
                assert.deepEqual(await tracks(), ['ended']);
                await editor.fill(opening);
                await page.locator('#openingFallback button').tap();
            }
            await page.locator('#openCamera').waitFor({ timeout: 8000 });
            assert.equal(finalRequests, 1);
            assert.deepEqual(await tracks(), ['ended']);
            assert.deepEqual(await notes(), [['Inspection opening', opening]]);
            if (!failFinal) {
                camera = true;
                await page.locator('#openCamera').tap();
                const shutter = page.locator('#shutter:enabled');
                await shutter.tap();
                await page.waitForFunction(text => document.getElementById('voiceText').value === text,
                    cameraDraft, { timeout: 12000 });
                assert.ok(await page.locator('#captureDock #voiceText').isVisible());
                assert.deepEqual(audible, [true, true]);
                assert.deepEqual(await tracks(), ['ended', 'live']);
                await page.locator('#voice[data-recording]').tap();
                await page.waitForFunction(text => {
                    const record = InspectionStore.get();
                    const photo = Object.values(record.photos)[0];
                    return photo && record.observations[photo.fieldCaptureNoteId]?.details === text;
                }, cameraNote, { timeout: 8000 });
                assert.equal(finalRequests, 2);
                assert.deepEqual(await tracks(), ['ended', 'ended']);
                assert.deepEqual(await notes(), [['Inspection opening', opening], ['Bathroom · Hall', cameraNote]]);
                assert.ok(await shutter.isEnabled());
            }
            assert.deepEqual(errors, []);
            await page.close();
        }
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
