import assert from 'node:assert/strict';

// Exercise the packaged dependencies (including both local WASM modules) using
// the installed MCP executable. Keep checks usable for older, text-only builds.
export async function smokeImage(client, id, unit) {
  const result = await client.callTool({name:'read_document_image', arguments:{id, page:1}});
  assert.notEqual(result.isError, true, result.content[0].text);
  const [description, image] = result.content;
  const info = JSON.parse(description.text);
  assert.equal(info.unit, unit);
  assert.equal(info.page, 1);
  assert.equal(info.temporaryFileCreated, false);
  assert.equal(image.type, 'image');
  assert.equal(image.mimeType, 'image/png');
  const png = Buffer.from(image.data, 'base64');
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(png.readUInt32BE(16), info.width);
  assert.equal(png.readUInt32BE(20), info.height);
}
