#pragma once

#include <json.hpp>

#include <charconv>
#include <compare>
#include <cstddef>
#include <optional>
#include <string>
#include <string_view>

namespace monky::light {

// The newest releases of Monky, which carry the Light's installer. Ten cover the
// stable versions in between, which do not.
inline constexpr char kReleasesUrl[] = "https://api.github.com/repos/MonkyOrg/Monky/releases?per_page=10";
// Ten releases take about 500 KB; anything far beyond that is not the list.
inline constexpr std::size_t kMaxReleasesBytes = 4 * 1024 * 1024;

// A version as Monky publishes them, 1.2.3 or 1.2.3-beta. Comparing two of them
// says which one is newer: a beta comes before the version it prepares.
struct ReleaseVersion {
  int major = 0;
  int minor = 0;
  int patch = 0;
  bool stable = true;

  auto operator<=>(const ReleaseVersion&) const = default;

  // Nothing for any other text, which then can neither be offered nor reach a link.
  static std::optional<ReleaseVersion> parse(std::string_view text) {
    ReleaseVersion result;
    constexpr std::string_view beta = "-beta";
    if (text.ends_with(beta)) {
      result.stable = false;
      text.remove_suffix(beta.size());
    }
    for (auto* number : {&result.major, &result.minor, &result.patch}) {
      if (number != &result.major) {
        if (!text.starts_with('.')) return std::nullopt;
        text.remove_prefix(1);
      }
      if (text.empty() || text.front() < '0' || text.front() > '9') return std::nullopt;
      const auto parsed = std::from_chars(text.data(), text.data() + text.size(), *number);
      if (parsed.ec != std::errc{}) return std::nullopt;
      text.remove_prefix(static_cast<std::size_t>(parsed.ptr - text.data()));
    }
    return text.empty() ? std::optional(result) : std::nullopt;
  }
};

inline std::string installerName(const std::string& version) {
  return "Monky-Light-" + version + "-win-x64-setup.exe";
}

// Written here instead of taken from the answer, so it can only lead to Monky's releases.
inline std::string installerUrl(const std::string& version) {
  return "https://github.com/MonkyOrg/Monky/releases/download/v" + version + "/" + installerName(version);
}

// 0.0.0 marks a build that is not a release, which has nothing to be updated to.
inline bool isReleaseBuild(std::string_view version) {
  const auto parsed = ReleaseVersion::parse(version);
  return parsed && (parsed->major || parsed->minor || parsed->patch);
}

// The newest version in GitHub's answer that is newer than `current` and really
// carries the Light: stable versions, and a beta whose Light failed, do not.
inline std::optional<std::string> newerLight(const std::string& answer, std::string_view current) {
  auto newest = ReleaseVersion::parse(current);
  if (!newest) return std::nullopt;
  const auto list = nlohmann::json::parse(answer, nullptr, false);
  if (!list.is_array()) return std::nullopt;
  const auto text = [](const nlohmann::json& object, const char* key) {
    const auto found = object.is_object() ? object.find(key) : object.end();
    return found != object.end() && found->is_string() ? found->get<std::string>() : std::string();
  };
  std::optional<std::string> result;
  for (const auto& release : list) {
    auto version = text(release, "tag_name");
    if (!version.starts_with('v')) continue;
    version.erase(0, 1);
    const auto parsed = ReleaseVersion::parse(version);
    if (!parsed || *parsed <= *newest) continue;
    const auto assets = release.find("assets");
    if (assets == release.end() || !assets->is_array()) continue;
    for (const auto& asset : *assets) {
      if (text(asset, "name") != installerName(version)) continue;
      newest = parsed;
      result = version;
      break;
    }
  }
  return result;
}

}  // namespace monky::light
