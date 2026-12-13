const assert = require('node:assert/strict');
const mobileContext = require('./dictation-browser.cjs');

(async () => {
    const browser = await mobileContext();
    try {
        const page = await browser.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.addInitScript(() => {
            window.SpeechRecognition = undefined;
            window.webkitSpeechRecognition = class {
                start() {
                    window.speech = this;
                    this.onstart?.();
                }
                stop() { this.onend(); }
                abort() { this.onend(); }
            };
        });
        const base = process.env.APEX_TEST_URL || 'http://127.0.0.1:8000';
        const say = (words, index = 0) => page.evaluate(([phrases, resultIndex]) => {
            const results = phrases.map(([transcript, isFinal]) => Object.assign([{ transcript }], { isFinal }));
            window.speech.onresult({ results, resultIndex });
        }, [words, index]);
        async function checkLive(mic, field, saved) {
            await field.fill('Typed first.');
            await mic.tap();
            assert.deepEqual(await page.evaluate(() => [speech.lang, speech.interimResults]), ['en-US', true]);
            await say([['A wet', false]]);
            assert.equal(await field.inputValue(), 'Typed first. A wet');
            assert.equal(await saved(), 'Typed first.');
            await say([['A wet wall.', true], ['嗯 Door', false]]);
            assert.equal(await field.inputValue(), 'Typed first. A wet wall. Door');
            assert.equal(await saved(), 'Typed first. A wet wall.');
            const tail = 'Door trim. '.repeat(30) + 'Last words.';
            await say([['A wet wall.', true], [tail, false]], 1);
            assert.equal(await field.inputValue(), 'Typed first. A wet wall. ' + tail);
            assert.ok(await field.evaluate(el => {
                const box = el.getBoundingClientRect();
                return box.top >= 0 && box.bottom <= innerHeight && el.scrollTop > 0 &&
                    el.scrollTop + el.clientHeight >= el.scrollHeight - 2 &&
                    document.elementFromPoint(box.x + 10, box.bottom - 10) === el;
            }), 'Latest words should be on screen before Stop');
            await say([['A wet wall.', true], ['Door trim.', true]], 1);
            await mic.tap();
            assert.equal(await field.inputValue(), 'Typed first. A wet wall. Door trim.');
            assert.equal(await saved(), await field.inputValue());
            await mic.tap();
            await say([['No damage.', false]]);
            await say([]); // WebKit can withdraw its last hypothesis on Stop.
            await mic.tap();
            assert.equal(await saved(), 'Typed first. A wet wall. Door trim. No damage.');
            await mic.tap();
            await say([['Unconfirmed words', false]]);
            await page.evaluate(() => {
                window.speech.onerror({ error: 'aborted' });
                window.speech.onend();
            });
            await say([['Stale callback.', true]]);
            assert.equal(await field.inputValue(), 'Typed first. A wet wall. Door trim. No damage.');
            assert.equal(await saved(), await field.inputValue());
            await page.reload();
            assert.equal(await field.inputValue(), 'Typed first. A wet wall. Door trim. No damage.');
        }

        await page.goto(base + '/inspection-workspace.html?stage=front');
        await page.evaluate(() => {
            // Put the editor below a full screen of photos before opening the mic.
            document.querySelector('#guidedPhotos').style.minHeight = '900px';
        });
        const guided = page.locator('#guidedNotes');
        const mic = page.locator('#guidedMic');
        await checkLive(mic, guided, () => page.evaluate(() => InspectionStore.get().observations['guided-note:front']?.details));
        await mic.tap();
        await say([['Unclear', false]]);
        await guided.fill('Manual correction.');
        await say([['Unclear.', true], ['New words.', false]]);
        assert.equal(await guided.inputValue(), 'Manual correction. New words.');
        await page.locator('#guidedNext').tap();
        await say([['Old stage callback', true]]);
        assert.equal(await guided.inputValue(), '');
        await page.locator('#guidedBack').tap();
        assert.equal(await guided.inputValue(), 'Manual correction. New words.');

        // The shared notebook mounts only on pages without the guided workspace or report.
        await page.route('**/notebook.html', route => route.fulfill({ contentType: 'text/html', body: `
            <meta name="viewport" content="width=device-width,initial-scale=1">
            <link rel="stylesheet" href="inspection-field.css">
            <script src="inspection-store.js"></script><script src="inspection-field.js"></script>` }));
        await page.goto(base + '/notebook.html');
        await page.locator('#fieldNotebook summary').first().tap();
        await page.locator('#fieldMultiMode').check(); // Keep this local, with no AI preparation on Stop.
        await checkLive(page.locator('#fieldDictate'), page.locator('[name="details"]'),
            () => page.evaluate(() => InspectionStore.get().notes.fieldDraft?.details));
        assert.deepEqual(errors, []);
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
