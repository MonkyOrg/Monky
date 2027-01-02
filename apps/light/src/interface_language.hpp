#pragma once

#include <array>
#include <string_view>

namespace monky::light {

// The interface languages a profile can choose, by the codes the full client
// uses. No choice follows the operating system.
inline constexpr std::array<std::string_view, 2> kInterfaceLanguages{"pt-BR", "en"};

inline constexpr bool knownInterfaceLanguage(std::string_view code) {
  for (const auto known : kInterfaceLanguages) {
    if (known == code) return true;
  }
  return false;
}

}  // namespace monky::light
