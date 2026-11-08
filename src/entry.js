import * as P from './p2p.js'; import { joinRoom as joinNostr } from 'trystero'; import { joinRoom as joinTorrent } from '@trystero-p2p/torrent';
const APP = 'your-transfer-p2p-v1'; // public BitTorrent trackers first, Nostr relays alongside: whichever connects first is used. No server of ours.
window.YTP2P = { ...P, open: code => [['torrent', joinTorrent], ['nostr', joinNostr]].map(([n, j]) => P.linkFromRoom(n, j({ appId: APP, password: code }, 'yt-' + code))) };
