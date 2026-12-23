/**
 * Name-based UUIDs (RFC 9562 version 5). Rows that have a natural key (a preset
 * checklist item, a notification state) get the same id on every phone, so two
 * people creating the row offline end up editing one row.
 */
function sha1(bytes: number[]): number[] {
  const rotl = (x: number, n: number) => ((x << n) | (x >>> (32 - n))) >>> 0;
  const bitLen = bytes.length * 8;
  const msg = [...bytes, 0x80];
  while (msg.length % 64 !== 56) msg.push(0);
  for (const word of [Math.floor(bitLen / 2 ** 32), bitLen >>> 0]) for (let s = 24; s >= 0; s -= 8) msg.push((word >>> s) & 0xff);
  const h = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
  for (let off = 0; off < msg.length; off += 64) {
    const w: number[] = [];
    for (let i = 0; i < 16; i++) w.push(((msg[off + i * 4]! << 24) | (msg[off + i * 4 + 1]! << 16) | (msg[off + i * 4 + 2]! << 8) | msg[off + i * 4 + 3]!) >>> 0);
    for (let i = 16; i < 80; i++) w.push(rotl(w[i - 3]! ^ w[i - 8]! ^ w[i - 14]! ^ w[i - 16]!, 1));
    let [a, b, c, d, e] = h as [number, number, number, number, number];
    for (let i = 0; i < 80; i++) {
      const [f, k] =
        i < 20 ? [(b & c) | (~b & d), 0x5a827999] : i < 40 ? [b ^ c ^ d, 0x6ed9eba1] : i < 60 ? [(b & c) | (b & d) | (c & d), 0x8f1bbcdc] : [b ^ c ^ d, 0xca62c1d6];
      const t = (rotl(a, 5) + (f >>> 0) + e + k + w[i]!) >>> 0;
      [e, d, c, b, a] = [d, c, rotl(b, 30), a, t];
    }
    [a, b, c, d, e].forEach((v, i) => (h[i] = (h[i]! + v) >>> 0));
  }
  return h.flatMap((v) => [v >>> 24, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff]);
}

const utf8 = (s: string) => Array.from(encodeURIComponent(s).replace(/%([0-9A-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))), (c) => c.charCodeAt(0));

export function uuidV5(name: string, namespace: string): string {
  const ns = namespace.replace(/-/g, "").match(/../g)!.map((h) => parseInt(h, 16));
  if (ns.length !== 16) throw new RangeError("namespace must be a UUID");
  const b = sha1([...ns, ...utf8(name)]).slice(0, 16);
  b[6] = (b[6]! & 0x0f) | 0x50;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const hex = b.map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
