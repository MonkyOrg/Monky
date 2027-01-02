include(FetchContent)

if(CMAKE_VERSION VERSION_GREATER_EQUAL "4.0")
  message(FATAL_ERROR "The pinned SDP dependency requires CMake 3.x; use the qualified 3.31 series.")
endif()

file(READ "${CMAKE_CURRENT_LIST_DIR}/../dependencies.json" MONKY_DEPENDENCY_LOCK)
if(WIN32)
  set(MONKY_SDK_TARGET "windows-${MONKY_LIGHT_TARGET_ARCH}")
else()
  set(MONKY_SDK_TARGET "macos-${MONKY_LIGHT_TARGET_ARCH}")
endif()

foreach(field url sha256 libraryDirectory libraryName)
  string(JSON MONKY_SDK_${field} GET "${MONKY_DEPENDENCY_LOCK}" webrtc targets "${MONKY_SDK_TARGET}" "${field}")
endforeach()

FetchContent_Declare(monky_webrtc_sdk
  URL "${MONKY_SDK_url}"
  URL_HASH "SHA256=${MONKY_SDK_sha256}"
  DOWNLOAD_DIR "${CMAKE_CURRENT_SOURCE_DIR}/build/downloads/${MONKY_SDK_TARGET}"
  TLS_VERIFY TRUE
  DOWNLOAD_EXTRACT_TIMESTAMP FALSE)
FetchContent_MakeAvailable(monky_webrtc_sdk)

set(MONKY_WEBRTC_INCLUDE "${monky_webrtc_sdk_SOURCE_DIR}/include")
set(MONKY_WEBRTC_ORIGINAL_LIBRARY
  "${monky_webrtc_sdk_SOURCE_DIR}/${MONKY_SDK_libraryDirectory}/${MONKY_SDK_libraryName}")
foreach(required
    "${MONKY_WEBRTC_INCLUDE}/api/create_peerconnection_factory.h"
    "${MONKY_WEBRTC_INCLUDE}/api/audio/create_audio_device_module.h"
    "${MONKY_WEBRTC_ORIGINAL_LIBRARY}"
    "${monky_webrtc_sdk_SOURCE_DIR}/NOTICE"
    "${monky_webrtc_sdk_SOURCE_DIR}/VERSION")
  if(NOT EXISTS "${required}")
    message(FATAL_ERROR "The verified WebRTC archive has an unexpected layout: ${required}")
  endif()
endforeach()

set(MONKY_WEBRTC_LINK_DIRECTORY "${CMAKE_CURRENT_BINARY_DIR}/sdk-link")
file(MAKE_DIRECTORY "${MONKY_WEBRTC_LINK_DIRECTORY}")
# Upstream expects libwebrtc.lib; the verified Windows archive calls it webrtc.lib.
file(COPY_FILE "${MONKY_WEBRTC_ORIGINAL_LIBRARY}"
  "${MONKY_WEBRTC_LINK_DIRECTORY}/libwebrtc${CMAKE_STATIC_LIBRARY_SUFFIX}" ONLY_IF_DIFFERENT)
set(LIBWEBRTC_INCLUDE_PATH "${MONKY_WEBRTC_INCLUDE}")
set(LIBWEBRTC_BINARY_PATH "${MONKY_WEBRTC_LINK_DIRECTORY}")

string(JSON MONKY_SDP_REPOSITORY GET "${MONKY_DEPENDENCY_LOCK}" libsdptransform repository)
string(JSON MONKY_SDP_REVISION GET "${MONKY_DEPENDENCY_LOCK}" libsdptransform revision)
FetchContent_Declare(libsdptransform
  GIT_REPOSITORY "${MONKY_SDP_REPOSITORY}"
  GIT_TAG "${MONKY_SDP_REVISION}"
  EXCLUDE_FROM_ALL
  SYSTEM)
FetchContent_MakeAvailable(libsdptransform)
if(MSVC)
  # The upstream C++14 target also adds a GCC-only flag unconditionally.
  get_target_property(MONKY_SDP_OPTIONS sdptransform COMPILE_OPTIONS)
  if(MONKY_SDP_OPTIONS)
    list(REMOVE_ITEM MONKY_SDP_OPTIONS "-std=c++14")
    set_property(TARGET sdptransform PROPERTY COMPILE_OPTIONS "${MONKY_SDP_OPTIONS}")
  endif()
endif()

string(JSON MONKY_MEDIA_REPOSITORY GET "${MONKY_DEPENDENCY_LOCK}" libmediasoupclient repository)
string(JSON MONKY_MEDIA_REVISION GET "${MONKY_DEPENDENCY_LOCK}" libmediasoupclient revision)
# An empty SOURCE_SUBDIR downloads the project without adding it: what is built
# is a corrected copy, never a changed checkout.
FetchContent_Declare(monky_mediasoupclient
  GIT_REPOSITORY "${MONKY_MEDIA_REPOSITORY}"
  GIT_TAG "${MONKY_MEDIA_REVISION}"
  SOURCE_SUBDIR monky-not-added)
FetchContent_MakeAvailable(monky_mediasoupclient)
set(MONKY_MEDIA_SOURCE "${CMAKE_CURRENT_BINARY_DIR}/vendor-fixes/mediasoupclient")

# Each correction applies to the exact pinned content and must give the exact
# qualified result, so a new revision cannot be built with a stale correction.
function(monky_correct_media file)
  file(READ "${monky_mediasoupclient_SOURCE_DIR}/${file}" content)
  string(REPLACE "\r\n" "\n" content "${content}")
  foreach(state source corrected)
    string(JSON expected GET "${MONKY_DEPENDENCY_LOCK}" libmediasoupclient corrections "${file}" "${state}Sha256")
    if(state STREQUAL "corrected")
      # By position, as a list would split the texts at each semicolon.
      math(EXPR last "${ARGC} - 1")
      foreach(original RANGE 1 ${last} 2)
        math(EXPR replacement "${original} + 1")
        string(REPLACE "${ARGV${original}}" "${ARGV${replacement}}" content "${content}")
      endforeach()
    endif()
    string(SHA256 actual "${content}")
    if(NOT actual STREQUAL expected)
      message(FATAL_ERROR "libmediasoupclient ${file}: the ${state} content is not the qualified one.")
    endif()
  endforeach()
  # Written only when different, so that configuring again does not rebuild it.
  file(WRITE "${CMAKE_CURRENT_BINARY_DIR}/vendor-fixes/corrected" "${content}")
  file(COPY_FILE "${CMAKE_CURRENT_BINARY_DIR}/vendor-fixes/corrected" "${MONKY_MEDIA_SOURCE}/${file}" ONLY_IF_DIFFERENT)
endfunction()

# Rejected video m-lines legitimately omit feedback/extensions. The upstream
# const operator[] lookup is undefined for missing keys, even in Release builds.
set(MONKY_MEDIA_CORRECTED src/sdp/Utils.cpp src/sdp/MediaSection.cpp include/PeerConnection.hpp src/PeerConnection.cpp)
file(GLOB_RECURSE MONKY_MEDIA_FILES RELATIVE "${monky_mediasoupclient_SOURCE_DIR}"
  "${monky_mediasoupclient_SOURCE_DIR}/src/*" "${monky_mediasoupclient_SOURCE_DIR}/include/*")
list(APPEND MONKY_MEDIA_FILES CMakeLists.txt version.hpp.in)
list(REMOVE_ITEM MONKY_MEDIA_FILES include/version.hpp ${MONKY_MEDIA_CORRECTED})
foreach(file IN LISTS MONKY_MEDIA_FILES MONKY_MEDIA_CORRECTED)
  get_filename_component(directory "${MONKY_MEDIA_SOURCE}/${file}" DIRECTORY)
  file(MAKE_DIRECTORY "${directory}")
endforeach()
foreach(file IN LISTS MONKY_MEDIA_FILES)
  file(COPY_FILE "${monky_mediasoupclient_SOURCE_DIR}/${file}" "${MONKY_MEDIA_SOURCE}/${file}" ONLY_IF_DIFFERENT)
endforeach()
monky_correct_media(src/sdp/Utils.cpp
  "m[\"rtcpFb\"]" "m.value(\"rtcpFb\", json::array())"
  "m[\"ext\"]" "m.value(\"ext\", json::array())")
# WebRTC now gives a new microphone the extensions of the connection's first one.
# Muting closes that one and the library erased them, so after unmuting the
# others no longer received the speech level.
monky_correct_media(src/sdp/MediaSection.cpp
  "\"inactive\";\n\n\t\t\tthis->mediaObject.erase(\"ext\");\n" "\"inactive\";\n\n")
# libmediasoupclient targets WebRTC M140. Since then WebRTC removed a callback
# that it only logs. The factory it can create is never used (the Light always
# provides its own), so neither are the field trials of that factory, whose
# implementation the SDK leaves out.
monky_correct_media(include/PeerConnection.hpp
  "OnIceCandidatesRemoved(const std::vector<webrtc::Candidate>& candidates) override"
  "OnIceCandidatesRemoved(const std::vector<webrtc::Candidate>& candidates)")
monky_correct_media(src/PeerConnection.cpp
  "webrtc::FieldTrials::Create(trials)" "std::unique_ptr<webrtc::FieldTrialsView>()")
add_subdirectory("${MONKY_MEDIA_SOURCE}" "${CMAKE_CURRENT_BINARY_DIR}/mediasoupclient" EXCLUDE_FROM_ALL SYSTEM)

target_include_directories(mediasoupclient SYSTEM INTERFACE
  "${MONKY_MEDIA_SOURCE}/include"
  "${MONKY_WEBRTC_INCLUDE}"
  "${MONKY_WEBRTC_INCLUDE}/third_party/abseil-cpp"
  "${libsdptransform_SOURCE_DIR}/include")

add_library(monky_light_json INTERFACE)
target_include_directories(monky_light_json SYSTEM INTERFACE "${libsdptransform_SOURCE_DIR}/include")

add_library(monky_light_rtc INTERFACE)
target_link_libraries(monky_light_rtc INTERFACE mediasoupclient)
if(WIN32)
  target_link_libraries(monky_light_rtc INTERFACE
    ws2_32 winmm iphlpapi secur32 crypt32 dmoguids wmcodecdspuuid amstrmid msdmo oleaut32 ole32)
  target_compile_definitions(monky_light_rtc INTERFACE _WIN32_WINNT=0x0A00 WINVER=0x0A00)
else()
  foreach(framework ApplicationServices AudioToolbox CoreAudio CoreGraphics Foundation Security)
    find_library(MONKY_${framework}_FRAMEWORK "${framework}" REQUIRED)
    target_link_libraries(monky_light_rtc INTERFACE "${MONKY_${framework}_FRAMEWORK}")
  endforeach()
endif()

set(MONKY_BORINGSSL_INCLUDE "${MONKY_WEBRTC_INCLUDE}/third_party/boringssl/src/include")
