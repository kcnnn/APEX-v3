const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const mobileContext = require('./dictation-browser.cjs');

// Synthesize the actual English phrases locally when FFmpeg has Flite.
// A varying, pulsed PCM signal keeps the test runnable with Playwright alone.
function speechSamples(text) {
    const { status, stdout } = spawnSync('ffmpeg', [
        '-loglevel', 'error', '-f', 'lavfi', '-i', 'flite=text=' + text + ':voice=slt',
        '-ar', '16000', '-ac', '1', '-f', 'f32le', '-'
    ]);
    if (status === 0 && stdout.length) return stdout.toString('base64');
    const samples = Float32Array.from({ length: 32000 }, (_, i) =>
        0.08 * Math.sin(i * 0.1 + Math.sin(i * 0.001)) * Math.sin(i * Math.PI / 2700) ** 2);
    return Buffer.from(samples.buffer).toString('base64');
}

(async () => {
    const browser = await mobileContext();
    try {
        const base = process.env.APEX_TEST_URL || 'http://127.0.0.1:8000';
        const takes = [
            { preview: 'Water loss', final: 'Water loss under the hall bathroom sink.' },
            { preview: 'Bathroom overview', final: 'Bathroom overview from the doorway.' },
            { preview: 'This is a water loss.', final: 'This is a water loss.' }
        ];
        const page = await browser.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.route('https://api.openai.com/**', route => route.fulfill({ status: 503 }));
        await page.addInitScript(takes => {
            localStorage.setItem('chatgpt_api_key', 'sk-test');
            Object.defineProperty(navigator, 'vendor', { value: 'Apple Computer, Inc.' });
            const owners = window.owners = [];
            const tracks = window.tracks = [];
            const uploads = window.uploads = [];
            // Native speech is advertised but never produces a word. Starting
            // the recorder only after a timeout would lose the first phrase.
            window.SpeechRecognition = undefined;
            window.webkitSpeechRecognition = class {
                start() {
                    owners.push(tracks.some(t => t.readyState === 'live') ? 'overlap' : 'browser speech');
                    window.speech = this;
                    this.onstart?.();
                    this.onaudiostart?.();
                }
                stop() { window.speech = undefined; this.onend?.(); }
            };
            // WPE may lack the final encoder. Preview audio always goes through
            // the real Web Audio graph and the app's WAV generation.
            window.MediaRecorder ??= class {
                mimeType = 'audio/mp4';
                start() { this.state = 'recording'; }
                stop() {
                    this.state = 'inactive';
                    this.ondataavailable({ data: new Blob(['encoded audio'], { type: this.mimeType }) });
                    this.onstop();
                }
            };
            let openingTap = false;
            window.addEventListener('click', event => { openingTap = !!event.target.closest('#openingVoice'); }, true);
            window.addEventListener('click', () => { openingTap = false; });
            const getMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
            navigator.mediaDevices.getUserMedia = async ({ audio, video }) => {
                if (!audio) return getMedia({ video });
                owners.push(openingTap ? 'opening tap' : video ? 'camera' : 'late mic');
                if (window.denyMic) throw new DOMException('Denied', 'NotAllowedError');
                const stream = video ? await getMedia({ video }) : new MediaStream();
                const context = window.input ||= new AudioContext();
                const output = context.createMediaStreamDestination();
                const pcm = Uint8Array.from(atob(takes[window.shortOpening ? 2 : tracks.length].samples), c => c.charCodeAt(0));
                const buffer = context.createBuffer(1, pcm.length / 4, 16000);
                buffer.getChannelData(0).set(new Float32Array(pcm.buffer));
                const source = context.createBufferSource();
                source.buffer = buffer;
                source.connect(output);
                source.start(context.currentTime + 0.12);
                const [track] = output.stream.getAudioTracks();
                tracks.push(track);
                stream.addTrack(track);
                return stream;
            };
            // Inspect the outgoing file before WebKit strips multipart bytes
            // from intercepted requests. Only the transcription service is mocked.
            const send = window.fetch;
            window.fetch = async (url, options) => {
                if (!String(url).endsWith('/audio/transcriptions')) return send(url, options);
                const file = options.body.get('file');
                const live = file.name === 'live-voice.wav';
                const take = window.shortOpening ? 2 : tracks.length - 1;
                const repeated = uploads.some(upload => upload.take === take && upload.live);
                const bytes = await file.arrayBuffer();
                const valid = live ? new DataView(bytes).getUint32(40, true) === bytes.byteLength - 44 &&
                    new Int16Array(bytes, 44).some(sample => Math.abs(sample) > 100) : bytes.byteLength > 0;
                const model = options.body.get('model');
                uploads.push({ take, live, valid, model, language: options.body.get('language') });
                if (window.rejectAccess) return new Response('', { status: 401 });
                if (window.shortOpening && model === 'gpt-4o-transcribe') return new Response('', { status: 403 });
                let text = live ? (repeated ? '' : takes[take].preview) : takes[take].final;
                if (live && window.shortOpening) {
                    const seconds = (bytes.byteLength - 44) / new DataView(bytes).getUint32(28, true);
                    if (seconds < 1.3) text = repeated ? 'Water loss.' : 'This is a wall.';
                }
                // The English service can attach a misheard syllable to a valid phrase.
                const result = { language: 'en', text: text + ' Šats?' };
                return new Response(JSON.stringify(result), { headers: { 'Content-Type': 'application/json' } });
            };
        }, takes.map(take => ({ ...take, samples: speechSamples(take.final) })));

        await page.goto(base + '/inspection-capture.html');
        async function checkLive(index, field, mic) {
            await page.waitForFunction(({ field, words }) => {
                const editor = document.getElementById(field);
                const rect = editor.getBoundingClientRect();
                return editor.value === words && rect.top >= 0 && rect.bottom <= innerHeight &&
                    document.elementFromPoint(rect.x + 12, rect.y + 12) === editor;
            }, { field, words: takes[index].preview }, { timeout: 10000 });
            assert.ok(await mic.isVisible());
            const uploads = await page.evaluate(() => window.uploads);
            assert.ok(uploads.some(upload => upload.take === index && upload.live && upload.valid));
            assert.ok(uploads.every(upload => upload.language === 'en' && (upload.take !== index || upload.live)));
            assert.equal(await page.evaluate(() => window.tracks.at(-1).readyState), 'live');
        }
        const opening = page.locator('#openingVoice');
        await opening.tap();
        assert.deepEqual(await page.evaluate(() => window.owners), ['opening tap']);
        await checkLive(0, 'openingText', page.locator('#openingVoice[data-recording]'));
        assert.ok(await page.locator('#openingStatus').evaluate(el => el.style.getPropertyValue('--mic-level')));
        assert.equal(await page.evaluate(() => Object.keys(InspectionStore.get().observations).length), 0);
        await opening.tap();
        await page.locator('#openCamera').waitFor();
        assert.equal(await page.evaluate(() => InspectionStore.get().observations['field-capture-opening'].details), takes[0].final);
        assert.equal(await page.evaluate(() => window.uploads.at(-1).model), 'gpt-4o-transcribe');
        assert.equal(await page.evaluate(() => window.tracks[0].readyState), 'ended');

        await page.locator('#openCamera').tap();
        await page.locator('#shutter:enabled').tap();
        const cameraMic = page.locator('#voice[data-recording]');
        await checkLive(1, 'voiceText', cameraMic);
        assert.deepEqual(await page.evaluate(() => window.owners), ['opening tap', 'camera']);
        await cameraMic.tap();
        await page.waitForFunction(expected => {
            const { observations, photos } = InspectionStore.get();
            const photo = Object.values(photos)[0];
            return photo && observations[photo.fieldCaptureNoteId]?.details === expected;
        }, takes[1].final, { timeout: 8000 });
        assert.deepEqual(await page.evaluate(() => window.tracks.map(track => track.readyState)), ['ended', 'ended']);
        assert.deepEqual(await page.evaluate(() => window.uploads.filter(upload => !upload.live && upload.valid)
            .map(upload => upload.take)), [0, 1]);

        // Keep a short opening intact in the live field. If the project lacks
        // access to the full model, finish with the available model instead.
        await page.locator('#closeCamera').tap();
        await page.evaluate(() => localStorage.clear());
        await page.reload();
        await page.evaluate(() => { window.shortOpening = true; });
        await opening.tap();
        await checkLive(2, 'openingText', page.locator('#openingVoice[data-recording]'));
        await opening.tap();
        await page.locator('#openCamera').waitFor();
        assert.equal(await page.evaluate(() => InspectionStore.get().observations['field-capture-opening'].details), takes[2].final);
        assert.deepEqual(await page.evaluate(() => window.uploads.filter(upload => !upload.live).map(upload => upload.model)),
            ['gpt-4o-transcribe', 'gpt-4o-mini-transcribe']);

        // The service can reject a configured key. The existing typed draft
        // stays in the editor and there is only one microphone owner at a time.
        await page.evaluate(() => localStorage.clear());
        await page.reload();
        await page.evaluate(() => { window.rejectAccess = true; });
        const editor = page.locator('#openingText');
        await page.locator('#typeOpeningNote').tap();
        await editor.fill('Reported this morning.');
        await opening.tap();
        await page.waitForFunction(() => window.speech, null, { timeout: 10000 });
        assert.deepEqual(await page.evaluate(() => window.owners), ['opening tap', 'browser speech']);
        await page.evaluate(() => window.speech.onresult({
            results: [Object.assign([{ transcript: 'Water loss in the bathroom.' }], { isFinal: false })]
        }));
        const recovered = 'Reported this morning.\nWater loss in the bathroom.';
        assert.equal(await editor.inputValue(), recovered);
        await opening.tap();
        await page.locator('#openCamera').waitFor();
        assert.equal(await page.evaluate(() => InspectionStore.get().observations['field-capture-opening'].details), recovered);

        // Permission denial is final for this tap. Don't try another service.
        await page.evaluate(() => localStorage.clear());
        await page.reload();
        await page.evaluate(() => { window.denyMic = true; });
        await opening.tap();
        await page.locator('#openingStatus').filter({ hasText: /blocked/ }).waitFor({ timeout: 2500 });
        assert.deepEqual(await page.evaluate(() => window.owners), ['opening tap']);
        assert.ok(await editor.isEditable() && await opening.isEnabled());
        assert.deepEqual(errors, []);
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
