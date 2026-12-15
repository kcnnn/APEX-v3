import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateLines } from '../inspection-scope.js';
import { summaryDetails } from '../inspection-summary-evidence.js';

const bathroom = details => ({
    details, dictated: true, section: 'Miscellaneous', location: 'Bathroom', fieldCaptureShot: 'water-bathroom'
});
const lines = (observations, xactimateLines) => [...estimateLines({ observations, notes: { xactimateLines } }).values()];
const scope = details => lines({ a: bathroom(details) }).map(line => [line.description, line.quantity, line.unit, line.category]);

test('natural speech yields three separate items without inventing area, work or a price', () => {
    for (const text of [
        "12 feet of drywall and six feet of baseboard that's three inches tall. Paint baseboards.",
        'Twelve feet of drywall, six feet of baseboard that’s 3 inches tall, paint baseboards',
        '12 ft. of drywall and 6 ft. of baseboard that is 3 in. tall. Paint baseboards.',
        'We have 12 LF drywall 6 LF baseboard that’s 3″ tall paint baseboards',
        "This is the bathroom. Twelve feet of\ndrywall and 6 feet of baseboard. That's three inches tall. Paint baseboards."
    ]) {
        assert.deepEqual(scope(text), [
            ['Drywall', '12', 'LF', 'DRY'],
            ['Baseboard · 3 in tall', '6', 'LF', 'FNC'],
            ['Paint baseboards', '6', 'LF', 'PNT']
        ], text);
    }
    assert.equal(summaryDetails(bathroom('Twelve feet of drywall. Paint baseboards.')), 'Twelve feet of drywall. Paint baseboards.');
});

test('precise spoken units, dimensions, counts and joined instructions', () => {
    assert.deepEqual(scope('Replace twenty-four square feet of drywall and six linear feet of 3-inch baseboard. Paint the baseboards.'), [
        ['Replace drywall', '24', 'SF', 'DRY'], ['Replace 3 in baseboard', '6', 'LF', 'FNC'],
        ['Paint the baseboards', '6', 'LF', 'PNT']
    ]);
    assert.deepEqual(scope('Detach and reset two sinks. Remove and replace 12.5 sq. ft. of tile. Install one hundred and twenty linear feet of trim.'), [
        ['Detach and reset sinks', '2', 'EA', ''], ['Remove and replace tile', '12.5', 'SF', ''],
        ['Install trim', '120', 'LF', 'FNC']
    ]);
    assert.deepEqual(scope('Six and a half feet of baseboard. Paint 2 feet of baseboard.'), [
        ['Baseboard', '6.5', 'LF', 'FNC'], ['Paint baseboard', '2', 'LF', 'PNT']
    ]);
});

test('dictated dimensions, fractions and trailing quantities stay with their own item', () => {
    for (const length of ['6 1/2', '6½', '6-1/2']) {
        assert.deepEqual(scope('Replace ' + length + ' feet of baseboards. Paint baseboards two coats.'), [
            ['Replace baseboards', '6.5', 'LF', 'FNC'], ['Paint baseboards 2 coats', '6.5', 'LF', 'PNT']
        ]);
    }
    assert.deepEqual(scope('Replace 12 feet of drywall 2 feet high.'), [['Replace drywall 2 ft high', '12', 'LF', 'DRY']]);
    assert.deepEqual(scope('Replace drywall 12 square feet. Paint baseboards, six feet.'), [
        ['Replace drywall', '12', 'SF', 'DRY'], ['Paint baseboards', '6', 'LF', 'PNT']
    ]);
    assert.deepEqual(scope('No water damage here, but replace six feet of baseboard. Paint the baseboards white.'), [
        ['Replace baseboard', '6', 'LF', 'FNC'], ['Paint the baseboards white', '6', 'LF', 'PNT']
    ]);
});

test('measurements follow the work across dictation restarts within a section and stay traceable', () => {
    const notes = { a: bathroom('6 feet of baseboard.'), b: bathroom('Paint baseboards.') };
    const paint = lines(notes)[1];
    assert.equal(paint.quantity, '6');
    assert.equal(paint.noteId, 'b');
    assert.equal(paint.measurementNoteId, 'a');
    assert.equal(paint.location, 'Bathroom');
    notes.a.details = '8 feet of baseboard.';
    assert.equal(lines(notes)[1].quantity, '8');
    delete notes.a;
    assert.equal(lines(notes)[0].quantity, '');
    const another = { ...bathroom('Paint baseboards.'), fieldCaptureShot: 'bathroom-2' };
    assert.equal(lines({ a: bathroom('6 feet of baseboard.'), another })[1].quantity, '');
    const auto = { fieldCaptureShot: 'auto', location: '' };
    assert.equal(lines({ a: { ...bathroom('6 LF baseboards'), ...auto }, b: { ...notes.b, ...auto } })[1].quantity, '');
});

test('never choose a competing, removed, or unrelated measurement for painting', () => {
    for (const words of [
        'Six feet of baseboard and 9 LF of baseboard.', 'Replace 6 LF of casing.',
        'Remove 12 feet of baseboards.', 'Baseboard is 3 inches tall.', '6 SF of baseboard.'
    ]) {
        assert.deepEqual(scope(words + ' Paint baseboards.').at(-1), ['Paint baseboards', '', '', 'PNT'], words);
    }
    assert.deepEqual(scope('40 square feet of ceiling. Paint ceilings.').at(-1), ['Paint ceilings', '40', 'SF', 'PNT']);
});

test('reported speech, drafts, measurements of trim height and negative findings do not become orders', () => {
    const other = bathroom('Replace 9 LF of baseboard.');
    assert.deepEqual(lines({
        'field-capture-opening': other,
        interview: { ...other, section: 'Interview' },
        review: { ...other, audioNeedsReview: true },
        pending: { ...other, audioPending: true },
        draft: { ...bathroom(''), audioPreview: other.details, aiReview: { summary: other.details } }
    }), []);
    for (const words of [
        'Paint is peeling on the baseboard.', 'Photo of 14 feet of drywall.', 'No need to replace drywall.',
        'Do not paint baseboards or replace 6 feet of drywall.', 'Paint baseboards?', 'Baseboard is 3 inches tall.',
        'Three inches of baseboard.', 'I measured 10 feet of wall.', 'The insured reported 5 feet of drywall.',
        'The room is 12 feet long.', "Don't replace the trim.", 'The door is damaged.', 'Water staining under the sink.',
        'Maybe paint the walls.', 'Six feet of baseboard is undamaged.'
    ]) assert.deepEqual(scope(words), [], words);
    assert.deepEqual(scope('Replace 3 SF of drywall, do not paint baseboards.'), [['Replace drywall', '3', 'SF', 'DRY']]);
});

test('only supplied codes and the configured replace-only splashguard match are applied', () => {
    const result = lines({ a: bathroom('Replace three gutter splashguards. Remove and replace three gutter splashguards. ' +
        'Xactimate code ABC XYZ, replace 2 LF of trim and paint trim. Replace 12 feet of gutter.') });
    assert.deepEqual(result.map(line => line.code), ['SFG GSG', '', 'ABC XYZ', '', '']);
    assert.deepEqual(result.map(line => line.quantity), ['3', '3', '2', '2', '12']);
});

test('existing overrides and exclusions win, and removing one generated item leaves the others intact', () => {
    const details = 'Replace three gutter splashguards.';
    const old = 'observation:' + JSON.stringify(['a', JSON.stringify(['SFG GSG', details.toLowerCase()])]);
    const saved = { [old]: { noteId: 'a', description: 'Replace gutter splashguards', code: 'SFG GSG', quantity: '4', unit: 'EA' },
        'manual:earlier': { description: 'Repair trim' } };
    assert.deepEqual(lines({ a: bathroom(details) }, saved).map(item => item.quantity), ['4', undefined]);
    assert.deepEqual(lines({}, saved).map(item => item.description), ['Repair trim']);
    assert.deepEqual(lines({ a: bathroom(details) }, { [old]: null }), []);
    const observations = { a: bathroom('12 LF drywall, 6 LF baseboard. Paint baseboards. Paint baseboards.') };
    const [first] = estimateLines({ observations }).keys();
    assert.deepEqual(lines(observations, { [first]: null }).map(item => item.description), ['Baseboard', 'Paint baseboards']);
});
