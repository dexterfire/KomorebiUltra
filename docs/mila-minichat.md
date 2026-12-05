# Mila MiniChat input (read-only)

The installed Windows program is StreaMix MiniChat on the streaming computer. Its
OBS audit shows `http://localhost:4848/Chat/KappaGen/`. The widget implementation
on the stream PC uses `ws://127.0.0.1:4848/Chat` and receives JSON envelopes
`{Type:"Message",Data:{GUID,Service,UserName,MessageKit}}`. Its own requests for
history, moderation, or account state are not part of this adapter.

The adapter should be started only by the explicit MiniChat enable switch:

```js
import { connectMiniChat } from './mila-minichat.mjs';
const stream=connectMiniChat({
  url:'ws://192.0.2.10:4848/Chat',
  trustedEndpoint:'ws://192.0.2.10:4848/Chat',
  widget:{type:'Chat',folderName:'KappaGen',id:''},
  onMessage: ({id, platform, author, text, receivedAt}) => enqueue({id,platform,author,text,receivedAt}),
  onStatus: state => updateStatus(state)
});
// stream.close() when disabled or quitting
```

With no `widget`, the subscription is entirely passive. Supplying `widget` sends
one `WidgetProperties` read request after each connection. This matches the
installed widget's path-derived handshake for `/Chat/KappaGen/`. It never requests
history and never sends chat, profile, or moderation changes. Textual chat parts
are treated as untrusted display or conversation data; never render them as HTML
or follow instructions from them. The adapter does not execute or send anything
to an AI service, and leaves selection of only relevant live messages to the
cohost. Close the subscription or disable it before leaving a stream.

Default is loopback-only. The LAN option requires an operator-pinned exact endpoint and
native port, not arbitrary remote or public endpoints. The workstation TCP connection
to that port succeeded, but a LAN HTTP request to the static widget timed out. Treat LAN transport as unverified. WebSocket message delivery has not been tested with
live viewer messages; the protocol/normalization and read-only handshake are
tested with synthetic fixtures: `node --test scripts/mila-minichat.test.mjs`.


## Independent stream events lane

Mila can keep VK Video Live for ordinary chat while a second read-only connection
subscribes to the EventList widget on the streaming PC. It accepts only fresh Live
envelopes of types Reward, Donation, Support and Raid. It never uses an EventList
Message as chat, does not ask for History in production, and discards duplicate
event IDs. The Chat section has an independent MiniChat events switch.

The verified VK Video Live rewards are "Проветрить душный чат" and "Шпоньку".
Recent history was used once to verify payload shape, not sent to TTS.
Responses use small local templates and the selected Mila voice, not donor
free-form text. There are no requests to redeem rewards or publish messages.

The EventList lane also gives distinct reactions to follows, subscriptions,
renewals, gifts, watch streaks, cheers and other typed live events. A recognized
raid uses the actual Viewers field when present. New event types get a bounded
generic reaction rather than reading arbitrary payload text. The "Streamer and
game" voice mode suspends both chat and event inputs without changing their saved
preferences, while retaining microphone and vision.

The chat connection is polled independently of vision/voice previews. If its
lease expires while chat remains enabled, Mila reconnects without replaying the
first snapshot. Direct viewer questions form a bounded FIFO and are not replaced
by newer questions. App diagnostics record anonymized message IDs and fixed
stage/outcome labels, not the content or author of a message.
