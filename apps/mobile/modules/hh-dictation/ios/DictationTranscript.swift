import Foundation

/// One recognition request can yield several utterances, even without isFinal.
/// Only the active hypothesis may be revised. The caller owns sealed text.
struct DictationTranscript {
  private(set) var latest = ""
  private var sealed = ""
  private var start: TimeInterval?
  private var end: TimeInterval?

  private func key(_ text: String) -> String {
    text.filter { !$0.isPunctuation && !$0.isWhitespace }.lowercased()
  }

  /// Ignore punctuation changes when matching previously emitted words, but
  /// keep the recognizer's original casing and punctuation in the result.
  private func split(_ text: String, after count: Int) -> (prefix: String, tail: String) {
    var remaining = count
    let tail = text.drop { character in
      if character.isWhitespace || character.isPunctuation { return true }
      guard remaining > 0 else { return false }
      remaining -= 1
      return true
    }
    return (String(text[..<tail.startIndex]).trimmingCharacters(in: .whitespaces), String(tail))
  }

  /// Returns the part to emit as a segment *before* publishing the new latest.
  mutating func update(_ text: String, start first: TimeInterval?, end last: TimeInterval?) -> String? {
    var next = text.trimmingCharacters(in: .whitespacesAndNewlines)
    var incoming = key(next)
    guard !incoming.isEmpty else { return nil }
    let previous = key(latest)
    // Speech may replace provisional 0...0.011s word offsets with real
    // timestamps for the *same* sentence. Only trust a plausible old span.
    let advanced = if let start, let end, let first {
      end - start >= max(0.2, Double(previous.count) * 0.025) && first >= end - 0.08
    } else { false }

    // Some final callbacks replay the whole request after a partial reset.
    if !advanced && !sealed.isEmpty && incoming.hasPrefix(sealed) {
      next = split(next, after: sealed.count).tail
      incoming = key(next)
      guard !incoming.isEmpty else { return nil }
    }

    var segment: String?
    if !previous.isEmpty && !advanced && incoming != previous && previous.hasPrefix(incoming) {
      // Ignore large retractions, including a short final. A timed correction
      // can still trim a stray syllable from the active sentence.
      guard incoming.count >= 4, previous.count - incoming.count <= 2,
            let end, let last, last > end + 0.25 else { return nil }
    }
    if !previous.isEmpty && (advanced || !incoming.hasPrefix(previous)) {
      let rewound = (last.map { $0 + 0.35 < (end ?? 0) } ?? false)
        || (first.map { $0 + 0.25 < (start ?? 0) } ?? false)
      let common = previous.commonPrefix(with: incoming).count
      let lostPrefix = common == 0 || (common == 1 && previous.count >= 3)
      let shortened = incoming.count * 2 < previous.count
      let established = previous.count >= 4 || (previous.count >= 2 && previous.contains { !$0.isASCII })
      // Timestamps can be zero for partial results. Fall back to the text,
      // while allowing ordinary corrections to the last word or punctuation.
      if advanced || rewound || (established && (lostPrefix || shortened)) {
        if !advanced && previous.hasSuffix(incoming) { return nil }
        var fixed = latest
        if !advanced {
          // A sliding recognition window may repeat the end of the old one.
          for length in stride(from: min(48, previous.count, incoming.count), through: 2, by: -1)
          where previous.suffix(length) == incoming.prefix(length) {
            fixed = split(latest, after: previous.count - length).prefix
            break
          }
        }
        segment = fixed
        sealed += key(fixed)
      }
    }
    latest = next
    start = first
    end = last
    return segment
  }
}
