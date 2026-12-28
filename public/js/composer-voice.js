// Microphone button: records a short clip, Steward transcribes it with the self-hosted speech-to-text endpoint (#101)
// and the text lands in the input field. Never sends the message by itself. Hidden unless the server has voice.stt_url.
import { t } from './language.js';
import { api, win } from './api.js';
import { $, showError, st } from './chat-core.js';
import { readDraft, saveDraft } from './chat-draft.js';
import { toast } from './issue.js';

const TRANSCRIBE = '/api/voice/transcribe'; // POST with a raw audio body (api() only sends JSON)
let maxMs = 0; // a clip stops by itself after this long (voice.max_seconds)
const TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
let recorder = null;
let button = null;

// Puts the transcript at the cursor, with a space before it when the text before ends in a non-space.
export function insertTranscript(field, text) {
  const add = String(text || '').trim();
  if (!add) return;
  const at = field.selectionEnd ?? field.value.length;
  const before = field.value.slice(0, at);
  field.setRangeText((before && !/\s$/.test(before) ? ' ' : '') + add, at, at, 'end');
  field.dispatchEvent(new Event('input'));
}

async function transcribe(blob, type) {
  const r = await fetch(TRANSCRIBE, { method: 'POST', headers: { 'Content-Type': type, ...(win() ? { 'X-Steward-Window': win() } : {}) }, body: blob, credentials: 'same-origin' });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error || `HTTP ${r.status}`);
  return body.text;
}

let starting = false;
// The text goes to the chat the recording was made in (#593), also when another one is open by then.
function deliver(chat, text) {
  const add = String(text || '').trim();
  if (!add) return;
  if (st.conversation === chat) { insertTranscript($('text'), add); $('text').focus(); return; }
  const before = readDraft(chat);
  saveDraft(chat, before && !/\s$/.test(before) ? `${before} ${add}` : `${before}${add}`);
  toast(t('The dictated text was added to the draft of the chat you recorded it in.'));
}

async function toggle() {
  if (recorder) { recorder.stop(); return; }
  if (starting) return;
  starting = true;
  const chat = st.conversation;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    // A recorder that does not start must not leave the microphone open.
    try { record(stream, chat); } catch (e) {
      recorder = null;
      for (const track of stream.getTracks()) track.stop();
      showError(new Error(t('Recording did not start: {e}', { e: e.message })));
    }
  } catch { showError(new Error(t('No access to the microphone.'))); }
  finally { starting = false; }
}

function record(stream, chat) {
  const type = TYPES.find((x) => MediaRecorder.isTypeSupported?.(x)) || '';
  const chunks = [];
  recorder = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
  recorder.addEventListener('dataavailable', (e) => { if (e.data.size) chunks.push(e.data); });
  const timer = setTimeout(() => recorder?.stop(), maxMs);
  recorder.addEventListener('stop', async () => {
    clearTimeout(timer);
    for (const track of stream.getTracks()) track.stop();
    const mime = recorder.mimeType || type || 'audio/webm';
    recorder = null; button.classList.remove('recording'); button.title = t('Dictate');
    if (!chunks.length) return;
    button.disabled = true;
    try { deliver(chat, await transcribe(new Blob(chunks, { type: mime }), mime)); }
    catch (e) { showError(e); }
    finally { button.disabled = false; }
  });
  recorder.start();
  button.classList.add('recording'); button.title = t('Stop dictating');
}

async function init() {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') return;
  const status = await api('GET', '/api/voice/status').catch(() => null);
  if (!status?.enabled) return;
  maxMs = status.maxSeconds * 1000;
  button = document.createElement('button');
  button.type = 'button'; button.id = 'voice-button'; button.className = 'voice-button'; button.textContent = '🎤'; button.title = t('Dictate');
  button.addEventListener('click', toggle);
  $('attachment-button').after(button);
}
init();
