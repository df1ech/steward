// Voice dictation (#101): the browser records a short clip and POSTs it here; Steward forwards it to the self-hosted
// speech-to-text endpoint of voice.stt_url (whisper.cpp server, faster-whisper-server or any OpenAI-style
// /v1/audio/transcriptions) and returns the text. Off unless voice.stt_url is set: nothing leaves the machine by default.
// The text only fills the input field in the browser; it is never sent as a message from here.
import { config } from './config.js';

export const AUDIO_TYPE = /^audio\/(webm|ogg|mp4|mpeg|mp3|wav|x-wav|aac|flac)(;.*)?$/i;
const TEXT_MAX = 20000;
const voiceConfig = () => config.voice;
export const enabled = () => !!voiceConfig().stt_url;
export const maxBytes = () => Math.max(1, voiceConfig().max_mb) * 1024 * 1024;

// → { text }; throws an Error with `status` for the route.
export async function transcribe(audio, type, { fetcher = fetch } = {}) {
  const fail = (status, message) => Object.assign(new Error(message), { status });
  if (!enabled()) throw fail(404, 'Voice dictation is off (set voice.stt_url).');
  if (!Buffer.isBuffer(audio) || !audio.length) throw fail(400, 'No audio received.');
  if (audio.length > maxBytes()) throw fail(413, `The recording is larger than ${voiceConfig().max_mb} MB.`);
  if (!AUDIO_TYPE.test(String(type || ''))) throw fail(415, 'Unsupported audio type.');
  const form = new FormData();
  form.set('file', new Blob([new Uint8Array(audio)], { type: String(type).split(';')[0] }), `dictation.${String(type).split(/[/;]/)[1] || 'webm'}`);
  form.set('response_format', 'json');
  let res;
  try { res = await fetcher(voiceConfig().stt_url, { method: 'POST', body: form, signal: AbortSignal.timeout(voiceConfig().timeout_ms), redirect: 'error' }); }
  catch { throw fail(502, 'The speech-to-text server did not answer.'); }
  if (!res.ok) throw fail(502, `The speech-to-text server answered ${res.status}.`);
  let body;
  try { body = await res.json(); } catch { throw fail(502, 'The speech-to-text server sent no JSON.'); }
  return { text: String(body?.text ?? '').trim().slice(0, TEXT_MAX) };
}

export function routes(app, required) {
  app.get('/api/voice/status', (req, reply) => (required(req, reply) ? { enabled: enabled(), maxSeconds: voiceConfig().max_seconds } : undefined));
  // Raw audio body: a parser for audio/* only (JSON and the rest stay as they are).
  app.addContentTypeParser(AUDIO_TYPE, { parseAs: 'buffer', bodyLimit: maxBytes() }, (_req, body, done) => done(null, body));
  app.post('/api/voice/transcribe', { bodyLimit: maxBytes() }, async (req, reply) => {
    if (!required(req, reply)) return undefined;
    try { return await transcribe(req.body, req.headers['content-type']); } catch (e) { return reply.code(e.status || 500).send({ error: e.message }); }
  });
}
