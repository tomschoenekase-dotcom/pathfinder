// Candidate inventory admission only. This does not authorize or run hosted SQL: the hosted
// release runner stays pinned to the reviewed 269-migration production endpoint until a separate
// release-270 runtime admission is reviewed and approved.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { assertRelease269Manifest, RELEASE269 } from './release269-migration-contract.mjs'

export const RELEASE270 = Object.freeze({
  migrationCount: 270,
  manifestHash: '0d9a83119d77d5118e6d73cad92ac586e4ad98b7cd83dc33ff976226b28b9d67',
  crlfManifestHash: 'e464cac417e909a01b3b68138e8c7c1519e1c7e9f4cbda025319041655deb36e',
  predecessorCount: RELEASE269.migrationCount,
  predecessorManifestHash: RELEASE269.manifestHash,
  // Additive columns only: the public table count is unchanged.
  publicTableCount: RELEASE269.publicTableCount,
  hostedApplicationAuthorized: false,
})
export const RELEASE270_SUFFIX = Object.freeze([
  Object.freeze({
    name: '20261204001000_guest_runtime_tier_and_effort',
    checksum: 'dcd01d88e0db2dd77bb48714e969527905a0dc30ae5e68ef3daacbbd83a3f2f6',
  }),
])

const hashRows = (names, checksums) =>
  createHash('sha256')
    .update(`${names.map((name) => `${name} ${checksums.get(name)}`).join('\n')}\n`)
    .digest('hex')

/** The exact reviewed 269 production inventory inside a 270 candidate. */
export function release269Prefix(manifest) {
  const names = manifest.names.slice(0, RELEASE270.predecessorCount)
  const subset = (map) => new Map(names.map((name) => [name, map?.get(name)]))
  return assertRelease269Manifest({
    ...manifest,
    names,
    checksums: subset(manifest.checksums),
    ledgerChecksums: subset(manifest.ledgerChecksums),
    crlfLedgerChecksums: subset(manifest.crlfLedgerChecksums),
    hash: hashRows(names, manifest.checksums),
  })
}

export function assertRelease270Manifest(manifest) {
  assert.equal(manifest.names.length, RELEASE270.migrationCount, 'release270-count-refused')
  assert.equal(new Set(manifest.names).size, RELEASE270.migrationCount, 'release270-duplicate-name')
  release269Prefix(manifest)
  for (const [index, row] of RELEASE270_SUFFIX.entries()) {
    const position = RELEASE270.predecessorCount + index
    assert.equal(manifest.names[position], row.name, 'release270-suffix-name-refused')
    assert.equal(manifest.checksums.get(row.name), row.checksum, 'release270-suffix-bytes-refused')
  }
  assert.equal(hashRows(manifest.names, manifest.checksums), RELEASE270.manifestHash)
  assert.equal(manifest.hash, RELEASE270.manifestHash, 'release270-manifest-refused')
  // Pin the canonical CRLF map too, so a forged raw-byte checksum map cannot admit a divergent ledger.
  assert.equal(
    hashRows(manifest.names, manifest.crlfLedgerChecksums),
    RELEASE270.crlfManifestHash,
    'release270-crlf-manifest-refused',
  )
  for (const name of manifest.names) {
    assert.ok(
      [manifest.checksums.get(name), manifest.crlfLedgerChecksums.get(name)].includes(
        manifest.ledgerChecksums?.get(name),
      ),
      'release270-raw-checksum-refused',
    )
  }
  return manifest
}
