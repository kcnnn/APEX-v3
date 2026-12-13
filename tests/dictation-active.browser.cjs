const assert = require('node:assert/strict');
const { chromium } = require('playwright');

(async () => {
    const browser = await chromium.launch({
        ...(process.env.APEX_CHROMIUM ? { executablePath: process.env.APEX_CHROMIUM } : { channel: 'chrome' }),
        args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']
    });
    try {
        const page = await browser.newPage({ viewport: { width: 390, height: 740 }, isMobile: true, hasTouch: true });
        await page.addInitScript(() => {
            Object.defineProperty(navigator, 'vendor', { value: 'Apple Computer, Inc.' });
            window.SpeechRecognition = window.webkitSpeechRecognition = class {
                start() { window.speech = this; this.onstart(); }
                stop() { window.speech = undefined; this.onend(); }
            };
        });
        const say = (text, isFinal) => page.evaluate(([transcript, isFinal]) => {
            const result = Object.assign([{ transcript }], { isFinal });
            window.speech.onresult({ resultIndex: 0, results: [result] });
        }, [text, isFinal]);
        const previous = 'Hall bathroom overview.';
        const current = 'Kitchen sink is dry.';
        const saved = text => page.waitForFunction(expected => Object.values(InspectionStore.get().observations)
            .some(note => note.details === expected), text);
        let release;
        const upload = new Promise(resolve => { release = resolve; });
        await page.route('https://api.openai.com/v1/responses', route => route.fulfill({ status: 503 }));
        await page.route('https://api.openai.com/v1/audio/transcriptions', async route => {
            await upload;
            await route.fulfill({ json: { text: previous } });
        });
        const base = process.env.APEX_TEST_URL || 'http://127.0.0.1:8000';
        await page.goto(base + '/inspection-capture.html');
        await page.locator('#openingVoice').tap();
        await say('Water loss at this property.', true);
        await page.locator('#openingVoice').tap();

        // Configure transcription after a successful browser-only opening.
        await page.evaluate(() => localStorage.setItem('chatgpt_api_key', 'sk-test'));
        // No room was named at the opening. Queue the first take offline.
        await page.context().setOffline(true);
        await page.locator('#openCamera').tap();
        const shutter = page.locator('#shutter:enabled');
        await shutter.tap();
        await page.waitForFunction(() => Object.values(InspectionStore.get().photos)[0]?.storageStatus === 'saved');
        await page.locator('#voice[data-recording]').tap();
        await page.waitForFunction(() => Object.values(InspectionStore.get().observations).some(note => note.audioPending));

        // Resume dictation before the older recording resolves its room.
        await page.context().setOffline(false);
        await page.locator('#voice:enabled:not([data-recording])').tap();
        await page.waitForFunction(() => window.speech);
        await say('Kitchen sink', false);
        const field = page.locator('#captureDock #voiceText:visible');
        assert.match(await field.inputValue(), /Kitchen sink$/);
        await shutter.tap();
        await page.waitForFunction(() => Object.values(InspectionStore.get().photos)[1]?.storageStatus === 'saved');
        release();
        await saved(previous);
        assert.match(await field.inputValue(), /Kitchen sink$/, 'An older upload must not replace live dictation');
        await say(current, true);
        assert.ok((await field.inputValue()).endsWith(current));
        await page.locator('#voice[data-recording]').tap();
        await saved(current);
        const links = await page.evaluate(() => {
            const { photos, observations } = InspectionStore.get();
            return Object.values(photos).map(photo => {
                const note = observations[photo.fieldCaptureNoteId];
                return [photo.fieldCaptureShot, note.fieldCaptureShot, note.details];
            });
        });
        assert.deepEqual(links, [
            ['water-hall-bathroom', 'water-hall-bathroom', previous],
            ['water-kitchen', 'water-kitchen', current]
        ]);
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
