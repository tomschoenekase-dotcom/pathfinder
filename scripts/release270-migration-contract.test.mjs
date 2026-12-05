import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { readMigrationManifest } from './run-staging-migration-predeploy.mjs'
import { assertRelease269Manifest, RELEASE269 } from './lib/release269-migration-contract.mjs'
import {
  assertRelease270Manifest,
  release269Prefix,
  RELEASE270,
  RELEASE270_SUFFIX,
} from './lib/release270-migration-contract.mjs'

const manifest = await readMigrationManifest(
  fileURLToPath(new URL('../packages/db/prisma', import.meta.url)),
)
const copy = () => ({
  ...manifest,
  names: [...manifest.names],
  checksums: new Map(manifest.checksums),
  ledgerChecksums: new Map(manifest.ledgerChecksums),
  crlfLedgerChecksums: new Map(manifest.crlfLedgerChecksums),
})

test('candidate270 is the exact reviewed 269 production inventory plus one pinned migration', () => {
  assert.equal(assertRelease270Manifest(manifest), manifest)
  const prefix = release269Prefix(manifest)
  assert.equal(prefix.names.length, RELEASE269.migrationCount)
  assert.equal(prefix.hash, RELEASE269.manifestHash)
  assert.equal(RELEASE270.predecessorManifestHash, RELEASE269.manifestHash)
  assert.deepEqual(
    manifest.names.slice(RELEASE269.migrationCount),
    RELEASE270_SUFFIX.map((row) => row.name),
  )
  assert.equal(RELEASE270.hostedApplicationAuthorized, false)
})

test('the frozen release-269 runner contract still refuses the 270 inventory', () => {
  assert.throws(() => assertRelease269Manifest(manifest), /release269-count-refused/u)
})

test('changed suffix bytes, a changed prefix, reordering and extra migrations fail closed', () => {
  const suffix = RELEASE270_SUFFIX[0].name
  const bytes = copy()
  bytes.checksums.set(suffix, 'f'.repeat(64))
  assert.throws(() => assertRelease270Manifest(bytes))

  const prefix = copy()
  prefix.checksums.set(prefix.names[10], 'f'.repeat(64))
  assert.throws(() => assertRelease270Manifest(prefix))

  const reordered = copy()
  ;[reordered.names[268], reordered.names[269]] = [reordered.names[269], reordered.names[268]]
  assert.throws(() => assertRelease270Manifest(reordered))

  const extra = copy()
  extra.names.push('20261205000000_unreviewed')
  assert.throws(() => assertRelease270Manifest(extra), /release270-count-refused/u)
})

test('a forged raw ledger checksum cannot admit divergent bytes', () => {
  const forged = copy()
  forged.ledgerChecksums.set(RELEASE270_SUFFIX[0].name, 'e'.repeat(64))
  assert.throws(() => assertRelease270Manifest(forged), /release270-raw-checksum-refused/u)
})
