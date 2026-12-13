/* Shared field notebook. All findings here are inspector-entered, not AI conclusions. */
(() => {
    const sections = [
        ['Elevations', 'elevation-photos.html', ['Front Elevation', 'Right Elevation', 'Rear Elevation', 'Left Elevation']],
        ['Roof edge', 'roof-edge.html', ['Gutter Measurement', 'Underlayment Inspection']],
        ['Shingles', 'ridge-inspection.html', ['Ridge Closeup', 'Under-Ridge Inspection', 'Brittle test']],
        ['Roof overview', 'roof-overview.html', ['Front Overview', 'Right Overview', 'Rear Overview', 'Left Overview']],
        ['Accessories', 'roof-accessories.html', []],
        ['Hail documentation', 'hail-test-square.html', ['Test Square Full View', 'Hail Hit Closeup 1', 'Hail Hit Closeup 2', 'Hail Hit Closeup 3']],
        ['Miscellaneous', 'miscellaneous.html', []],
        ['Interview', 'insured-interview.html', []]
    ];
    const hailDefinition=sections.find(s=>s[0]==='Hail documentation'),legacyHailSteps=hailDefinition[2];
    Object.defineProperty(hailDefinition,2,{get:()=>{const steps=window.InspectionStore?.hailSteps?.();return steps?.length ? steps.map(s=>s.label) : legacyHailSteps;}});
    const componentsBySection = {
        'Elevations': ['Siding', 'Window', 'Window screen', 'Door', 'Overhead door', 'Downspout', 'Trim', 'Fascia', 'Soffit', 'Brick / masonry', 'Stucco', 'Exterior light', 'Exterior vent', 'HVAC equipment', 'Fence', 'Gate', 'Deck / porch', 'Patio / walkway', 'Detached structure', 'Landscaping', 'Other'],
        'Roof edge': ['Gutter', 'Gutter splashguard', 'Downspout', 'Drip edge', 'Underlayment', 'Fascia', 'Soffit', 'Flashing', 'Shingles', 'Other'],
        'Shingles': ['Shingles', 'Ridge shingles / caps', 'Ridge vent', 'Underlayment', 'Flashing', 'Other'],
        'Roof overview': ['Shingles', 'Roof covering', 'Metal roof panel', 'Valley', 'Flashing', 'Vent', 'Chimney', 'Other'],
        'Accessories': ['Vent', 'Pipe boot', 'Rain cap', 'Rain diverter', 'Satellite dish', 'Chimney', 'Skylight', 'Flashing', 'Other'],
        'Hail documentation': ['Shingles', 'Roof covering', 'Ridge shingles / caps', 'Metal roof panel', 'Flashing', 'Vent', 'Other'],
        'Interview': ['General property', 'Roof', 'Exterior wall', 'Gutter', 'Downspout', 'Window', 'Door', 'Interior', 'Other'],
        'Miscellaneous': ['General property', 'Equipment', 'Personal property', 'Interior', 'Other']
    };
    const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
    const options = values => values.map(value => `<option>${escape(value)}</option>`).join('');
    const narrative = note => {
        const elevation = note.elevationKey ? `${note.elevationKey} elevation` : '';
        const location = note.location?.trim() || '';
        const place = [elevation, location.toLowerCase() === elevation.toLowerCase() ? '' : location].filter(Boolean).join(' · ');
        const context = [note.section, place].filter(Boolean).join(' / ');
        const assessment = [note.component, note.condition].filter(Boolean).join(': ');
        const heading = [context, assessment].filter(Boolean).join(' — ');
        const parts = heading ? [`${heading}.`] : [];
        if (['Observed damage', 'Suspected damage'].includes(note.condition)) {
            if (note.damageTypes?.length) parts.push(`Damage type: ${note.damageTypes.join(', ')}.`);
            if (note.severity && note.severity !== 'Not assessed') parts.push(`Severity: ${note.severity.toLowerCase()}.`);
        }
        if (note.quantity && note.unit) parts.push(`Recorded measurement/count: ${note.quantity} ${note.unit}.`);
        if (note.details?.trim()) parts.push(note.details.trim());
        if(note.component==='Gutter splashguard')parts.push('Configured estimating reference: SFG GSG — Replace only (not remove and replace). Scope and quantity require inspector confirmation.');
        return parts.join(' ');
    };
    const currentSection = () => location.pathname.endsWith('brittle-test.html') ? 'Shingles' : sections.find(section => location.pathname.endsWith(section[1]))?.[0] || 'Elevations';
    const sectionProgress = (record, section) => {
        const hasPhoto = Object.values(record.photos || {}).some(photo => photo.section === section && !['saving', 'failed'].includes(photo.storageStatus));
        const hasNote = Object.values(record.observations || {}).some(note => note.section === section);
        const hasAbsence = Object.values(record.absences || {}).some(item => item.section === section);
        const hasInterview = section === 'Interview' && !!record.notes?.insuredInterview;
        return hasPhoto || hasNote || hasAbsence || hasInterview ? 'In progress' : 'Not started';
    };
    function guidedStageFor(item, fallback = 'front') {
        if (item.section === 'Elevations') {
            const direction = (item.elevationKey || /^(front|right|rear|back|left)\b/i.exec(item.location || item.label || '')?.[1] || '').toLowerCase();
            return ['front', 'right', 'rear', 'left'].includes(direction) ? direction : direction === 'back' ? 'rear' : fallback;
        }
        return { 'Roof edge': 'edge', Shingles: 'shingles', 'Roof overview': 'roof', Accessories: 'accessories',
            'Hail documentation': 'hail', Miscellaneous: 'misc', Interview: 'interview' }[item.section] || 'front';
    }
    function guidedUrl(item, params = {}) {
        return 'inspection-workspace.html?' + new URLSearchParams({ stage: guidedStageFor(item), ...params });
    }
    // Web Speech sends the whole take each time, including previously
    // finalized phrases. Paint only the replaceable tail in the note itself.
    function liveDictation(editor, commit) {
        let confirmed = editor.value;
        let displayed = confirmed;
        let accepted = 0;
        let shown = 0;
        function write(text) {
            displayed = editor.value = text.slice(0, editor.maxLength);
            editor.scrollTop = editor.scrollHeight;
        }
        editor.scrollIntoView({ block: 'nearest' });
        return {
            update(results) {
                // A correction made while listening wins over late revisions.
                if (editor.value !== displayed) {
                    confirmed = displayed = editor.value;
                    accepted = shown;
                }
                const changes = Array.from(results).slice(accepted);
                if (!changes.length) return; // WebKit can retract interim speech on Stop.
                shown = results.length;
                const final = changes.filter(result => result.isFinal);
                accepted += final.length;
                const words = parts => parts.map(result => InspectionStore.cleanFieldTranscript(result[0].transcript))
                    .filter(Boolean).join(' ');
                const settled = words(final);
                const draft = words(changes.slice(final.length));
                if (settled) {
                    write([confirmed.trimEnd(), settled].filter(Boolean).join(' '));
                    confirmed = displayed;
                    commit();
                }
                if (draft) write([confirmed.trimEnd(), draft].filter(Boolean).join(' '));
                else if (!settled) write(confirmed);
            },
            finish(cancelled = false) {
                if (editor.value !== displayed || displayed === confirmed) return;
                if (cancelled) write(confirmed);
                else commit();
            }
        };
    }
    window.InspectionField = { sections, escape, narrative, currentSection, sectionProgress, componentsBySection, guidedStageFor, guidedUrl, liveDictation };

    function formMarkup() {
        return `<form id="fieldNoteForm" class="field-form">
            <input type="hidden" name="id">
            <p id="fieldElevationContext" class="field-preview" hidden></p>
            <section class="field-dictation-first field-photo-first" aria-label="Observation photo">
                <span class="field-eyebrow">01 / CAPTURE THE DETAIL</span>
                <h3>Start with a photo.</h3>
                <p class="field-help">One detail, one story. Take a photo where you are, or choose one already saved.</p>
                <div class="field-actions"><button type="button" class="field-button field-primary" id="fieldCamera">Take a photo</button><button type="button" class="field-button" id="fieldUpload">Upload photo</button></div>
                <input type="file" id="fieldCameraInput" accept="image/*,.heic,.heif" capture="environment" hidden>
                <input type="file" id="fieldUploadInput" accept="image/*,.heic,.heif" hidden>
                <label>Photo for this observation<select name="photoId"><option value="">No photo — text-only note</option></select></label>
                <label>Photo purpose<select name="photoPurpose"><option value="auto">Detect from note / section</option><option value="overview">Overview / reference</option><option value="measurement">Measurement</option><option value="label">Equipment label</option><option value="damage">Damage close-up</option><option value="brittle">Brittle test / before, during, after</option><option value="accessory">Accessory identification</option></select></label>
                <img id="fieldPhotoPreview" alt="Photo linked to this observation" hidden>
                <p id="fieldPhotoStatus" role="status" class="field-help"></p>
            </section>
            <section class="field-dictation-first" aria-label="Dictate your observation">
                <span class="field-eyebrow">02 / TELL THE STORY</span>
                <h3>Describe what you’re looking at.</h3>
                <p class="field-help">Describe the photo naturally. Mention a component, condition or measurement only when relevant—overview and reference photos do not need a damage assessment.</p>
                <div class="field-recall" aria-label="Things to cover"><span>Where is it?</span><span>Which component?</span><span>Damage or no damage?</span><span>How severe?</span><span>Size or count?</span></div>
                <p class="field-help">For example: “Front elevation, window screen. Moderate wear and deterioration. Two screens affected.”</p>
                <div class="field-voice"><button type="button" id="fieldDictate" class="field-button field-primary">Start dictation</button><span id="fieldVoiceStatus" role="status"></span></div>
                <label>Your observation<textarea name="details" rows="4" maxlength="12000" placeholder="Dictate or type what you see. Your original words stay here."></textarea></label>
                <label class="field-multi-toggle"><input type="checkbox" id="fieldMultiMode"> Split this dictation into multiple observations</label>
                <p class="field-help">Cover several items naturally: “Front elevation, two worn window screens. Rear elevation, door has a mechanical dent, not hail.” Review each note separately. In split mode, photos are linked individually after organization; the selected photo is not analyzed.</p>
                <div class="field-voice"><button type="button" id="fieldFill" class="field-button field-primary">Analyze &amp; prepare note</button><span id="fieldFillStatus" role="status"></span></div>
                <p class="field-help" id="fieldVoiceHelp">Dictation uses your browser’s speech service. Analyze sends the selected photo and your note to your configured AI provider. Without a photo, only your words are organized. Review the result, then add it to your report.</p>
            </section>
            <div class="field-extraction-heading"><span class="field-eyebrow">03 / REVIEW &amp; ADD TO REPORT</span><p class="field-help">Your words become consistent fields. AI photo findings are kept separately so you can see what agrees and what needs attention.</p></div>
            <div id="fieldPhotoReview" class="field-preview" hidden role="status"></div>
            <p id="fieldMissingDetail" class="field-help" hidden>Where was this observed? <button type="button" class="field-text-button" id="fieldAddLocation">Add location</button></p>
            <details id="fieldEditDetails"><summary>Edit details <span class="field-help">Location, component, damage and measurements</span></summary>
            <div class="field-form-grid">
                <label>Section<select name="section">${options(sections.map(s => s[0]))}</select></label>
                <label>Location / slope<input name="location" maxlength="120" placeholder="e.g. Back slope, east corner" required></label>
                <label>Component (optional)<select name="component"><option value="">Not specified / not applicable</option></select></label>
                <label>Condition / observation (optional)<select name="condition"><option value="">No assessment recorded</option>${options(['Not inspected', 'Observed damage', 'Suspected damage', 'No visible damage', 'Not present', 'Measurement recorded'])}</select></label>
            </div>
            <fieldset id="fieldDamageChoices"><legend>Damage selections</legend><div class="field-chips">${['Hail / impact', 'Wind / lifted shingle', 'Mechanical damage', 'Missing material', 'Cracking', 'Dent / deformation', 'Granule loss', 'Wear / deterioration', 'Leak / staining', 'Other'].map(type => `<label><input type="checkbox" name="damageType" value="${escape(type)}"><span>${escape(type)}</span></label>`).join('')}</div></fieldset>
            <div class="field-form-grid">
                <label>Severity<select name="severity">${options(['Not assessed', 'Minor', 'Moderate', 'Severe'])}</select></label>
                <label>Measurement or count<input name="quantity" type="number" min="0" step="any" placeholder="e.g. 6"></label>
                <label>Unit<select name="unit"><option value="">Not measured</option>${options(['inches', 'feet', 'square feet', 'marked hits', 'items', 'mm', 'cm'])}</select></label>
            </div>
            </details>
            <div class="field-preview"><span class="field-eyebrow">PREPARED INSPECTION NOTE</span><p id="fieldNarrative"></p></div>
            <div class="field-actions"><button type="submit" class="field-button field-primary">Add to report</button><button type="button" id="fieldNewNote" class="field-button">New / clear draft</button><span id="fieldSaveStatus" role="status"></span></div>
            <div id="fieldElevationActions" class="field-actions" hidden><button type="button" id="fieldAnotherDetail" class="field-button">Add another detail photo</button><button type="button" id="fieldReturnElevation" class="field-button">Back to elevation</button></div>
        </form>`;
    }

    document.addEventListener('DOMContentLoaded', () => {
        const error = document.createElement('div');
        error.className = 'field-save-error'; error.hidden = true; error.setAttribute('role', 'alert');
        document.body.prepend(error);
        window.addEventListener('inspection-save-error', event => { error.textContent = event.detail; error.hidden = false; });
        if (document.getElementById('guidedInspection') || document.getElementById('reviewContent')) return;
        const tools = document.createElement('aside');
        tools.className = 'field-toolbar';
        tools.innerHTML = `<nav aria-label="Inspection workspace"><a href="inspection-workspace.html">← Inspection workspace</a><label>Jump to section<select id="fieldJump"><option value="">Choose section…</option>${sections.map(s => `<option value="${s[1]}">${escape(s[0])}</option>`).join('')}</select></label><a href="inspection-review.html">Review record</a></nav><details id="fieldNotebook"><summary>Field notebook · type or dictate an observation</summary><div id="fieldNoteMount"></div></details>`;
        document.body.prepend(tools);
        document.getElementById('fieldJump').addEventListener('change', async event => {
            if (!event.target.value) return;
            const results = await InspectionStore.flush();
            if (results.some(result => result === false)) return;
            location.href = event.target.value;
        });
        document.getElementById('fieldNoteMount').innerHTML = formMarkup();
        const form = document.getElementById('fieldNoteForm');
        const field = name => form.elements.namedItem(name);
        function refreshComponents(selected = '', preserveSaved = false) {
            const choices = componentsBySection[field('section').value] || ['Other'];
            field('component').innerHTML = '<option value="">Not specified / not applicable</option>' + options(choices);
            // Keep historical observations intact, without offering roof items for new wall notes.
            if (selected && preserveSaved && !choices.includes(selected)) {
                field('component').add(new Option(`${selected} (previously saved)`, selected));
            }
            field('component').value = choices.includes(selected) || preserveSaved ? selected : '';
            field('location').placeholder = field('section').value === 'Elevations' ? 'e.g. Front wall, right of entry door' : 'e.g. Back slope, east corner';
        }
        let recognition, listening = false, dictated = false, voiceSession = 0, equipmentResearch = null, accessoryResearch = null, photoTitle = null, brittleTest = null, brittlePhase = 'before';
        form.addEventListener('brittle-photo-phase', event => {
            if (['before','during','after'].includes(event.detail) && !capturing && !filling) brittlePhase = event.detail;
        });
        form.addEventListener('brittle-photo-unlink',event=>{
            if(capturing || filling || listening || !brittleTest?.photos)return;
            const id=event.detail;
            brittleTest={...brittleTest,photos:Object.fromEntries(['before','during','after'].map(phase=>[phase,(brittleTest.photos[phase]||[]).filter(p=>p!==id)]))};
            if(field('photoId').value===id)field('photoId').value=Object.values(brittleTest.photos).flat().at(-1)||'';
            aiReview=null;renderReview();update();previewPhoto();
        });
        let chimneyPhotoId = null;
        let fillGeneration = 0, filling = false, manualFields = false, aiReview = null, photoGeneration = 0, capturing = false, elevationKey = null, reviewCorrections = [];
        const elevationName = key => `${key.charAt(0).toUpperCase()}${key.slice(1)} Elevation`;
        const renderReview = () => {
            const panel = document.getElementById('fieldPhotoReview');
            panel.hidden = !aiReview;
            const labels = { supports_note: 'Photo supports your note', needs_detail: 'More detail would help', conflicts_with_note: 'Photo and note may disagree', unable_to_assess: 'Photo could not be assessed' };
            panel.innerHTML = aiReview ? `<strong>AI photo review · ${escape(labels[aiReview.status])}</strong><p>${escape(aiReview.summary)}</p><ul>${aiReview.checks.map(item => `<li>${escape(item)}</li>`).join('')}</ul><details><summary>Correct an AI finding</summary><p>Your correction is added to the note and sent with the photo for a new review. Save only after checking the result.</p><div class="field-actions"><button type="button" class="field-button" data-review-correction="joint">Normal shingle joint</button><button type="button" class="field-button" data-review-correction="lift">Manually lifted for test</button><button type="button" class="field-button" data-review-correction="identity">Incorrect identification</button></div></details>` : '';
            if(aiReview?.checks?.some(item=>item.startsWith('Chimney measurement required:'))) {
                const button=document.createElement('button');button.type='button';button.className='field-button';button.textContent='Take chimney measurement photo';
                button.onclick=()=>InspectionField.startChimneyMeasurement();panel.append(button);
            }
            if(aiReview?.checks?.some(item=>item.startsWith('Valley documentation:'))) {
                const button=document.createElement('button');button.type='button';button.className='field-button';button.textContent='Take valley / metal photo';
                button.onclick=()=>InspectionField.startValleyDetail();panel.append(button);
            }
            if(aiReview?.checks?.some(item=>item.startsWith('Satellite documentation:')))InspectionField.appendSatelliteFollowup?.(panel);
            if(aiReview?.checks?.some(item=>item.startsWith('Downspout measurement:')))InspectionField.appendDownspoutFollowup?.(panel,elevationKey);
            if(aiReview?.checks?.some(item=>item.startsWith('Splashguard count:')))InspectionField.appendSplashguardFollowup?.(panel);
            if(aiReview?.checks?.some(item=>item.startsWith('Garage door finish:')))InspectionField.appendGarageDoorFollowup?.(panel,elevationKey);
            if(aiReview?.checks?.some(item=>item.startsWith('Garage door windows:')))InspectionField.appendGarageWindowsFollowup?.(panel,elevationKey);
            for(const [prefix,kind,label] of [['Metal gauge documentation:','gauge','Take metal gauge photo'],['Seam height documentation:','seam','Take seam height photo']]) {
                if(aiReview?.checks?.some(item=>item.startsWith(prefix))) {
                    const button=document.createElement('button');button.type='button';button.className='field-button';button.textContent=label;
                    button.onclick=()=>InspectionField.startMetalMeasurement(kind);panel.append(button);
                }
            }
        };
        async function previewPhoto() {
            const generation = ++photoGeneration;
            const id = field('photoId').value;
            const img = document.getElementById('fieldPhotoPreview');
            img.hidden = true;
            document.getElementById('fieldFill').textContent = 'Analyze & prepare note';
            const photo = id ? await InspectionStore.getPhoto(id).catch(() => null) : null;
            if (generation !== photoGeneration) return;
            if (photo) { img.src = photo; img.hidden = false; }
            document.getElementById('fieldPhotoStatus').textContent = id ? (photo ? 'Photo ready. Describe it below.' : 'Original photo unavailable. Upload it again to analyze.') : 'A photo is optional for text-only observations.';
        }
        const readForm = () => ({
            id: field('id').value || undefined, section: field('section').value,
            location: field('location').value.trim(), component: field('component').value,
            condition: field('condition').value, severity: field('severity').value,
            damageTypes: [...form.querySelectorAll('[name="damageType"]:checked')].map(input => input.value),
            quantity: field('quantity').value, unit: field('unit').value,
            details: field('details').value, photoId: field('photoId').value, photoPurpose:field('photoPurpose').value, reviewCorrections, dictated, aiReview, elevationKey,
            photoTitle: photoTitle?.transcript === field('details').value && photoTitle?.photoId === field('photoId').value ? photoTitle : null,
            equipmentResearch: equipmentResearch?.photoId === field('photoId').value && equipmentResearch?.revision === InspectionStore.get().photos[field('photoId').value]?.revision ? equipmentResearch : null,
            accessoryResearch: accessoryResearch?.photoId === field('photoId').value && accessoryResearch?.revision === InspectionStore.get().photos[field('photoId').value]?.revision ? accessoryResearch : null,
            parentPhotoId: chimneyPhotoId || (elevationKey ? `Elevations:${elevationName(elevationKey)}` : null),
            brittleTest: field('section').value === 'Shingles' ? brittleTest : null
        });
        const refreshPhotos = () => {
            const selected = field('photoId').value;
            field('photoId').innerHTML = '<option value="">No photo — text-only note</option>' + Object.entries(InspectionStore.get().photos).filter(([,photo]) => !elevationKey || photo.elevationKey === elevationKey).map(([id, photo]) => `<option value="${escape(id)}">${escape(photo.section)} · ${escape(photo.label)}</option>`).join('');
            if ([...field('photoId').options].some(option => option.value === selected)) field('photoId').value = selected;
            else if (selected) {
                field('photoId').add(new Option('Previously linked photo — removed', selected));
                field('photoId').value = selected;
            }
        };
        const update = (save = true) => {
            field('location').required = field('section').value !== 'Miscellaneous';
            const hasDamage = ['Observed damage', 'Suspected damage'].includes(field('condition').value);
            document.getElementById('fieldDamageChoices').disabled = !hasDamage;
            field('severity').disabled = !hasDamage;
            if (!hasDamage) {
                form.querySelectorAll('[name="damageType"]').forEach(input => { input.checked = false; });
                field('severity').value = 'Not assessed';
            }
            document.getElementById('fieldNarrative').textContent = narrative(readForm());
            if(field('location').value.trim()) document.getElementById('fieldMissingDetail').hidden=true;
            if (save) {
                try { InspectionStore.note('fieldDraft', readForm()); document.getElementById('fieldSaveStatus').textContent = 'Draft saved on this device'; }
                catch { document.getElementById('fieldSaveStatus').textContent = 'Draft not saved'; }
            }
            form.dispatchEvent(new CustomEvent('inspection-form-updated', {detail:readForm()}));
        };
        async function fillFromNote(automatic = false) {
            if (filling || listening || capturing) return;
            if(document.getElementById('fieldMultiMode').checked) {
                if(automatic) return;
                if(window.InspectionField.splitDictation) await window.InspectionField.splitDictation();
                else document.getElementById('fieldFillStatus').textContent='Multi-observation tools are loading. Try again in a moment.';
                return;
            }
            if (automatic && field('photoId').value) return;
            const status = document.getElementById('fieldFillStatus');
            const text = field('details').value.trim();
            if (!text) { status.textContent = 'Dictate or type an observation first.'; return; }
            if (elevationKey && !field('photoId').value) { status.textContent = 'Take or upload a close-up photo first.'; return; }
            if (manualFields) {
                if (automatic) { status.textContent = 'Your existing selections were kept. Click Analyze & prepare note to update them from your dictation.'; return; }
                if (!confirm('Replace the current detail selections using this note? Your transcript and photo link will be kept.')) return;
            }
            const generation = ++fillGeneration;
            const snapshot = JSON.stringify(readForm());
            filling = true;
            document.getElementById('fieldFill').disabled = true;
            document.getElementById('fieldDictate').disabled = true;
            form.querySelector('[type="submit"]').disabled = true;
            status.textContent = field('photoId').value ? 'Reviewing the photo and organizing your note…' : 'Organizing your note…';
            let timeout;
            try {
                const photoId = field('photoId').value;
                const revision = InspectionStore.get().photos[photoId]?.revision;
                const photo = photoId ? await InspectionStore.getPhoto(photoId) : null;
                if (photoId && !photo) throw new Error('Original photo unavailable. Upload it again; your note is kept.');
                const record=InspectionStore.get();
                const pairIds=brittleTest && field('section').value==='Shingles' ? [...new Set(['before','during','after'].flatMap(phase=>brittleTest.photos?.[phase] || []))] : [];
                if(pairIds.length>8) throw new Error('This note has more than 8 test photos. Split it into smaller test observations before AI review. Nothing was changed.');
                const reviewedPhotos=[...new Set([photoId,...pairIds].filter(Boolean))].map(id=>({id,revision:record.photos[id]?.revision}));
                const comparisons=[];
                for(const id of pairIds.filter(id=>id!==photoId)) {
                    const data=await InspectionStore.getPhoto(id);
                    if(!data || !record.photos[id]) throw new Error('A linked test photo is unavailable. Restore it or remove its link before comparing.');
                    comparisons.push({data,phase:record.photos[id].brittlePhase});
                }
                const result = await Promise.race([
                    ObservationExtraction.extract(text, componentsBySection, field('section').value, photo, false, {brittlePhase: record.photos[photoId]?.brittlePhase, purpose:field('photoPurpose').value, comparisons}),
                    new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('AI review timed out. Your photo and note are kept; retry.')), 60000); })
                ]);
                if (generation !== fillGeneration) return;
                if (photoId && InspectionStore.get().photos[photoId]?.revision !== revision) throw new Error('The photo changed during analysis. Analyze again.');
                if(reviewedPhotos.some(p=>InspectionStore.get().photos[p.id]?.revision!==p.revision)) throw new Error('A comparison photo changed during analysis. Analyze again.');
                if (JSON.stringify(readForm()) !== snapshot) { status.textContent = 'You changed this note while it was being organized. Your changes were kept; click Fill fields to try again.'; return; }
                const extracted = photo ? result.fields : result;
                const omittedFields = result.omittedFields || [];
                const omissions = (omittedFields.length ? ` Some suggestions were not supported by your note or available choices and were left blank.${photo && result.review ? ' Your photo review is still available.' : ''}` : '') + (result.reviewNotice ? ` ${result.reviewNotice}` : '');
                photoTitle = extracted.photoTitle ? {value:extracted.photoTitle,transcript:field('details').value,photoId} : null;
                if (elevationKey && extracted.location) {
                    const otherElevation = /\b(front|right|rear|back|left)\s+(?:elevation|wall)\b/i.exec(extracted.location)?.[1]?.toLowerCase();
                    if (otherElevation && (otherElevation === 'back' ? 'rear' : otherElevation) !== elevationKey) throw new Error('The location in your note is a different elevation. Check the note or open the correct elevation before saving.');
                }
                aiReview = photo && result.review ? { ...result.review, photoId, revision, reviewedPhotos, purpose:field('photoPurpose').value, transcript: field('details').value, reviewedAt: new Date().toISOString() } : null;
                renderReview();
                if (elevationKey && extracted.section && extracted.section !== 'Elevations') throw new Error('Your note describes a different inspection section. Check the note before saving this elevation detail.');
                field('section').value = elevationKey ? 'Elevations' : extracted.section || field('section').value;
                refreshComponents(extracted.component || '');
                for (const key of ['location', 'condition', 'severity', 'quantity', 'unit']) field(key).value = extracted[key] || (key === 'severity' ? 'Not assessed' : '');
                if (elevationKey && !field('location').value) field('location').value = elevationName(elevationKey);
                form.querySelectorAll('[name="damageType"]').forEach(input => { input.checked = (extracted.damageTypes || []).includes(input.value); });
                manualFields = false;
                update();
                const missing = ['location'].filter(key => field(key).required && !field(key).value);
                status.textContent = `Note prepared. Review it below, then add it to the report.${omissions}`;
                document.getElementById('fieldMissingDetail').hidden = !missing.length;
                document.getElementById('fieldEditDetails').open = false;
                form.dispatchEvent(new CustomEvent('inspection-note-prepared',{detail:{photoId,transcript:text}}));
            } catch (error) {
                if (generation === fillGeneration) status.textContent = error.message || 'Auto-fill unavailable. Your note is kept.';
            } finally {
                clearTimeout(timeout);
                if (generation === fillGeneration) {
                    filling = false;
                    document.getElementById('fieldFill').disabled = false;
                    document.getElementById('fieldDictate').disabled = !(window.SpeechRecognition || window.webkitSpeechRecognition);
                    form.querySelector('[type="submit"]').disabled = listening;
                }
            }
        }
        function loadNote(note = {}) {
            chimneyPhotoId = note.component === 'Chimney' ? note.parentPhotoId || null : null;
            reviewCorrections = note.reviewCorrections || [];
            brittleTest = note.brittleTest || (location.pathname.endsWith('brittle-test.html') && !note.id && (!note.section || note.section === 'Shingles') ? {method:'photo-and-dictation'} : null);
            fillGeneration++; filling = false;
            manualFields = !!(note.id || note.location || note.component || note.condition || note.quantity);
            document.getElementById('fieldFill').disabled = false;
            document.getElementById('fieldFillStatus').textContent = '';
            document.getElementById('fieldDictate').disabled = !(window.SpeechRecognition || window.webkitSpeechRecognition);
            voiceSession++;
            recognition?.abort();
            listening = false;
            form.querySelector('[type="submit"]').disabled = false;
            document.getElementById('fieldDictate').textContent = 'Start dictation';
            form.reset(); dictated = !!note.dictated;
            document.getElementById('fieldEditDetails').open = false;
            document.getElementById('fieldMissingDetail').hidden = true;
            // Hidden input values also change their reset default; clear explicitly.
            field('id').value = note.id || '';
            elevationKey = ['front', 'right', 'rear', 'left'].includes(note.elevationKey) ? note.elevationKey : null;
            field('section').disabled = !!elevationKey;
            document.getElementById('fieldElevationContext').hidden = !elevationKey;
            document.getElementById('fieldElevationContext').textContent = elevationKey ? `${elevationName(elevationKey)} · Detail photo. Analyze prepares your note and separate AI findings. Review them, then add to the report.` : '';
            document.getElementById('fieldElevationActions').hidden = !elevationKey;
            equipmentResearch = note.equipmentResearch || null;
            accessoryResearch = note.accessoryResearch || null;
            photoTitle = note.photoTitle || null;
            aiReview = note.aiReview || null; renderReview();
            refreshPhotos();
            field('section').value = elevationKey ? 'Elevations' : note.section || currentSection();
            if(!note.location && !note.id && field('section').value==='Hail documentation' && window.HailSlopes?.active()?.id!=='legacy')field('location').value=window.HailSlopes?.active()?.name || '';
            refreshComponents(note.component || '', true);
            field('photoPurpose').value=note.photoPurpose || (brittleTest ? 'brittle' : 'auto');
            for (const key of ['id', 'location', 'component', 'condition', 'severity', 'quantity', 'unit', 'details', 'photoId']) {
                if (note[key] !== undefined) field(key).value = note[key];
            }
            form.querySelectorAll('[name="damageType"]').forEach(input => { input.checked = (note.damageTypes || []).includes(input.value); });
            update(false);
            previewPhoto();
        }
        window.InspectionField.editNote = note => {
            loadNote(note);
            const notebook = document.getElementById('fieldNotebook'); if (notebook) notebook.open = true;
            form.scrollIntoView({ behavior: 'smooth', block: 'start' }); field('details').focus({ preventScroll: true });
        };
        window.InspectionField.appendGarageWindowsFollowup = (panel,key) => {
            const followup=document.createElement('div');followup.className='field-dictation-first';
            const message=document.createElement('p');message.textContent='AI identified windows in the garage door. Confirm they are door windows, photograph them close up, and include their presence in the inspection notes. Dictate the count and condition only if you can verify them.';
            const button=document.createElement('button');button.type='button';button.className='field-button';button.textContent='Take garage door window close-up';button.onclick=()=>InspectionField.startGarageDoorDetail(key,'windows');
            followup.append(message,button);panel.append(followup);
        };
        window.InspectionField.appendGarageDoorFollowup = (panel,key) => {
            const followup=document.createElement('div');followup.className='field-dictation-first';
            const message=document.createElement('p');message.textContent='Garage door identified: take a close-up of a panel at the door edge, including the panel face and adjacent edge, to check whether it has been painted. Document visible finish differences or paint buildup; leave repainting uncertain if the photo is inconclusive. Keep clear of moving door sections.';
            const button=document.createElement('button');button.type='button';button.className='field-button';button.textContent='Take garage door edge close-up';button.onclick=()=>InspectionField.startGarageDoorDetail(key);
            followup.append(message,button);panel.append(followup);
        };
        window.InspectionField.startGarageDoorDetail = (key,kind='edge') => {
            if(capturing || filling || listening)return;
            if(kind==='windows' && !confirm('Confirm the garage door has windows. Start a close-up note stating “Garage door has windows” for your review?'))return;
            if(!field('id').value && (field('details').value.trim() || field('photoId').value) && !confirm('Start a garage door finish note? Save your current note first if you want to keep it. Uploaded photos remain saved.'))return;
            const side=['front','right','rear','left'].includes(key)?key:null;
            loadNote({section:'Elevations',elevationKey:side,component:'Overhead door',photoPurpose:'overview',details:kind==='windows'?'Garage door has windows.':'',location:side?elevationName(side):field('location').value});update();
            const notebook=document.getElementById('fieldNotebook');if(notebook)notebook.open=true;
            form.scrollIntoView({behavior:'smooth',block:'start'});
            document.getElementById('fieldPhotoStatus').textContent='Photograph the garage door panel face and adjacent door edge close up. Dictate evidence of painting or state uncertain. Do not scrape the finish or place hands near moving sections. Upload photo is also available.';
            if(kind==='windows')document.getElementById('fieldPhotoStatus').textContent='Photograph the garage door windows close up. Window presence is included in your draft note; dictate verified count, arrangement and condition, then review and save the note with the photo. Upload photo is also available.';
            document.getElementById('fieldCameraInput').click();
        };
        window.InspectionField.appendSplashguardFollowup = panel => {
            const followup=document.createElement('div');followup.className='field-dictation-first';
            const message=document.createElement('p');message.textContent='Gutter splashguard identified: count the splashguards and document the count and locations. Do not assume one photo shows the entire property. Configured Xactimate reference: SFG GSG — Replace only, not remove and replace. The inspector confirms scope and quantity.';
            const button=document.createElement('button');button.type='button';button.className='field-button';button.textContent='Record splashguard count';button.onclick=()=>InspectionField.startSplashguardCount();
            followup.append(message,button);panel.append(followup);
        };
        window.InspectionField.startSplashguardCount = () => {
            if(capturing || filling || listening)return;
            if(!field('id').value && (field('details').value.trim() || field('photoId').value) && !confirm('Start a splashguard count note? Save your current note first if you want to keep it. Uploaded photos remain saved.'))return;
            loadNote({section:'Roof edge',component:'Gutter splashguard',photoPurpose:'overview',details:'',location:field('location').value});update();
            const notebook=document.getElementById('fieldNotebook');if(notebook)notebook.open=true;
            form.scrollIntoView({behavior:'smooth',block:'start'});
            document.getElementById('fieldPhotoStatus').textContent='Count the gutter splashguards; dictate the count and locations. Add a photo if useful. SFG GSG — Replace only, not remove and replace; inspector confirms scope.';
            field('details').focus({preventScroll:true});
        };
        window.InspectionField.appendDownspoutFollowup = (panel,key) => {
            const followup=document.createElement('div');followup.className='field-dictation-first';
            const message=document.createElement('p');message.textContent='Downspout identified: take a photo of the downspout with a tape measure. Show the scale and measurement endpoints clearly; dictate which dimension you measured and its units. Do not estimate the size from appearance.';
            const button=document.createElement('button');button.type='button';button.className='field-button';button.textContent='Take downspout measurement photo';button.onclick=()=>InspectionField.startDownspoutMeasurement(key);
            followup.append(message,button);panel.append(followup);
        };
        window.InspectionField.startDownspoutMeasurement = key => {
            if(capturing || filling || listening)return;
            if(!field('id').value && (field('details').value.trim() || field('photoId').value) && !confirm('Start a downspout measurement note? Save your current note first if you want to keep it. Uploaded photos remain saved.'))return;
            const side=['front','right','rear','left'].includes(key)?key:null;
            loadNote({section:'Elevations',elevationKey:side,component:'Downspout',photoPurpose:'measurement',details:'',location:side?elevationName(side):field('location').value});update();
            const notebook=document.getElementById('fieldNotebook');if(notebook)notebook.open=true;
            form.scrollIntoView({behavior:'smooth',block:'start'});
            document.getElementById('fieldPhotoStatus').textContent='Photograph the downspout with a tape measure, readable scale and both endpoints visible. Dictate the dimension and units; use another photo for a second dimension if needed. Measure only from safe access. Upload photo is also available.';
            document.getElementById('fieldCameraInput').click();
        };
        window.InspectionField.appendSatelliteFollowup = panel => {
            const followup=document.createElement('div');followup.className='field-dictation-first';
            const message=document.createElement('p');message.textContent='Satellite dish identified: take a close-up of the arm/feed assembly and readable model or HD markings. Record HD, non-HD, or unverified based on supporting identification—not dish shape alone. Calibration workflow: verified HD identification and a provided calibration invoice are required before consideration. An invoice or photo alone does not approve payment; the inspector confirms applicability.';
            const button=document.createElement('button');button.type='button';button.className='field-button';button.textContent='Take satellite arm close-up';button.onclick=()=>InspectionField.startSatelliteDetail();
            followup.append(message,button);panel.append(followup);
        };
        window.InspectionField.startSatelliteDetail = () => {
            if(capturing || filling || listening)return;
            if(!field('id').value && (field('details').value.trim() || field('photoId').value) && !confirm('Start a satellite detail note? Save your current note first if you want to keep it. Uploaded photos remain saved.'))return;
            loadNote({section:'Accessories',component:'Satellite dish',photoPurpose:'label',details:'',location:field('location').value});update();
            const notebook=document.getElementById('fieldNotebook');if(notebook)notebook.open=true;
            form.scrollIntoView({behavior:'smooth',block:'start'});
            document.getElementById('fieldPhotoStatus').textContent='Photograph the satellite arm/feed assembly and readable model/HD markings. Dictate the verified HD status or unverified, whether still in use, and whether a calibration invoice has been provided. HD identification and invoice are required for calibration consideration; no automatic payment approval. Upload photo is also available.';
            document.getElementById('fieldCameraInput').click();
        };
        window.InspectionField.startMetalMeasurement = kind => {
            if(!['gauge','seam'].includes(kind) || capturing || filling || listening)return;
            if(!field('id').value && (field('details').value.trim() || field('photoId').value) && !confirm('Start a metal-roof measurement note? Save your current note first if you want to keep it. Uploaded photos remain saved.'))return;
            loadNote({section:'Roof overview',component:'Metal roof panel',photoPurpose:'measurement',details:'',location:field('location').value});update();
            const notebook=document.getElementById('fieldNotebook');if(notebook)notebook.open=true;
            form.scrollIntoView({behavior:'smooth',block:'start'});
            document.getElementById('fieldPhotoStatus').textContent=kind==='gauge'
                ? 'Photograph the metal gauge/thickness instrument reading and placement at a safely accessible edge. Dictate the reading and units; do not infer gauge from appearance or convert thickness without knowing the material. Do not cut or dismantle roofing. Upload photo is also available.'
                : 'Photograph seam height with a ruler showing the panel surface reference and seam top. Dictate the reading and units. If no raised seam exists or safe measurement is unavailable, note that instead. Upload photo is also available.';
            document.getElementById('fieldCameraInput').click();
        };
        window.InspectionField.startValleyDetail = () => {
            if(capturing || filling || listening)return;
            if(!field('id').value && (field('details').value.trim() || field('photoId').value) && !confirm('Start a valley detail note? Save your current note first if you want to keep it. Uploaded photos remain saved.'))return;
            loadNote({section:'Roof overview',component:'Valley',photoPurpose:'overview',details:'',location:field('location').value});update();
            const notebook=document.getElementById('fieldNotebook');if(notebook)notebook.open=true;
            form.scrollIntoView({behavior:'smooth',block:'start'});
            document.getElementById('fieldPhotoStatus').textContent='Photograph the valley and any visible valley metal. Dictate open, closed-cut, woven, or uncertain; note if metal is concealed/not visible. Do not lift roofing to expose it. Upload photo is also available.';
            document.getElementById('fieldCameraInput').click();
        };
        window.InspectionField.startChimneyMeasurement = (sourcePhotoId) => {
            if(capturing || filling || listening)return;
            if(!field('id').value && (field('details').value.trim() || field('photoId').value) && !confirm('Start a chimney measurement note? Save your current note first if you want to keep it. Uploaded photos remain saved.'))return;
            const sourceId = sourcePhotoId || chimneyPhotoId || field('photoId').value;
            if (sourceId) InspectionStore.groupChimneyPhoto(sourceId);
            loadNote({section:'Accessories',component:'Chimney',parentPhotoId:sourceId || null,photoPurpose:'measurement',details:'',location:field('location').value});update();
            const notebook=document.getElementById('fieldNotebook');if(notebook)notebook.open=true;
            form.scrollIntoView({behavior:'smooth',block:'start'});
            document.getElementById('fieldPhotoStatus').textContent='Measure the chimney. Show the scale and measurement endpoints; dictate each dimension and unit. Use Upload photo if the measurement photo is already saved.';
            document.getElementById('fieldCameraInput').click();
        };
        window.InspectionField.startElevationDetail = key => {
            if (!['front', 'right', 'rear', 'left'].includes(key) || capturing || filling || listening) return;
            if (!field('id').value && (field('details').value.trim() || field('photoId').value) && !confirm('Start a new detail? The current unfinished note will be replaced; uploaded photos stay in the record.')) return;
            loadNote({section:'Elevations', elevationKey:key}); update();
            const notebook = document.getElementById('fieldNotebook'); if (notebook) notebook.open = true;
            form.scrollIntoView({behavior:'smooth', block:'start'});
        };
        document.getElementById('fieldAnotherDetail').addEventListener('click', () => InspectionField.startElevationDetail(elevationKey));
        document.getElementById('fieldReturnElevation').addEventListener('click', () => {
            document.getElementById('elevationDetailPanel')?.scrollIntoView({behavior:'smooth', block:'start'});
        });
        refreshPhotos();
        loadNote(InspectionStore.get().notes.fieldDraft || {});
        window.addEventListener('inspection-item-deleted', event => {
            if (event.detail.kind === 'observations' && field('id').value === event.detail.id) { loadNote(); }
            if (event.detail.kind === 'photos' && field('photoId').value === event.detail.id) {
                loadNote({...readForm(),photoId:'',aiReview:null,photoTitle:null,equipmentResearch:null});
                update();
            }
        });
        import('./equipment-research.js').then(({mountEquipmentResearch}) => mountEquipmentResearch(form, readForm, research => {
            if (filling || capturing || listening) throw new Error('Finish photo analysis or dictation before adding equipment details.');
            if (!form.reportValidity()) throw new Error('Complete the observation location below, then add the selected details again.');
            const note = readForm();
            if (!!note.quantity !== !!note.unit) throw new Error('Enter both measurement and unit, or leave both empty.');
            if (research.photoId !== note.photoId || research.revision !== InspectionStore.get().photos[note.photoId]?.revision) throw new Error('The photo changed. Research the current photo first.');
            note.equipmentResearch = research;
            const id = InspectionStore.saveObservation(note);
            equipmentResearch = research; field('id').value = id;
            document.getElementById('fieldSaveStatus').textContent = 'Added to report with accepted equipment research and sources.';
        })).catch(() => {
            document.getElementById('fieldSaveStatus').textContent = 'Equipment research could not load. Refresh to retry; photo capture is still available.';
        });
        import('./accessory-research.js').then(({mountAccessoryResearch})=>mountAccessoryResearch(form,readForm,research=>{
            if(filling || capturing || listening)throw new Error('Finish dictation or photo analysis before saving research.');
            if(!form.reportValidity())throw new Error('Add the observation location before saving research.');
            const note=readForm();
            if(research.photoId!==note.photoId || research.revision!==InspectionStore.get().photos[note.photoId]?.revision)throw new Error('The photo changed. Research the current photo first.');
            if(!!note.quantity!==!!note.unit)throw new Error('Enter both measurement and unit, or leave both empty.');
            note.accessoryResearch=research;
            const id=InspectionStore.saveObservation(note);accessoryResearch=research;field('id').value=id;
            form.dispatchEvent(new CustomEvent('inspection-observation-saved',{detail:{...note,id}}));
            document.getElementById('fieldSaveStatus').textContent='Added to report with accessory research and source links.';
        })).catch(()=>{document.getElementById('fieldSaveStatus').textContent='Accessory search could not load. Refresh to retry; photo capture still works.';});
        for (const kind of ['Camera', 'Upload']) {
            const input = document.getElementById(`field${kind}Input`);
            document.getElementById(`field${kind}`).addEventListener('click', () => input.click());
            input.addEventListener('change', async () => {
                const file = input.files[0];
                if (!file || capturing) return;
                const status = document.getElementById('fieldPhotoStatus');
                capturing = true;
                const phase = brittleTest && field('section').value === 'Shingles' && location.pathname.endsWith('brittle-test.html') ? brittlePhase : null;
                const generation = fillGeneration;
                status.textContent = 'Saving your photo…';
                form.querySelector('[type="submit"]').disabled = true;
                document.getElementById('fieldFill').disabled = true;
                for (const name of ['Camera', 'Upload']) document.getElementById(`field${name}`).disabled = true;
                try {
                    const { preparePhoto } = await import('./photo-import.js');
                    const prepared = await preparePhoto(file, message => { if (generation === fillGeneration) status.textContent = message; });
                    if (generation !== fillGeneration) return;
                    const id = `observation-photo:${Date.now()}:${Math.random().toString(36).slice(2)}`;
                    const label = chimneyPhotoId ? 'Chimney measurement' : elevationKey ? `${elevationName(elevationKey)} · Detail photo` : 'Inspection detail photo';
                    const ok = await InspectionStore.recordPhoto(field('section').value, label, prepared.dataUrl, { id, elevationKey, brittlePhase: phase, parentPhotoId: chimneyPhotoId || (elevationKey ? `Elevations:${elevationName(elevationKey)}` : null), convertedFrom: prepared.convertedFrom, sourceName: prepared.sourceName });
                    if (!ok) throw new Error('Photo could not be saved. Please try again.');
                    if (generation !== fillGeneration) return;
                    if (phase) brittleTest = {...brittleTest, photos:{...brittleTest.photos, [phase]:[...(brittleTest.photos?.[phase] || []),id]}};
                    refreshPhotos(); field('photoId').value = id; aiReview = null; renderReview(); update(); await previewPhoto();
                    field('details').focus({ preventScroll: true });
                } catch (error) { if (generation === fillGeneration) status.textContent = error.message || 'Photo could not be opened. Please try again.'; }
                finally {
                    capturing = false; input.value = ''; form.querySelector('[type="submit"]').disabled = filling || listening;
                    document.getElementById('fieldFill').disabled = filling;
                    for (const name of ['Camera', 'Upload']) document.getElementById(`field${name}`).disabled = false;
                }
            });
        }
        form.addEventListener('input', event => {
            if (!event.target.name) return;
            if (['details', 'photoId', 'photoPurpose'].includes(event.target.name)) {
                aiReview = null; renderReview();
                document.getElementById('fieldFillStatus').textContent='Photo or note changed. Analyze again to update the prepared details.';
            }
            if (event.target.name === 'photoId') previewPhoto();
            if (!['details', 'section', 'photoId'].includes(event.target.name)) manualFields = true;
            if (event.target === field('section')) refreshComponents(field('component').value);
            update();
        });
        document.getElementById('fieldFill').addEventListener('click', () => fillFromNote());
        document.getElementById('fieldPhotoReview').addEventListener('click',event=>{
            const button=event.target.closest('[data-review-correction]');if(!button || filling || capturing || listening)return;
            let correction=button.dataset.reviewCorrection==='joint' ? 'The lines identified as possible cracks are normal shingle edges or tab joints, not cracks.' : button.dataset.reviewCorrection==='lift' ? 'The shingle is being lifted manually for the test; its raised position is not wind damage. This correction alone does not state whether the test passed.' : prompt('What is the correct identification, or what should remain unidentified?');
            if(!correction?.trim())return;
            correction=correction.trim().slice(0,1000);
            reviewCorrections=[...reviewCorrections,{at:new Date().toISOString(),photoId:field('photoId').value,correction,previousReview:aiReview}];
            field('details').value += `\nInspector correction: ${correction}`;
            aiReview=null;renderReview();manualFields=false;update();fillFromNote();
        });
        document.getElementById('fieldAddLocation').onclick=()=>{document.getElementById('fieldEditDetails').open=true;field('location').focus();};
        form.addEventListener('invalid',event=>{if(document.getElementById('fieldEditDetails').contains(event.target)) document.getElementById('fieldEditDetails').open=true;},true);
        form.addEventListener('submit', event => {
            event.preventDefault();
            if (filling || capturing || listening) return;
            const note = readForm();
            if (!note.photoId && !note.details.trim() && !note.condition && !note.component && !note.quantity) {
                document.getElementById('fieldSaveStatus').textContent = 'Add a photo, a note or an observation before saving.'; return;
            }
            if (note.aiReview && (note.aiReview.transcript !== note.details || note.aiReview.revision !== InspectionStore.get().photos[note.photoId]?.revision || (note.aiReview.purpose && note.aiReview.purpose !== note.photoPurpose) || note.aiReview.reviewedPhotos?.some(p=>InspectionStore.get().photos[p.id]?.revision!==p.revision))) { aiReview = null; renderReview(); note.aiReview = null; }
            if (!!note.quantity !== !!note.unit) {
                document.getElementById('fieldSaveStatus').textContent = 'Enter both a measurement/count and its unit, or leave both empty.'; return;
            }
            recognition?.stop();
            try {
                const id = InspectionStore.saveObservation(note); field('id').value = id;
                document.getElementById('fieldSaveStatus').textContent = 'Added to report. Your photo, note and any AI review are linked.';
                form.dispatchEvent(new CustomEvent('inspection-observation-saved',{detail:{...note,id}}));
            } catch { document.getElementById('fieldSaveStatus').textContent = 'Observation not saved'; }
        });
        document.getElementById('fieldNewNote').addEventListener('click', () => {
            if (!confirm('Clear this draft and start another note? Saved observations will stay in the record.')) return;
            loadNote(); update();
        });
        import('./multi-observation.js').then(({mountMultiObservation})=>mountMultiObservation(form,readForm,()=>filling || listening || capturing)).catch(()=>{document.getElementById('fieldMultiMode').disabled=true;});
        const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
        const dictate = document.getElementById('fieldDictate');
        const voice = document.getElementById('fieldVoiceStatus');
        if (!Speech) { dictate.disabled = true; voice.textContent = 'Browser dictation unavailable. Type or use your keyboard microphone.'; }
        dictate.addEventListener('click', () => {
            if (listening) { recognition.stop(); return; }
            const session = ++voiceSession;
            let receivedSpeech = false, speechFailed = false;
            const transcript = liveDictation(field('details'), () => {
                receivedSpeech = true;
                dictated = true;
                aiReview = null;
                renderReview();
                update();
            });
            recognition = new Speech(); recognition.lang = 'en-US'; recognition.continuous = true; recognition.interimResults = true;
            recognition.onstart = () => {
                if (session !== voiceSession) return;
                voice.textContent = 'Listening…';
                field('details').scrollIntoView({ block: 'nearest' });
            };
            recognition.onresult = event => {
                if (session === voiceSession && !speechFailed) transcript.update(event.results);
            };
            recognition.onerror = event => {
                if (session !== voiceSession) return;
                speechFailed = true;
                transcript.finish(true);
                listening = false; form.querySelector('[type="submit"]').disabled = false; dictate.textContent = 'Start dictation';
                voice.textContent = `Dictation stopped (${event.error}). Your typed notes are kept; try again or type.`;
            };
            recognition.onend = () => {
                if (session !== voiceSession) return;
                voiceSession++;
                recognition = undefined;
                transcript.finish(speechFailed);
                listening = false; form.querySelector('[type="submit"]').disabled = false; dictate.textContent = 'Start dictation';
                if (!voice.textContent.startsWith('Dictation stopped')) voice.textContent = 'Stopped. Review the text before saving.';
                const shouldFill = receivedSpeech && !speechFailed && !document.hidden;
                receivedSpeech = false;
                if (shouldFill) fillFromNote(true);
            };
            listening = true; dictate.textContent = 'Stop dictation'; form.querySelector('[type="submit"]').disabled = true;
            try { recognition.start(); } catch {
                listening = false; dictate.textContent = 'Start dictation'; form.querySelector('[type="submit"]').disabled = false;
                voice.textContent = 'Could not start the microphone. Type or try again.';
            }
        });
        document.addEventListener('visibilitychange', () => { if (document.hidden) recognition?.stop(); });
        window.addEventListener('pagehide', () => { voiceSession++; fillGeneration++; recognition?.abort(); });
        window.addEventListener('inspection-record-changed', refreshPhotos);
        window.addEventListener('storage', refreshPhotos);
        // Internal navigation waits for original-photo storage, not for an AI response.
        document.addEventListener('click', async event => {
            const link = event.target.closest('a[href]');
            if (!link || event.ctrlKey || event.metaKey || !InspectionStore.isSaving()) return;
            event.preventDefault();
            if ((await InspectionStore.flush()).every(Boolean)) location.href = link.href;
        });
    });
})();
