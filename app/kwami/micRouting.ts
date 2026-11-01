// Keeps the microphone out of the speakers while it drives the Kwami blob.
//
// WHY. kwami 2.1.1 and 2.2.0 build one audio chain when the Avatar is created
// (KwamiAudio.initialize → rebuildAudioGraph): kwami's own <audio> element → filters →
// analyser → speakers. connectMediaStream() then plugs the mic into that same analyser, so
// in voice mode the panel played your own voice back through the speakers, a moment late.
// kwami fixed it upstream after 2.2.0 (9ce2ab5c, "keep the analyser off the speakers": the
// analyser is a tap, never a hop on the way out). Until Nexow runs a release with that fix,
// the panel cuts the analyser → speakers edge itself around connecting the mic.
//
// An AnalyserNode keeps analysing with nothing downstream (Web Audio pulls it
// automatically), so the blob still reacts to your voice. The panel never plays anything
// through kwami's <audio> element, so the edge carries nothing else. On a fixed kwami the
// edge is not there, disconnect throws, and this is a no-op.
//
// Pure (no `kwami`), so it is unit-tested directly.

export interface AnalyserLike {
  context: { destination: unknown }
  disconnect(destination: unknown): void
}

/** Cut `analyser → speakers` if that edge exists. True when one was cut. */
export function keepAnalyserOffSpeakers(analyser: AnalyserLike | null | undefined): boolean {
  if (!analyser) return false
  try {
    analyser.disconnect(analyser.context.destination)
    return true
  }
  catch {
    // InvalidAccessError: not connected to the speakers (a kwami with the upstream fix).
    return false
  }
}
