/* ZIP の読み書き。書き出しは無圧縮（どの展開ツールでも読める）。読み込みは無圧縮と deflate。 */
const Zip = (function () {
  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      table[i] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  function u16(n) {
    const b = new Uint8Array(2);
    new DataView(b.buffer).setUint16(0, n & 0xffff, true);
    return b;
  }

  function u32(n) {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, n >>> 0, true);
    return b;
  }

  function concat(parts) {
    let len = 0;
    for (const part of parts) len += part.length;
    const out = new Uint8Array(len);
    let offset = 0;
    for (const part of parts) {
      out.set(part, offset);
      offset += part.length;
    }
    return out;
  }

  function dosDateTime(date) {
    let year = date.getFullYear();
    if (year < 1980) year = 1980;
    if (year > 2107) year = 2107;
    const time = ((date.getHours() & 31) << 11) | ((date.getMinutes() & 63) << 5) | (Math.floor(date.getSeconds() / 2) & 31);
    const day = (((year - 1980) & 127) << 9) | (((date.getMonth() + 1) & 15) << 5) | (date.getDate() & 31);
    return { time, day };
  }

  async function deflateRaw(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function inflateRaw(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function pack(files) {
    const enc = new TextEncoder();
    const dos = dosDateTime(new Date());
    const locals = [];
    const centrals = [];
    let offset = 0;

    for (const file of files) {
      const nameBytes = enc.encode(file.name);
      const flags = /[^\u0000-\u007f]/.test(file.name) ? 0x0800 : 0;
      const raw = file.data instanceof Uint8Array ? file.data : new Uint8Array(file.data);
      let method = 0;
      let stored = raw;
      if (raw.length > 64 && typeof CompressionStream !== "undefined") {
        try {
          const compressed = await deflateRaw(raw);
          if (compressed.length + 32 < raw.length) {
            method = 8;
            stored = compressed;
          }
        } catch (err) {
          method = 0;
          stored = raw;
        }
      }
      const crc = crc32(raw);
      const local = concat([
        u32(0x04034b50),
        u16(20),
        u16(flags),
        u16(method),
        u16(dos.time),
        u16(dos.day),
        u32(crc),
        u32(stored.length),
        u32(raw.length),
        u16(nameBytes.length),
        u16(0),
        nameBytes,
        stored
      ]);
      const central = concat([
        u32(0x02014b50),
        u16(20),
        u16(20),
        u16(flags),
        u16(method),
        u16(dos.time),
        u16(dos.day),
        u32(crc),
        u32(stored.length),
        u32(raw.length),
        u16(nameBytes.length),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u32(0),
        u32(offset),
        nameBytes
      ]);
      locals.push(local);
      centrals.push(central);
      offset += local.length;
    }

    const centralDir = concat(centrals);
    const eocd = concat([
      u32(0x06054b50),
      u16(0),
      u16(0),
      u16(files.length),
      u16(files.length),
      u32(centralDir.length),
      u32(offset),
      u16(0)
    ]);
    return concat(locals.concat([centralDir, eocd]));
  }

  async function unpack(input) {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.length < 22) throw new Error("ZIPではありません");

    let eocd = -1;
    const min = Math.max(0, bytes.length - (22 + 0xffff));
    for (let i = bytes.length - 22; i >= min; i--) {
      if (view.getUint32(i, true) !== 0x06054b50) continue;
      const commentLen = view.getUint16(i + 20, true);
      if (i + 22 + commentLen === bytes.length) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new Error("ZIPではありません");

    const count = view.getUint16(eocd + 10, true);
    const cdOffset = view.getUint32(eocd + 16, true);
    if (count === 0xffff || cdOffset === 0xffffffff) throw new Error("このZIPは読み込めません");

    const files = [];
    let cursor = cdOffset;
    for (let n = 0; n < count; n++) {
      if (cursor + 46 > bytes.length || view.getUint32(cursor, true) !== 0x02014b50) {
        throw new Error("壊れたZIPです");
      }
      const method = view.getUint16(cursor + 10, true);
      const compSize = view.getUint32(cursor + 20, true);
      const nameLen = view.getUint16(cursor + 28, true);
      const extraLen = view.getUint16(cursor + 30, true);
      const commentLen = view.getUint16(cursor + 32, true);
      const localOffset = view.getUint32(cursor + 42, true);
      const flags = view.getUint16(cursor + 8, true);
      const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameLen);
      const name = new TextDecoder(flags & 0x800 ? "utf-8" : "utf-8").decode(nameBytes);

      if (!name.endsWith("/")) {
        if (localOffset + 30 > bytes.length) throw new Error("壊れたZIPです");
        const localNameLen = view.getUint16(localOffset + 26, true);
        const localExtraLen = view.getUint16(localOffset + 28, true);
        const dataStart = localOffset + 30 + localNameLen + localExtraLen;
        if (dataStart + compSize > bytes.length) throw new Error("壊れたZIPです");
        const compressed = bytes.subarray(dataStart, dataStart + compSize);
        let data;
        if (method === 0) data = new Uint8Array(compressed);
        else if (method === 8) {
          if (typeof DecompressionStream === "undefined") throw new Error("このブラウザでは圧縮ZIPを読めません。Edge か Chrome で開いてください");
          try {
            data = await inflateRaw(compressed);
          } catch (err) {
            throw new Error("ZIPの展開に失敗しました");
          }
        } else {
          throw new Error("未対応のZIP圧縮です");
        }
        files.push({ name: name, data: data });
      }
      cursor += 46 + nameLen + extraLen + commentLen;
    }
    return files;
  }

  function selfCheck() {
    return crc32(new TextEncoder().encode("123456789")) === 0xcbf43926;
  }

  return { pack: pack, unpack: unpack, crc32: crc32, selfCheck: selfCheck };
})();
