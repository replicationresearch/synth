(function (root) {
  'use strict';

  var CRC_TABLE = (function () {
    var tbl = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) {
        c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      }
      tbl[n] = c >>> 0;
    }
    return tbl;
  })();

  function crc32(bytes) {
    var crc = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  function toUtf8Bytes(input) {
    if (input instanceof Uint8Array) return input;
    return new TextEncoder().encode(String(input == null ? '' : input));
  }

  function dosTimeDate(date) {
    var d = date || new Date();
    var year = Math.max(1980, d.getFullYear());
    var dosTime = ((d.getHours() & 0x1F) << 11) |
                  ((d.getMinutes() & 0x3F) << 5) |
                  ((d.getSeconds() >> 1) & 0x1F);
    var dosDate = (((year - 1980) & 0x7F) << 9) |
                  (((d.getMonth() + 1) & 0x0F) << 5) |
                  (d.getDate() & 0x1F);
    return { time: dosTime, date: dosDate };
  }

  /**
   * Build a valid PKZIP STORE (uncompressed) archive Uint8Array from
   * entries: [{ name: string, content: string | Uint8Array }].
   */
  function createZipBytes(entries, now) {
    var td = dosTimeDate(now);
    var localParts = [];
    var centralParts = [];
    var offset = 0;

    for (var i = 0; i < entries.length; i++) {
      var nameBytes = toUtf8Bytes(entries[i].name);
      var dataBytes = toUtf8Bytes(entries[i].content);
      var crc = crc32(dataBytes);
      var size = dataBytes.length;

      // Local file header (30 bytes + filename)
      var lh = new Uint8Array(30 + nameBytes.length);
      var lv = new DataView(lh.buffer);
      lv.setUint32(0, 0x04034b50, true);  // signature
      lv.setUint16(4, 20, true);          // version needed (2.0)
      lv.setUint16(6, 0x0800, true);      // UTF-8 filename flag
      lv.setUint16(8, 0, true);           // compression = STORE (0)
      lv.setUint16(10, td.time, true);
      lv.setUint16(12, td.date, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, size, true);       // compressed size
      lv.setUint32(22, size, true);       // uncompressed size
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);          // extra length
      lh.set(nameBytes, 30);

      // Central directory header (46 bytes + filename)
      var ch = new Uint8Array(46 + nameBytes.length);
      var cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true);  // signature
      cv.setUint16(4, 20, true);          // version made by
      cv.setUint16(6, 20, true);          // version needed
      cv.setUint16(8, 0x0800, true);      // UTF-8 flag
      cv.setUint16(10, 0, true);          // compression = STORE (0)
      cv.setUint16(12, td.time, true);
      cv.setUint16(14, td.date, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, size, true);
      cv.setUint32(24, size, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);          // extra len
      cv.setUint16(32, 0, true);          // comment len
      cv.setUint16(34, 0, true);          // disk start
      cv.setUint16(36, 0, true);          // internal attrs
      cv.setUint32(38, 0, true);          // external attrs
      cv.setUint32(42, offset, true);     // local header offset
      ch.set(nameBytes, 46);

      localParts.push(lh, dataBytes);
      centralParts.push(ch);
      offset += lh.length + dataBytes.length;
    }

    var centralSize = 0;
    for (var j = 0; j < centralParts.length; j++) centralSize += centralParts[j].length;

    // End of central directory record (22 bytes)
    var eocd = new Uint8Array(22);
    var ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    var totalLen = offset + centralSize + eocd.length;
    var out = new Uint8Array(totalLen);
    var pos = 0;
    for (var k = 0; k < localParts.length; k++) {
      out.set(localParts[k], pos);
      pos += localParts[k].length;
    }
    for (var m = 0; m < centralParts.length; m++) {
      out.set(centralParts[m], pos);
      pos += centralParts[m].length;
    }
    out.set(eocd, pos);
    return out;
  }

  var api = {
    crc32: crc32,
    createZipBytes: createZipBytes
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.R2Synth = root.R2Synth || {};
  root.R2Synth.Zip = api;
})(typeof window !== 'undefined' ? window : globalThis);
