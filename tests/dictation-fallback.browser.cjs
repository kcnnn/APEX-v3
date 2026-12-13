const assert = require('node:assert/strict');
const { chromium } = require('playwright');

(async () => {
    const browser = await chromium.launch({
        ...(process.env.APEX_CHROMIUM ? { executablePath: process.env.APEX_CHROMIUM } : { channel: 'chrome' }),
        args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']
    });
    try {
        const page = await browser.newPage({ viewport: { width: 390, height: 720 }, hasTouch: true });
        await page.addInitScript(() => {
            window.speechFailure = 'not-allowed';
            window.MediaRecorder = class extends window.MediaRecorder {
                start() {
                    super.start();
                    window.cameraAudioStarted = true;
                    window.microphoneTracks = this.stream.getAudioTracks();
                }
            };
            window.SpeechRecognition = class {
                start() {
                    if (window.speechFailure === 'empty-on-stop' || window.speechFailure === 'native-works') {
                        this.onstart();
                        this.onaudiostart();
                        return;
                    }
                    if (window.speechFailure === 'partial') {
                        const interim = Object.assign([{ transcript: 'Door has a dent.' }], { isFinal: false });
                        this.onresult({ resultIndex: 0, results: [interim] });
                    } else {
                        this.onerror({ error: window.speechFailure });
                    }
                    this.onend();
                }
                stop() {
                    if (window.speechFailure === 'native-works') {
                        const final = Object.assign([{ transcript: 'I checked the front door.' }], { isFinal: true });
                        this.onresult({ results: [final] });
                    }
                    this.onend();
                }
            };
        });
        const url = (process.env.APEX_TEST_URL || 'http://127.0.0.1:8000') + '/inspection-capture.html';
        await page.goto(url);
        await page.evaluate(() => {
            InspectionStore.note('fieldCapture', { loss: 'hail', locationWorkflow: 'automatic', active: 'front', taps: 0 });
        });
        await page.reload();
        const start = page.getByRole('button', { name: 'Start voice note', exact: true });
        await start.tap();
        await page.getByText(/browser blocked microphone or speech access/).waitFor();
        assert.equal(await page.getByLabel('Field note', { exact: true }).isVisible(), true);
        await page.evaluate(() => { window.speechFailure = 'network'; });
        await start.tap();
        await page.getByText(/speech service couldn’t connect/).waitFor();
        await page.getByRole('button', { name: 'Record voice note', exact: true }).tap();
        await page.getByText('Recording on this device…').waitFor();
        await page.getByRole('button', { name: 'Stop voice note', exact: true }).tap();
        await page.getByText('Voice recording saved. Set up OpenAI to transcribe it.').waitFor();
        const localAudio = await page.evaluate(async () => {
            const note = Object.values(InspectionStore.get().observations).find(note => note.audioPending);
            const audio = note && await InspectionStore.readStoredAsset(note.audioKey);
            return audio instanceof Blob && audio.size > 0 && note.location === 'Front elevation';
        });
        assert.equal(localAudio, true);
        await page.reload();
        await page.evaluate(() => { window.speechFailure = 'no-speech'; });
        await start.tap();
        await page.getByText(/browser returned no speech/).waitFor();
        await page.getByRole('button', { name: 'Record voice note', exact: true }).waitFor();
        await page.getByRole('link', { name: 'Set up OpenAI to transcribe' }).waitFor();
        await page.reload();
        await page.evaluate(() => { window.speechFailure = 'partial'; });
        await start.tap();
        await page.getByText('Review and save the draft transcript below.').waitFor();
        assert.equal(await page.getByLabel('Field note', { exact: true }).inputValue(), 'Door has a dent.');
        await page.getByRole('button', { name: 'Save note', exact: true }).tap();
        await page.locator('#savedFieldNotes').getByText('Door has a dent.', { exact: true }).waitFor();
        let transcriptions = 0;
        let previews = 0;
        const spuriousText = 'チャンネル登録をお願いいたします。';
        const windowNote = 'I checked the front window.';
        const timedClips = [[
            { text: 'Medición del baño.', language: 'es' },
            { text: 'I checked 嗯 the front window. Šats?' }
        ], [{ text: spuriousText }]];
        const previewClips = [];
        let previewText = 'Live words in the field.';
        let releaseTranscript;
        const secondCameraTranscript = new Promise(resolve => { releaseTranscript = resolve; });
        await page.route('https://api.openai.com/v1/responses', route => route.fulfill({ status: 503 }));
        await page.route('https://api.openai.com/v1/audio/transcriptions', async route => {
            const audio = route.request().postDataBuffer();
            assert.ok(audio.includes(Buffer.from('name="language"\r\n\r\nen\r\n')),
                'live, saved, and timestamped transcription requests specify English');
            if (audio.includes(Buffer.from('filename="live-voice.wav"'))) {
                assert.ok(audio.includes(Buffer.from('RIFF')));
                previews++;
                return route.fulfill({ json: { text: previewClips.shift() ?? previewText } });
            }
            transcriptions++;
            if (audio.includes(Buffer.from('name="model"\r\n\r\nwhisper-1\r\n'))) {
                const shots = await page.evaluate(() => Object.values(InspectionStore.get().observations)
                    .find(note => note.audioPending).cameraShots);
                const clip = timedClips.shift();
                const segments = clip.map((entry, index) => ({ start: shots[index].at / 1000, ...entry }));
                return route.fulfill({ json: { language: 'english', text: clip.map(s => s.text).join(' '), segments } });
            }
            const text = transcriptions === 4 ? await secondCameraTranscript : transcriptions === 5
                ? 'I checked the baseboard.' : 'Front elevation. Downspout is aluminum and painted.';
            return route.fulfill({ json: { text } });
        });
        await page.evaluate(() => {
            localStorage.setItem('chatgpt_api_key', 'sk-test');
        });
        await page.reload();
        await page.locator('#savedFieldNotes').getByText(/Downspout is aluminum and painted/).waitFor();
        await page.evaluate(() => { window.speechFailure = 'network'; });
        await page.getByRole('button', { name: 'Start voice note', exact: true }).tap();
        await page.getByRole('button', { name: 'Record voice note', exact: true }).tap();
        await page.getByText('Recording on this device…').waitFor();
        await page.getByRole('button', { name: 'Stop voice note', exact: true }).tap();
        await page.waitForFunction(() => Object.values(InspectionStore.get().observations)
            .filter(note => note.audioKey && note.details.includes('aluminum and painted')).length === 2);
        assert.equal(transcriptions, 2);

        // The browser returns no words when the user pauses with the camera open.
        await page.reload();
        await page.evaluate(() => { window.speechFailure = 'empty-on-stop'; });
        await page.getByRole('button', { name: 'Open camera' }).tap();
        await page.getByText('Mic on · Waiting for words', { exact: true }).waitFor();
        await page.waitForFunction(() => window.cameraAudioStarted);
        await page.waitForFunction(() => document.getElementById('voiceText').value.includes('Live words in the field.'));
        assert.ok(previews >= 1);
        assert.equal(transcriptions, 2);
        await page.getByRole('button', { name: 'Take photo', exact: true }).tap();
        await page.locator('#progressText').getByText('1 photo captured', { exact: true }).waitFor();
        await page.getByRole('button', { name: 'Stop voice note', exact: true }).tap();
        await page.getByText('Voice note transcribed and saved.').waitFor();
        await page.locator('#cameraPanel').waitFor();
        assert.equal(await page.evaluate(() => window.microphoneTracks.every(track => track.readyState === 'ended')), true);
        const photoAudio = await page.evaluate(async () => {
            const record = InspectionStore.get();
            const photo = Object.values(record.photos)[0];
            const note = record.observations[photo.fieldCaptureNoteId];
            const audio = note?.audioKey && await InspectionStore.readStoredAsset(note.audioKey);
            return audio instanceof Blob && audio.size > 0 && note.details.includes('aluminum and painted');
        });
        assert.equal(photoAudio, true);
        assert.equal(transcriptions, 3);
        assert.equal(await page.evaluate(() => Object.values(InspectionStore.get().observations)
            .some(note => note.details?.includes('Live words in the field.'))), false);

        const field = page.locator('#captureDock').getByLabel('Field note', { exact: true });
        assert.match(await field.inputValue(), /Downspout is aluminum and painted/);
        // A spurious live passage must not be prefixed to the next valid preview.
        previewClips.push(spuriousText);
        previewText = 'I checked the door';
        await start.tap();
        await page.getByText('Recording on this device…').waitFor();
        await page.waitForFunction(() => document.getElementById('voiceText').value.endsWith('I checked the door'));
        assert.match(await field.inputValue(), /Downspout is aluminum and painted\.\nI checked the door$/);
        assert.equal(await page.evaluate(() => window.microphoneTracks.some(track => track.readyState === 'live')), true);
        await page.getByRole('button', { name: 'Stop voice note', exact: true }).tap();
        await start.waitFor();
        assert.match(await field.inputValue(), /I checked the door$/);

        previewText = 'I checked the base';
        await start.tap();
        await page.getByText('Recording on this device…').waitFor();
        await page.waitForFunction(() => document.getElementById('voiceText').value.endsWith('I checked the base'));
        assert.match(await field.inputValue(), /I checked the door\nI checked the base$/);
        releaseTranscript('I checked the door casing.');
        await page.waitForFunction(() => document.getElementById('voiceText').value
            .endsWith('I checked the door casing.\nI checked the base'));
        await page.getByRole('button', { name: 'Stop voice note', exact: true }).tap();
        await page.getByText('Voice note transcribed and saved.').waitFor();
        assert.match(await field.inputValue(), /Downspout is aluminum and painted\.\nI checked the door casing\.\nI checked the baseboard\.$/);
        await page.locator('#cameraPanel').waitFor();
        assert.equal(await page.evaluate(() => window.microphoneTracks.every(track => track.readyState === 'ended')), true);
        assert.equal(transcriptions, 5);

        // Without a transcription key Safari still uses native recognition.
        // Once configured, even the first recorded take uses a single microphone.
        await page.reload();
        await page.evaluate(() => {
            Object.defineProperty(navigator, 'vendor', { value: 'Apple Computer, Inc.' });
            localStorage.removeItem('chatgpt_api_key');
            window.speechFailure = 'native-works';
        });
        await page.getByRole('button', { name: 'Open camera' }).tap();
        await page.getByText('Mic on · Waiting for words', { exact: true }).waitFor();
        await page.getByRole('button', { name: 'Stop voice note', exact: true }).tap();
        await start.waitFor();
        assert.equal(transcriptions, 5);
        assert.match(await field.inputValue(), /I checked the front door\.$/);
        await page.evaluate(() => localStorage.setItem('chatgpt_api_key', 'sk-test'));
        await start.tap();
        await page.getByText('Recording on this device…').waitFor();
        await page.waitForFunction(() => document.getElementById('voiceText').value
            .endsWith('I checked the front door.\nI checked the base'));
        await page.getByRole('button', { name: 'Stop voice note', exact: true }).tap();
        await page.getByText('Voice note transcribed and saved.').waitFor();
        assert.equal(transcriptions, 6);

        // Two shutter taps exercise the timestamped camera transcript. Discarding a
        // spurious segment must not shift the next good words onto the wrong photo.
        const recordPair = async () => {
            const { lastNote, photoCount } = await page.evaluate(() => {
                const record = InspectionStore.get();
                return { lastNote: Object.values(record.observations).at(-1).id, photoCount: Object.keys(record.photos).length };
            });
            await start.tap();
            await page.getByText('Recording on this device…').waitFor();
            for (const count of [photoCount + 1, photoCount + 2]) {
                await page.getByRole('button', { name: 'Take photo', exact: true }).tap();
                await page.locator('#progressText').getByText(count + ' photos captured').waitFor();
            }
            await page.getByRole('button', { name: 'Stop voice note', exact: true }).tap();
            await page.waitForFunction(previous => {
                const latest = Object.values(InspectionStore.get().observations).at(-1);
                return latest.id !== previous && !latest.audioPending;
            }, lastNote);
        };
        await recordPair();
        const captions = await page.evaluate(() => {
            const record = InspectionStore.get();
            return Object.values(record.photos).slice(-2)
                .map(photo => record.observations[photo.fieldCaptureNoteId]?.details || '');
        });
        assert.deepEqual(captions, ['', windowNote]);
        const earlierText = await field.inputValue();
        assert.ok(earlierText.endsWith(windowNote));

        // Reject the live preview as well as the final clip so there is no draft to accept.
        previewText = spuriousText;
        await recordPair();
        const result = await page.evaluate(async () => {
            const rejected = Object.values(InspectionStore.get().observations).at(-1);
            const audio = await InspectionStore.readStoredAsset(rejected.audioKey);
            return {
                needsReview: rejected.audioNeedsReview, details: rejected.details,
                hasAudio: audio instanceof Blob && audio.size > 0
            };
        });
        assert.deepEqual(result, { needsReview: true, details: '', hasAudio: true });
        assert.equal(await field.inputValue(), earlierText);
        assert.ok(!(await page.locator('#savedFieldNotes').innerText()).includes(spuriousText));
        await page.getByRole('button', { name: 'Review', exact: true }).tap();
        const reviewNotes = page.locator('#reviewNoteList');
        await reviewNotes.getByText('No speech recognized. Dictate the note again.', { exact: true }).waitFor();
        assert.ok((await reviewNotes.innerText()).includes(windowNote));
        assert.equal(await reviewNotes.getByRole('button', { name: /play/i }).count(), 0);
        assert.equal(await reviewNotes.locator('audio').count(), 0);
        assert.equal(transcriptions, 8, 'review does not resubmit a rejected clip');

        console.log('Camera dictation restarts and appends live text while earlier clips finish transcribing.');
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
