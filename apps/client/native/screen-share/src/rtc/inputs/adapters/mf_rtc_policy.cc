#include "mf_rtc_internal.h"
#include "annex_b.h"

#include <limits>

namespace monky::native_rtc::mf::detail {
namespace {

constexpr std::uint64_t kMaximumTimestampUs = 9007199254740991ull;

bool SameSpsMode(const sv::H264Sps& a, const sv::H264Sps& b) {
  return a.ProfileLevelId() == b.ProfileLevelId() &&
         a.width == b.width && a.height == b.height &&
         a.codedWidth == b.codedWidth && a.codedHeight == b.codedHeight &&
         a.cropLeft == b.cropLeft && a.cropTop == b.cropTop &&
         sv::PresentableColor(a) == sv::PresentableColor(b);
}

}  // namespace

void ValidateOptions(const AdapterOptions& options) {
  if (!IsSupportedLevel(options.maximum_h264_level) ||
      options.maximum_workers == 0 || options.maximum_workers > 32 ||
      options.maximum_in_flight < 2 || options.maximum_in_flight > 16 ||
      options.maximum_pending_frames < 2 || options.maximum_pending_frames > 128 ||
      options.maximum_pending_encoded_bytes < kMaximumAccessUnitBytes ||
      options.maximum_pending_encoded_bytes > 32 * 1024 * 1024 ||
      options.maximum_native_buffers < options.maximum_in_flight ||
      options.maximum_native_buffers > 256 ||
      options.decoder_fps == 0 || options.decoder_fps > 240 ||
      options.decoder_bitrate_bps < 64000 ||
      options.decoder_bitrate_bps > sv::H264LevelMaxBitrate(options.maximum_h264_level) ||
      options.operation_timeout < std::chrono::milliseconds(1) ||
      options.operation_timeout > std::chrono::seconds(60)) {
    throw AdapterError("ERR_RTC_OPTIONS", "Invalid bounded MF adapter options");
  }
}

std::int64_t RtpTimeline::Push(std::uint32_t timestamp) {
  if (last_) {
    const auto delta = static_cast<std::uint32_t>(timestamp - *last_);
    if (!delta || delta >= 0x80000000u) {
      throw AdapterError("ERR_RTC_RTP_TIMESTAMP",
                         "Duplicate, reordered, or ambiguous RTP timestamp; I/P-only input required");
    }
    constexpr std::uint64_t maximum_ticks = kMaximumTimestampUs / 1000 * 90;
    if (ticks_ > maximum_ticks - delta) {
      throw AdapterError("ERR_RTC_RTP_TIMESTAMP", "RTP timeline exceeds qualified MF timestamp bounds");
    }
    ticks_ += delta;
  }
  last_ = timestamp;
  return static_cast<std::int64_t>(ticks_ / 90 * 1000 + ticks_ % 90 * 1000 / 90);
}

FenceObservation FenceNotification::Observe(
    std::uint64_t completed, std::uint64_t required, bool device_lost) {
  if (!required || required == UINT64_MAX)
    throw AdapterError("ERR_RTC_FENCE_VALUE", "A finite, nonzero fence value is required");
  if (device_lost || completed == UINT64_MAX) return FenceObservation::DeviceLost;
  if (completed >= required) {
    complete_ = true;
    return FenceObservation::Complete;
  }
  return FenceObservation::Pending;
}

bool FenceNotification::ShouldArm(SteadyClock::time_point now) const {
  return !complete_ && !armed_ && (!retry_at_ || now >= *retry_at_);
}

void FenceNotification::RecordArm(bool success, SteadyClock::time_point now) {
  armed_ = success;
  retry_at_ = now + kFenceRetryInterval;
}

std::uint32_t FenceNotification::WaitMilliseconds(SteadyClock::time_point now) const {
  if (complete_) return UINT32_MAX;
  // Armed events retain a sparse device-loss health check. An unsuccessful
  // registration must never inherit the expired diagnostic watchdog's INFINITE.
  if (armed_) return static_cast<std::uint32_t>(
      std::chrono::duration_cast<std::chrono::milliseconds>(kFenceHealthInterval).count());
  if (!retry_at_ || now >= *retry_at_) return 0;
  return static_cast<std::uint32_t>(
      std::chrono::ceil<std::chrono::milliseconds>(*retry_at_ - now).count());
}

bool FenceNotification::ReportArmFailure() {
  return !std::exchange(failure_reported_, true);
}

AccessUnitInfo InspectAccessUnit(std::span<const std::uint8_t> bytes) {
  if (bytes.empty() || bytes.size() > kMaximumAccessUnitBytes || !sv::AnnexBStartCode(bytes, 0)) {
    throw AdapterError("ERR_RTC_ANNEX_B", "A bounded, complete Annex B access unit is required");
  }
  AccessUnitInfo result;
  const auto walked = sv::ForEachAnnexBNal(bytes, 4096, [&](std::span<const std::uint8_t> nal) {
    if (nal[0] & 0x80) {
      throw AdapterError("ERR_RTC_ANNEX_B", "Invalid elementary H264 NAL header");
    }
    const auto type = nal[0] & 31;
    if (type == 1 || type == 5) {
      if (result.has_picture && result.keyframe != (type == 5)) {
        throw AdapterError("ERR_RTC_ANNEX_B", "Mixed IDR/non-IDR access unit");
      }
      result.has_picture = true;
      result.keyframe = type == 5;
    } else if (type == 7) {
      auto sps = sv::ParseH264Sps(nal);
      if (result.sps && !SameSpsMode(*result.sps, sps)) {
        throw AdapterError("ERR_RTC_SPS", "Conflicting SPS modes in one access unit");
      }
      result.sps = std::move(sps);
    } else if (type != 6 && type != 8 && type != 9 && type != 10 &&
               type != 11 && type != 12) {
      throw AdapterError("ERR_RTC_NAL_MODE",
                         "SVC/MVC, partitioned slices, and RTP fragments are unsupported");
    }
  });
  if (walked == sv::AnnexBError::kEmptyNal) {
    throw AdapterError("ERR_RTC_ANNEX_B", "Invalid elementary H264 NAL header");
  }
  if (walked != sv::AnnexBError::kNone) {
    throw AdapterError("ERR_RTC_ANNEX_B", "Malformed or excessive Annex B NAL units");
  }
  if (!result.has_picture) {
    throw AdapterError("ERR_RTC_EMPTY_PICTURE", "An access unit must contain a real picture");
  }
  return result;
}

// Senders the app does not encode for declare their own SPS. Android's MediaCodec, which the phone app shares its
// screen through (react-native-webrtc, without encoded transforms), may leave constraint_set1 clear or pick a level
// under 3.1, as WebKit's VideoToolbox did before the web version declared its SPS (receivableSps.ts). Every Baseline
// frame was then refused here and the phone's screen loaded forever. A Baseline stream whose PPS (in the same access
// unit) uses no slice groups or redundant pictures is Constrained Baseline (H.264 A.2.1), and a level is only a
// ceiling, so the received SPS is declared by the senders' rule: constraint_set1 set and constraint_set4/5 cleared on
// such Baseline, a level under 3.1 raised to 3.1 with constraint_set3 (Level 1b) cleared. profile_idc and the level
// are never zero, so the flag byte between them forms no emulation-prevention sequence.
std::vector<std::uint8_t> DeclareReceivedSps(std::span<const std::uint8_t> bytes) {
  bool pps = false, constrained = true;
  sv::ForEachAnnexBNal(bytes, 4096, [&](std::span<const std::uint8_t> nal) {
    if ((nal[0] & 31) != 8) return;
    pps = true;
    try {
      if (sv::ConstrainedBaselinePpsViolation(nal)) constrained = false;
    } catch (const std::exception&) {
      constrained = false;
    }
  });
  std::vector<std::uint8_t> declared;
  sv::ForEachAnnexBNal(bytes, 4096, [&](std::span<const std::uint8_t> nal) {
    if ((nal[0] & 31) != 7 || nal.size() < 4 || (nal[1] != 66 && nal[1] != 77)) return;
    const std::uint8_t flags = nal[2], level = nal[3];
    const bool raised = level != 0 && level < 31;
    auto kept = nal[1] == 66 && pps && constrained ? static_cast<std::uint8_t>((flags | 0x40u) & ~0x0cu) : flags;
    if (raised) kept = static_cast<std::uint8_t>(kept & ~0x10u);
    const std::uint8_t declared_level = raised ? 31 : level;
    if (kept == flags && declared_level == level) return;
    if (declared.empty()) declared.assign(bytes.begin(), bytes.end());
    const auto at = static_cast<std::size_t>(nal.data() - bytes.data());
    declared[at + 2] = kept;
    declared[at + 3] = declared_level;
  });
  return declared;
}

void ValidateSps(const sv::H264Sps& sps, NegotiatedH264 negotiated,
                 std::uint32_t maximum_width, std::uint32_t maximum_height) {
  // Under Main SDP, browsers' software encoder (OpenH264) sends Main-compatible Constrained Baseline.
  const bool main_compatible_baseline = negotiated.profile == sv::H264Profile::Main &&
      sps.profileIdc == 66 && sv::DecodesAsH264Profile(sps, negotiated.profile);
  if (!sps.progressive || sps.width < 16 || sps.height < 16 ||
      sps.width > 3840 || sps.height > 2160 ||
      sps.width > maximum_width || sps.height > maximum_height ||
      ((sps.width | sps.height | sps.cropLeft | sps.cropTop) & 1) ||
      !IsSupportedLevel(sps.levelIdc) || sps.levelIdc > negotiated.level ||
      !sv::DecodesAsH264Profile(sps, negotiated.profile) ||
      (sps.profileIdc == 66 && !(sps.compatibility & 0x40)) ||
      !sv::PresentableColor(sps)) {
    throw AdapterError("ERR_RTC_NEGOTIATED_SPS",
                       "Actual SPS violates negotiated profile/level, geometry, or presentable SDR colour");
  }
  // constraint_set4/5 carry no meaning for Baseline (H.264 7.4.2.1.1), yet AMF sets constraint_set5 and WebRTC's
  // table then refuses its Constrained Baseline. Senders that predate clearing it are still admitted.
  auto declared = sps;
  if (sps.profileIdc == 66) declared.compatibility = static_cast<std::uint8_t>(sps.compatibility & ~0x0cu);
  const auto actual = webrtc::ParseH264ProfileLevelId(declared.ProfileLevelId().c_str());
  const auto expected = negotiated.profile == sv::H264Profile::Main && !main_compatible_baseline
      ? webrtc::H264Profile::kProfileMain : webrtc::H264Profile::kProfileConstrainedBaseline;
  // Pinned AMF emits this Main SPS byte pattern, outside WebRTC's SDP table.
  // Retain the original SPS; validate geometry and I/P pictures independently
  // rather than inferring picture support from this compatibility byte.
  const bool amf_constrained_main = negotiated.profile == sv::H264Profile::Main &&
      sps.profileIdc == 77 && sps.compatibility == 0x04;
  if (!amf_constrained_main && (!actual || actual->profile != expected)) {
    throw AdapterError("ERR_RTC_NEGOTIATED_PROFILE", "Actual SPS is not the negotiated H264 profile");
  }
}

std::optional<sv::DecoderConfig> PlanDecoderSession(
    const std::optional<sv::H264Sps>& current, const AccessUnitInfo& input,
    std::span<const std::uint8_t> packet, NegotiatedH264 negotiated,
    std::uint32_t maximum_width, std::uint32_t maximum_height,
    std::uint32_t maximum_in_flight, const AdapterOptions& options) {
  if (input.sps) ValidateSps(*input.sps, negotiated, maximum_width, maximum_height);
  if (current && (!input.sps || SameSpsMode(*current, *input.sps))) return std::nullopt;
  if (!input.sps || !input.keyframe)
    throw AdapterError("ERR_RTC_DECODER_SESSION_IDR", "Starting or changing MF mode requires a real IDR/SPS/PPS",
                       WEBRTC_VIDEO_CODEC_ERROR);
  const auto& sps = *input.sps;
  sv::DecoderConfig config;
  config.width = sps.width;
  config.height = sps.height;
  config.fps = options.decoder_fps;
  config.bitrateBps = options.decoder_bitrate_bps;
  config.maxInFlight = maximum_in_flight;
  config.maxPendingPackets = options.maximum_pending_frames;
  config.profileLevelId = sps.ProfileLevelId();
  config.color = *sv::PresentableColor(sps);
  if (sv::RequiredH264Level(config.width, config.height, config.fps, config.bitrateBps) > sps.levelIdc ||
      static_cast<std::uint64_t>(sps.codedWidth) * sps.codedHeight * 3 / 2 *
          config.maxInFlight > 256ull * 1024 * 1024)
    throw AdapterError("ERR_RTC_DECODER_MODE",
                       "Actual SPS does not fit configured MF rate/bitrate hints or GPU budget");
  // Qualify the IDR by what the SPS declares: Main, or the Main-compatible Constrained Baseline ValidateSps admitted.
  const auto declared = sv::MatchesH264Profile(sps, negotiated.profile) ? negotiated.profile : sv::H264Profile::ConstrainedBaseline;
  sv::H264Bitstream initial(sps.width, sps.height, sps.levelIdc, declared);
  const auto checked = initial.Convert(packet);
  if (!checked.hasPicture || !checked.keyFrame)
    throw AdapterError("ERR_RTC_INITIAL_IDR", "The replacement session requires a complete qualified IDR");
  return config;
}

}  // namespace monky::native_rtc::mf::detail
