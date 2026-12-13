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
        await page.addInitScript(() => {
            localStorage.setItem('chatgpt_api_key', 'sk-test');
            Object.defineProperty(navigator, 'vendor', { value: 'Apple Computer, Inc.' });
            const WorkletNode = window.AudioWorkletNode;
            window.AudioWorkletNode = undefined;
            const any = AbortSignal.any;
            AbortSignal.any = undefined;
            window.rejectWorklet = () => {
                AbortSignal.any = any;
                window.AudioWorkletNode = WorkletNode;
                Object.getPrototypeOf(window.source.audioWorklet).addModule = async () => {
                    throw new Error('Audio module unavailable');
                };
            };
            window.stallWorklet = () => {
                window.AudioWorkletNode = WorkletNode;
                AudioWorklet.prototype.addModule = () => new Promise(() => {});
            };

            // Supply real samples to both the recorder and Web Audio graph.
            // The first take is a quiet 600 ms burst well below the old RMS cutoff.
            let take = 0;
            const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
            navigator.mediaDevices.getUserMedia = async ({ video, audio }) => {
                const stream = video ? await original({ video }) : new MediaStream();
                if (!audio) return stream;
                const source = window.source ||= new AudioContext();
                const tone = source.createOscillator();
                const gain = source.createGain();
                const output = source.createMediaStreamDestination();
                const quiet = ++take === 1;
                tone.frequency.value = 300;
                gain.gain.value = window.silent ? 0 : quiet ? 0.006 : 0.12;
                tone.connect(gain).connect(output);
                tone.start(source.currentTime + 0.45);
                if (quiet) tone.stop(source.currentTime + 1.05);
                stream.addTrack(output.stream.getAudioTracks()[0]);
                return stream;
            };
        });

        const previews = ['Here is the rear elevation.', 'Here is the window.', '', 'The trim is dented.'];
        const notes = ['Here is the rear elevation overview.', 'Here is the window close-up.'];
        let take = 0;
        const samples = [];
        await page.route('https://api.openai.com/v1/responses', route => route.fulfill({ status: 503 }));
        await page.route('https://api.openai.com/v1/audio/transcriptions', route => {
            const body = route.request().postDataBuffer();
            const live = body.includes('live-voice.wav');
            if (live) {
                const wave = body.indexOf('RIFF');
                const size = wave >= 0 ? body.readUInt32LE(wave + 40) : 0;
                samples[take] = size > 0 && body.subarray(wave + 44, wave + 44 + size).some(byte => byte !== 0);
            }
            if (take === 2) return route.fulfill({ status: 401, json: { error: { message: 'Invalid key' } } });
            if (take === 3 && !live) return route.fulfill({ status: 503 });
            const text = (live ? previews : notes)[take];
            return route.fulfill({ json: { text: text?.replace(' is ', live ? ' 嗯 is ' : ' はい is ') } });
        });
        const base = process.env.APEX_TEST_URL || 'http://127.0.0.1:8000';
        await page.goto(base + '/inspection-capture.html');
        await page.locator('#typeOpeningNote').tap();
        await page.locator('#openingText').fill('Hail loss at the rear elevation.');
        await page.locator('#openingFallback button').tap();
        await page.locator('#openCamera').tap();
        const shutter = page.locator('#shutter:enabled');
        const recording = page.locator('#voice[data-recording]');
        const restart = page.locator('#voice:enabled:not([data-recording])');
        const field = page.locator('#captureDock #voiceText');
        await shutter.waitFor();
        const video = () => page.locator('#preview').evaluate(element => element.srcObject.getVideoTracks()[0].id);
        const camera = await video();
        for (; take < 2; take++) {
            if (take === 1) {
                await page.evaluate(() => window.rejectWorklet());
                await restart.tap();
            }
            await recording.waitFor();
            await shutter.tap();
            await page.waitForFunction(text => document.getElementById('voiceText').value.includes(text),
                previews[take], { timeout: 12000 });
            assert.ok(samples[take], 'Live transcription received a non-silent WAV');
            assert.ok(await field.isVisible() && await recording.isVisible() && await shutter.isVisible());
            assert.ok((await field.inputValue()).startsWith(notes.slice(0, take).join('\n')));
            assert.equal(await video(), camera);
            await recording.tap();
            await restart.waitFor();
            await page.waitForFunction(text => Object.values(InspectionStore.get().observations)
                .some(note => note.details === text && !note.audioPending), notes[take]);
            assert.equal(await field.inputValue(), notes.slice(0, take + 1).join('\n'));
        }

        // An actual API error needs to be visible while the mic is still on.
        await restart.tap();
        await page.locator('#voiceStatus').filter({ hasText: /key|authorization|rejected|credential|access|unavailable|can’t|cannot|failed/i })
            .waitFor({ timeout: 12000 });
        assert.ok(samples[2] && await recording.isVisible() && await shutter.isVisible());
        assert.equal(await field.inputValue(), notes.join('\n'));
        await recording.tap();
        await page.waitForFunction(() => Object.values(InspectionStore.get().observations).some(note => note.audioPending));
        await page.reload();
        const saved = await page.evaluate(async () => {
            const record = InspectionStore.get();
            const photos = Object.values(record.photos).map(photo => {
                const note = record.observations[photo.fieldCaptureNoteId];
                return [photo.fieldCaptureShot, note.fieldCaptureShot, note.details];
            });
            const recordings = Object.values(record.observations).filter(note => note.audioKey);
            const audio = await Promise.all(recordings.map(async note =>
                (await InspectionStore.readStoredAsset(note.audioKey)).size > 0));
            return { photos, audio };
        });
        assert.deepEqual(saved.photos, notes.map(note => ['rear', 'rear', note]));
        assert.deepEqual(saved.audio, [true, true, true]);

        // The module request can hang without rejecting. A failed final
        // upload must not erase the preview that was visible in the field.
        take = 3;
        await page.evaluate(() => window.stallWorklet());
        await page.locator('#openCamera').tap();
        await shutter.tap();
        await page.waitForFunction(text => document.getElementById('voiceText').value.includes(text),
            previews[3], { timeout: 12000 });
        assert.ok(samples[3] && await recording.isVisible());
        await recording.tap();
        await restart.waitFor();
        await page.waitForFunction(() => Object.values(InspectionStore.get().observations)
            .some(note => note.audioPending && note.audioPreview));
        await page.reload();
        assert.ok(!(await page.evaluate(() => JSON.stringify(InspectionStore.getForReport()))).includes(previews[3]));
        await page.locator('#reviewButton').tap();
        const reviewNotes = page.locator('#reviewNoteList');
        const draft = reviewNotes.getByText('Draft · ' + previews[3], { exact: true });
        await draft.waitFor();
        assert.deepEqual(await reviewNotes.locator('button').allTextContents(), ['Save draft as note']);
        assert.equal(await reviewNotes.locator('audio').count(), 0);
        await page.getByRole('button', { name: 'Save draft as note' }).tap();
        await draft.waitFor({ state: 'detached' });
        assert.ok((await reviewNotes.innerText()).includes(previews[3]));
        assert.equal(await reviewNotes.locator('audio, button').count(), 0);
        const accepted = await page.evaluate(() => {
            const record = InspectionStore.get();
            const latest = Object.values(record.photos).at(-1);
            return record.observations[latest.fieldCaptureNoteId];
        });
        assert.equal(accepted.details, previews[3]);
        assert.equal(accepted.audioPending, false);
        assert.equal(accepted.audioPreview, undefined);
        assert.ok(accepted.audioKey);

        take = 4;
        await page.locator('#backButton').tap();
        await page.evaluate(() => { window.silent = true; });
        await page.locator('#openCamera').tap();
        await page.locator('#voiceStatus').filter({ hasText: /no speech|no live mic/i }).waitFor({ timeout: 10000 });
        assert.ok(await recording.isVisible() && await shutter.isVisible());
        assert.equal(samples[4], undefined, 'Silent input must not be sent for preview');
        assert.deepEqual(errors, []);
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
