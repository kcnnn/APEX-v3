const assert = require('node:assert/strict');
const mobileContext = require('./dictation-browser.cjs');

(async () => {
    const base = process.env.APEX_TEST_URL || 'http://127.0.0.1:8000';
    const opening = 'Water loss in the bathroom.';
    const preview = 'Bathroom overview.';
    const final = 'Bathroom overview from the door.';
    for (const stopEarly of [false, true]) {
        const browser = await mobileContext();
        try {
            const page = await browser.newPage();
            const errors = [];
            page.on('pageerror', error => errors.push(error.message));
            await page.addInitScript(() => {
                Object.defineProperty(navigator, 'vendor', { value: 'Apple Computer, Inc.' });
                window.owners = [];
                // Some Linux WebKit builds lack the final file encoder. Keep
                // the real Web Audio path, which is what supplies live words.
                window.MediaRecorder ??= class {
                    mimeType = 'audio/mp4';
                    start() { this.state = 'recording'; }
                    stop() {
                        this.state = 'inactive';
                        this.ondataavailable({ data: new Blob(['encoded audio'], { type: this.mimeType }) });
                        this.onstop();
                    }
                };
                window.audible = [];
                // WebKit may omit multipart file bytes from network interception.
                // Check the actual PCM samples as they leave the page instead.
                const send = window.fetch;
                window.fetch = async function(url, options) {
                    if (String(url).endsWith('/audio/transcriptions')) {
                        const file = options.body.get('file');
                        if (file.name === 'live-voice.wav') {
                            const buffer = await file.arrayBuffer();
                            const samples = new Int16Array(buffer, 44);
                            window.audible.push(new DataView(buffer).getUint32(40, true) === samples.length * 2 &&
                                samples.some(value => value !== 0));
                        }
                    }
                    return send.call(this, url, options);
                };
                window.SpeechRecognition = undefined;
                window.webkitSpeechRecognition = class {
                    start() {
                        if (window.speech || window.track?.readyState === 'live') throw new Error('Concurrent mic owners');
                        window.owners.push('native');
                        window.speech = this;
                        this.onstart();
                        // On camera open the browser starts audio but never
                        // reports sound, words, an error or a spontaneous end.
                        this.onaudiostart();
                    }
                    stop() {
                        setTimeout(() => {
                            window.speech = undefined;
                            this.onend();
                        }, 40);
                    }
                    abort() { this.stop(); }
                };
                const getMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
                navigator.mediaDevices.getUserMedia = async options => {
                    if (!options.audio) return getMedia(options);
                    window.owners.push(window.speech ? 'overlap' : 'recorder');
                    const stream = options.video ? await getMedia({ video: options.video }) : new MediaStream();
                    const source = window.source = new AudioContext();
                    const output = source.createMediaStreamDestination();
                    const tone = source.createOscillator();
                    const gain = source.createGain();
                    gain.gain.value = 0.03;
                    tone.connect(gain).connect(output);
                    tone.start(source.currentTime + 0.4);
                    tone.stop(source.currentTime + 1.1);
                    window.track = output.stream.getAudioTracks()[0];
                    stream.addTrack(window.track);
                    return stream;
                };
            });
            const audible = () => page.evaluate(() => window.audible);
            let finals = 0;
            await page.route('https://api.openai.com/**', route => route.fulfill({ status: 503 }));
            await page.route('https://api.openai.com/v1/audio/transcriptions', route => {
                const body = route.request().postDataBuffer();
                if (body.includes('live-voice.wav')) {
                    return route.fulfill({ json: { text: preview } });
                }
                finals++;
                return route.fulfill({ json: { text: final } });
            });
            await page.goto(base + '/inspection-capture.html');
            const openingMic = page.locator('#openingVoice');
            await openingMic.tap();
            await page.evaluate(transcript => {
                window.speech.onresult({ results: [Object.assign([{ transcript }], { isFinal: false })] });
            }, opening);
            assert.equal(await page.locator('#openingText').inputValue(), opening);
            await openingMic.tap();
            // Configure transcription after a successful browser-only opening.
            await page.evaluate(() => localStorage.setItem('chatgpt_api_key', 'sk-test'));
            await page.locator('#openCamera').tap();
            const mic = page.locator('#voice[data-recording]');
            const shutter = page.locator('#shutter:enabled');
            const field = page.locator('#captureDock #voiceText');
            const status = page.locator('#voiceStatus');
            const camera = () => page.locator('#preview').evaluate(el => el.srcObject.getVideoTracks()[0].id);
            await mic.waitFor();
            assert.deepEqual(await page.evaluate(() => window.owners), ['native', 'native']);
            assert.match(await status.innerText(), /waiting for words/i);
            if (stopEarly) {
                await mic.tap();
                await page.locator('#voice:enabled:not([data-recording])').waitFor();
                await page.waitForTimeout(6500);
                assert.deepEqual(await page.evaluate(() => window.owners), ['native', 'native']);
                assert.equal(await mic.count(), 0);
                assert.ok(await shutter.isVisible());
                assert.deepEqual(await audible(), []);
            } else {
                await shutter.tap();
                const track = await camera();
                await page.waitForFunction(text => document.getElementById('voiceText').value === text,
                    preview, { timeout: 13000 });
                assert.deepEqual(await page.evaluate(() => window.owners), ['native', 'native', 'recorder']);
                assert.deepEqual(await audible(), [true], 'A non-silent preview must reach transcription during the take');
                assert.equal(finals, 0);
                assert.match(await status.innerText(), /live dictation/i);
                assert.ok(await mic.isVisible() && await shutter.isVisible());
                assert.equal(await camera(), track);
                assert.ok(await field.evaluate(el => {
                    const box = el.getBoundingClientRect();
                    return box.height && box.top >= 0 && box.bottom <= innerHeight &&
                        document.elementFromPoint(box.x + 10, box.y + 10) === el;
                }), 'Words must be visible in the camera before the inspector taps Stop');
                await mic.tap();
                await page.waitForFunction(expected => {
                    const { photos, observations } = InspectionStore.get();
                    const photo = Object.values(photos)[0];
                    return photo && observations[photo.fieldCaptureNoteId]?.details === expected;
                }, final, { timeout: 8000 });
                assert.equal(await field.inputValue(), final);
                assert.equal(finals, 1);
                assert.equal(await page.evaluate(() => window.track.readyState), 'ended');

                // This inspection now has its own working camera path. A
                // reload should go straight to it, skipping the silent start.
                await page.evaluate(() => InspectionStore.flush());
                await page.reload();
                await page.locator('#openCamera').tap();
                await shutter.waitFor();
                await mic.waitFor();
                assert.deepEqual(await page.evaluate(() => window.owners), ['recorder']);
            }
            assert.deepEqual(errors, []);
        } finally {
            await browser.close();
        }
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
