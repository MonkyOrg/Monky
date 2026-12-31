/**
 * Keeps only the most prominent person of a mask: the largest connected region, normally whoever is closest to
 * the camera. The current person keeps the focus while still comparable in size, so it does not jump between
 * people of similar areas. The same rule as the desktop's `ProminentPersonTracker`.
 */
struct ProminentPerson {
  private static let edgeCells = 2
  private static let keepRatio = 0.6

  private var width = 0
  private var height = 0
  private var labels: [Int32] = []
  private var stack: [Int] = []
  /** The person chosen in the previous frame; empty while there is none. */
  private var selected: [Bool] = []

  mutating func reset() {
    selected = []
  }

  /** Clears the other people from `confidence`; a cell belongs to someone above `person`. */
  mutating func keep(in confidence: inout [UInt8], width: Int, height: Int, person: Double) {
    if width != self.width || height != self.height {
      self.width = width
      self.height = height
      selected = []
    }
    let areas = label(confidence, person: UInt8(min(255, max(0, person * 255))))
    guard let largest = areas.indices.max(by: { areas[$0] < areas[$1] }) else {
      // Nobody is clearly present: leave the faint mask untouched rather than guessing.
      selected = []
      return
    }
    var chosen = largest
    if let kept = kept(among: areas), Double(areas[kept]) >= Double(areas[largest]) * Self.keepRatio { chosen = kept }
    let wanted = Int32(chosen + 1)
    selected = labels.map { $0 == wanted }
    for index in confidence.indices where !selected[index] && confidence[index] != 0 {
      // The margin never reaches into another person.
      if labels[index] != 0 || !nearSelected(index) { confidence[index] = 0 }
    }
  }

  /** The region that most overlaps the person chosen in the previous frame. */
  private func kept(among areas: [Int]) -> Int? {
    guard !selected.isEmpty else { return nil }
    var overlap = [Int](repeating: 0, count: areas.count)
    for index in labels.indices where selected[index] && labels[index] != 0 { overlap[Int(labels[index]) - 1] += 1 }
    guard let best = overlap.indices.max(by: { overlap[$0] < overlap[$1] }), overlap[best] > 0 else { return nil }
    return best
  }

  /** The margin that keeps soft hair and edges from being clipped. */
  private func nearSelected(_ index: Int) -> Bool {
    let x = index % width
    let y = index / width
    for row in max(0, y - Self.edgeCells)...min(height - 1, y + Self.edgeCells) {
      for column in max(0, x - Self.edgeCells)...min(width - 1, x + Self.edgeCells) where selected[row * width + column] {
        return true
      }
    }
    return false
  }

  /** Numbers the 4-connected regions from 1; region n has the area at n - 1. */
  private mutating func label(_ confidence: [UInt8], person: UInt8) -> [Int] {
    labels = [Int32](repeating: 0, count: width * height)
    var areas: [Int] = []
    for start in labels.indices {
      let label = Int32(areas.count + 1)
      visit(start, label, confidence, person)
      var area = 0
      while let index = stack.popLast() {
        area += 1
        let x = index % width
        if x > 0 { visit(index - 1, label, confidence, person) }
        if x < width - 1 { visit(index + 1, label, confidence, person) }
        if index >= width { visit(index - width, label, confidence, person) }
        if index < labels.count - width { visit(index + width, label, confidence, person) }
      }
      if area > 0 { areas.append(area) }
    }
    return areas
  }

  private mutating func visit(_ index: Int, _ label: Int32, _ confidence: [UInt8], _ person: UInt8) {
    guard labels[index] == 0, confidence[index] > person else { return }
    labels[index] = label
    stack.append(index)
  }
}
