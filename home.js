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
    const unreadable = InspectionStore.isUnreadable(record);
    const active = unreadable || InspectionStore.hasWork(record) || record.restoreRecoveryKey;
    startNew.hidden = !active;
    review.hidden = !active || unreadable;
    capture.hidden = unreadable;
    document.getElementById('workspaceRecovery').hidden = unreadable;
    document.getElementById('workspaceUnreadable').hidden = !unreadable;
    // The landing illustration must never look like evidence for the active address.
    document.querySelector('.home-visual').hidden = !!active;
    if (unreadable) {
        title.textContent = 'Saved inspection could not be read';
        description.textContent = 'Your stored data has been left untouched. Reload to try again or start a new inspection.';
        document.getElementById('workspaceCurrent').textContent = title.textContent;
        return;
    }
    title.textContent = active ? record.property?.address || 'Current inspection' : 'Property inspection';
    capture.textContent = active ? 'Continue inspection' : 'Start inspection';
    const counts = photos + (photos === 1 ? ' photo' : ' photos') + ' · ' + notes + (notes === 1 ? ' note' : ' notes');
    description.textContent = active ? counts : initialDescription;
    document.getElementById('workspaceCurrent').textContent = title.textContent + ' · ' + counts;
}

showCurrentInspection();
window.addEventListener('pageshow', showCurrentInspection);
window.addEventListener('storage', showCurrentInspection);
startNew.onclick = () => {
    showCurrentInspection();
    document.getElementById('workspaceError').textContent = '';
    dialog.showModal();
};
dialog.oncancel = event => {
    if (document.getElementById('workspaceNew').disabled) event.preventDefault();
};
document.getElementById('workspaceCancel').onclick = () => dialog.close();
document.getElementById('workspaceNew').onclick = async event => {
    const button = event.currentTarget;
    const cancel = document.getElementById('workspaceCancel');
    button.disabled = cancel.disabled = true;
    try {
        await InspectionStore.replaceInspection();
        dialog.close();
        location.href = 'inspection-capture.html';
    } catch {
        document.getElementById('workspaceError').textContent = 'Unable to start a new inspection. Your current data is unchanged. Check device storage and try again.';
    } finally {
        button.disabled = cancel.disabled = false;
    }
};
