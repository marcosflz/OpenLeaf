// Zip mínimo e independiente de la app: comprueba que un .leaf lo lee cualquiera.
import { readFileSync, writeFileSync } from "node:fs";
import { crc32, inflateRawSync } from "node:zlib";

/** Archivos de un zip por nombre. */
export function readZip(path) {
  const data = readFileSync(path);
  const end = data.lastIndexOf(Buffer.from("PK\x05\x06", "latin1"));
  let at = data.readUInt32LE(end + 16);
  const files = {};
  for (let i = data.readUInt16LE(end + 10); i > 0; i--) {
    const [method, size] = [data.readUInt16LE(at + 10), data.readUInt32LE(at + 20)];
    const [name, extra, comment] = [28, 30, 32].map((offset) => data.readUInt16LE(at + offset));
    const local = data.readUInt32LE(at + 42);
    const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28);
    const packed = data.subarray(start, start + size);
    const key = data.subarray(at + 46, at + 46 + name).toString("utf8");
    files[key] = method === 8 ? inflateRawSync(packed) : packed;
    at += 46 + name + extra + comment;
  }
  return files;
}

/** Zip sin comprimir, como el que haría otro programa. */
export function writeZip(path, files) {
  const body = [];
  const index = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const [key, data] = [Buffer.from(name), Buffer.from(content)];
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(0x800, 2); // Nombres en UTF-8.
    common.writeUInt32LE(crc32(data), 10);
    common.writeUInt32LE(data.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(key.length, 22);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    body.push(Buffer.from("PK\x03\x04", "latin1"), common, key, data);
    index.push(Buffer.from("PK\x01\x02\x14\x00", "latin1"), common, tail, key);
    offset += 30 + key.length + data.length;
  }
  const directory = Buffer.concat(index);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", "latin1");
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  writeFileSync(path, Buffer.concat([...body, directory, end]));
}
