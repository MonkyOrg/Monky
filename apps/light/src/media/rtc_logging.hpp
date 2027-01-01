#pragma once

#include <rtc_base/logging.h>

#include <utility>

namespace monky::light::media {

// Lower levels carry network addresses and ICE passwords, so only errors reach
// stderr. Call once, before anything else in WebRTC: its first message would
// settle the configuration at its verbose default.
inline void LogOnlyErrors() {
  webrtc::LoggingConfig logging;
  logging.set_min_severity(webrtc::LS_ERROR);
  logging.set_debug_severity(webrtc::LS_ERROR);
  logging.set_log_to_stderr(true);
  webrtc::InitializeLogging(std::move(logging));
}

}  // namespace monky::light::media
