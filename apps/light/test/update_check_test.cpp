#include "update_check.hpp"
#ifdef _WIN32
#include "platform/http_get.hpp"

#include <chrono>
#include <thread>
#endif

#include <iostream>
#include <stdexcept>
#include <string>
#include <vector>

namespace {

using monky::light::ReleaseVersion;
using monky::light::newerLight;
using Json = nlohmann::json;

void require(bool condition, const char* message) {
  if (!condition) throw std::runtime_error(message);
}

Json release(const std::string& version, bool withLight = true) {
  auto assets = Json::array({{{"name", "Monky-" + version + "-win-x64-setup.exe"}}});
  if (withLight) assets.push_back({{"name", "Monky-Light-" + version + "-win-x64-setup.exe"}});
  return {{"tag_name", "v" + version}, {"assets", assets}};
}

void versionsAreOrderedByAge() {
  const std::vector<std::string> ordered{"0.0.0", "43.5.3-beta", "43.5.3", "43.22.8-beta", "43.22.8", "44.0.0-beta"};
  for (std::size_t index = 1; index < ordered.size(); ++index) {
    require(*ReleaseVersion::parse(ordered[index - 1]) < *ReleaseVersion::parse(ordered[index]), "Versions are out of order");
  }
  for (const auto* text : {"", "v1.2.3", "1.2", "1.2.3.4", "1.2.3-alpha", "1.2.3-beta.1", "1..3", "-1.2.3", "1.2.3 ",
                           "1.2.99999999999", "1.2.3/../../x"}) {
    require(!ReleaseVersion::parse(text), "A text that is not a version was accepted");
  }
  require(monky::light::isReleaseBuild("43.23.0-beta"), "A published version must look for updates");
  require(!monky::light::isReleaseBuild("0.0.0"), "A build that is not a release must not look for updates");
}

void onlyANewerLightIsOffered() {
  const auto answer = Json::array({release("43.24.0", false), release("43.23.0-beta"), release("43.23.2-beta"),
                                   release("43.24.0-beta", false), release("43.22.0-beta")}).dump();
  require(newerLight(answer, "43.23.0-beta") == "43.23.2-beta", "The newest Light must be offered, whatever its position");
  require(!newerLight(answer, "43.23.2-beta"), "A version without the Light was offered");
  require(!newerLight(answer, "43.25.0"), "An older version was offered");
  require(monky::light::installerUrl("43.23.2-beta") ==
              "https://github.com/MonkyOrg/Monky/releases/download/v43.23.2-beta/Monky-Light-43.23.2-beta-win-x64-setup.exe",
          "The link must lead to the installer");
}

void unexpectedAnswersOfferNothing() {
  auto hostile = release("43.23.0-beta");
  hostile["tag_name"] = "v99.0.0/../../../someone/else";
  for (const auto& answer : {std::string(), std::string("<html>"), std::string("[{"), Json::object().dump(), Json::array({1, nullptr}).dump(),
                             Json::array({{{"tag_name", 7}}}).dump(), Json::array({{{"tag_name", "v99.0.0"}}}).dump(),
                             Json::array({{{"tag_name", "v99.0.0"}, {"assets", "none"}}}).dump(),
                             Json::array({{{"tag_name", "v99.0.0"}, {"assets", {1, {{"name", 2}}}}}}).dump(),
                             Json::array({hostile}).dump()}) {
    require(!newerLight(answer, "1.0.0"), "An unexpected answer offered a version");
  }
}

#ifdef _WIN32
// The addresses of a local server: an answer, a refusal, an endless answer and one that never comes.
void downloadsAreBoundedAndCancelled(const std::string& server) {
  constexpr std::size_t limit = 64 * 1024;
  require(monky::light::HttpGet().run(server + "/list?per_page=10", limit) == "[]", "The answer was not read");
  require(!monky::light::HttpGet().run(server + "/refused", limit), "A refusal was taken as an answer");
  require(!monky::light::HttpGet().run(server + "/endless", limit), "An endless answer was accepted");
  monky::light::HttpGet waiting;
  std::thread canceller([&] {
    std::this_thread::sleep_for(std::chrono::milliseconds(300));
    waiting.cancel();
  });
  const auto before = std::chrono::steady_clock::now();
  const auto answer = waiting.run(server + "/silent", limit);
  const auto waited = std::chrono::steady_clock::now() - before;
  canceller.join();
  require(!answer && waited < std::chrono::seconds(10), "Quitting must not wait for the answer");
  require(!waiting.run(server + "/list?per_page=10", limit), "A cancelled download must not start again");
}
#endif

}  // namespace

int main(int argc, char* argv[]) {
  try {
    versionsAreOrderedByAge();
    onlyANewerLightIsOffered();
    unexpectedAnswersOfferNothing();
#ifdef _WIN32
    if (argc == 2) downloadsAreBoundedAndCancelled(argv[1]);
#else
    static_cast<void>(argc);
    static_cast<void>(argv);
#endif
    return 0;
  } catch (const std::exception& error) {
    std::cerr << error.what() << '\n';
    return 1;
  }
}
