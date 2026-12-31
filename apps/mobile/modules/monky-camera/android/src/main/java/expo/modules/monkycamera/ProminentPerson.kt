package expo.modules.monkycamera

/**
 * Keeps only the most prominent person of a mask: the largest connected region, normally whoever is closest to
 * the camera. The current person keeps the focus while still comparable in size, so it does not jump between
 * people of similar areas. The same rule as the desktop's `ProminentPersonTracker`.
 */
internal class ProminentPerson {
  private var width = 0
  private var height = 0
  private var labels = IntArray(0)
  private var stack = IntArray(0)
  private var top = 0
  private var selected = BooleanArray(0)
  private var hasSelection = false

  fun reset() {
    hasSelection = false
  }

  /** Clears the other people from `confidence`; a cell belongs to someone above `person`. */
  fun keepIn(confidence: ByteArray, width: Int, height: Int, person: Float) {
    if (width != this.width || height != this.height) {
      this.width = width
      this.height = height
      labels = IntArray(width * height)
      stack = IntArray(width * height)
      selected = BooleanArray(width * height)
      hasSelection = false
    }
    val areas = label(confidence, (person * 255).toInt())
    if (areas.isEmpty()) {
      // Nobody is clearly present: leave the faint mask untouched rather than guessing.
      hasSelection = false
      return
    }
    val largest = areas.indices.maxByOrNull { areas[it] } ?: 0
    val chosen = (kept(areas)?.takeIf { areas[it] >= areas[largest] * KEEP_RATIO } ?: largest) + 1
    for (index in labels.indices) selected[index] = labels[index] == chosen
    hasSelection = true
    for (index in confidence.indices) {
      if (selected[index] || confidence[index].toInt() == 0) continue
      // The margin never reaches into another person.
      if (labels[index] != 0 || !nearSelected(index)) confidence[index] = 0
    }
  }

  /** The region that most overlaps the person chosen in the previous frame. */
  private fun kept(areas: List<Int>): Int? {
    if (!hasSelection) return null
    val overlap = IntArray(areas.size)
    for (index in labels.indices) if (selected[index] && labels[index] != 0) overlap[labels[index] - 1]++
    return overlap.indices.maxByOrNull { overlap[it] }?.takeIf { overlap[it] > 0 }
  }

  /** The margin that keeps soft hair and edges from being clipped. */
  private fun nearSelected(index: Int): Boolean {
    val x = index % width
    val y = index / width
    for (row in maxOf(0, y - EDGE_CELLS)..minOf(height - 1, y + EDGE_CELLS)) {
      for (column in maxOf(0, x - EDGE_CELLS)..minOf(width - 1, x + EDGE_CELLS)) {
        if (selected[row * width + column]) return true
      }
    }
    return false
  }

  /** Numbers the 4-connected regions from 1; region n has the area at n - 1. */
  private fun label(confidence: ByteArray, person: Int): List<Int> {
    labels.fill(0)
    val areas = mutableListOf<Int>()
    for (start in labels.indices) {
      val label = areas.size + 1
      top = 0
      visit(start, label, confidence, person)
      var area = 0
      while (top > 0) {
        val index = stack[--top]
        area++
        val x = index % width
        if (x > 0) visit(index - 1, label, confidence, person)
        if (x < width - 1) visit(index + 1, label, confidence, person)
        if (index >= width) visit(index - width, label, confidence, person)
        if (index < labels.size - width) visit(index + width, label, confidence, person)
      }
      if (area > 0) areas.add(area)
    }
    return areas
  }

  private fun visit(index: Int, label: Int, confidence: ByteArray, person: Int) {
    if (labels[index] != 0 || (confidence[index].toInt() and 0xff) <= person) return
    labels[index] = label
    stack[top++] = index
  }

  private companion object {
    const val EDGE_CELLS = 2
    const val KEEP_RATIO = 0.6f
  }
}
