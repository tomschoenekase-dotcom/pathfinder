import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SUPPORTED_CHAT_LANGUAGE_LABELS } from '@pathfinder/contracts/chat-languages'

import { VoiceControlPanel } from './VoiceControl'
import { getVisitorLandmarkCopy } from './visitor-ui-copy'
import { getVisitorVoiceCopy } from './visitor-voice-copy'

function leaves(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  return Object.values(value as Record<string, unknown>).flatMap(leaves)
}

describe('visitor voice copy', () => {
  beforeEach(() => {
    cleanup()
    vi.stubGlobal('React', React)
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('fills every voice and landmark string in every language', () => {
    const english = leaves(getVisitorVoiceCopy('English'))
    for (const language of SUPPORTED_CHAT_LANGUAGE_LABELS) {
      const strings = leaves(getVisitorVoiceCopy(language))
      expect(strings).toHaveLength(english.length)
      expect(strings.every((text) => text.trim().length > 0)).toBe(true)
      expect(leaves(getVisitorLandmarkCopy(language)).every((text) => text.trim())).toBe(true)
      // Only names that read the same in both languages may match English.
      if (language !== 'English') {
        const shared = strings.filter((text, index) => text === english[index])
        expect(shared.filter((text) => text !== 'Guide')).toEqual([])
      }
    }
  })

  it('renders the voice panel, its error and the transcript in the visitor language', () => {
    render(
      <VoiceControlPanel
        state="error"
        disabled={false}
        error="denied"
        language="Español"
        transcript={[
          { speaker: 'VISITOR', text: '¿Dónde está la cafetería?' },
          { speaker: 'ASSISTANT', text: 'En la planta baja.', delivery: 'INTERRUPTED' },
        ]}
        onStart={() => undefined}
        onEnd={() => undefined}
      />,
    )
    const copy = getVisitorVoiceCopy('Español')
    expect(screen.getByRole('button', { name: copy.retry })).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toBe(copy.errors.denied)
    expect(screen.getByText(copy.unavailable)).toBeTruthy()
    expect(screen.getByText(copy.lineInterrupted)).toBeTruthy()
    expect(screen.getByText(`${copy.guide}:`)).toBeTruthy()
    expect(screen.queryByText(/voice/iu)).toBeNull()
  })
})
