# APEX-v3

[Run v3 locally](#local-development) · [Backup and restore](INSPECTION-BACKUP.md) · [Live APEX v2](https://kcnnn.github.io/APEXv2/) · [Field capture in v2](https://kcnnn.github.io/APEXv2/inspection-capture.html)

Apex helps adjusters photograph a loss and dictate observations. It organizes photos and notes by section for review and export.

## Field workflow

1. Describe the reported loss and where you are inspecting. For example, “I’m here for a supply line leak under the sink in the hall bathroom.” If the cause is unknown, say or type “Other loss. Cause undetermined.” You can also tap that phrase when prompted to add it to your opening note and continue.
2. Open the camera. Allow camera and microphone access. Describe the room and each subject as you take photos. The camera fills the screen. Words appear as phrases are transcribed. Tap the microphone to pause or resume. Tap a photo reminder to take the requested shot without leaving the camera. Close the camera to type a note, see all reminders or return to a previous section.
3. Tap **New section** when entering a room, elevation, roof slope or roof area. The camera and mic open together. Say “I’m at the front elevation” and describe each subject as you photograph it. If the section is still unnamed after 10 seconds, Apex asks for its name while you keep shooting. Photo checks can suggest a room sooner. Say the name, confirm the suggestion or choose a name. The name applies to earlier shots and notes in this section. If you try to switch sections first, Apex waits for a name and then continues. Tap **Stay here** to cancel the switch. Use **Go to section** to resume an existing room.
4. Open **Review** to see follow-ups, labeled thumbnails and saved notes. Tap a warning to inspect the image. Choose **Ignore** to keep the photo as it is, or **Retake** to link a new shot to the original. Reopen the thumbnail to restore the warning, edit the label or confirm readable evidence. Tap a reminder to open the camera or choose **Ignore** to hide that reminder for this section. You can bring it back under **Ignored reminders**. Ignoring a reminder never marks evidence as collected.
5. Open the inspection record to review the summary, unpriced Xactimate scope and supporting photos. Check quantities and codes before relying on the scope. Download the report and labeled ZIP. Keep a separate private backup before replacing the inspection.

## Dictated scope

Describe the work during a normal section note. For example, say “Twelve feet of drywall and six feet of baseboard that’s three inches tall. Paint baseboards.” The inspection report lists 12 LF of drywall, 6 LF of three-inch baseboard and 6 LF of painting under that section. Say “square feet” when you mean area. APEX keeps inch dimensions in the description and only reuses a matching measurement when it is unambiguous.

Items come from saved inspection notes and work offline. Tap **Note** to check the source or correct its wording. **Remove** excludes a line from the report and keeps the observation. The list stays hidden until there is work to show. APEX can show trade categories and carry through a spoken Xactimate code or a configured match. The report is unpriced and has no live Xactimate price list or direct sync.

## File quality

Use the room or area first, followed by its identifier, then the subject and detail.

| Evidence | Example caption |
| --- | --- |
| Wide view of a room, including doors and flooring | Bathroom · Overview |
| Sink basin and faucet in a bathroom | Bathroom · Sink |
| Plumbing compartment below a bathroom sink | Bathroom · Vanity · Under sink |
| Supply line inside the vanity | Bathroom · Vanity · Under sink · Supply line |
| Drawer box or slide in the bathroom vanity | Bathroom · Vanity · Drawer construction |
| Hinge on a separate linen cabinet | Bathroom · Storage cabinet · Hinge |
| A readable tape across the baseboard | Bedroom · Daughter · Baseboard measurement |
| A readable tape across the width of vertical door trim | Bathroom · Door casing measurement |
| Door damage described by the inspector | Elevation · Front · Door · Mechanical damage at bottom right corner |
| Window detail | Elevation · Rear · Window · Glazing bead damage · Close-up |
| Roof detail | Roof · Front slope · Shingle · Close-up |
| Shingle, underlayment, drip edge or fascia at the roof edge | Roof - Eave |

For hail or wind inspections, tap **New section** and say “I’m at the roof eave” or “I’m at the roof edge.” You can also select **Roof - Eave** under **Roof**. Every photo in this section keeps the **Roof - Eave** caption. Describe the individual components in your notes.

For drawer construction, take one clear close-up of the drawer box, a joint, or a slide. A closed front or a pull alone does not show construction. If APEX misses a clear shot, open the photo in **Review**, choose **Drawer construction**, and tap **Confirm evidence**.

For door casing, place the tape across the trim and keep the edge and numbered marks in focus. APEX checks both regular shots and shots taken from a reminder. If the marks are clear but the reminder remains, open the photo in Review, choose **Door casing with a readable tape measure**, and tap **Confirm evidence**.

APEX matches spoken descriptions to shutter times. Say “Here’s my bathroom overview” once for a series of shots in the same room. A new subject, a reminder, a new voice note or a gap of more than eight seconds between photos ends the series. Say “Here’s the baseboard” when you switch to that detail. Background trim can trigger a measurement reminder without changing the caption. If the subject is unclear, the label stays at the room name.

Name a separate cabinet when you move from the vanity to another unit. Tapping a reminder sets the intended subject for the next photo. The image check still looks for the requested evidence, such as a readable scale. A caption correction and a manual confirmation of evidence are separate actions. The inspector remains responsible for reviewing findings, ambiguous subjects and readings.

For consecutive supply-line photos, APEX uses the location from your narration or a clearer view up to eight seconds before or after the shot. This works within one section and camera session. Changing subjects or editing a label ends the sequence. Each photo keeps its own evidence checks.

The observation summary focuses on the reported loss and inspection findings. It skips camera narration, repeated fragments and isolated words that do not establish an observation. The same selection runs offline and before AI wording suggestions. Check the detailed notes for the original wording, particularly for short or unusual descriptions.

The HTML report groups field photos and notes by area. Linked observations and scope items point to the supporting photos. The download embeds larger previews for measurements and moisture meters when available, within a mobile memory budget. Use the ZIP to inspect full-size originals. The backup also includes private data such as deleted items and saved recordings.

## Offline use and privacy

- Load the app online over HTTPS and wait for the offline readiness message before going into an area without service. Capture, organize and review saved records on the same device and browser profile. Reopen Field capture or Review when connected to finish queued work.
- Dictation requests English regardless of device language. APEX skips results marked as another language. Before saving a camera note, it joins phrases split across nearby speech segments and filters isolated filler and clipped syllables. It leaves typed notes alone. Live speech recognition depends on the browser, device, permissions and network. Browser speech services may transmit audio to their provider.
- For live OpenAI transcription, APEX looks for pauses between words and includes up to 16 words from the preceding accepted clip as context. Each recording starts with fresh context. The opening waits for a pause or about two seconds of speech. If a phrase continues, APEX can send it again with the next words and revise the draft. When you stop, APEX transcribes the full recording separately. Opening notes use GPT-4o Transcribe for that final pass, with the smaller model as a fallback. Check the transcript for misheard names, readings and other details.
- The opening, field notes and guided workspace show interim words in the note as you speak. In the camera, the field above the shutter follows the latest two lines. Recorder previews arrive in short phrases and depend on network speed. Pausing or restarting the mic keeps your saved section notes together.
- **Describe the loss** shows your words as you speak. Tap **Stop dictation** to finish. On iPhone and iPad with OpenAI configured and online, the first tap starts recording and sending short phrases for transcription. The red indicator responds to microphone input. If transcription access is denied, APEX releases the recorder and tries browser speech when available. Without a configured service, APEX uses browser speech and retries a silent start once. If no words arrive, you can dictate with your keyboard’s microphone in the same field. The opening saves only the transcript. If the final upload fails, you can edit any live draft and tap **Use this note**.
- On iPhone, APEX waits for the first camera frame before starting browser dictation. **Mic on · Waiting for words** means the browser opened its audio input. **Sound detected** means input is arriving. **Live dictation** means text has reached the note. Browser dictation matches words to shutter times without saving a separate audio file.
- In the camera, if the browser opens its mic but provides no words or speech events for five seconds, APEX requests any buffered words. If the camera still has no text, APEX can switch to recorded transcription with OpenAI configured and online. Repeat any missing words if you see **Mic restarted**. APEX remembers a successful recorder preview for that inspection. Without a transcription service it retries browser recognition. You can keep taking pictures throughout.
- In recording mode the red dot responds to sound. With OpenAI configured, APEX adjusts to softer speech and tries to reconnect a stalled live preview while the recording continues. If the mic stays muted, stop the voice note to save the recording and tap the mic to resume. In **Review**, the transcript appears as soon as it is available. If only a draft is available, check the text before tapping **Save draft as note**. Reports include only confirmed text.
- Automatic AI photo checks and queued transcription use a separately configured OpenAI API key. A ChatGPT sign-in does not configure API access. AI features can transmit claim photos, note text and recordings to OpenAI and incur API charges.
- This static app stores the key in browser local storage. Use a trusted device and follow applicable privacy requirements. For a shared deployment, move API credentials to an authenticated server and enforce access and retention rules there.
- Inspection metadata and thumbnails are stored in local storage. Original images and saved audio use IndexedDB. Browser storage can fill up or be cleared. Verify a backup before clearing site data or starting a new inspection.

## Local development

Serve the repository on localhost and open `http://127.0.0.1:8000/`. Use HTTPS on a physical phone so camera, microphone and service worker APIs are available.

```sh
python3 -m http.server 8000 --bind 127.0.0.1
```

With Node.js, Playwright and Chrome installed, run the field regression checks in another shell. Set `APEX_CHROMIUM` to an alternate Chromium executable or `APEX_TEST_URL` to a different local server if needed.

```sh
node --test --test-concurrency=3 tests/*.test.* tests/{home-workspace-choice,camera-save,opening-cause,capture-sections,section-locations,roof-eave,spoken-sections,section-recordings,photo-narration,overview-sequence,recorded-phrases,supply-line,section-suggestions,room-walkthrough,live-section-check,dictation-apple,dictation-active,dictation-opening,dictation-iphone-start,dictation-opening-record,dictation-handoff,dictation-recovery,dictation-fallback,dictation-integrity,dictation-fragments,dictation-english,dictation-visible,dictation-stall,dictation-workspace,dictation-live,dictation-quiet,automatic-capture,offline-capture,water-capture,door-casing,cached-casing,drawer-construction,field-capture,field-evidence,observation-summary,estimate-report,dictated-scope,risk-photo,mobile-capture-layout,guided-inspection,review-delete,review-retake,review-swipe,review-ignore,ignore-followup,claim-notes,backup-unified}.browser.cjs
```

For a focused check, run `npm run test:dictation` with the same server and browser settings. It checks that words appear on screen before Stop, including after rotation and when you open the camera during a note. With Playwright WebKit installed, run the same mobile display checks using `APEX_WEBKIT=1 node --test tests/dictation-{iphone-start,visible,stall,workspace}.browser.cjs`.

These tests check application behavior with simulated inputs. Accuracy on actual inspections requires a separate review of private reference photos and an on-device test. Keep photos, recordings, backups, credentials and model responses outside Git.

## License

This project is for internal use. Please ensure you have proper licensing for any commercial use.
