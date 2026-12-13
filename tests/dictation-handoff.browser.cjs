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
        await page.route('https://api.openai.com/**', route => route.fulfill({ status: 503 }));
        await page.addInitScript(() => {
            Object.defineProperty(navigator, 'vendor', { value: 'Apple Computer, Inc.' });
            const getMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
            window.audioRequests = 0;
            navigator.mediaDevices.getUserMedia = async constraints => {
                if (constraints.video && window.awaitPermission) {
                    await new Promise(resolve => { window.allowCamera = resolve; });
                    window.awaitPermission = false;
                }
                if (constraints.audio) {
                    window.audioRequests++;
                    if (window.speech) throw new Error('Two microphone owners');
                }
                return getMedia(constraints);
            };
            window.speechStarts = 0;
            window.SpeechRecognition = window.webkitSpeechRecognition = class {
                start() {
                    if (window.speech) throw new Error('The previous recognizer still owns the mic');
                    const preview = document.getElementById('preview');
                    if (!document.getElementById('capture').hidden) {
                        window.startedWithFrame = !!preview.srcObject && preview.readyState >= 2 && preview.videoWidth > 0;
                    }
                    window.speech = this;
                    window.speechStarts++;
                    if (!window.stallStart) this.onstart();
                }
                abort() {
                    // WebKit can release the microphone without reporting end.
                    window.previousSpeech = this;
                    window.speech = undefined;
                }
                stop() {
                    setTimeout(() => {
                        window.speech = undefined;
                        this.onend();
                    }, 30);
                }
            };
        });
        const say = (text, isFinal) => page.evaluate(([transcript, isFinal]) => {
            const result = Object.assign([{ transcript }], { isFinal });
            window.speech.onresult({ resultIndex: 0, results: [result] });
        }, [text, isFinal]);
        const base = process.env.APEX_TEST_URL || 'http://127.0.0.1:8000';
        await page.goto(base + '/inspection-capture.html');
        // A typed opening does not establish that native dictation works.
        const opening = 'Water loss in the hall bathroom.';
        await page.locator('#openingVoice').tap();
        await say(opening, true);
        assert.equal(await page.locator('#openingText').inputValue(), opening);
        await page.locator('#openingVoice').tap();
        // Configure transcription after a successful browser-only opening.
        await page.evaluate(() => localStorage.setItem('chatgpt_api_key', 'sk-test'));
        // On the first visit the permission sheet may still be covering the
        // page. Starting WebKit speech then can give us start but no audio.
        await page.evaluate(() => { window.awaitPermission = true; });
        await page.locator('#openCamera').tap();
        await page.waitForFunction(() => window.allowCamera);
        assert.equal(await page.evaluate(() => window.speechStarts), 1, 'Wait for camera permission before starting camera speech');
        await page.evaluate(() => window.allowCamera());

        const shutter = page.locator('#shutter:enabled');
        const field = page.locator('#captureDock #voiceText');
        const notes = ['Here is the vanity.', 'Here is the sink.', 'Here is the supply line under the sink.'];
        for (const [i, text] of notes.entries()) {
            if (i === 1) await page.locator('#voice:enabled:not([data-recording])').tap();
            if (i === 2) await page.locator('#openCamera').tap();
            await shutter.waitFor();
            await page.locator('#voice[data-recording]').waitFor();
            await page.waitForFunction(() => window.speech || window.audioRequests, null, { timeout: 4000 });
            assert.ok(await page.evaluate(() => window.startedWithFrame));
            assert.deepEqual(await page.evaluate(() => [window.speechStarts, window.audioRequests, window.speech?.lang]),
                [i + 2, 0, 'en-US'], 'Use the working opening recognizer without a second microphone owner');
            const interim = text.slice(0, -1);
            await say(interim, false);
            assert.equal(await page.locator('#voiceStatus').innerText(), 'Live dictation');
            assert.ok(await field.isVisible());
            assert.equal(await field.inputValue(), [...notes.slice(0, i), interim].join('\n'));
            await shutter.tap();
            await say(text, true);
            assert.equal(await field.inputValue(), notes.slice(0, i + 1).join('\n'));
            // Stop just the mic, close the camera with the mic on, then reopen.
            await page.locator(i === 1 ? '#closeCamera' : '#voice').tap();
            await page.waitForFunction(text => Object.values(InspectionStore.get().observations)
                .some(note => note.details === text), text);
        }
        await page.evaluate(() => InspectionStore.flush());
        await page.reload();
        const saved = await page.evaluate(() => {
            const { photos, observations } = InspectionStore.get();
            return {
                opening: observations['field-capture-opening'].dictated,
                notes: Object.values(observations).map(note => note.details),
                links: Object.values(photos).map(photo => {
                    const note = observations[photo.fieldCaptureNoteId];
                    return [photo.fieldCaptureShot, note.fieldCaptureShot, note.details];
                })
            };
        });
        assert.equal(saved.opening, true);
        assert.deepEqual(saved.notes, [opening, ...notes]);
        assert.deepEqual(saved.links, notes.map(note => ['water-hall-bathroom', 'water-hall-bathroom', note]));

        // The inspection still knows which speech path worked after a reload.
        // A service error with no end event must release the recognizer before
        // requesting the recorder and keep the previous words and shutter link.
        const fourth = 'The floor is dry.';
        const fifth = 'The baseboard is dry.';
        await page.route('https://api.openai.com/v1/audio/transcriptions', route =>
            route.fulfill({ json: { text: fifth } }));
        await page.locator('#openCamera').tap();
        await shutter.waitFor();
        await say(fourth, true);
        await shutter.tap();
        await page.evaluate(() => window.speech.onerror({ error: 'network' }));
        await page.locator('#voiceStatus').filter({ hasText: /mic restarted/i }).waitFor({ timeout: 6000 });
        await page.evaluate(() => {
            window.previousSpeech.onstart();
            window.previousSpeech.onresult({ results: [Object.assign([{ transcript: 'Stale words.' }], { isFinal: true })] });
            window.previousSpeech.onend();
        });
        await shutter.tap();
        await page.waitForTimeout(350);
        await page.locator('#voice[data-recording]').tap();
        await page.waitForFunction(text => Object.values(InspectionStore.get().observations)
            .some(note => note.details === text && note.audioKey), fifth);
        assert.equal(await page.evaluate(() => window.audioRequests), 1);
        assert.equal(await field.inputValue(), [...notes, fourth, fifth].join('\n'));
        assert.deepEqual(await page.evaluate(() => {
            const record = InspectionStore.get();
            return Object.values(record.photos).slice(-2).map(photo => record.observations[photo.fieldCaptureNoteId]?.details);
        }), [fourth, fifth]);

        // WebKit can report start, then never supply audio, speech, error
        // or end. Recover within this take, including its first shutter tap.
        await page.reload();
        await page.locator('#openCamera').tap();
        await shutter.tap();
        assert.equal(await page.locator('#voiceStatus').innerText(), 'Waiting for audio…');
        const video = () => page.locator('#preview').evaluate(el => el.srcObject.getVideoTracks()[0].id);
        const track = await video();
        await page.waitForFunction(() => window.speechStarts === 2, null, { timeout: 6500 });
        await page.evaluate(() => {
            window.previousSpeech.onresult({ results: [Object.assign([{ transcript: 'Stale words.' }], { isFinal: true })] });
            window.previousSpeech.onend();
            window.speech.onaudiostart();
        });
        assert.equal(await video(), track);
        assert.equal(await page.evaluate(() => window.audioRequests), 0);
        const sixth = 'Here is the bathroom overview.';
        await say(sixth, false);
        assert.ok(await field.isVisible() && (await field.inputValue()).endsWith(sixth));
        await say(sixth, true);
        await page.locator('#voice').tap();
        await page.waitForFunction(text => {
            const record = InspectionStore.get();
            const latest = Object.values(record.photos).at(-1);
            return record.observations[latest.fieldCaptureNoteId]?.details === text;
        }, sixth);
        assert.doesNotMatch(await field.inputValue(), /Stale words/);
        // An active mic can be quiet while the inspector frames a shot.
        await page.locator('#voice:enabled:not([data-recording])').tap();
        await page.evaluate(() => window.speech.onaudiostart());
        assert.equal(await page.locator('#voiceStatus').innerText(), 'Mic on · Waiting for words');
        await page.waitForTimeout(4500);
        assert.equal(await page.evaluate(() => window.speechStarts), 3, 'Quiet is not a stalled mic');
        await page.locator('#closeCamera').tap();

        // No start or error callback at all. The shutter must stay usable.
        await page.reload();
        await page.evaluate(() => { window.stallStart = true; });
        await page.locator('#openCamera').tap();
        await shutter.waitFor();
        await page.locator('#voiceStatus').filter({ hasText: /mic restarted/i }).waitFor({ timeout: 10000 });
        assert.equal(await page.evaluate(() => window.audioRequests), 1);
        assert.ok(await shutter.isEnabled());

        // Two starts with no audio must not loop. With live transcription
        // configured the existing recorder takes over after the single retry.
        await page.reload();
        await page.locator('#openCamera').tap();
        await shutter.waitFor();
        await page.locator('#voiceStatus').filter({ hasText: /mic restarted/i }).waitFor({ timeout: 14000 });
        assert.deepEqual(await page.evaluate(() => [window.speechStarts, window.audioRequests]), [2, 1]);
        assert.ok(await shutter.isEnabled());
        assert.deepEqual(errors, []);
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
