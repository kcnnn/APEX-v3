const assert = require('node:assert/strict');
const { chromium } = require('playwright');

(async () => {
    const browser = await chromium.launch(process.env.APEX_CHROMIUM
        ? { executablePath: process.env.APEX_CHROMIUM } : { channel: 'chrome' });
    try {
        const page = await browser.newPage({ viewport: { width: 390, height: 740 }, locale: 'ja-JP' });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.addInitScript(() => {
            window.MediaRecorder = undefined;
            window.SpeechRecognition = class {
                start() {
                    this.onstart?.();
                    window.speechLanguage = this.lang;
                    const committed = [];
                    window.say = (transcript, isFinal) => {
                        const result = Object.assign([{ transcript }], { isFinal });
                        this.onresult({ resultIndex: committed.length, results: [...committed, result] });
                        if (isFinal) committed.push(result);
                    };
                }
                stop() { this.onend(); }
            };
        });
        const base = process.env.APEX_TEST_URL || 'http://127.0.0.1:8000';
        await page.goto(base + '/inspection-capture.html');
        const say = (text, final = true) => page.evaluate(args => window.say(...args), [text, final]);
        const mic = page.locator('#voice');
        const field = page.locator('#voiceText');
        const opening = 'Water loss in the bathroom.';
        await page.locator('#openingVoice').click();
        assert.equal(await page.evaluate(() => window.speechLanguage), 'en-US');
        await say('ええと ' + opening);
        await say('Šats?');
        assert.equal(await page.locator('#openingText').inputValue(), opening);
        await page.locator('#openingVoice').click();

        // The live hypothesis and final result can both contain an isolated filler.
        const mixed = 'Here’s more of the drawer construction. 嗯 Measure the baseboard with tape.';
        const first = 'Here’s more of the drawer construction. Measure the baseboard with tape.';
        await mic.click();
        assert.equal(await page.evaluate(() => window.speechLanguage), 'en-US');
        await say(mixed, false);
        assert.equal(await field.inputValue(), first);
        await say(mixed);
        assert.equal(await field.inputValue(), first);
        await say('ええと。はい。', false);
        assert.equal(await field.inputValue(), first);
        await say('ええと。はい。');
        // A detached syllable can arrive in a separate result, in either Unicode form.
        await say('S\u030Cats?', false);
        assert.equal(await field.inputValue(), first);
        await say('Šats?');
        assert.equal(await field.inputValue(), first);
        const second = 'José measured 2¼″ of trim at 12.5% moisture.';
        await say('ええと José measured 2¼″ of trim はい at 12.5% moisture.');
        const expected = first + ' ' + second;
        assert.equal(await field.inputValue(), expected);
        await mic.click();
        await page.locator('#savedFieldNotes').getByText(expected, { exact: true }).waitFor();

        // A restart that returns only stray syllables must not save a new
        // observation or duplicate the existing room history.
        await mic.click();
        for (const fragment of ['now', 'hosd', 'not', 'cas w', 'a a a']) await say(fragment);
        await mic.click();
        assert.deepEqual(await page.evaluate(() => Object.values(InspectionStore.get().observations)
            .map(note => note.details)), [opening, expected]);
        assert.equal(await field.inputValue(), expected);

        // An entirely unusable restart cannot duplicate or overwrite the English note.
        await mic.click();
        await say('嗯。はい、そうです。');
        assert.equal(await field.inputValue(), expected);
        await mic.click();
        await page.reload();
        await page.locator('#savedFieldNotes').getByText(expected, { exact: true }).waitFor();
        const notes = await page.evaluate(() => Object.values(InspectionStore.get().observations).map(note => note.details));
        assert.deepEqual(notes, [opening, expected]);
        await page.locator('#reviewButton').click();
        const reviewed = await page.locator('#reviewNoteList').innerText();
        assert.ok(reviewed.includes(expected));
        assert.doesNotMatch(reviewed, /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u);

        // The guided workspace also records English regardless of device language.
        await page.goto(base + '/inspection-workspace.html?stage=front');
        const guidedMic = page.locator('#guidedMic');
        await guidedMic.click();
        assert.equal(await page.evaluate(() => navigator.language), 'ja-JP');
        assert.equal(await page.evaluate(() => window.speechLanguage), 'en-US');
        await say('Front elevation. 嗯 No damage here.');
        await say('Šats?');
        await say('はい。');
        await guidedMic.click();
        const guidedNotes = page.locator('#guidedNotes');
        assert.equal(await guidedNotes.inputValue(), 'Front elevation. No damage here.');
        await page.reload();
        assert.equal(await guidedNotes.inputValue(), 'Front elevation. No damage here.');
        assert.deepEqual(errors, []);
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
