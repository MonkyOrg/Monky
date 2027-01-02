#pragma once

#include <cstddef>
#include <mutex>
#include <optional>
#include <string>

namespace monky::light {

// One download of a small text, with the system's certificates and proxy.
class HttpGet final {
 public:
  // Blocks until the answer. Nothing when it fails, is refused, passes `maxBytes` or is cancelled.
  std::optional<std::string> run(const std::string& url, std::size_t maxBytes);
  // From any thread: ends run() at once, and keeps a later one from starting.
  void cancel() noexcept;

 private:
  void close() noexcept;

  std::mutex mutex_;
  void* request_ = nullptr;
  bool cancelled_ = false;
};

}  // namespace monky::light
