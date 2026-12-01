import * as P from './p2p.js'; import * as D from './devices.js'; import { joinRoom as joinNostr } from 'trystero'; import { joinRoom as joinTorrent } from '@trystero-p2p/torrent';
const APP = 'your-transfer-p2p-v1'; // public BitTorrent trackers first, Nostr relays alongside: whichever connects first is used. No server of ours.
const both = (room, password) => [['torrent', joinTorrent], ['nostr', joinNostr]].map(([n, j]) => P.linkFromRoom(n, j({ appId: APP, password }, room)));
window.YTP2P = { ...P, ...D,
  open: code => both('yt-' + code, code),              // a transfer by code (unchanged)
  openPair: code => both('yp-' + code, code),          // "Add device" by code: a separate room name, so it can never be mistaken for a transfer
  openDevice: (secret, room) => both(room, secret) };  // the private daily room of a saved device