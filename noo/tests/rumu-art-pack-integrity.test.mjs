import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';

const manifest = JSON.parse(readFileSync(new URL('../РУМУ-КАДРЫ/art-pack-manifest.v1.json', import.meta.url), 'utf8'));
const root = new URL('../../', import.meta.url);
const file = (path) => new URL(path, root);
const gitBlobSha1 = (bytes) => createHash('sha1')
  .update(Buffer.concat([Buffer.from(`blob ${bytes.length}\0`), bytes]))
  .digest('hex');

test('art manifest has unique deliverables and valid reference links', () => {
  assert.equal(manifest.schema, 'rumu.art-pack-manifest');
  assert.equal(manifest.schema_version, '1.0.0');
  assert.equal(manifest.deliverables.length, 8);
  const ids = manifest.deliverables.map((item) => item.id);
  const outputs = manifest.deliverables.map((item) => item.output_path);
  assert.equal(new Set(ids).size, ids.length, 'deliverable IDs must be unique');
  assert.equal(new Set(outputs).size, outputs.length, 'output paths must be unique');
  const sourceIds = new Set(manifest.source_assets.map((item) => item.id));
  for (const item of manifest.deliverables) {
    for (const ref of item.input_refs) assert.ok(sourceIds.has(ref), `unknown source ref: ${ref}`);
  }
});

test('all eight source references exist and match their Git blob fingerprints', () => {
  for (const source of manifest.source_assets) {
    const sourceUrl = file(source.path);
    assert.ok(existsSync(sourceUrl), `missing source reference: ${source.path}`);
    const bytes = readFileSync(sourceUrl);
    assert.equal(gitBlobSha1(bytes), source.git_blob_sha1, `source reference changed: ${source.path}`);
    assert.equal(source.detected_media_type, 'image/jpeg');
    assert.equal(source.file_extension, 'png');
    assert.equal(source.extension_matches_content, false);
    assert.equal(bytes[0], 0xff, `unexpected media signature: ${source.path}`);
    assert.equal(bytes[1], 0xd8, `unexpected media signature: ${source.path}`);
    assert.equal(bytes[2], 0xff, `unexpected media signature: ${source.path}`);
  }
});

test('missing renders remain explicitly pending and cannot be mistaken for approved art', () => {
  assert.equal(manifest.status, 'INTEGRATED_PENDING_RENDER');
  assert.equal(manifest.approval_status, 'NOT_APPROVED');
  for (const item of manifest.deliverables) {
    assert.equal(item.status, 'PENDING_RENDER', `${item.id} needs a manifest status update after rendering`);
    assert.equal(item.render_sha256, null, `${item.id} must not claim a render hash before rendering`);
    assert.equal(item.approval_status, 'PENDING');
    assert.equal(item.qc_status, 'NOT_RUN');
    assert.ok(!existsSync(file(item.output_path)), `${item.id} output exists but manifest still says PENDING_RENDER`);
  }
});
