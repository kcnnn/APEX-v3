// Guided notes point to a photo. Camera captures point back to a note, which
// can cover multiple photos. Use only explicit links for report evidence.
function reviewPhotoEvidence(record) {
    const photos = new Map();
    const byNote = new Map();
    for (const [id, photo] of Object.entries(record.photos)) {
        const reference = { id, anchor: 'review-photo-' + (photos.size + 1), label: photo.guidedLabel || photo.label };
        photos.set(id, reference);
        if (!photo.fieldCaptureNoteId || !Object.hasOwn(record.observations, photo.fieldCaptureNoteId)) continue;
        if (!byNote.has(photo.fieldCaptureNoteId)) byNote.set(photo.fieldCaptureNoteId, []);
        byNote.get(photo.fieldCaptureNoteId).push(reference);
    }
    for (const note of Object.values(record.observations)) {
        const reference = photos.get(note.photoId);
        if (!reference || record.photos[note.photoId].fieldCaptureNoteId === note.id) continue;
        byNote.set(note.id, [reference, ...(byNote.get(note.id) || [])]);
    }
    return { photos, byNote };
}

function appendReviewPhotoLinks(card, references) {
    if (!references?.length) return;
    const links = document.createElement('p');
    links.className = 'review-evidence-links';
    links.append(references.length === 1 ? 'Photo · ' : 'Photos · ');
    for (const [index, reference] of references.entries()) {
        if (index) links.append(' / ');
        const link = document.createElement('a');
        link.href = '#' + reference.anchor;
        link.textContent = reference.label;
        links.append(link);
    }
    card.append(links);
}

function renderInspectionReview() {
    const record = InspectionStore.getForReport();
    const { escape, narrative, sections } = InspectionField;
    const photoLabel = photo => photo.guidedLabel || photo.label;
    const photos = Object.entries(record.photos || {});
    const notes = Object.values(record.observations || {});
    const absences = Object.values(record.absences || {});
    document.getElementById('reviewPhotoLabels').hidden = !record.notes?.fieldCapture?.loss ||
        !photos.some(([, photo]) => photo.fieldCaptureShot);
    const deleteControl=(kind,id,label)=>`<button type="button" class="review-delete review-manage" data-delete-kind="${kind}" data-delete-id="${escape(id)}" aria-label="Delete ${kind==='photos'?'photo':'observation'}: ${escape(label)}">Delete ${kind==='photos'?'photo':'observation'}</button>`;
    document.getElementById('reviewDate').textContent = new Date(record.updatedAt || record.startedAt).toLocaleString();
    document.getElementById('reviewCount').textContent = `${photos.length} ${photos.length === 1 ? 'photo' : 'photos'} · ${notes.length} ${notes.length === 1 ? 'observation' : 'observations'}`;
    document.getElementById('reviewProperty').textContent = [record.property?.address, record.property?.claim && `Reference: ${record.property.claim}`, record.property?.inspector && `Inspector: ${record.property.inspector}`].filter(Boolean).join(' · ');
    document.getElementById('reviewContent').innerHTML = sections.map(([section]) => {
        const sectionPhotos = photos.filter(([, photo]) => photo.section === section);
        // Keep each elevation overview next to its associated close-ups in print/PDF.
        if (section === 'Elevations') {
            const keys = ['front', 'right', 'rear', 'left'];
            const group = photo => keys.indexOf(photo.elevationKey || photo.label.split(' ')[0].toLowerCase());
            sectionPhotos.sort((a, b) => (group(a[1]) < 0 ? 4 : group(a[1])) - (group(b[1]) < 0 ? 4 : group(b[1])) || Number(!!a[1].elevationKey) - Number(!!b[1].elevationKey));
        }
        const sectionNotes = notes.filter(note => note.section === section);
        const sectionAbsences = absences.filter(item => item.section === section);
        const interview = section === 'Interview' ? record.notes.insuredInterview?.damageNotes : '';
        if (!sectionPhotos.length && !sectionNotes.length && !sectionAbsences.length && !interview?.trim()) return '';
        const fieldCapture = record.notes?.fieldCapture?.loss;
        const heading = fieldCapture && section === 'Miscellaneous' ? 'Field observations' : section;
        const observation = note => narrative(note.fieldCaptureShot || note.id === 'field-capture-opening'
            ? { ...note, section: '' } : note);
        const stageLink = fieldCapture ? '' : `<a class="review-edit" href="${escape(InspectionField.guidedUrl({ section }))}">Open stage</a>`;
        return `<section class="review-section" data-section="${escape(section)}"><div class="review-heading"><h2>${escape(heading)}</h2>${stageLink}</div>${fieldCapture ? '' : `<p class="muted review-manage">Documentation: ${escape(InspectionField.sectionProgress(record, section))}</p>`}
            <div class="review-grid">${sectionPhotos.map(([id, photo]) => `<article class="review-photo">${photo.thumbnail ? `<button type="button" class="review-image" data-open-photo="${escape(id)}"><img src="${escape(photo.thumbnail)}" data-photo="${escape(id)}" alt="${escape(photoLabel(photo))}"></button>` : '<p>Photo preview unavailable</p>'}<h3>${escape(photoLabel(photo))}</h3><p>Recorded ${new Date(photo.capturedAt).toLocaleString()}</p>${photo.storageStatus === 'failed' ? '<p class="review-missing">Original save failed</p>' : photo.originalKey ? '' : '<p class="review-missing">Thumbnail only</p>'}${deleteControl('photos',id,photoLabel(photo))}</article>`).join('')}${sectionAbsences.map(item => `<article class="review-absence"><h3>${escape(item.label)}</h3><p>${escape(item.note)}</p></article>`).join('')}</div>
            ${sectionNotes.map(note => `<article class="review-note"><span class="eyebrow">INSPECTOR OBSERVATION${note.dictated ? ' · DICTATED TEXT INCLUDED' : ''}</span><p>${escape(observation(note))}</p>${note.photoId ? `<small>Linked photo: ${escape(photoLabel(record.photos[note.photoId] || {}) || 'No longer in record')}</small>` : ''}<p class="muted">Updated ${new Date(note.updatedAt).toLocaleString()}</p>${deleteControl('observations',note.id,note.location || note.component || 'Inspection note')}</article>`).join('')}
            ${sectionNotes.filter(note => note.equipmentResearch).map(note => {
                const equipment=note.equipmentResearch;
                return `<article class="review-note"><span class="eyebrow">ACCEPTED EQUIPMENT RESEARCH · ${escape(note.location || '')}</span><p>Label identifiers checked by inspector: ${escape(equipment.manufacturer || 'Brand unspecified')} · Model ${escape(equipment.model)} · Serial ${escape(equipment.serial || 'not recorded')}</p>${equipment.findings.map(finding=>`<p>${escape(finding.text)}</p>${finding.sources.map(source=>{let safe=false;try{const u=new URL(source.url);safe=u.protocol==='https:'&&!u.username&&!u.password;}catch{}return safe?`<p>Source: <a href="${escape(source.url)}" target="_blank" rel="noopener noreferrer">${escape(source.title)}</a> · ${escape(source.url)}</p>`:'';}).join('')}`).join('')}<small>Researched ${escape(equipment.retrievedAt)} · Accepted ${escape(equipment.acceptedAt)}</small></article>`;
            }).join('')}
            ${sectionNotes.filter(note=>note.accessoryResearch).map(note=>{
                const r=note.accessoryResearch,labels={possible:'Possible match — not confirmed',confirmed:'Model confirmed by inspector',unidentified:'Unidentified — research inconclusive'};
                return `<article class="review-note"><span class="eyebrow">ROOF ACCESSORY RESEARCH</span><p>${escape(labels[r.matchStatus] || labels.unidentified)}${r.model?` · ${escape(r.model)}`:''}</p><p>${escape(r.evidence || 'No additional identification evidence recorded.')}</p><p>Identification does not establish replacement compatibility.</p>${r.findings.map(f=>`<p>${escape(f.text)}</p>${f.sources.map(s=>{let safe=false;try{const u=new URL(s.url);safe=u.protocol==='https:'&&!u.username&&!u.password;}catch{}return safe?`<p>Source: <a href="${escape(s.url)}" target="_blank" rel="noopener noreferrer">${escape(s.title)}</a></p>`:'';}).join('')}`).join('')}<small>Researched ${escape(r.retrievedAt)} · Accepted ${escape(r.acceptedAt)}</small></article>`;
            }).join('')}
            ${sectionNotes.filter(note => note.aiReview).map(note => `<article class="review-note"><span class="eyebrow">AI PHOTO REVIEW · ${escape(note.location || '')} · ${escape(note.component || '')}</span><p>${escape(note.aiReview.status.replaceAll('_', ' '))}: ${escape(note.aiReview.summary)}</p><ul>${note.aiReview.checks.map(item => `<li>${escape(item)}</li>`).join('')}</ul><small>Linked photo: ${escape(photoLabel(record.photos[note.photoId] || {}) || 'No longer in record')}</small></article>`).join('')}
            ${interview?.trim() ? `<article class="review-note"><h3>Insured discussion</h3><p>${escape(interview)}</p></article>` : ''}
            </section>`;
    }).join('');
    groupReviewCards(record);
    const deleted=Object.entries(record.deletedItems || {});
    if(deleted.length) document.getElementById('reviewContent').insertAdjacentHTML('beforeend',`<details class="review-trash review-manage"><summary>Deleted items (${deleted.length}) · Undo deletions</summary><p>Removed from this report. Originals are retained on this device so you can restore them.</p>${deleted.map(([token,entry])=>`<div><p>${escape(entry.kind==='photos'?entry.item.label:entry.item.details || entry.item.location || 'Observation')}</p><button type="button" class="review-delete" data-restore-item="${escape(token)}">Restore ${entry.kind==='photos'?'photo':'observation'}</button></div>`).join('')}</details>`);
}

function groupReviewCards(record) {
    const root=document.getElementById('reviewContent'), photoCards=new Map(), noteCards=new Map();
    root.querySelectorAll('[data-delete-kind="photos"]').forEach(button=>photoCards.set(button.dataset.deleteId,button.closest('.review-photo')));
    root.querySelectorAll('[data-delete-kind="observations"]').forEach(button=>noteCards.set(button.dataset.deleteId,button.closest('.review-note')));
    const evidence = reviewPhotoEvidence(record);
    for (const [id, card] of photoCards) card.id = evidence.photos.get(id).anchor;
    for (const [id, card] of noteCards) card.id = 'review-note-' + id;
    // Retain both originals and make clear which view replaced the earlier one.
    for (const [id, photo] of Object.entries(record.photos)) {
        const earlier = photoCards.get(photo.fieldCaptureRetakeOf);
        const replacement = photoCards.get(id);
        if (!earlier || !replacement || photo.storageStatus !== 'saved') continue;
        const link = document.createElement('a');
        link.href = '#' + replacement.id;
        link.textContent = 'View retake';
        const status = document.createElement('p');
        status.className = 'review-evidence-links';
        status.append('Retaken · ', link);
        earlier.querySelector('h3').after(status);
    }
    // Match the rendered section lists before moving them, so each separate
    // AI/research record stays attached to its own observation, not just a title.
    root.querySelectorAll('.review-section').forEach(section=>{
        const notes=Object.values(record.observations).filter(n=>n.section===section.dataset.section);
        const equipment=[...section.querySelectorAll('.review-note')].filter(el=>el.querySelector('.eyebrow')?.textContent.startsWith('ACCEPTED EQUIPMENT RESEARCH'));
        const reviews=[...section.querySelectorAll('.review-note')].filter(el=>el.querySelector('.eyebrow')?.textContent.startsWith('AI PHOTO REVIEW'));
        notes.filter(n=>n.equipmentResearch).forEach((note,i)=>{if(equipment[i])noteCards.get(note.id)?.append(equipment[i]);});
        const accessories=[...section.querySelectorAll('.review-note')].filter(el=>el.querySelector('.eyebrow')?.textContent==='ROOF ACCESSORY RESEARCH');
        notes.filter(n=>n.accessoryResearch).forEach((note,i)=>{if(accessories[i])noteCards.get(note.id)?.append(accessories[i]);});
        notes.filter(n=>n.aiReview).forEach((note,i)=>{if(reviews[i])noteCards.get(note.id)?.append(reviews[i]);});
    });
    const linkedPhotos = new Set();
    for(const note of Object.values(record.observations)) {
        const card=noteCards.get(note.id);if(!card)continue;
        for(const phase of ['before','during','after']) {
            for(const id of note.brittleTest?.photos?.[phase] || []) {
                linkedPhotos.add(id);
                const line=document.createElement('p');
                const button=document.createElement('button');button.type='button';button.className='review-delete';
                button.textContent=`${phase==='before'?'Before':phase==='during'?'During':'After'} test photo${record.photos[id]?'':' — removed'}`;
                if(record.photos[id]) button.dataset.openPhoto=id;else button.disabled=true;
                line.append(button);card.append(line);
            }
        }
        const edit=document.createElement('button');edit.type='button';edit.className='review-delete review-manage';edit.dataset.editReviewNote=note.id;edit.textContent='Edit note';
        card.querySelector('[data-delete-kind="observations"]').before(edit);
        const references = evidence.byNote.get(note.id);
        for (const reference of references || []) linkedPhotos.add(reference.id);
        if (references?.length > 1) {
            if (record.photos[note.photoId]) card.querySelector(':scope > small')?.remove();
            appendReviewPhotoLinks(card, references);
            continue;
        }
        const photoCard = photoCards.get(references?.[0]?.id);
        if(photoCard){photoCard.append(card);photoCard.classList.add('review-unified');}
    }
    for(const [id,card] of photoCards) {
        if (!linkedPhotos.has(id)) {
            const add=document.createElement('button');add.type='button';add.className='review-delete review-manage';add.dataset.addReviewPhotoNote=id;add.textContent='Add note';card.append(add);
        }
    }
    // Keep each chimney and its explicitly linked measurements together.
    for (const [id, photo] of Object.entries(record.photos)) {
        if (!photo.parentPhotoId || record.photos[photo.parentPhotoId]?.component !== 'Chimney') continue;
        const parent = photoCards.get(photo.parentPhotoId), child = photoCards.get(id);
        if (!parent || !child || parent === child) continue;
        let group = parent.closest('.review-chimney-group');
        if (!group) {
            group = document.createElement('article');group.className = 'review-chimney-group review-brittle-group';
            const heading = document.createElement('h3');heading.textContent = 'Chimney and measurements';
            const container = document.createElement('div');container.className = 'review-brittle-photos';
            parent.before(group);group.append(heading, container);container.append(parent);
        }
        group.querySelector('.review-brittle-photos').append(child);
    }
    // Group only explicitly linked test photos, never nearby timestamps or titles.
    for(const note of Object.values(record.observations)) {
        const ids=[...new Set(['before','during','after'].flatMap(phase=>note.brittleTest?.photos?.[phase] || []))];
        const cards=ids.map(id=>photoCards.get(id)).filter(Boolean);
        if(!cards.length)continue;
        let group=cards.map(card=>card.closest('.review-brittle-group')).find(Boolean);
        if(!group) {
            group=document.createElement('article');group.className='review-brittle-group';
            const heading=document.createElement('h3');heading.textContent=`Brittle test${note.location ? ' · '+note.location : ''}`;
            const photos=document.createElement('div');photos.className='review-brittle-photos';
            cards[0].before(group);group.append(heading,photos);
        }
        for(const card of cards) {
            const prior=card.closest('.review-brittle-group');
            if(prior && prior!==group) {
                [...prior.querySelector('.review-brittle-photos').children].forEach(child=>group.querySelector('.review-brittle-photos').append(child));
                [...prior.children].filter(child=>child.classList.contains('review-note')).forEach(child=>group.append(child));prior.remove();
            }
            [...card.children].filter(child=>child.classList.contains('review-note')).forEach(child=>group.append(child));
            const id=card.querySelector('[data-delete-kind="photos"]').dataset.deleteId;
            const phase=note.brittleTest.photos.before?.includes(id) ? 'Before test' : note.brittleTest.photos.during?.includes(id) ? 'During lift' : 'After test';
            card.querySelector('h3').textContent=phase;
            card.classList.remove('review-unified');
            group.querySelector('.review-brittle-photos').append(card);
        }
        const observation=noteCards.get(note.id);if(observation)group.append(observation);
        if(observation) {
            observation.querySelectorAll('button[data-open-photo]').forEach(button=>{if(record.photos[button.dataset.openPhoto])button.parentElement.remove();});
            observation.querySelectorAll('small').forEach(label=>{if(label.textContent.startsWith('Linked photo:'))label.textContent='Linked photos: test photos shown above.';});
        }
    }
    groupCaptureAreas(record, root, photoCards, noteCards);
}

function groupCaptureAreas(record, root, photoCards, noteCards) {
    const named = new Map((record.notes.fieldCapture?.namedSections || []).map(item => [item.id, item.label]));
    for (const section of root.querySelectorAll('.review-section')) {
        const grid = section.querySelector(':scope > .review-grid');
        const areas = new Map();
        function areaFor(shot, label) {
            if (areas.has(shot)) return areas.get(shot);
            const area = document.createElement('section');
            area.className = 'review-area';
            area.dataset.captureArea = shot;
            const heading = document.createElement('h3');
            const [location, detail] = label.split(' · ');
            if (named.has(shot)) heading.textContent = named.get(shot);
            else if (/^(water|room)-/.test(shot)) heading.textContent = InspectionStore.captureRoomLabel(shot.replace(/^(water|room)-/, '').replaceAll('-', ' '));
            else if (section.dataset.section === 'Elevations' && /^(front|right|rear|left)$/.test(shot)) {
                heading.textContent = 'Elevation · ' + shot[0].toUpperCase() + shot.slice(1);
            } else if (location === 'Roof' && (/ slope$/i.test(detail) || shot.startsWith('roof-'))) heading.textContent = location + ' · ' + detail;
            else heading.textContent = location;
            const photos = document.createElement('div');
            photos.className = 'review-grid';
            area.append(heading, photos);
            areas.set(shot, { area, photos });
            return areas.get(shot);
        }
        for (const [id, card] of photoCards) {
            const photo = record.photos[id];
            if (card.parentElement !== grid || !photo.fieldCaptureShot || ['auto', 'risk'].includes(photo.fieldCaptureShot)) continue;
            areaFor(photo.fieldCaptureShot, photo.label).photos.append(card);
        }
        for (const [id, card] of noteCards) {
            const note = record.observations[id];
            if (card.parentElement !== section || !note.fieldCaptureShot || !note.location) continue;
            areaFor(note.fieldCaptureShot, note.location).area.append(card);
        }
        grid.after(...[...areas.values()].map(group => group.area));
    }
}

document.addEventListener('DOMContentLoaded', () => {
    renderInspectionReview();
    const status=document.createElement('p');status.id='reviewDeleteStatus';status.className='review-manage';status.setAttribute('role','status');status.tabIndex=-1;
    document.querySelector('.review-actions').after(status);
    window.addEventListener('inspection-record-changed', renderInspectionReview);
    window.addEventListener('storage', renderInspectionReview);
    const dialog = document.getElementById('reviewPhotoDialog');
    document.getElementById('reviewPhotoClose').onclick = () => dialog.close();
    document.getElementById('reviewContent').addEventListener('click', async event => {
        const edit=event.target.closest('[data-edit-review-note]'), add=event.target.closest('[data-add-review-photo-note]');
        if(edit || add) {
            const record=InspectionStore.get();
            if (edit) {
                const id = edit.dataset.editReviewNote;
                const note = record.observations[id];
                if (note) location.href = InspectionField.guidedUrl(note, { note: id });
            } else {
                const id = add.dataset.addReviewPhotoNote;
                const photo = record.photos[id];
                if (photo) location.href = InspectionField.guidedUrl(photo, { photo: id });
            }
            return;
        }
        const remove=event.target.closest('[data-delete-id]'), restore=event.target.closest('[data-restore-item]');
        if(remove || restore) {
            try {
                if(restore) {InspectionStore.restoreReviewItem(restore.dataset.restoreItem);status.textContent='Restored to the report.';}
                else {
                    const kind=remove.dataset.deleteKind,id=remove.dataset.deleteId;
                    const item=InspectionStore.get()[kind]?.[id];if(!item) return;
                    const message=kind==='photos'?`Delete photo "${item.label}" from this report? Linked observations and their findings will remain. You can restore the photo under Deleted items.`:'Delete this observation and its attached AI findings/research from the report? Its photo will remain. You can restore the observation under Deleted items.';
                    if(!confirm(message)) return;
                    InspectionStore.deleteReviewItem(kind,id);
                    status.textContent=`${kind==='photos'?'Photo':'Observation'} deleted from the report. Restore it under “Deleted items” at the bottom of this page.`;
                }
            } catch(error) {status.textContent=error.message || 'The change could not be saved.';}
            status.focus();return;
        }
        const button = event.target.closest('[data-open-photo]'); if (!button) return;
        const id = button.dataset.openPhoto;
        const photo = InspectionStore.get().photos[id];
        if(!photo) return;
        let original; try { original = await InspectionStore.getPhoto(id); } catch { /* Show available thumbnail. */ }
        document.getElementById('reviewFullPhoto').src = original || photo.thumbnail;
        document.getElementById('reviewFullPhoto').alt = photo.label;
        document.getElementById('reviewPhotoCaption').textContent = `${photo.guidedLabel || photo.label}${original ? '' : ' — original unavailable; thumbnail only'}`;
        dialog.showModal();
    });
    document.getElementById('reviewPrint').addEventListener('click', async event => {
        const button = event.currentTarget; button.disabled = true; button.textContent = 'Preparing photos…';
        await InspectionStore.flush();
        await window.refreshReportSummary?.();
        await Promise.all([...document.querySelectorAll('[data-photo]')].map(async image => {
            try { const original = await InspectionStore.getPhoto(image.dataset.photo); if (original) { image.src = original; await image.decode(); } } catch { /* Keep thumbnail. */ }
        }));
        window.print(); button.disabled = false; button.textContent = 'Print / Save as PDF';
    });
});
