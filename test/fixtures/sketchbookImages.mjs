/* eslint-env node */
// Test pictures for the sketchbook tests, built in memory: a JPEG carrying a hand-assembled
// APP1 Exif segment (orientation 6 and a GPS IFD with latitude and longitude) and an XMP
// packet with a made-up name. Shared by test/my-sketchbook-images.test.mjs, the integration
// test and the UI verify script. Nothing here reads anything from outside.
import sharp from 'sharp';

export const solid = (width, height, channels = 3, background = { r: 200, g: 120, b: 40 }) =>
  sharp({ create: { width, height, channels, background } });

// ---- A JPEG with GPS EXIF, orientation 6 and an XMP packet, assembled by hand ----
export function exifSegment() {
  const entries = (list) => {
    const b = Buffer.alloc(2 + list.length * 12 + 4);
    b.writeUInt16BE(list.length, 0);
    list.forEach(([tag, type, count, value], i) => {
      const at = 2 + i * 12;
      b.writeUInt16BE(tag, at);
      b.writeUInt16BE(type, at + 2);
      b.writeUInt32BE(count, at + 4);
      if (type === 3) b.writeUInt16BE(value, at + 8);
      else if (type === 2 && typeof value === 'string') b.write(value, at + 8, 'latin1');
      else b.writeUInt32BE(value, at + 8);
    });
    return b;
  };
  const ifd0Offset = 8;
  const ifd0Size = 2 + 2 * 12 + 4;
  const gpsOffset = ifd0Offset + ifd0Size;
  const gpsSize = 2 + 4 * 12 + 4;
  const latOffset = gpsOffset + gpsSize;
  const lonOffset = latOffset + 24;
  const ifd0 = entries([[0x0112, 3, 1, 6], [0x8825, 4, 1, gpsOffset]]);
  const gps = entries([[0x0001, 2, 2, 'N\0'], [0x0002, 5, 3, latOffset], [0x0003, 2, 2, 'W\0'], [0x0004, 5, 3, lonOffset]]);
  const rationals = (d, m, s) => {
    const b = Buffer.alloc(24);
    [[d, 1], [m, 1], [s, 100]].forEach(([n, den], i) => { b.writeUInt32BE(n, i * 8); b.writeUInt32BE(den, i * 8 + 4); });
    return b;
  };
  const tiff = Buffer.concat([Buffer.from('MM\0\x2a\0\0\0\x08', 'latin1'), ifd0, gps, rationals(51, 30, 2600), rationals(0, 7, 3900)]);
  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const head = Buffer.alloc(4);
  head.writeUInt16BE(0xffe1, 0);
  head.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([head, payload]);
}
export function xmpSegment() {
  const payload = Buffer.concat([
    Buffer.from('http://ns.adobe.com/xap/1.0/\0', 'latin1'),
    Buffer.from('<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/" dc:creator="Kid Name"/></rdf:RDF></x:xmpmeta>', 'utf8'),
  ]);
  const head = Buffer.alloc(4);
  head.writeUInt16BE(0xffe1, 0);
  head.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([head, payload]);
}
export async function jpegWithGps(width = 400, height = 200) {
  const plain = await solid(width, height).jpeg().toBuffer();
  return Buffer.concat([plain.subarray(0, 2), exifSegment(), xmpSegment(), plain.subarray(2)]);
}
