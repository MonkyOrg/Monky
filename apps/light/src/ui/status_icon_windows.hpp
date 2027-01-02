#pragma once

#include "platform/utf8.hpp"  // Defines NOMINMAX and WIN32_LEAN_AND_MEAN before <windows.h>.

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <vector>

namespace monky::light::ui {

// The product palette, matching the accent, success and danger tokens of the
// full client so both editions report the same states with the same colours.
inline constexpr std::uint32_t kIdle = 0x5865F2;
inline constexpr std::uint32_t kInCall = 0x23A55A;
// Lighter than the call colour, so speaking reads as the same state, active.
inline constexpr std::uint32_t kSpeaking = 0x57F287;
inline constexpr std::uint32_t kSilenced = 0xF23F43;
inline constexpr std::uint32_t kOffline = 0x8A8A8A;

// The state is drawn here, as a plain dot. GDI has no antialiasing, hence the
// manual supersampling.
// A square marks a place, a dot a person or the client itself.
inline HICON drawIcon(std::uint32_t colour, bool slashed, bool square = false) {
  const auto size = std::max(16, GetSystemMetrics(SM_CXSMICON));
  BITMAPV5HEADER header{};
  header.bV5Size = sizeof(header);
  header.bV5Width = size;
  header.bV5Height = -size;  // Top-down, so the row index is the y coordinate.
  header.bV5Planes = 1;
  header.bV5BitCount = 32;
  header.bV5Compression = BI_BITFIELDS;
  header.bV5RedMask = 0x00FF0000;
  header.bV5GreenMask = 0x0000FF00;
  header.bV5BlueMask = 0x000000FF;
  header.bV5AlphaMask = 0xFF000000;
  void* bits = nullptr;
  const auto screen = GetDC(nullptr);
  const auto bitmap = CreateDIBSection(screen, reinterpret_cast<const BITMAPINFO*>(&header),
                                       DIB_RGB_COLORS, &bits, nullptr, 0);
  if (screen) ReleaseDC(nullptr, screen);
  if (!bitmap || !bits) {
    if (bitmap) DeleteObject(bitmap);
    return nullptr;
  }
  auto* pixels = static_cast<std::uint32_t*>(bits);
  const auto extent = static_cast<double>(size);
  const auto centre = extent / 2.0;
  const auto radius = extent * 0.44;
  const auto thickness = extent * 0.08;
  constexpr int kSamples = 4;
  constexpr auto kTotal = static_cast<double>(kSamples * kSamples);
  for (int y = 0; y < size; ++y) {
    for (int x = 0; x < size; ++x) {
      int inside = 0;
      int slash = 0;
      for (int row = 0; row < kSamples; ++row) {
        for (int column = 0; column < kSamples; ++column) {
          const auto dx = x + (column + 0.5) / kSamples - centre;
          const auto dy = y + (row + 0.5) / kSamples - centre;
          if (square ? std::max(std::abs(dx), std::abs(dy)) > radius * 0.7 : dx * dx + dy * dy > radius * radius) continue;
          ++inside;
          // The bar is the diagonal through the centre, clipped to the dot.
          if (std::abs(dx - dy) / std::sqrt(2.0) <= thickness) ++slash;
        }
      }
      const auto coverage = inside / kTotal;
      const auto bar = slashed ? slash / kTotal : 0.0;
      // Premultiplied alpha: a 32-bit icon is composited, not masked.
      const auto channel = [&](unsigned shift) {
        const auto base = static_cast<double>((colour >> shift) & 0xFFu);
        const auto lightened = base + (255.0 - base) * (coverage > 0.0 ? bar / coverage : 0.0);
        return static_cast<std::uint32_t>(std::clamp(lightened, 0.0, 255.0) * coverage + 0.5) & 0xFFu;
      };
      const auto alpha = static_cast<std::uint32_t>(coverage * 255.0 + 0.5) & 0xFFu;
      pixels[static_cast<std::size_t>(y) * static_cast<std::size_t>(size) +
             static_cast<std::size_t>(x)] =
          (alpha << 24) | (channel(16) << 16) | (channel(8) << 8) | channel(0);
    }
  }
  // Windows ignores the mask of a 32-bit icon but still requires one.
  const auto stride = (static_cast<std::size_t>(size) + 15) / 16 * 2;
  const std::vector<std::uint8_t> empty(stride * static_cast<std::size_t>(size), 0);
  const auto mask = CreateBitmap(size, size, 1, 1, empty.data());
  HICON result = nullptr;
  if (mask) {
    ICONINFO info{};
    info.fIcon = TRUE;
    info.hbmColor = bitmap;
    info.hbmMask = mask;
    result = CreateIconIndirect(&info);
    DeleteObject(mask);
  }
  DeleteObject(bitmap);
  return result;
}

}  // namespace monky::light::ui
