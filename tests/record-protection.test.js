const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const KEY = 'apex_inspection_record_v1';
const source = fs.readFileSync(path.join(__dirname, '..', 'inspection-store.js'), 'utf8');

function load(initial, { failBackup = false } = {}) {
    let readFailure = false;
    const local = new Map(initial === undefined ? [] : [[KEY, initial]]);
    const assets = new Map();
    const database = {
        close() {},
        transaction() {
            const tx = {
                objectStore: () => ({
                    put(value, key) { assets.set(key, value); return {}; },
                    get(key) { return { result: assets.get(key) }; }
                })
            };
            setImmediate(() => failBackup ? tx.onabort() : tx.oncomplete());
            return tx;
        }
    };
    const context = {
        console: { error() {} }, setTimeout, clearTimeout, crypto,
        CustomEvent: class {}, Event: class {},
        localStorage: {
            getItem(key) {
                if (readFailure) {
                    readFailure = false;
                    throw new Error('Storage temporarily unavailable');
                }
                return local.get(key) ?? null;
            },
            setItem: (key, value) => local.set(key, value)
        },
        indexedDB: { open() {
            const request = { result: database };
            setImmediate(() => request.onsuccess());
            return request;
        } },
        window: { addEventListener() {}, dispatchEvent() {} }
    };
    vm.createContext(context);
    vm.runInContext(source, context);
    return { store: context.window.InspectionStore, stored: () => local.get(KEY), assets,
        failNextRead() { readFailure = true; },
        changeStored(value) { local.set(KEY, value); }
    };
}

test('an unreadable record is never overwritten by an ordinary write', () => {
    const damaged = '{"id":"claim-1","photos":{';
    const { store, stored } = load(damaged);
    assert.equal(store.isUnreadable(), true);
    assert.throws(() => store.note('key', 'value'), /could not be read/);
    assert.throws(() => store.property({ address: 'x' }), /could not be read/);
    assert.equal(stored(), damaged);
});

test('replacing an unreadable record keeps its raw text', async () => {
    const damaged = '{"id":';
    const { store, assets } = load(damaged);
    await store.replaceInspection();
    assert.equal(store.isUnreadable(), false);
    assert.ok([...assets.values()].includes(damaged));
});

test('a first visit is writable', () => {
    const { store } = load();
    assert.equal(store.isUnreadable(), false);
    store.note('key', 'value');
    assert.equal(store.get().notes.key, 'value');
});

test('a replaced inspection can be returned to, even after replacing twice', async () => {
    const { store } = load();
    store.property({ address: 'First claim' });
    await store.replaceInspection();
    await store.replaceInspection();
    assert.equal(store.get().property, undefined);
    await store.undoRestore();
    assert.equal(store.get().property.address, 'First claim');
});

test('invalid JSON values and incomplete records cannot be rewritten as new inspections', () => {
    for (const raw of ['null', 'false', '0', '""', '[]', '{}', '{"photos":{"p":null},"notes":{}}']) {
        const { store, stored } = load(raw);
        assert.equal(store.isUnreadable(), true, raw);
        assert.throws(() => store.note('key', 'value'), /could not be read/);
        assert.throws(() => store.getForBackup(), /could not be read/);
        assert.throws(() => store.startNew(), /could not be read/);
        assert.equal(stored(), raw);
    }
});

test('a transient read failure cannot erase the active inspection', async () => {
    const { store, stored, failNextRead } = load();
    store.property({ address: 'First claim' });
    const before = stored();
    failNextRead();
    assert.throws(() => store.note('key', 'value'), /could not be read/);
    failNextRead();
    await assert.rejects(store.replaceInspection(), /could not be read/);
    assert.equal(stored(), before);
    store.note('key', 'retry');
    assert.equal(store.get().property.address, 'First claim');
    assert.equal(store.get().notes.key, 'retry');
});

test('an aborted recovery write leaves the active inspection intact', async () => {
    for (const initial of [undefined, '{"id":']) {
        const { store, stored } = load(initial, { failBackup: true });
        if (initial === undefined) store.property({ address: 'First claim' });
        const before = stored();
        await assert.rejects(store.replaceInspection());
        assert.equal(stored(), before);
    }
});

test('an edit from a different tab during archiving survives replacement', async () => {
    for (const initial of [undefined, '{"id":']) {
        const { store, stored, changeStored } = load(initial);
        if (initial === undefined) store.property({ address: 'First claim' });
        const update = JSON.stringify({ id: 'other', photos: {}, notes: { change: true } });
        const pending = store.replaceInspection();
        changeStored(update);
        await assert.rejects(pending, /changed/);
        assert.equal(stored(), update);
    }
});

test('section status alone counts as work', async () => {
    const { store } = load(JSON.stringify({
        id: 'a', photos: {}, notes: {}, sectionStates: { Elevations: { status: 'complete' } }
    }));
    await store.replaceInspection();
    assert.ok(store.get().restoreRecoveryKey);
    await store.undoRestore();
    assert.equal(store.get().sectionStates.Elevations.status, 'complete');
});

test('switching back retains photo originals and deleted items and can be reversed', async () => {
    const key = 'a:photo:original';
    const { store, assets } = load(JSON.stringify({
        id: 'a', photos: { p: { originalKey: key, label: 'Bathroom' } }, notes: {},
        deletedItems: { old: { kind: 'photos', id: 'old', item: { label: 'Retake' } } }
    }));
    assets.set(key, 'data:image/jpeg;base64,AAAA');
    await store.replaceInspection();
    store.property({ address: 'Second claim' });
    await store.undoRestore();
    assert.equal(await store.getPhoto('p'), 'data:image/jpeg;base64,AAAA');
    assert.equal(store.get().deletedItems.old.id, 'old');
    await store.undoRestore();
    assert.equal(store.get().property.address, 'Second claim');
});
