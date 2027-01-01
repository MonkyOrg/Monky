#include "application_loop.hpp"
#include "platform/console_control.hpp"

#include <chrono>
#include <iostream>
#include <stdexcept>
#include <string>
#include <string_view>
#include <thread>

#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#define WIN32_LEAN_AND_MEAN
#include <windows.h>

namespace {

// The program must own the console without QuickEdit and give it back as it was.
int quickEditIsPaused() {
  const auto console = GetStdHandle(STD_INPUT_HANDLE);
  const auto enabled = [&] {
    DWORD mode = 0;
    if (!GetConsoleMode(console, &mode)) throw std::runtime_error("The test has no console input");
    return (mode & ENABLE_QUICK_EDIT_MODE) != 0;
  };
  for (const bool wanted : {true, false}) {
    DWORD mode = 0;
    GetConsoleMode(console, &mode);
    mode = (mode & ~static_cast<DWORD>(ENABLE_QUICK_EDIT_MODE)) | ENABLE_EXTENDED_FLAGS;
    if (!SetConsoleMode(console, wanted ? mode | ENABLE_QUICK_EDIT_MODE : mode) || enabled() != wanted) {
      throw std::runtime_error("The test could not prepare QuickEdit");
    }
    {
      monky::light::ConsoleControl control({[](std::string) {}, [] {}, [](std::string) {}});
      if (enabled()) throw std::runtime_error("QuickEdit could still freeze the core");
    }
    if (enabled() != wanted) throw std::runtime_error("QuickEdit was not given back as it was");
  }
  return 0;
}

}  // namespace
#endif

int main(int argc, char* argv[]) {
  try {
#ifdef _WIN32
    if (argc == 2 && std::string_view(argv[1]) == "--quick-edit") return quickEditIsPaused();
#endif
    monky::light::ApplicationLoop loop;
    int exitCode = 0;
    monky::light::ConsoleControl control({
      [&](std::string line) {
        const auto size = line.size();
        loop.post([&, line = std::move(line)] {
          if (line == "quit") loop.stop();
          else std::cout << "line:" << line << '\n' << std::flush;
        }, size);
      },
      [&] { loop.post([&] { loop.stop(); }); },
      [&](std::string error) {
        loop.post([&, error = std::move(error)] {
          std::cerr << error << '\n';
          exitCode = 2;
          loop.stop();
        });
      },
    });
    const std::string_view mode = argc == 2 ? std::string_view(argv[1]) : std::string_view();
    if (mode == "--stop-with-open-input") {
      loop.post([&] { loop.stop(); });
    }
    std::cout << "ready\n" << std::flush;
    loop.run([] { return monky::light::ApplicationLoop::Deadline{}; }, [](auto) {});
    // Where the core leaves the call and logs out. A closed console must keep
    // the process alive meanwhile, and still let it end through main.
    if (mode == "--slow-teardown") std::this_thread::sleep_for(std::chrono::milliseconds(500));
    return exitCode;
  } catch (const std::exception& error) {
    std::cerr << error.what() << '\n';
    return 1;
  }
}
