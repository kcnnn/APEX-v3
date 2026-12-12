import test from 'node:test';
import assert from 'node:assert/strict';
import { matchNarration, recordingSegments } from '../inspection-narration.js';
import { narratedCabinet, waterNarrationCue, waterPhotoIntent, waterRoomPhotoLabel } from '../inspection-water-evidence.js';

const frames = (...times) => times.map((at, batch) => ({ at, batch, target: 'bathroom' }));
const room = { label: 'Bathroom' };

test('spoken supply-line details retain the sink location, including plural and named-room descriptions', () => {
    for (const phrase of [
        'This is the supply line in the vanity under the sink.',
        'Here are both supply lines underneath the hall bathroom sink.',
        'The vanity supply hoses.', 'These are the supply lines inside the vanity.'
    ]) {
        assert.equal(waterNarrationCue(phrase), 'Supply line · Under-sink cabinet');
    }
    assert.equal(waterNarrationCue('The toilet supply line.'), 'Supply line');
    assert.equal(waterNarrationCue('The bathroom supply lines.'), 'Supply line');
});

test('word offsets distinguish unpunctuated subjects and repeated overviews from a single audio segment', () => {
    const descriptions = [
        [1, 'Taking overview pictures now,'],
        [6, "and now I'm going to take a picture. Here's the vanity,"],
        [15, "here's underneath the vanity,"],
        [18, "here's the drawer."]
    ];
    const words = descriptions.flatMap(([start, text]) =>
        text.split(' ').map((word, i) => ({ word: word.replace(/[,.]/g, ''), start: start + i / 10 })));
    const text = descriptions.map(([, phrase]) => phrase).join(' ');
    const segments = recordingSegments({ words, segments: [{ start: 0, end: 20, text }] }, s => s);
    const shots = frames(1100, 2300, 4100, 7000, 15050, 18500);
    const notes = matchNarration(shots, segments, waterNarrationCue);
    assert.deepEqual([...notes.keys()].map(shot => shot.batch), [0, 3, 4, 5]);
    assert.deepEqual(notes.get(shots[0]).related, [1, 2]);
    assert.equal([...notes.values()].flatMap(note => note.parts).join(' '), text);
});

test('a single overview stays on its frame and plural overviews stop at a reminder or pause', () => {
    const shots = frames(1000, 1800, 2500, 3000, 12000);
    const single = matchNarration(shots, [{ at: 1000, text: 'Bathroom overview.' }], waterNarrationCue);
    assert.deepEqual(single.get(shots[0]).related, []);
    const group = [{ at: 1000, text: 'Overview photos of this bathroom.' }];
    const interrupted = matchNarration(shots, group, waterNarrationCue, shot => shot.batch === 2);
    assert.deepEqual(interrupted.get(shots[0]).related, [1]);
    assert.deepEqual(matchNarration(shots, group, waterNarrationCue).get(shots[0]).related, [1, 2, 3]);
});

test('a detail can come first and simultaneous recognition results use the order spoken', () => {
    const shots = frames(300, 1600, 2900);
    const parts = ["Here's the drawer.", "Here's the vanity.", 'This is the overview.'];
    const notes = matchNarration(shots, [{ at: 3000, text: parts.join(' ') }], waterNarrationCue);
    assert.deepEqual(shots.map(shot => notes.get(shot).parts.join(' ')), parts);
});

test('the order fallback never forces a caption across a long silence or guesses at missing words', () => {
    const shots = frames(0, 30000);
    const text = "Here's the vanity. Here's its drawer.";
    const timed = matchNarration(shots, [{ text, at: 1000 }], waterNarrationCue);
    assert.equal(timed.has(shots[1]), false);
    const ordered = matchNarration(shots, [{ text }], waterNarrationCue);
    assert.deepEqual(ordered.get(shots[1]).parts, ["Here's its drawer."]);
    assert.equal(matchNarration(shots, [{ text: 'Vanity.' }], waterNarrationCue).size, 0);
    assert.equal(waterNarrationCue('The vanity has two drawers.'), 'Vanity');
});

test('rejected audio cannot supply a caption or move accepted words to an earlier frame', () => {
    const shots = frames(0, 3000);
    const parts = recordingSegments({
        segments: [
            { start: 0, end: 1, text: 'Kitchen drawer.', no_speech_prob: .95, avg_logprob: -2 },
            { start: 3, end: 4, text: 'Vanity.' }
        ],
        words: [{ word: 'Kitchen', start: .3 }, { word: 'drawer', start: .4 }, { word: 'Vanity', start: 3.1 }]
    }, s => s);
    const notes = matchNarration(shots, parts, waterNarrationCue);
    assert.equal(notes.has(shots[0]), false);
    assert.deepEqual(notes.get(shots[1]).parts, ['Vanity.']);
});

test('removing stray speech also skips its word offsets without shifting the next photo', () => {
    const clean = value => value.replace(/嗯/g, '').trim();
    const [segment] = recordingSegments({
        segments: [{ start: 0, end: 15, text: 'Drawer. 嗯嗯嗯嗯 Baseboard.' }],
        words: ['Drawer', '嗯', '嗯', '嗯', '嗯', '嗯Baseboard'].map((word, i) => ({ word, start: [1, 2, 3, 4, 5, 13][i] }))
    }, clean);
    assert.deepEqual(segment.wordTimes, [1000, 13000]);
});

test('the drawer prompt sets the caption without supplying evidence or guessing a compartment', () => {
    for (const area of ['Separate cabinet', 'Under-sink cabinet', '']) {
        const verified = new Set();
        const intent = waterPhotoIntent({ task: 'water-drawer', subject: 'Storage cabinet', area, verified, context: '' });
        assert.equal(waterRoomPhotoLabel(room, intent.subject, intent.area), 'Bathroom · Vanity · Drawer construction');
        assert.equal(waterRoomPhotoLabel({ label: 'Kitchen' }, intent.subject, intent.area), 'Kitchen · Cabinet · Drawer construction');
        assert.equal(verified.size, 0);
    }
});

test('only a named separate cabinet supplies a different parent for subsequent drawer details', () => {
    const linen = narratedCabinet('This is the linen cabinet.');
    const vanity = narratedCabinet('Here is underneath the vanity.', linen);
    for (const [parent, expected] of [[linen, 'Storage cabinet'], [vanity, 'Vanity']]) {
        const context = 'Here is the drawer.';
        const cabinet = narratedCabinet(context, parent);
        const intent = waterPhotoIntent({ subject: 'Drawer construction', area: 'Under-sink cabinet', cabinet, context, verified: new Set(['drawer']) });
        assert.equal(waterRoomPhotoLabel(room, intent.subject, intent.area), 'Bathroom · ' + expected + ' · Drawer construction');
    }
    assert.equal(narratedCabinet('Now the door casing.', linen), undefined);
});
