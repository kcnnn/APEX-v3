function waveFile(samples, sampleRate) {
    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const header = new DataView(buffer);
    const writeTag = (offset, tag) => {
        for (let index = 0; index < tag.length; index++) header.setUint8(offset + index, tag.charCodeAt(index));
    };
    writeTag(0, 'RIFF');
    header.setUint32(4, buffer.byteLength - 8, true);
    writeTag(8, 'WAVE');
    writeTag(12, 'fmt ');
    header.setUint32(16, 16, true);
    header.setUint16(20, 1, true);
    header.setUint16(22, 1, true);
    header.setUint32(24, sampleRate, true);
    header.setUint32(28, sampleRate * 2, true);
    header.setUint16(32, 2, true);
    header.setUint16(34, 16, true);
    writeTag(36, 'data');
    header.setUint32(40, samples.length * 2, true);
    samples.forEach((sample, index) => {
        header.setInt16(44 + index * 2, Math.max(-1, Math.min(1, sample)) * 32767, true);
    });
    return new Blob([buffer], { type: 'audio/wav' });
}

// Boost a quiet phrase on the joined preview copy only. Leave the recorder
// and the timestamped recovery buffers at their original levels.
function previewPhrase(samples) {
    let peak = 0;
    for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
    if (peak > 0 && peak < 0.08) {
        const gain = Math.min(32, 0.08 / peak);
        for (let i = 0; i < samples.length; i++) samples[i] *= gain;
    }
    return samples;
}

// An English request can still come back tagged with a different language.
// Only some transcription formats include the language in their response.
export function englishTranscription(result) {
    return !result.language || /^(?:english|eng|en(?:[-_][a-z]+)*)$/i.test(String(result.language).trim());
}

// Use the same language for live previews, saved audio and timed camera clips.
export function transcriptionForm(file, filename, { timed = false, preceding = '', opening = false, live = false } = {}) {
    const form = new FormData();
    form.set('file', file, filename);
    form.set('language', 'en');
    form.set('model', timed ? 'whisper-1' : opening && !live ? 'gpt-4o-transcribe' : 'gpt-4o-mini-transcribe');
    // Whisper uses its prompt as preceding transcript text, not instructions.
    if (!timed) {
        const instructions = 'Transcribe only clearly spoken US English from a property inspection. ' +
            'Preserve names, measurements, units and negations. Do not translate or switch languages. ' +
            'Skip noise, silence and unintelligible syllables. Never guess missing words.' +
            (opening ? ' This is an insurance inspection opening. Listen for the reported loss type and location. ' +
                'Terms such as water loss, wind damage, hail damage and fire loss are possible only when spoken. ' +
                'Do not turn a cut-off syllable into an extra word or sentence.' : '');
        form.set('prompt', preceding ? instructions +
            '\nPrevious speech for context only. Do not repeat it. ' + JSON.stringify(preceding) : instructions);
    } else {
        form.set('response_format', 'verbose_json');
        form.append('timestamp_granularities[]', 'segment');
        form.append('timestamp_granularities[]', 'word');
    }
    return form;
}

// At a live preview deadline, prefer a gap between words in the last
// third of a second. Carry the rest forward without duplicating any audio.
function phraseCut(samples, rate) {
    // Compare 40 ms windows with the surrounding speech. Absolute silence
    // is rare with an open mic, especially in a room with background noise.
    const step = Math.round(rate * 0.01);
    const span = step * 4;
    const earliest = samples.length - rate * 0.35;
    let total = 0, count = 0, quietest = Infinity, cut = samples.length;
    for (let start = samples.length - span; start >= earliest; start -= step) {
        let energy = 0;
        for (let i = start; i < start + span; i++) energy += samples[i] ** 2;
        total += energy;
        count++;
        if (energy < quietest) {
            quietest = energy;
            cut = start + span / 2;
        }
    }
    // Require a substantial dip (at least 14 dB) before moving the cut.
    return quietest < 0.04 * total / count ? cut : samples.length;
}

// Keep a single microphone owner. The recorder saves the original while the
// preview reads short, silent-output buffers from the very same audio track.
export function startVoicePreview(onText, onStatus = () => {}, onLevel = () => {}, { opening = false } = {}) {
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!navigator.onLine || !window.isAPIKeyConfigured() || !Context) return;
    let audio;
    try { audio = new Context(); }
    catch { return; }

    const queued = [];
    const passages = [];
    let nextClip = 0, lastAccepted = -1;
    let unfinished;
    let source, processor, track, watchdog, startup, request, retryTimer, flushed;
    let stopped = false;
    let usingFallback = false;
    let blocked = false;
    let lastInput, lastSignal;
    let reconnected = false;
    let missingSignal = false;
    let needsGesture = false;
    // Treat the very first frames like speech after a quiet pause. Starting
    // at the maximum threshold makes a soft first word calibrate itself out.
    let noiseFloor = 0;
    let backup = [];
    let backupLength = 0;
    let audibleInput = false;
    let parts = [];
    let length = 0;
    let voiced = 0;
    let quiet = 0;
    const rate = audio.sampleRate;
    const discardBackup = () => { backup = undefined; };
    function resume() {
        if (!stopped && audio.state !== 'running') void audio.resume().catch(() => {});
    }
    // Unlock during the user gesture, then retry when WebKit hands over the
    // camera and microphone or returns from an audio interruption.
    resume();
    // Begin loading while the camera is opening, before the first spoken word.
    async function prepareWorklet() {
        if (!audio.audioWorklet || !window.AudioWorkletNode) return false;
        try {
            await audio.audioWorklet.addModule(new URL('./inspection-voice-processor.js?v=3', import.meta.url));
            return true;
        } catch { return false; }
    }
    const ready = prepareWorklet();
    function disconnect() {
        if (!processor) return;
        if (processor.port) {
            processor.port.onmessage = null;
            processor.onprocessorerror = null;
        } else processor.onaudioprocess = null;
        source?.disconnect();
        processor.disconnect();
        processor = undefined;
    }
    function stop() {
        if (stopped) return;
        stopped = true;
        clearTimeout(startup);
        clearTimeout(retryTimer);
        clearInterval(watchdog);
        window.removeEventListener('online', transcribe);
        document.removeEventListener('click', resume);
        document.removeEventListener('touchend', resume);
        track?.removeEventListener('unmute', resume);
        request?.abort();
        queued.length = 0;
        unfinished = undefined;
        discardBackup();
        disconnect();
        void audio.close().catch(() => {});
    }
    const join = buffers => {
        const result = new Float32Array(buffers.reduce((size, part) => size + part.length, 0));
        let offset = 0;
        for (const part of buffers) {
            result.set(part, offset);
            offset += part.length;
        }
        return result;
    };

    async function transcribe() {
        if (request || retryTimer || stopped || blocked) return;
        while (queued.length && !stopped && !blocked) {
            if (!navigator.onLine || !window.isAPIKeyConfigured()) {
                onStatus('Recording · Live text unavailable', 'Audio will be saved on this device.');
                return;
            }
            // Safari versions without AbortSignal.any still need a cancellable
            // request. A timeout must release the queue for the next phrase.
            const clip = queued.shift();
            const controller = new AbortController();
            request = controller;
            const timer = setTimeout(() => controller.abort(), 4800);
            let response;
            try {
                if (!passages.length) onStatus('Recording · Transcribing…', 'Waiting for words…');
                // Only use adjacent, accepted speech from this mic session.
                // Never condition a new clip on a rejected or skipped one.
                const context = clip.id === lastAccepted + 1 && passages.length
                    ? passages.at(-1).split(/\s+/).slice(-16).join(' ') : '';
                const form = transcriptionForm(clip.file, 'live-voice.wav', { preceding: context, opening, live: true });
                response = await fetch('https://api.openai.com/v1/audio/transcriptions', {
                    method: 'POST', body: form,
                    headers: { Authorization: 'Bearer ' + window.getAPIKey() },
                    signal: controller.signal
                });
                if (stopped) return;
                if (!response.ok) {
                    blocked = [401, 403, 429].includes(response.status);
                    if (!blocked) throw new Error('Live transcription failed');
                    onStatus(response.status === 429 ? 'Recording · Transcription rate limit reached'
                        : 'Recording · Check your OpenAI key', 'Audio will be saved on this device.', blocked);
                    return;
                }
                const result = await response.json();
                if (stopped) return;
                let text = englishTranscription(result) ? window.InspectionStore.cleanFieldTranscript(result.text) : '';
                // If the service echoes the prompt, show only the new words.
                if (context.includes(' ') && (text === context || text.startsWith(context + ' '))) {
                    text = text.slice(context.length).trim();
                }
                if (text) {
                    // A longer reading of the same audio supersedes its first
                    // guess. Empty or rejected responses leave the draft intact.
                    if (clip.id === lastAccepted) passages.pop();
                    lastAccepted = clip.id;
                    passages.push(text);
                    onText(passages.join(' '));
                    onStatus('Live dictation', 'Listening for speech…');
                } else if (passages.length) {
                    onStatus('Recording · Listening for more', 'Listening for speech…');
                } else {
                    onStatus('Recording · No words recognized', 'Keep speaking…');
                }
            } catch {
                if (stopped) return;
                // A short phrase may be the only one in a take. Give it one
                // retry without waiting for more speech or delaying a backlog.
                const transient = !response || response.status === 408 || response.status >= 500;
                if (transient && !clip.retried && !queued.length) {
                    queued.push({ ...clip, retried: true });
                    retryTimer = setTimeout(() => {
                        retryTimer = undefined;
                        void transcribe();
                    }, 300);
                    return;
                }
                onStatus('Recording · Live text delayed', 'The full recording will be checked after you stop.');
            } finally {
                clearTimeout(timer);
                request = undefined;
            }
        }
    }

    function receive(samples) {
        if (stopped || !samples.length) return;
        lastInput = performance.now();
        if (needsGesture) {
            needsGesture = false;
            if (!blocked && !request) onStatus('Recording · Waiting for speech', 'Listening for speech…');
        }
        // A frame can already be queued when the track is muted. Keep
        // the time offset without treating those samples as new speech.
        if (track.muted) samples = new Float32Array(samples.length);
        // Preserve silence for timestamp alignment if the recorder returns
        // zero bytes. Bound this copy even when the recorder never responds.
        if (backup) {
            backupLength += samples.length;
            if (backupLength > rate * 60) discardBackup();
            else backup.push(samples);
        }
        let energy = 0;
        for (const sample of samples) energy += sample * sample;
        const level = Math.sqrt(energy / samples.length);
        onLevel(level);
        if (level > 0) {
            lastSignal = lastInput;
            if (missingSignal && !blocked && !request) {
                missingSignal = false;
                onStatus('Recording · Waiting for speech', 'Listening for speech…');
            }
        }
        // In a quiet room, speech may be well below the usual 0.002 RMS.
        // Listen for a sustained rise above the room's background level.
        const threshold = Math.max(0.00035, Math.min(0.002, noiseFloor * 2));
        // A carried word ending may be short, but the few milliseconds of
        // quiet after a cut are not a new reason to send the phrase.
        const minimum = rate * (unfinished ? 0.08 : 0.12);
        if (level >= threshold) {
            const firstSound = voiced < rate * 0.12;
            voiced += samples.length;
            quiet = 0;
            if (firstSound && voiced >= rate * 0.12) {
                audibleInput = true;
                // Sound is evidence of input, not a successful transcription.
                if (!passages.length && !blocked && !request && !retryTimer && !flushed &&
                    navigator.onLine && window.isAPIKeyConfigured()) {
                    onStatus('Recording · Sound detected', 'Preparing live text…');
                }
            }
        } else {
            // Learn the room level from quiet frames only. Otherwise a
            // sustained soft voice can silence its own preview mid-sentence.
            noiseFloor = Math.min(level, noiseFloor * 0.95 + level * 0.05);
            quiet += samples.length;
            if (quiet >= rate * 0.2 && voiced < minimum) voiced = 0;
            if (!voiced && quiet >= rate * 0.3) unfinished = undefined;
        }
        if (blocked || flushed) return;
        parts.push(samples);
        length += samples.length;
        // Keep a little leading silence. An isolated word after a long
        // pause should start a fresh phrase rather than straddle two clips.
        while (!voiced && length > rate * 0.3) length -= parts.shift().length;
        if (voiced < minimum) return;
        // An opening often consists of a single short loss description.
        // Let it finish at a pause before cutting through the loss type.
        // Count actual voiced samples separately from the leading silence and
        // bound the wait even when the speaker pauses between every word.
        const target = rate * (opening && !nextClip ? 2 : passages.length || request || queued.length ? 1.5 : 0.9);
        const phraseEnd = quiet >= rate * (opening ? 0.3 : 0.25) && (length >= rate * 0.6 || !!unfinished);
        if (!phraseEnd && voiced < target && length < target + rate * 0.3) return;
        const samplesToSend = join(parts);
        const cut = quiet ? length : phraseCut(samplesToSend, rate);
        // For an uninterrupted opening, give the recognizer one chance to
        // hear the boundary in context. Reuse that phrase's ID so its words
        // are replaced, never fed back as a prompt or appended twice.
        const id = unfinished?.id ?? nextClip++;
        const piece = samplesToSend.subarray(0, cut);
        const phraseAudio = unfinished ? join([unfinished.samples, piece]) : piece;
        unfinished = opening && !phraseEnd && !unfinished ? { id, samples: piece.slice() } : undefined;
        if (queued.at(-1)?.id === id) queued.pop();
        if (queued.length === 2) queued.shift();
        queued.push({ id, file: waveFile(previewPhrase(phraseAudio), rate) });
        void transcribe();
        parts = cut < length ? [samplesToSend.subarray(cut)] : [];
        length = voiced = length - cut;
        quiet = 0;
    }

    function useFallback() {
        if (stopped || usingFallback || flushed) return;
        usingFallback = true;
        clearTimeout(startup);
        disconnect();
        try {
            // WebKit can expose AudioWorklet yet reject its module or never
            // deliver the first frame. This path never acquires another mic.
            processor = audio.createScriptProcessor(4096, 1, 1);
            processor.onaudioprocess = event => {
                event.outputBuffer.getChannelData(0).fill(0);
                receive(event.inputBuffer.getChannelData(0).slice());
            };
            source.connect(processor);
            processor.connect(audio.destination);
        } catch {
            clearInterval(watchdog);
            queueMicrotask(() => {
                if (!stopped) onStatus('Recording · Live text unavailable', 'The full recording will be checked after you stop.');
            });
        }
    }
    return {
        async attach(microphone) {
            if (stopped) return;
            try {
                track = microphone.getAudioTracks()[0];
                track.addEventListener('unmute', resume);
                document.addEventListener('click', resume);
                document.addEventListener('touchend', resume, { passive: true });
                window.addEventListener('online', transcribe);
                resume();
                source = audio.createMediaStreamSource(microphone);
                lastInput = lastSignal = performance.now();
                watchdog = setInterval(() => {
                    if (stopped || flushed) return;
                    const now = performance.now();
                    resume();
                    // A delayed handoff from native speech can start outside
                    // the tap that opened the camera. The existing click
                    // handler can unlock Web Audio without replacing the mic.
                    if (audio.state === 'suspended' && !track.muted && !blocked && now - lastInput > 1400) {
                        if (!needsGesture) onStatus('Recording · Tap to resume live text', 'Tap the screen to resume live text.');
                        needsGesture = true;
                        return;
                    }
                    // WebKit sometimes delivers a steady stream of zeroes.
                    // Repair only the preview graph, once per take. The same
                    // mic, recorder, shutter clock and accepted words stay live.
                    const stalled = now - lastInput > 1400 || now - lastSignal > 2200;
                    if (stalled && !reconnected && !track.muted && processor) {
                        reconnected = true;
                        try {
                            const fresh = audio.createMediaStreamSource(microphone);
                            fresh.connect(processor);
                            source.disconnect();
                            source = fresh;
                        } catch { /* Keep the existing source if WebKit rejects a second node. */ }
                        if (!usingFallback && audio.createScriptProcessor) useFallback();
                    }
                    // A pause or a delayed transcription isn't a mic error.
                    if (blocked || request || missingSignal) return;
                    if (track.muted || now - lastInput > 3000 || (!audibleInput && now - lastSignal > 6500)) {
                        missingSignal = true;
                        onStatus(track.muted ? 'Microphone muted' : 'No live mic signal',
                            'If you’re speaking, stop and restart the voice note.');
                    }
                }, 750);
                // Bound the wait for the module. Once connected, let the
                // worklet buffer audio even during a slow camera frame.
                if (audio.createScriptProcessor) startup = setTimeout(useFallback, 300);
                if (!await ready) return useFallback();
                clearTimeout(startup);
                if (stopped || usingFallback) return;
                processor = new AudioWorkletNode(audio, 'apex-voice-preview');
                processor.onprocessorerror = useFallback;
                processor.port.onmessage = ({ data }) => {
                    receive(data.samples);
                    if (data.final) flushed?.();
                };
                source.connect(processor);
                processor.connect(audio.destination);
            } catch {
                useFallback();
            }
        },
        discardBackup,
        async recover() {
            try {
                if (!processor || !backup) return null;
                if (processor.port) {
                    await new Promise(resolve => {
                        flushed = resolve;
                        processor.port.postMessage('flush');
                        setTimeout(resolve, 300);
                    });
                }
                return audibleInput && backup ? waveFile(join(backup), rate) : null;
            } catch {
                return null;
            } finally {
                stop();
            }
        },
        stop
    };
}
