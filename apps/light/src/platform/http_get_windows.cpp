#include "platform/http_get.hpp"
#include "platform/utf8.hpp"

#include <winhttp.h>

#include <memory>

namespace monky::light {
namespace {

struct CloseInternet {
  void operator()(void* handle) const noexcept { WinHttpCloseHandle(handle); }
};
using Internet = std::unique_ptr<void, CloseInternet>;

constexpr int kTimeoutMs = 15'000;

}  // namespace

std::optional<std::string> HttpGet::run(const std::string& url, std::size_t maxBytes) {
  const auto wide = wideFromUtf8(url);
  URL_COMPONENTS parts{};
  parts.dwStructSize = sizeof(parts);
  parts.dwHostNameLength = parts.dwUrlPathLength = parts.dwExtraInfoLength = static_cast<DWORD>(-1);
  if (!WinHttpCrackUrl(wide.c_str(), 0, 0, &parts)) return std::nullopt;
  const std::wstring host(parts.lpszHostName, parts.dwHostNameLength);
  // The path and, right after it, the query.
  const std::wstring path(parts.lpszUrlPath, parts.dwUrlPathLength + parts.dwExtraInfoLength);

  // GitHub refuses a request without a program name.
  const Internet session(WinHttpOpen(L"Monky-Light", WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, WINHTTP_NO_PROXY_NAME,
                                     WINHTTP_NO_PROXY_BYPASS, 0));
  if (!session || !WinHttpSetTimeouts(session.get(), kTimeoutMs, kTimeoutMs, kTimeoutMs, kTimeoutMs)) return std::nullopt;
  const Internet connection(WinHttpConnect(session.get(), host.c_str(), parts.nPort, 0));
  if (!connection) return std::nullopt;
  const auto request = WinHttpOpenRequest(connection.get(), L"GET", path.c_str(), nullptr, WINHTTP_NO_REFERER,
                                          WINHTTP_DEFAULT_ACCEPT_TYPES,
                                          parts.nScheme == INTERNET_SCHEME_HTTPS ? WINHTTP_FLAG_SECURE : 0);
  if (!request) return std::nullopt;
  {
    std::lock_guard lock(mutex_);
    request_ = request;
    if (cancelled_) close();
  }
  // Once cancel() closes the request, every call below fails.
  struct Finish {
    HttpGet& owner;
    ~Finish() {
      std::lock_guard lock(owner.mutex_);
      owner.close();
    }
  } const finish{*this};

  DWORD status = 0;
  DWORD size = sizeof(status);
  if (!WinHttpSendRequest(request, WINHTTP_NO_ADDITIONAL_HEADERS, 0, WINHTTP_NO_REQUEST_DATA, 0, 0, 0) ||
      !WinHttpReceiveResponse(request, nullptr) ||
      !WinHttpQueryHeaders(request, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_HEADER_NAME_BY_INDEX,
                           &status, &size, WINHTTP_NO_HEADER_INDEX) ||
      status != HTTP_STATUS_OK) {
    return std::nullopt;
  }
  std::string body;
  for (;;) {
    char part[16 * 1024];
    DWORD read = 0;
    if (!WinHttpReadData(request, part, sizeof(part), &read)) return std::nullopt;
    if (read == 0) return body;
    if (body.size() + read > maxBytes) return std::nullopt;
    body.append(part, read);
  }
}

void HttpGet::cancel() noexcept {
  std::lock_guard lock(mutex_);
  cancelled_ = true;
  close();
}

void HttpGet::close() noexcept {
  if (request_) WinHttpCloseHandle(request_);
  request_ = nullptr;
}

}  // namespace monky::light
