// Your Transfer: Code generator (QR code, password, random code, barcode).
// Everything runs in the browser. Nothing typed here is sent to any server.
(() => {
'use strict';

/* ---------- QR code encoder (byte mode, versions 1-40, error correction L/M/Q/H) ---------- */
const ECC_PER = [
  [-1,7,10,15,20,26,18,20,24,30,18,20,24,26,30,22,24,28,30,28,28,28,28,30,30,26,28,30,30,30,30,30,30,30,30,30,30,30,30,30,30],
  [-1,10,16,26,18,24,16,18,22,22,26,30,22,22,24,24,28,28,26,26,26,26,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28],
  [-1,13,22,18,26,18,24,18,22,20,24,28,26,24,20,30,24,28,28,26,30,28,30,30,30,30,28,30,30,30,30,30,30,30,30,30,30,30,30,30,30],
  [-1,17,28,22,16,22,28,26,26,24,28,24,28,22,24,24,30,28,28,26,28,30,24,30,30,30,30,30,30,30,30,30,30,30,30,30,30,30,30,30,30]];
const ECC_BLOCKS = [
  [-1,1,1,1,1,1,2,2,2,2,4,4,4,4,4,6,6,6,6,7,8,8,9,9,10,12,12,12,13,14,15,16,17,18,19,19,20,21,22,24,25],
  [-1,1,1,1,2,2,4,4,4,5,5,5,8,9,9,10,10,11,13,14,16,17,17,18,20,21,23,25,26,28,29,31,33,35,37,38,40,43,45,47,49],
  [-1,1,1,2,2,4,4,6,6,8,8,8,10,12,16,12,17,16,18,21,20,23,23,25,27,29,34,34,35,38,40,43,45,48,51,53,56,59,62,65,68],
  [-1,1,1,2,4,4,4,5,6,8,8,11,11,16,16,18,16,19,21,25,25,25,34,30,32,35,37,40,42,45,48,51,54,57,60,63,66,70,74,77,81]];
const ECL = { L: [0, 1], M: [1, 0], Q: [2, 3], H: [3, 2] }; // [table index, format bits]

const rawModules = v => { let r = (16 * v + 128) * v + 64; if (v >= 2) { const n = Math.floor(v / 7) + 2; r -= (25 * n - 10) * n - 55; if (v >= 7) r -= 36; } return r; };
const dataWords = (v, e) => Math.floor(rawModules(v) / 8) - ECC_PER[e][v] * ECC_BLOCKS[e][v];
const gfMul = (x, y) => { let z = 0; for (let i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11D); z ^= ((y >>> i) & 1) * x; } return z; };
const rsDivisor = deg => { const r = new Array(deg).fill(0); r[deg - 1] = 1; let root = 1; for (let i = 0; i < deg; i++) { for (let j = 0; j < deg; j++) { r[j] = gfMul(r[j], root); if (j + 1 < deg) r[j] ^= r[j + 1]; } root = gfMul(root, 2); } return r; };
const rsRemainder = (data, div) => { const r = new Array(div.length).fill(0); for (const b of data) { const f = b ^ r.shift(); r.push(0); div.forEach((c, i) => { r[i] ^= gfMul(c, f); }); } return r; };

function qrEncode(text, eclKey) {
  const e = ECL[eclKey || 'M'][0], fmt = ECL[eclKey || 'M'][1], bytes = [...new TextEncoder().encode(text)];
  let ver = 0;
  for (let v = 1; v <= 40; v++) { const cc = v <= 9 ? 8 : 16; if (4 + cc + 8 * bytes.length <= dataWords(v, e) * 8) { ver = v; break; } }
  if (!ver) throw new Error('This text is too long for a QR code. Please shorten it.');
  const bits = []; const put = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
  put(4, 4); put(bytes.length, ver <= 9 ? 8 : 16); bytes.forEach(b => put(b, 8));
  const cap = dataWords(ver, e) * 8;
  put(0, Math.min(4, cap - bits.length)); put(0, (8 - bits.length % 8) % 8);
  for (let pad = 0xEC; bits.length < cap; pad ^= 0xEC ^ 0x11) put(pad, 8);
  const data = []; for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  // split into blocks, add Reed-Solomon error correction, interleave
  const nb = ECC_BLOCKS[e][ver], eccLen = ECC_PER[e][ver], raw = Math.floor(rawModules(ver) / 8), nShort = nb - raw % nb, shortLen = Math.floor(raw / nb), div = rsDivisor(eccLen), blocks = [];
  for (let i = 0, k = 0; i < nb; i++) { const dat = data.slice(k, k + shortLen - eccLen + (i < nShort ? 0 : 1)); k += dat.length; const ecc = rsRemainder(dat, div); if (i < nShort) dat.push(0); blocks.push(dat.concat(ecc)); }
  const words = []; for (let i = 0; i < blocks[0].length; i++) blocks.forEach((b, j) => { if (i !== shortLen - eccLen || j >= nShort) words.push(b[i]); });
  // draw
  const size = ver * 4 + 17, m = Array.from({ length: size }, () => new Array(size).fill(0)), fn = Array.from({ length: size }, () => new Array(size).fill(false));
  const setF = (x, y, d) => { m[y][x] = d ? 1 : 0; fn[y][x] = true; };
  for (let i = 0; i < size; i++) { setF(6, i, i % 2 === 0); setF(i, 6, i % 2 === 0); }
  const finder = (cx, cy) => { for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) { const d = Math.max(Math.abs(dx), Math.abs(dy)), x = cx + dx, y = cy + dy; if (x >= 0 && x < size && y >= 0 && y < size) setF(x, y, d !== 2 && d !== 4); } };
  finder(3, 3); finder(size - 4, 3); finder(3, size - 4);
  const pos = []; if (ver > 1) { const n = Math.floor(ver / 7) + 2, step = ver === 32 ? 26 : Math.ceil((ver * 4 + 4) / (n * 2 - 2)) * 2; pos.push(6); for (let p = size - 7; pos.length < n; p -= step) pos.splice(1, 0, p); }
  pos.forEach((a, i) => pos.forEach((b, j) => { if ((i === 0 && j === 0) || (i === 0 && j === pos.length - 1) || (i === pos.length - 1 && j === 0)) return; for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) setF(a + dx, b + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1); }));
  const formatBits = mask => {
    const d = (fmt << 3) | mask; let r = d; for (let i = 0; i < 10; i++) r = (r << 1) ^ ((r >>> 9) * 0x537);
    const b = ((d << 10) | r) ^ 0x5412, g = i => ((b >>> i) & 1) !== 0;
    for (let i = 0; i <= 5; i++) setF(8, i, g(i)); setF(8, 7, g(6)); setF(8, 8, g(7)); setF(7, 8, g(8)); for (let i = 9; i < 15; i++) setF(14 - i, 8, g(i));
    for (let i = 0; i < 8; i++) setF(size - 1 - i, 8, g(i)); for (let i = 8; i < 15; i++) setF(8, size - 15 + i, g(i)); setF(8, size - 8, true);
  };
  formatBits(0);
  if (ver >= 7) { let r = ver; for (let i = 0; i < 12; i++) r = (r << 1) ^ ((r >>> 11) * 0x1F25); const b = (ver << 12) | r; for (let i = 0; i < 18; i++) { const c = ((b >>> i) & 1) !== 0, a = size - 11 + i % 3, d = Math.floor(i / 3); setF(a, d, c); setF(d, a, c); } }
  let bi = 0; // place data bits in the zigzag order
  for (let right = size - 1; right >= 1; right -= 2) { if (right === 6) right = 5; for (let vert = 0; vert < size; vert++) for (let j = 0; j < 2; j++) { const x = right - j, up = ((right + 1) & 2) === 0, y = up ? size - 1 - vert : vert; if (!fn[y][x] && bi < words.length * 8) { m[y][x] = (words[bi >>> 3] >>> (7 - (bi & 7))) & 1; bi++; } } }
  const applyMask = mask => { for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) { let inv; switch (mask) { case 0: inv = (x + y) % 2 === 0; break; case 1: inv = y % 2 === 0; break; case 2: inv = x % 3 === 0; break; case 3: inv = (x + y) % 3 === 0; break; case 4: inv = (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0; break; case 5: inv = x * y % 2 + x * y % 3 === 0; break; case 6: inv = (x * y % 2 + x * y % 3) % 2 === 0; break; default: inv = ((x + y) % 2 + x * y % 3) % 2 === 0; } if (!fn[y][x] && inv) m[y][x] ^= 1; } };
  const A = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0], B = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
  const penalty = () => {
    let s = 0, dark = 0;
    for (let a = 0; a < size; a++) for (const row of [true, false]) {
      const get = i => row ? m[a][i] : m[i][a]; let run = 1;
      for (let i = 1; i <= size; i++) { if (i < size && get(i) === get(i - 1)) run++; else { if (run >= 5) s += 3 + run - 5; run = 1; } }
      for (let i = 0; i + 11 <= size; i++) { let ma = true, mb = true; for (let k = 0; k < 11; k++) { const v = get(i + k); if (v !== A[k]) ma = false; if (v !== B[k]) mb = false; } if (ma || mb) s += 40; }
    }
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) { dark += m[y][x]; if (x < size - 1 && y < size - 1) { const c = m[y][x]; if (c === m[y][x + 1] && c === m[y + 1][x] && c === m[y + 1][x + 1]) s += 3; } }
    const total = size * size; s += (Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10; return s;
  };
  let best = 0, bestP = Infinity;
  for (let mk = 0; mk < 8; mk++) { applyMask(mk); formatBits(mk); const p = penalty(); if (p < bestP) { bestP = p; best = mk; } applyMask(mk); }
  applyMask(best); formatBits(best);
  return { size, version: ver, mask: best, modules: m };
}

/* ---------- Barcodes: each returns a string of modules ("1" = bar, "0" = space) ---------- */
const C128 = '212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112'.split(' ');
const runs = w => { let s = '', bar = true; for (const d of w) { s += (bar ? '1' : '0').repeat(+d); bar = !bar; } return s; };
function code128(text) {
  if (!text.length) throw new Error('Type something to encode.');
  if (text.length > 80) throw new Error('Code 128 is limited to 80 characters here.');
  const vals = [104]; let sum = 104;
  [...text].forEach((ch, i) => { const c = ch.charCodeAt(0); if (c < 32 || c > 126) throw new Error('Code 128 supports standard keyboard characters only (letters, numbers and common symbols).'); vals.push(c - 32); sum += (i + 1) * (c - 32); });
  vals.push(sum % 103, 106); return { bits: vals.map(v => runs(C128[v])).join(''), text };
}
const C39 = { '0': 'nnnwwnwnn', '1': 'wnnwnnnnw', '2': 'nnwwnnnnw', '3': 'wnwwnnnnn', '4': 'nnnwwnnnw', '5': 'wnnwwnnnn', '6': 'nnwwwnnnn', '7': 'nnnwnnwnw', '8': 'wnnwnnwnn', '9': 'nnwwnnwnn', A: 'wnnnnwnnw', B: 'nnwnnwnnw', C: 'wnwnnwnnn', D: 'nnnnwwnnw', E: 'wnnnwwnnn', F: 'nnwnwwnnn', G: 'nnnnnwwnw', H: 'wnnnnwwnn', I: 'nnwnnwwnn', J: 'nnnnwwwnn', K: 'wnnnnnnww', L: 'nnwnnnnww', M: 'wnwnnnnwn', N: 'nnnnwnnww', O: 'wnnnwnnwn', P: 'nnwnwnnwn', Q: 'nnnnnnwww', R: 'wnnnnnwwn', S: 'nnwnnnwwn', T: 'nnnnwnwwn', U: 'wwnnnnnnw', V: 'nwwnnnnnw', W: 'wwwnnnnnn', X: 'nwnnwnnnw', Y: 'wwnnwnnnn', Z: 'nwwnwnnnn', '-': 'nwnnnnwnw', '.': 'wwnnnnwnn', ' ': 'nwwnnnwnn', '*': 'nwnnwnwnn', '$': 'nwnwnwnnn', '/': 'nwnwnnnwn', '+': 'nwnnnwnwn', '%': 'nnnwnwnwn' };
function code39(text) {
  text = text.toUpperCase();
  if (!text.length) throw new Error('Type something to encode.');
  if (text.length > 40) throw new Error('Code 39 is limited to 40 characters here.');
  const enc = c => { let s = '', bar = true; for (const k of C39[c]) { s += (bar ? '1' : '0').repeat(k === 'w' ? 3 : 1); bar = !bar; } return s; };
  for (const c of text) if (c === '*' || !C39[c]) throw new Error('Code 39 supports A-Z, 0-9, space and - . $ / + % only.');
  return { bits: ['*', ...text, '*'].map(enc).join('0'), text };
}
const EL = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const EG = ['0100111', '0110011', '0011011', '0100001', '0011101', '0111001', '0000101', '0010001', '0001001', '0010111'];
const ER = EL.map(s => s.replace(/./g, c => c === '1' ? '0' : '1'));
const EP = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];
const eanCheck = d => (10 - d.split('').reduce((s, c, i) => s + +c * (i % 2 ? 3 : 1), 0) % 10) % 10;
function ean13(text) {
  if (!/^\d+$/.test(text)) throw new Error('EAN-13 uses digits only.');
  if (text.length !== 12 && text.length !== 13) throw new Error('Enter 12 digits (the check digit is added for you) or all 13 digits.');
  const chk = eanCheck(text.slice(0, 12));
  if (text.length === 13 && +text[12] !== chk) throw new Error('The last digit should be ' + chk + ' for these numbers.');
  const d = text.slice(0, 12) + chk, par = EP[+d[0]]; let bits = '101';
  for (let i = 1; i <= 6; i++) bits += (par[i - 1] === 'L' ? EL : EG)[+d[i]];
  bits += '01010'; for (let i = 7; i <= 12; i++) bits += ER[+d[i]];
  return { bits: bits + '101', text: d };
}
function upca(text) {
  if (!/^\d+$/.test(text)) throw new Error('UPC-A uses digits only.');
  if (text.length !== 11 && text.length !== 12) throw new Error('Enter 11 digits (the check digit is added for you) or all 12 digits.');
  const chk = eanCheck('0' + text.slice(0, 11));
  if (text.length === 12 && +text[11] !== chk) throw new Error('The last digit should be ' + chk + ' for these numbers.');
  return { bits: ean13('0' + text.slice(0, 11) + chk).bits, text: text.slice(0, 11) + chk };
}
const BARCODES = { code128, code39, ean13, upca };

/* ---------- Secure random helpers ---------- */
const randInt = n => { const lim = Math.floor(0x100000000 / n) * n, a = new Uint32Array(1); do { crypto.getRandomValues(a); } while (a[0] >= lim); return a[0] % n; };
const pick = s => s[randInt(s.length)];
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = randInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const SETS = { lower: 'abcdefghijklmnopqrstuvwxyz', upper: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', digits: '0123456789', symbols: '!@#$%^&*()-_=+[]{};:,.?/~' };
const LOOK = /[Il1O0o|]/g;
function makePassword(len, opts) {
  const sets = Object.keys(SETS).filter(k => opts[k]).map(k => opts.noLook ? SETS[k].replace(LOOK, '') : SETS[k]);
  if (!sets.length) throw new Error('Choose at least one type of character.');
  if (len < sets.length) throw new Error('Length is too short for the selected types.');
  const pool = sets.join(''), out = sets.map(pick); while (out.length < len) out.push(pick(pool));
  return { value: shuffle(out).join(''), bits: len * Math.log2(pool.length) };
}
const strength = bits => bits < 40 ? ['Weak', 20, '#E0726F'] : bits < 60 ? ['Fair', 45, '#E0B15F'] : bits < 80 ? ['Good', 70, '#A9C76B'] : bits < 100 ? ['Strong', 88, '#7FD1AF'] : ['Excellent', 100, '#7FD1AF'];
function makeCodes(len, kind, count, group, noLook) {
  let cs = kind === 'digits' ? SETS.digits : kind === 'letters' ? SETS.upper : kind === 'hex' ? '0123456789ABCDEF' : SETS.upper + SETS.digits;
  if (noLook && kind !== 'hex') cs = cs.replace(LOOK, '');
  const list = [];
  for (let i = 0; i < count; i++) { let s = ''; for (let k = 0; k < len; k++) s += pick(cs); list.push(group > 0 ? s.replace(new RegExp('(.{' + group + '})(?=.)', 'g'), '$1-') : s); }
  return { list, bits: len * Math.log2(cs.length) };
}

const api = { qrEncode, BARCODES, makePassword, makeCodes, strength, C128, C39, ean13, eanCheck };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (typeof document === 'undefined') return;

/* ---------- Page wiring ---------- */
const $ = id => document.getElementById(id), esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const dl = (blob, name) => { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1500); };
const copy = async t => { try { await navigator.clipboard.writeText(t); return true; } catch { const x = document.createElement('textarea'); x.value = t; x.style.position = 'fixed'; x.style.opacity = '0'; document.body.appendChild(x); x.select(); let ok = false; try { ok = document.execCommand('copy'); } catch {} x.remove(); return ok; } };
const flash = (el, msg, bad) => { el.textContent = msg; el.className = 'msg ' + (bad ? 'err' : 'ok'); clearTimeout(el._t); if (!bad) el._t = setTimeout(() => { el.textContent = ''; }, 2500); };
const lum = hex => { const c = [1, 3, 5].map(i => parseInt(hex.substr(i, 2), 16) / 255).map(v => v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4)); return .2126 * c[0] + .7152 * c[1] + .0722 * c[2]; };
const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); };

// Tabs
const TABS = ['qr', 'password', 'code', 'barcode'];
const showTab = name => { if (!TABS.includes(name)) name = 'qr'; TABS.forEach(t => { const on = t === name; $('t-' + t).setAttribute('aria-selected', on); $('t-' + t).tabIndex = on ? 0 : -1; $('p-' + t).hidden = !on; }); };
TABS.forEach(t => { $('t-' + t).addEventListener('click', () => { history.replaceState(null, '', '#' + t); showTab(t); }); });
$('tabs').addEventListener('keydown', e => { const i = TABS.findIndex(t => $('t-' + t).getAttribute('aria-selected') === 'true'); if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { const n = TABS[(i + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length]; history.replaceState(null, '', '#' + n); showTab(n); $('t-' + n).focus(); } });
showTab(location.hash.slice(1)); addEventListener('hashchange', () => { if (TABS.includes(location.hash.slice(1))) showTab(location.hash.slice(1)); });

// QR code
const qrEsc = s => s.replace(/([\\;,:"])/g, '\\$1');
const qrContent = () => {
  const t = $('qt').value, v = id => $(id).value.trim();
  if (t === 'text') { let s = $('q-text').value.trim(); if (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(s) && !/^[a-z][a-z0-9+.-]*:/i.test(s)) s = 'https://' + s; return s; }
  if (t === 'wifi') { if (!v('q-ssid')) return ''; const sec = $('q-sec').value; return 'WIFI:T:' + (sec === 'nopass' ? 'nopass' : sec) + ';S:' + qrEsc($('q-ssid').value) + ';' + (sec === 'nopass' ? '' : 'P:' + qrEsc($('q-pass').value) + ';') + ($('q-hid').checked ? 'H:true;' : '') + ';'; }
  if (t === 'email') { if (!v('q-to')) return ''; const p = []; if (v('q-sub')) p.push('subject=' + encodeURIComponent($('q-sub').value.trim())); if ($('q-body').value.trim()) p.push('body=' + encodeURIComponent($('q-body').value.trim())); return 'mailto:' + v('q-to') + (p.length ? '?' + p.join('&') : ''); }
  if (t === 'phone') { const n = v('q-tel').replace(/[^\d+]/g, ''); return n ? 'tel:' + n : ''; }
  if (t === 'sms') { const n = v('q-sms').replace(/[^\d+]/g, ''); return n ? 'SMSTO:' + n + ':' + $('q-smsm').value.trim() : ''; }
  return '';
};
let qr = null;
const qrDraw = (canvas, size, fg, bg) => { const total = qr.size + 8, s = Math.max(1, Math.floor(size / total)), px = s * total; canvas.width = px; canvas.height = px; const x = canvas.getContext('2d'); x.fillStyle = bg; x.fillRect(0, 0, px, px); x.fillStyle = fg; for (let r = 0; r < qr.size; r++) for (let c = 0; c < qr.size; c++) if (qr.modules[r][c]) x.fillRect((c + 4) * s, (r + 4) * s, s, s); };
const qrSvg = (fg, bg) => { const total = qr.size + 8; let d = ''; for (let r = 0; r < qr.size; r++) for (let c = 0; c < qr.size; c++) if (qr.modules[r][c]) d += 'M' + (c + 4) + ' ' + (r + 4) + 'h1v1h-1z'; return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + total + ' ' + total + '" shape-rendering="crispEdges"><rect width="' + total + '" height="' + total + '" fill="' + bg + '"/><path d="' + d + '" fill="' + fg + '"/></svg>'; };
const qrRender = () => {
  const t = $('qt').value; document.querySelectorAll('[data-qt]').forEach(el => { el.hidden = el.dataset.qt !== t; });
  const content = qrContent(), msg = $('q-msg'), fg = $('q-fg').value, bg = $('q-bg').value; qr = null; $('q-dl').hidden = true;
  const low = contrast(fg, bg) < 3 || lum(fg) > lum(bg);
  $('q-warn').textContent = low ? 'Tip: scanners need a dark code on a light background. These colours may not scan well.' : '';
  if (!content) { $('q-canvas').hidden = true; $('q-ph').hidden = false; $('q-info').textContent = ''; msg.textContent = ''; return; }
  try { qr = qrEncode(content, $('q-ecl').value); } catch (e) { $('q-canvas').hidden = true; $('q-ph').hidden = false; flash(msg, e.message, true); return; }
  msg.textContent = ''; $('q-ph').hidden = true; $('q-canvas').hidden = false; qrDraw($('q-canvas'), 600, fg, bg); $('q-dl').hidden = false;
  $('q-info').textContent = 'Size: ' + qr.size + ' × ' + qr.size + ' modules (version ' + qr.version + '). Contents: ' + (content.length > 90 ? content.slice(0, 90) + '…' : content);
};
$('qr-form').addEventListener('input', qrRender); $('qr-form').addEventListener('change', qrRender);
$('q-png').addEventListener('click', () => { if (!qr) return; const c = document.createElement('canvas'); qrDraw(c, +$('q-size').value, $('q-fg').value, $('q-bg').value); c.toBlob(b => dl(b, 'qr-code.png'), 'image/png'); });
$('q-svg').addEventListener('click', () => { if (qr) dl(new Blob([qrSvg($('q-fg').value, $('q-bg').value)], { type: 'image/svg+xml' }), 'qr-code.svg'); });
qrRender();

// Password
const pwOpts = () => ({ lower: $('pw-lo').checked, upper: $('pw-up').checked, digits: $('pw-di').checked, symbols: $('pw-sy').checked, noLook: $('pw-nl').checked });
const pwGen = () => {
  const len = Math.max(4, Math.min(64, +$('pw-len').value || 16)); $('pw-len').value = len; $('pw-range').value = len;
  try { const r = makePassword(len, pwOpts()), s = strength(r.bits); $('pw-out').value = r.value; $('pw-bar').style.width = s[1] + '%'; $('pw-bar').style.background = s[2]; $('pw-lab').textContent = s[0] + ' · about ' + Math.round(r.bits) + ' bits'; $('pw-msg').textContent = ''; }
  catch (e) { $('pw-out').value = ''; $('pw-bar').style.width = '0'; $('pw-lab').textContent = ''; flash($('pw-msg'), e.message, true); }
};
$('pw-range').addEventListener('input', () => { $('pw-len').value = $('pw-range').value; pwGen(); });
$('pw-form').addEventListener('input', e => { if (e.target.id !== 'pw-range') pwGen(); });
$('pw-new').addEventListener('click', pwGen);
$('pw-copy').addEventListener('click', async () => { if ($('pw-out').value) flash($('pw-msg'), (await copy($('pw-out').value)) ? 'Copied.' : 'Could not copy. Select the text and copy it.', false); });
pwGen();

// Random code
const cdGen = () => {
  const len = Math.max(1, Math.min(64, +$('cd-len').value || 8)), cnt = Math.max(1, Math.min(50, +$('cd-cnt').value || 1)), grp = Math.max(0, Math.min(16, +$('cd-grp').value || 0));
  const r = makeCodes(len, $('cd-kind').value, cnt, grp, $('cd-nl').checked); $('cd-out').value = r.list.join('\n'); $('cd-out').rows = Math.min(10, Math.max(2, r.list.length)); $('cd-info').textContent = 'About ' + Math.round(r.bits) + ' bits of randomness per code.';
};
$('cd-form').addEventListener('input', cdGen); $('cd-new').addEventListener('click', cdGen);
$('cd-copy').addEventListener('click', async () => { if ($('cd-out').value) flash($('cd-msg'), (await copy($('cd-out').value)) ? 'Copied.' : 'Could not copy. Select the text and copy it.', false); });
cdGen();

// Barcode
let bc = null;
const bcGeom = () => { const mw = +$('b-mw').value, h = +$('b-h').value, showText = $('b-txt').checked, q = 10 * mw, w = bc.bits.length * mw + 2 * q, fs = Math.max(12, mw * 6), th = showText ? fs + 10 : 0; return { mw, h, q, w, fs, th, total: h + th + 12, showText }; };
const bcRuns = () => { const out = []; let i = 0; const b = bc.bits; while (i < b.length) { let j = i; while (j < b.length && b[j] === b[i]) j++; if (b[i] === '1') out.push([i, j - i]); i = j; } return out; };
const bcSvg = () => { const g = bcGeom(), fg = $('b-fg').value, bg = $('b-bg').value; let d = ''; bcRuns().forEach(([s, l]) => { d += 'M' + (g.q + s * g.mw) + ' 6h' + l * g.mw + 'v' + g.h + 'h-' + l * g.mw + 'z'; }); return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + g.w + ' ' + g.total + '" shape-rendering="crispEdges"><rect width="' + g.w + '" height="' + g.total + '" fill="' + bg + '"/><path d="' + d + '" fill="' + fg + '"/>' + (g.showText ? '<text x="' + g.w / 2 + '" y="' + (g.h + 6 + g.fs + 2) + '" text-anchor="middle" font-family="monospace" font-size="' + g.fs + '" letter-spacing="2" fill="' + fg + '">' + esc(bc.text) + '</text>' : '') + '</svg>'; };
const bcPng = () => { const g = bcGeom(), k = Math.max(1, Math.round(600 / g.w)), c = document.createElement('canvas'); c.width = g.w * k; c.height = g.total * k; const x = c.getContext('2d'); x.scale(k, k); x.fillStyle = $('b-bg').value; x.fillRect(0, 0, g.w, g.total); x.fillStyle = $('b-fg').value; bcRuns().forEach(([s, l]) => x.fillRect(g.q + s * g.mw, 6, l * g.mw, g.h)); if (g.showText) { x.font = g.fs + 'px monospace'; x.textAlign = 'center'; x.fillText(bc.text.split('').join('\u200A'), g.w / 2, g.h + 6 + g.fs + 2); } return c; };
const bcRender = () => {
  bc = null; $('b-dl').hidden = true; const f = $('b-fmt').value; let v = $('b-val').value;
  $('b-hint').textContent = { code128: 'Letters, numbers and common symbols.', code39: 'Capital letters, numbers, space and - . $ / + %', ean13: 'Retail style, 12 or 13 digits.', upca: 'Retail style (US/Canada), 11 or 12 digits.' }[f];
  if (!v) { $('b-out').innerHTML = ''; $('b-ph').hidden = false; $('b-msg').textContent = ''; return; }
  try { bc = BARCODES[f](f === 'code39' ? v.toUpperCase() : v); } catch (e) { $('b-out').innerHTML = ''; $('b-ph').hidden = false; flash($('b-msg'), e.message, true); return; }
  $('b-msg').textContent = ''; $('b-ph').hidden = true; $('b-out').innerHTML = bcSvg(); $('b-dl').hidden = false;
};
$('bc-form').addEventListener('input', bcRender); $('bc-form').addEventListener('change', bcRender);
$('b-png').addEventListener('click', () => { if (bc) bcPng().toBlob(b => dl(b, 'barcode.png'), 'image/png'); });
$('b-svg').addEventListener('click', () => { if (bc) dl(new Blob([bcSvg()], { type: 'image/svg+xml' }), 'barcode.svg'); });
bcRender();
})();