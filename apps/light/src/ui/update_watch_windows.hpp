#pragma once

#include "platform/http_get.hpp"
#include "update_check.hpp"

#include <atomic>
#include <chrono>
#include <exception>
#include <functional>
#include <string>
#include <thread>
#include <utility>

namespace monky::light::ui {

// Asks GitHub for a newer Light, on a thread that exists only during the question.
class UpdateWatch final {
 public:
  // `found` runs on that thread.
  UpdateWatch(std::string current, std::function<void(std::string)> found)
      : current_(std::move(current)), found_(std::move(found)) {}

  ~UpdateWatch() {
    download_.cancel();
    if (worker_.joinable()) worker_.join();
  }

  UpdateWatch(const UpdateWatch&) = delete;
  UpdateWatch& operator=(const UpdateWatch&) = delete;

  // Interface thread, often: asks only when an answer is due. Without one, as
  // when the computer starts before its network, the next call asks again.
  void poll() {
    const auto now = std::chrono::steady_clock::now();
    if (!isReleaseBuild(current_) || asking_ || (answered_ && now - asked_ < kInterval)) return;
    if (worker_.joinable()) worker_.join();
    asked_ = now;
    asking_ = true;
    try {
      worker_ = std::thread([this] { ask(); });
    } catch (const std::exception&) {
      asking_ = false;
    }
  }

 private:
  static constexpr auto kInterval = std::chrono::hours(12);

  void ask() noexcept {
    try {
      const auto answer = download_.run(kReleasesUrl, kMaxReleasesBytes);
      answered_ = answer.has_value();
      if (answer) {
        if (auto version = newerLight(*answer, current_)) found_(std::move(*version));
      }
    } catch (const std::exception&) {
      answered_ = false;
    }
    asking_ = false;
  }

  const std::string current_;
  const std::function<void(std::string)> found_;
  HttpGet download_;
  std::thread worker_;
  std::chrono::steady_clock::time_point asked_;
  std::atomic<bool> asking_ = false;
  std::atomic<bool> answered_ = false;
};

}  // namespace monky::light::ui
