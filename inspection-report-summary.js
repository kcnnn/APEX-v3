import { gableAssumption } from './inspection-roof-form.js';
import { summaryDetails, supportedWording } from './inspection-summary-evidence.js?v=2';

const summaryPanel = document.getElementById('reviewObservationSummary');
const summaryBody = document.getElementById('reviewSummaryBody');
const summaryStatus = document.getElementById('reviewSummaryStatus');
let activeSummary;

function reportObservations(record) {
    const sections = new Map(InspectionField.sections.map(([section], index) => [section, index]));
    const notes = Object.values(record.observations || {}).sort((a, b) =>
        (sections.get(a.section) ?? 99) - (sections.get(b.section) ?? 99));
    const entries = [];
    for (const note of notes) {
        const location = note.location?.trim();
        const area = note.elevationKey ? `${note.elevationKey[0].toUpperCase()}${note.elevationKey.slice(1)} elevation`
            : note.id === 'field-capture-opening' ? 'Inspection opening'
            : note.fieldCaptureShot && location ? location : note.section || 'Other observations';
        const details = summaryDetails(note);
        const condition = note.condition?.trim();
        const component = note.component?.trim();
        const measurement = note.quantity && note.unit ? `${note.quantity} ${note.unit}` : '';
        if (details || condition || measurement || note.brittleTest?.outcome) {
            entries.push({
                area, source: note.section === 'Interview' ? 'Reported by the insured'
                    : note.id === 'field-capture-opening' ? 'Reported loss' : 'Inspector observation',
                location: location?.toLowerCase() !== area.toLowerCase() ? location : '',
                details, condition, component, measurement, damageTypes: note.damageTypes, severity: note.severity,
                testOutcome: note.brittleTest?.outcome
            });
        }
    }
    for (const absence of Object.values(record.absences || {})) {
        entries.push({ area: absence.section || 'Other observations', source: 'Inspector observation',
            component: absence.label, condition: 'Recorded absence', details: summaryDetails({ details: absence.note }) });
    }
    const interview = summaryDetails({ details: record.notes?.insuredInterview?.damageNotes });
    if (interview) entries.push({ area: 'Interview', source: 'Reported by the insured', details: interview });
    return entries;
}

function sourceSentence(entry) {
    const subject = [entry.component, entry.location].filter(Boolean).join(' at ');
    const insured = entry.source === 'Reported by the insured';
    const attribution = insured ? 'The insured reported' : 'I recorded';
    const parts = [];
    if (entry.condition === 'Recorded absence') {
        parts.push(`I recorded ${subject || 'this item'} as absent.`);
    } else if (entry.condition) {
        parts.push(`${attribution} ${entry.condition.toLowerCase()}${subject ? ` for ${subject}` : ''}.`);
    }
    if (entry.measurement) {
        parts.push(`${attribution} a measurement of ${entry.measurement}${subject ? ` for ${subject}` : ''}.`);
    }
    if (['Observed damage', 'Suspected damage'].includes(entry.condition)) {
        const damage = [...(entry.damageTypes || []), entry.severity === 'Not assessed' ? '' : entry.severity].filter(Boolean);
        if (damage.length) parts.push(`${insured ? 'The insured described' : 'I described'} the finding as ${damage.join(', ')}.`);
    }
    if (entry.testOutcome) parts.push(`${attribution} a brittle-test outcome of ${entry.testOutcome}${subject ? ` for ${subject}` : ''}.`);
    if (entry.details) {
        const sentence = /[.!?]$/.test(entry.details) ? entry.details : `${entry.details}.`;
        const location = subject && !entry.condition && !entry.measurement && !entry.testOutcome ? `For ${subject}, ` : '';
        if (/^(?:the )?(?:insured|owner|homeowner|tenant) (?:reported|said|stated)\b/i.test(sentence)) {
            parts.push(sentence.replace(/^(insured|owner|homeowner|tenant)\b/i, role => 'The ' + role.toLowerCase()));
        } else if (entry.source === 'Reported loss') {
            const loss = /^(?:a )?((?:water|wind|hail|fire|smoke) loss\b.*)$/i.exec(sentence);
            parts.push(loss ? 'I received a report of a ' + loss[1].replace(/^./, letter => letter.toLowerCase())
                : /^(?:I|We)\b/.test(sentence) ? sentence : 'I documented the reported loss as “' + sentence + '”');
        } else if (!insured && /^(?:I|My|We|Our)\b/.test(sentence)) {
            parts.push(location ? location + sentence.replace(/^(My|Our)\b/, word => word.toLowerCase()) : sentence);
        } else if (!insured && !subject && /^(?:No\b|The\b|There\b|[A-Z][a-z]+ (?:is|was|has|had)\b)/.test(sentence)) {
            // A complete field observation can stand on its own. Repeating
            // "I noted" and quoting each sentence adds no inspection detail.
            parts.push(sentence);
        } else {
            const introduction = insured ? (location ? 'the insured reported' : 'The insured reported') : 'I noted';
            parts.push(`${location}${introduction} “${sentence}”`);
        }
    }
    return parts.join(' ');
}

function renderSummary(entries, sentences = entries.map(sourceSentence)) {
    const areas = new Map();
    entries.forEach((entry, index) => {
        if (!sentences[index]) return;
        if (!areas.has(entry.area)) areas.set(entry.area, new Set());
        areas.get(entry.area).add(sentences[index]);
    });
    summaryBody.replaceChildren();
    for (const [area, text] of areas) {
        const heading = document.createElement('h3');
        heading.textContent = area;
        const paragraph = document.createElement('p');
        paragraph.textContent = [...text].join(' ');
        summaryBody.append(heading, paragraph);
    }
    summaryPanel.hidden = !areas.size;
}

// Keep the inspector's own words for quantities, negatives and qualified findings.
// A fluent first-person rewrite can still reverse a finding or change a unit.
function useSourceWording(entry, proposed) {
    const sensitive = /\d|\b(?:no|not|none|never|without|cannot|negative|absent|undamaged|unaffected|suspected|possible|possibly|may|might|uncertain|unable|unconfirmed|inconclusive|reported|reportedly|stated|said|appears?|could|inches|feet|percent)\b|n['’]t\b/i;
    return entry.source === 'Reported loss' || entry.measurement || entry.testOutcome || entry.condition ||
        sensitive.test(entry.details || '') || sensitive.test(proposed);
}

function checkedWording(entry, text) {
    if (useSourceWording(entry, text)) return sourceSentence(entry);
    const insured = entry.source === 'Reported by the insured';
    // Omit unrelated free-form remarks only if the local check also finds no
    // inspection detail. A model omission cannot erase a supported finding.
    if (!text && !insured && !summaryDetails({ details: entry.details, dictated: true })) return '';
    const correctVoice = insured ? /\bthe insured reported\b/i.test(text) : /\b(?:I|[Mm]y)\b/.test(text);
    return correctVoice && InspectionStore.cleanFieldTranscript(text) === text &&
        !/\b(?:the|an?) (?:inspector|adjuster)\b/i.test(text) && supportedWording(entry, text)
        ? text : sourceSentence(entry);
}

async function polishSummary(entries, signal) {
    const response = await sendOpenAIRequest({
        apiKey: getAPIKey(), signal,
        payload: {
            model: API_CONFIG.MODEL, max_tokens: Math.min(16000, Math.max(1800, entries.length * 140)),
            system: 'Write a concise English property inspection summary in the inspector’s first-person voice. ' +
                'Include only supported findings about the reported loss, inspected area, materials, damage, scope, measurements and limitations. ' +
                'Ignore camera directions, captions, repeated words, small talk and incomplete speech. Never turn an isolated term into a finding. ' +
                'Use the words of each entry as evidence for that entry alone. Preserve uncertainty, negatives, numbers and units. ' +
                'Do not infer a cause, absence of damage, repair, or coverage. Never refer to the writer as the inspector or adjuster. ' +
                'Keep the reported loss distinct from personal observations. Attribute insured statements to the insured. ' +
                'Return JSON with an items array of {"id":number,"text":string} keyed by input id. Omit headings and leave text empty for unrelated fragments.',
            messages: [{ role: 'user', content: JSON.stringify(entries.map((entry, id) => ({ id, ...entry }))) }]
        }
    });
    if (!response.ok) throw new Error('Summary request failed.');
    const raw = getAITextContent(await response.json()).replace(/^```(?:json)?\s*|\s*```$/gi, '');
    const items = JSON.parse(raw).items;
    if (!Array.isArray(items) || items.length !== entries.length) throw new Error('Summary is incomplete.');
    const sentences = new Map();
    for (const { id, text } of items) {
        if (!Number.isInteger(id) || id < 0 || id >= entries.length || sentences.has(id) ||
            typeof text !== 'string') throw new Error('Summary is incomplete.');
        sentences.set(id, text.trim());
    }
    return entries.map((entry, id) => checkedWording(entry, sentences.get(id)));
}

function refreshReportSummary() {
    const record = InspectionStore.getForReport();
    const roofForm = document.getElementById('reportRoofForm');
    roofForm.textContent = gableAssumption(record);
    roofForm.hidden = !roofForm.textContent;
    const entries = reportObservations(record);
    const signature = JSON.stringify(['observations-v3', record.id, entries]);
    if (activeSummary?.signature === signature) return activeSummary.promise;
    activeSummary?.controller.abort();
    const controller = new AbortController();
    const job = { signature, controller, promise: Promise.resolve() };
    activeSummary = job;
    summaryStatus.textContent = '';
    const saved = record.notes?.reportObservationSummary;
    if (saved?.signature === signature && Array.isArray(saved.sentences) &&
        saved.sentences.length === entries.length && saved.sentences.every(text => typeof text === 'string')) {
        renderSummary(entries, saved.sentences.map((text, i) => checkedWording(entries[i], text)));
        return job.promise;
    }
    renderSummary(entries);
    if (!entries.length || !isAPIKeyConfigured() || localStorage.getItem('apex-guided-openai') !== 'enabled') return job.promise;

    summaryStatus.textContent = 'Preparing concise wording…';
    const timeout = setTimeout(() => controller.abort(), 12000);
    job.promise = (async () => {
        try {
            const sentences = await polishSummary(entries, controller.signal);
            if (activeSummary !== job) return;
            renderSummary(entries, sentences);
            try { InspectionStore.note('reportObservationSummary', { signature, sentences }); } catch { /* The report is still available. */ }
        } catch {
            // Keep the summary built directly from the saved observations.
        } finally {
            clearTimeout(timeout);
            if (activeSummary === job) summaryStatus.textContent = '';
        }
    })();
    return job.promise;
}

window.refreshReportSummary = refreshReportSummary;
window.addEventListener('inspection-record-changed', refreshReportSummary);
window.addEventListener('storage', refreshReportSummary);
void refreshReportSummary();
