function chunk(name: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.write(name, 0, "latin1");
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body, Buffer.alloc(body.length % 2)]);
}

/** A small WebP file, with `label` in it to tell it from another. */
export function webp(label = "picture"): Buffer {
  const body = Buffer.concat([
    Buffer.from("WEBP"),
    chunk("VP8L", Buffer.from([0x2f, 0, 0, 0, 0x10, 0x88, 0x88, 8, 0, 0])),
    chunk("META", Buffer.from(label)),
  ]);
  return Buffer.concat([chunk("RIFF", body).subarray(0, 8), body]);
}
