const assert = require('node:assert/strict');
const mobileContext = require('./dictation-browser.cjs');

const base = process.env.APEX_TEST_URL || 'http://127.0.0.1:8000';
const undetermined = 'Other loss. Cause undetermined.';

(async () => {
    const context = await mobileContext();
    try {
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.addInitScript(() => {
            window.MediaRecorder = undefined;
            window.SpeechRecognition = class {
                start() {
                    this.onstart();
                    this.onaudiostart();
                    window.say = transcript => this.onresult({ results: [Object.assign([{ transcript }], { isFinal: true })] });
                }
                stop() { this.onend(); }
            };
        });
        await page.goto(base + '/inspection-capture.html');
        const editor = page.locator('#openingText');
        const submit = page.getByRole('button', { name: 'Use this note' });
        const prompt = page.locator('#openingCause');
        const shortcut = page.getByRole('button', { name: undetermined, exact: true });
        const dictate = async text => {
            await page.locator('#openingVoice').tap();
            await page.evaluate(words => window.say(words), text);
            assert.ok(await prompt.isHidden(), 'No prompt while the inspector is still speaking');
            assert.ok((await editor.inputValue()).endsWith(text));
            await page.locator('#openingVoice').tap();
        };
        const checkOpening = async details => {
            await page.locator('#openCamera').waitFor();
            const { observations, notes } = await page.evaluate(() => InspectionStore.get());
            assert.equal(notes.fieldCapture.loss, 'other');
            assert.equal(notes.fieldCapture.openingDraft, undefined);
            assert.equal(observations['field-capture-opening'].reportedLossType, 'Other');
            assert.equal(observations['field-capture-opening'].details, details);
            assert.ok(await prompt.isHidden());
            await page.evaluate(() => localStorage.clear());
            await page.reload();
        };
        assert.ok(await prompt.isHidden());
        const first = 'I see staining in the hallway.';
        await dictate(first);
        await shortcut.waitFor();
        assert.match(await prompt.innerText(), /Add a cause of loss to continue/);
        assert.equal(await editor.inputValue(), first);
        assert.equal(await page.evaluate(() => InspectionStore.get().observations['field-capture-opening']), undefined);
        await dictate('Other loss, cause undetermined.');
        await checkOpening(first + '\nOther loss, cause undetermined.');

        const unclear = 'The caller mentioned both wind and hail.';
        await page.locator('#typeOpeningNote').tap();
        await editor.fill(unclear);
        await submit.tap();
        await shortcut.waitFor();
        await editor.fill(unclear + ' ' + undetermined);
        await submit.tap();
        await checkOpening(unclear + ' ' + undetermined);

        await page.locator('#typeOpeningNote').tap();
        await editor.fill(first);
        await submit.tap();
        await page.reload();
        await shortcut.waitFor();
        assert.ok(await editor.isEditable());
        await editor.fill(first + ' Ceiling only.');
        await shortcut.tap();
        await checkOpening(first + ' Ceiling only.\n' + undetermined);
        assert.deepEqual(errors, []);
    } finally {
        await context.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
