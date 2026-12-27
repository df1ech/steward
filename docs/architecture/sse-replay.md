# Event stream (SSE) and replay

## In one paragraph
The browser follows Steward through one Server-Sent-Events stream. `lib/agent/events.js` numbers every event
(`id`), keeps the last 3,000 in memory and lets a reconnecting browser ask for what it missed (`since`).

## Mental model
- `emit(kind, data)` assigns `id = ++seqNo`, buffers it and calls every subscriber.
- The counter starts at the start time in microseconds, so after a restart all numbers are higher than anything a
  browser still remembers.
- `subscribe(fn, since)`: a `since` older than the start, or older than the oldest buffered event, gets one `reload`
  event (the page re-reads everything); otherwise the events after `since` are replayed first.
- The buffer is memory only. Durable facts (messages, outcomes) are in SQLite; events only say "something changed".

## Gotchas
- Never make the client depend on a specific event surviving: a page must be able to rebuild its view from the API.
- An event with large data multiplies by 3,000 in memory; send an id and let the page fetch.
- Event kinds are listed in `lib/event-kinds.js`; a new kind needs an entry there and a handler in `public/js`.

## If you change this, check that
- Reconnect after a break shorter and longer than the buffer (replay vs. `reload`), and after a restart.
- A phone that sleeps and wakes up ends with the same view as a desktop that stayed connected.
