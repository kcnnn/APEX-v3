const assert = require('node:assert/strict');
const { chromium } = require('playwright');

(async () => {
    const browser = await chromium.launch({
        ...(process.env.APEX_CHROMIUM ? { executablePath: process.env.APEX_CHROMIUM } : { channel: 'chrome' }),
        args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']
    });
    try {
        const page = await browser.newPage({ viewport: { width: 390, height: 740 }, isMobile: true, hasTouch: true });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.addInitScript(() => {
            Object.defineProperty(navigator, 'vendor', { value: 'Apple Computer, Inc.' });
            const getMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
            window.mics = 0;
            navigator.mediaDevices.getUserMedia = async options => {
                if (options.audio) {
                    window.mics++;
                    if (window.speech) throw new Error('Speech still owns the mic');
                }
                return getMedia(options);
            };
            window.starts = 0;
            window.SpeechRecognition = undefined;
            window.webkitSpeechRecognition = class {
                start() {
                    if (window.speech) throw new Error('Two live recognizers');
                    window.speech = this;
                    window.starts++;
                    if (!window.missingStart) this.onstart();
                }
                abort() {
                    window.oldSpeech = this;
                    window.speech = undefined; // No end callback
                }
                stop() {
                    if (window.retract) this.onresult({ results: [window.result('Water loss', true)] });
                    window.speech = undefined;
                    this.onend();
                }
            };
            window.result = (transcript, isFinal) => Object.assign([{ transcript }], { isFinal });
        });
        const base = process.env.APEX_TEST_URL || 'http://127.0.0.1:8000';
        await page.route('https://api.openai.com/**', route => route.fulfill({ status: 503 }));
        await page.goto(base + '/inspection-capture.html');
        const mic = page.locator('#openingVoice');
        const text = page.locator('#openingText');
        const status = page.locator('#openingStatus');
        const shutter = page.locator('#shutter:enabled');
        const counters = () => page.evaluate(() => [window.starts, window.mics]);

        // Speech reports start but never gets input. The new recognizer
        // should take over without another tap or a competing mic request.
        await page.locator('#typeOpeningNote').tap();
        await text.fill('Inspection at noon.');
        await mic.tap();
        assert.equal(await status.innerText(), 'Waiting for audio…');
        await page.waitForFunction(() => window.starts === 2, null, { timeout: 6500 });
        await page.evaluate(() => {
            window.oldSpeech.onresult({ results: [window.result('Stale hail claim.', true)] });
            window.oldSpeech.onend();
            window.speech.onaudiostart();
            window.speech.onresult({ results: [window.result('Water loss', true), window.result('in the hall bathroom.', false)] });
            window.retract = true;
        });
        const opening = 'Inspection at noon.\nWater loss in the hall bathroom.';
        assert.equal(await text.inputValue(), opening);
        assert.deepEqual(await counters(), [2, 0]);
        await mic.tap();
        await page.locator('#openCamera').tap();
        await shutter.waitFor();
        await page.evaluate(() => {
            window.retract = false;
            window.speech.onresult({ results: [window.result('Bathroom overview.', false)] });
        });
        assert.equal(await page.locator('#captureDock #voiceText').inputValue(), 'Bathroom overview.');
        await shutter.tap();
        await page.locator('#voice').tap();
        await page.waitForFunction(() => Object.values(InspectionStore.get().photos)[0]?.fieldCaptureNoteId);
        assert.deepEqual(await page.evaluate(() => {
            const { observations, photos } = InspectionStore.get();
            const photo = Object.values(photos)[0];
            return [observations['field-capture-opening'].details, photo.fieldCaptureShot, observations[photo.fieldCaptureNoteId].details];
        }), [opening, 'water-hall-bathroom', 'Bathroom overview.']);
        assert.deepEqual(await counters(), [3, 0]);

        // A service that never starts can be stopped during recovery.
        await page.evaluate(() => { localStorage.clear(); });
        await page.reload();
        await page.evaluate(() => { window.missingStart = true; });
        await mic.tap();
        await page.waitForFunction(() => window.starts === 2, null, { timeout: 8500 });
        await mic.tap();
        await page.locator('#openingText:read-write').waitFor();
        assert.deepEqual(await counters(), [2, 0]);

        // An explicit permission denial must not start a recorder, even
        // with an API key and a browser that omits the end callback.
        await page.evaluate(() => { window.missingStart = false; });
        await mic.tap();
        await page.evaluate(() => {
            localStorage.setItem('chatgpt_api_key', 'sk-test');
            window.speech.onerror({ error: 'not-allowed' });
        });
        await status.filter({ hasText: /blocked/i }).waitFor({ timeout: 4000 });
        assert.deepEqual(await counters(), [3, 0]);
        assert.ok(await text.isEditable() && await mic.isEnabled());

        // Service failure is different. Release speech, fall back to a
        // recorder and keep using that path in the camera after reload.
        await page.route('https://api.openai.com/v1/audio/transcriptions', route =>
            route.fulfill({ json: { text: 'Water loss in the kitchen.' } }));
        await page.evaluate(() => localStorage.removeItem('chatgpt_api_key'));
        await mic.tap();
        await page.evaluate(() => {
            localStorage.setItem('chatgpt_api_key', 'sk-test');
            window.speech.onerror({ error: 'network' });
        });
        await page.waitForFunction(() => window.mics === 1, null, { timeout: 4000 });
        await status.filter({ hasText: /mic restarted|transcrib/i }).waitFor();
        await page.waitForTimeout(400);
        await mic.tap();
        await page.locator('#openCamera').waitFor({ timeout: 6000 });
        assert.equal(await page.evaluate(() => InspectionStore.get().observations['field-capture-opening'].dictated), true);
        await page.reload();
        await page.locator('#openCamera').tap();
        await shutter.waitFor();
        assert.deepEqual(await counters(), [0, 1]);
        assert.deepEqual(errors, []);
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
