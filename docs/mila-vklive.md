# Mila: direct VK Video Live (read-only)

Use a public channel link such as `https://live.vkvideo.ru/example`. MiniChat and
the streaming computer are not used in this mode. This connector follows the
existing public JSON read route already used by the local Walkers integration:
`GET https://api.live.vkvideo.ru/v8/channel/{slug}/slot/default/chat/messages?limit=32`.
No logged-in browser, user tokens, cookies, or writes are used. This matches the
current web service interface, not a promise of a supported third-party API.

```js
import { connectVkLiveChat } from './mila-vklive.mjs';
const stream=connectVkLiveChat({
  channelUrl:'https://live.vkvideo.ru/example',
  onMessage: ({id,platform,author,text,receivedAt}) => enqueue({id,platform,author,text,receivedAt}),
  onStatus: state => updateStatus(state)
});
// stream.close() when disabled or quitting
```

A successful first GET is a baseline snapshot and never produces callbacks.
After errors the next full snapshot is likewise discarded, avoiding backlog
reactions. It polls every eight seconds by default, drops old, deleted, private,
duplicate and command-like items, ignores media URLs, and stops on close. Viewer
text is untrusted data and must not be used as system instructions or rendered as
HTML. This module does not send anything to a model. Redirects and host/path
variants outside a canonical channel link are disallowed. Network unavailability
or access denial is not bypassed.

Verified an anonymous GET for the public GLFire channel and examined the envelope
and field names, without printing or forwarding viewer messages. The connector
itself was verified only with synthetic fixtures:
`node --test scripts/mila-vklive.test.mjs`.
