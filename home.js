const dialog = document.getElementById('workspaceChoice');
const startNew = document.getElementById('newInspection');
const review = document.getElementById('homeReview');
const capture = document.querySelector('.home-intro .home-primary');
const title = document.getElementById('homeTitle');
const description = document.getElementById('homeDescription');
const initialDescription = description.textContent;

function showCurrentInspection() {
    const record = InspectionStore.get();
    const photos = Object.keys(record.photos).length;
    const notes = Object.keys(record.observations).length;
    const unreadable = InspectionStore.isUnreadable();
    const active = unreadable || photos || notes || Object.keys(record.absences || {}).length || Object.keys(record.notes || {}).length ||
        Object.keys(record.property || {}).length || Object.keys(record.deletedItems || {}).length || record.restoreRecoveryKey;
    startNew.hidden = review.hidden = !active;
    // The landing illustration must never look like evidence for the active address.
    document.querySelector('.home-visual').hidden = !!active;
    title.textContent = active ? record.property?.address || 'Current inspection' : 'Property inspection';
    capture.textContent = active ? 'Continue inspection' : 'Start inspection';
    const counts = photos + (photos === 1 ? ' photo' : ' photos') + ' · ' + notes + (notes === 1 ? ' note' : ' notes');
    description.textContent = active ? counts : initialDescription;
    document.getElementById('workspaceCurrent').textContent = title.textContent + ' · ' + counts;
    if (unreadable) {
        review.hidden = true;
        title.textContent = 'Saved inspection could not be read';
        description.textContent = 'Your stored data has been left untouched. New changes will not save until you start a new inspection.';
        document.getElementById('workspaceCurrent').textContent = title.textContent;
    }
}

showCurrentInspection();
window.addEventListener('pageshow', showCurrentInspection);
window.addEventListener('storage', showCurrentInspection);
startNew.onclick = () => {
    showCurrentInspection();
    document.getElementById('workspaceError').textContent = '';
    dialog.showModal();
};
document.getElementById('workspaceCancel').onclick = () => dialog.close();
document.getElementById('workspaceNew').onclick = async event => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
        await InspectionStore.replaceInspection();
        location.href = 'inspection-capture.html';
    } catch {
        document.getElementById('workspaceError').textContent = 'Unable to start a new inspection. Check browser storage and try again.';
        button.disabled = false;
    }
};
