const assert = require('node:assert/strict');
const mobileContext = require('./dictation-browser.cjs');

(async () => {
    const browser = await mobileContext();
    try {
        const page = await browser.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.addInitScript(() => {
            Object.defineProperty(navigator, 'vendor', { value: 'Apple Computer, Inc.' });
            const source = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'srcObject');
            Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', {
                ...source,
                set(stream) {
                    if (stream && this.id === 'preview' && !this.offsetHeight) {
                        throw new Error('Hidden preview can stall the first frame and mic on WebKit.');
                    }
                    source.set.call(this, stream);
                }
            });
            window.SpeechRecognition = undefined;
            window.webkitSpeechRecognition = class {
                start() {
                    (window.sessions ||= []).push(this);
                    window.speech = this;
                    this.onstart();
                    this.onaudiostart?.();
                }
                stop() {
                    if (this.held) window.say(this.held, true);
                    window.speech = undefined;
                    this.onend();
                }
            };
            window.say = (transcript, isFinal = false) => {
                window.speech.onresult({ results: [Object.assign([{ transcript }], { isFinal })] });
            };
            // Some speech services buffer a whole phrase until asked for a result.
            window.buffer = text => {
                window.speech.held = text;
                window.speech.onsoundstart?.();
            };
        });
        const base = process.env.APEX_TEST_URL || 'http://127.0.0.1:8000';
        await page.goto(base + '/inspection-capture.html');
        const opening = page.locator('#openingVoice');
        const mic = page.locator('#voice');
        const say = text => page.evaluate(text => window.say(text), text);
        const buffer = text => page.evaluate(text => window.buffer(text), text);
        const shutter = page.locator('#shutter:enabled');
        async function checkText(id, expected, dark = false) {
            // Check the current screen before Stop. Locator screenshots alone
            // scroll off-screen elements into view and can hide the bug.
            await page.waitForFunction(({ id, expected }) => {
                const el = document.getElementById(id);
                const r = el.getBoundingClientRect();
                return el.value.endsWith(expected) && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight + 1 &&
                    el === document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) &&
                    el.scrollHeight - el.scrollTop - el.clientHeight <= 2;
            }, { id, expected }, { timeout: 8500 });
            const image = await page.locator('#' + id).screenshot();
            const ink = await page.evaluate(async ({ png, dark }) => {
                const img = new Image();
                img.src = 'data:image/png;base64,' + png;
                await img.decode();
                const canvas = document.createElement('canvas');
                canvas.width = img.width;
                canvas.height = img.height;
                const ctx = canvas.getContext('2d');
                ctx.drawImage(img, 0, 0);
                const data = ctx.getImageData(12, 6, img.width - 24, img.height - 12).data;
                let count = 0;
                for (let i = 0; i < data.length; i += 4) {
                    if (dark ? data[i] > 180 : data[i] < 90) count++;
                }
                return count;
            }, { png: image.toString('base64'), dark });
            assert.ok(ink > 35, id + ' must actually paint contrasting text');
        }

        const long = 'Water loss. ' + 'Inspection from the entry. '.repeat(16) + 'Wet trim.';
        await opening.tap();
        await say(long);
        await checkText('openingText', long);
        for (const [width, height] of [[740, 320], [320, 600], [390, 710]]) {
            await page.setViewportSize({ width, height });
            await checkText('openingText', long);
        }
        await say('A water leak.');
        await opening.tap();
        await mic.tap();
        await buffer('Here is the bathroom overview.');
        assert.match(await page.locator('#voiceStatus').innerText(), /Sound detected/);
        await checkText('voiceText', 'bathroom overview.');
        await page.locator('#openCamera').tap();
        await shutter.waitFor();
        await say('The floor is wet.');
        await checkText('voiceText', 'Here is the bathroom overview. The floor is wet.', true);
        await mic.tap();
        await checkText('voiceText', 'Here is the bathroom overview. The floor is wet.', true);
        await page.locator('#closeCamera').tap();
        await page.evaluate(() => localStorage.clear());
        await page.reload();

        await opening.tap();
        await buffer('Water loss in the bathroom.');
        await checkText('openingText', 'bathroom.');
        assert.equal(await opening.innerText(), 'Stop dictation');
        await say('Leaking supply line.');
        await checkText('openingText', 'Leaking supply line.');
        await opening.tap();
        await page.locator('#openCamera').tap();
        await shutter.waitFor();
        // Safari may report only audiostart while the user is speaking.
        // No soundstart, speechstart, interim results, error or end.
        const status = page.locator('#voiceStatus');
        assert.equal(await status.innerText(), 'Mic on · Waiting for words');
        await page.evaluate(() => { window.speech.held = 'Bathroom overview.'; });
        await shutter.tap();
        await checkText('voiceText', 'Bathroom overview.', true);
        assert.equal(await mic.innerText(), 'Stop voice note');
        assert.equal(await status.innerText(), 'Live dictation');
        await say('Here is the vanity.');
        await checkText('voiceText', 'Here is the vanity.', true);
        await mic.tap();
        await page.waitForFunction(() => Object.values(InspectionStore.get().photos)[0]?.fieldCaptureNoteId);
        const words = await page.evaluate(() => Object.values(InspectionStore.get().observations).map(n => n.details).join(' '));
        assert.equal(words.replace(/\s+/g, ' '),
            'Water loss in the bathroom. Leaking supply line. Bathroom overview. Here is the vanity.');

        // With no transcription key the opening recognizer can announce
        // audio twice without sending a word. Never leave Stop on screen
        // indefinitely, lose the typed prefix or restart a third time.
        await page.locator('#closeCamera').tap();
        await page.evaluate(() => localStorage.clear());
        await page.reload();
        await page.locator('#typeOpeningNote').tap();
        const editor = page.locator('#openingText');
        await editor.fill('Reported this morning.');
        await opening.tap();
        await page.locator('#openingStatus').filter({ hasText: /keyboard/ }).waitFor({ timeout: 11000 });
        assert.deepEqual(await page.evaluate(() => window.sessions.map(s => s.continuous)), [true, false]);
        assert.equal(await editor.inputValue(), 'Reported this morning.');
        assert.ok(await editor.isEditable() && await opening.isEnabled());
        await opening.tap();
        await say('Water loss in the bathroom.');
        await checkText('openingText', 'Reported this morning.\nWater loss in the bathroom.');
        await opening.tap();
        await page.locator('#openCamera').waitFor();
        assert.deepEqual(errors, []);
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
