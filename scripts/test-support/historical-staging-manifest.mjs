import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EXPECTED, assertFrozenManifest } from '../run-staging-migration-predeploy.mjs'
import { assertRelease269Manifest } from '../lib/release269-migration-contract.mjs'
import {
  assertRelease270Manifest,
  release269Prefix,
} from '../lib/release270-migration-contract.mjs'

/**
 * The reviewed 269-migration production inventory, taken from the exact 270 local candidate.
 * Tests of the frozen release-269 contract and runner use this, never the raw local inventory.
 */
export function release269CandidateFixture(current) {
  return release269Prefix(assertRelease270Manifest(current))
}

// This is a test fixture for the previously approved staging endpoint, not a
// deployment admission. Production must still reject the pending local suffix.
export const PENDING_LOCAL_EVENT = {
  name: '20261022001000_deterministic_event_search_projection',
  checksum: '2089bc647ea8982fbebd2d874c60aa3fa014050a3d5bbddd7147fd632e1f6cf4',
}
/** Takes the raw local inventory (the exact 270 candidate) and returns the frozen 267 staging one. */
export function historicalStagingFixture(local) {
  const current = assertRelease269Manifest(release269CandidateFixture(local))
  assert.equal(current.names[EXPECTED.migrationCount], PENDING_LOCAL_EVENT.name)
  assert.equal(current.checksums.get(PENDING_LOCAL_EVENT.name), PENDING_LOCAL_EVENT.checksum)
  const names = current.names.slice(0, EXPECTED.migrationCount)
  const subset = (map) => new Map(names.map((name) => [name, map.get(name)]))
  const historical = {
    names,
    checksums: subset(current.checksums),
    ledgerChecksums: subset(current.ledgerChecksums),
    crlfLedgerChecksums: subset(current.crlfLedgerChecksums),
    hash: createHash('sha256')
      .update(`${names.map((name) => `${name} ${current.checksums.get(name)}`).join('\n')}\n`)
      .digest('hex'),
  }
  assertFrozenManifest(historical)
  for (const name of names) {
    const normalized = historical.checksums.get(name)
    const crlf = historical.crlfLedgerChecksums.get(name)
    assert.match(normalized, /^[a-f0-9]{64}$/u)
    assert.match(crlf, /^[a-f0-9]{64}$/u)
    assert.ok([normalized, crlf].includes(historical.ledgerChecksums.get(name)))
  }
  return historical
}
