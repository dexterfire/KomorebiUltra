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
  url:'ws://192.0.2.76:4848/Chat',
  allowedLanHost:'192.0.2.76',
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

Default is loopback-only. The LAN option permits only the known streaming PC and
native port, not arbitrary remote or public endpoints. The GLPC TCP connection
to that port succeeded, but a LAN HTTP request to the static widget timed out. Treat LAN transport as unverified. WebSocket message delivery has not been tested with
live viewer messages; the protocol/normalization and read-only handshake are
tested with synthetic fixtures: `node --test scripts/mila-minichat.test.mjs`.
