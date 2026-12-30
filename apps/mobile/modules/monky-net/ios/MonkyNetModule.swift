import ExpoModulesCore

/** Stops at every redirect: the caller checks the next host before asking for it. */
private final class SingleHop: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest
  ) async -> URLRequest? { nil }
}

/** Reads pages for link previews: the addresses are checked in TypeScript before each read. */
public class MonkyNetModule: Module {
  public func definition() -> ModuleDefinition {
    Name("MonkyNet")

    AsyncFunction("resolve") { (host: String) async throws -> [String] in
      try await Task.detached { try Self.addresses(of: host) }.value
    }

    AsyncFunction("read") { (url: URL, _: [String], contentType: String, maxBytes: Int, timeoutMs: Int, userAgent: String) async throws -> [String: Any?] in
      var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: Double(timeoutMs) / 1000)
      request.setValue("text/html,application/xhtml+xml,application/json", forHTTPHeaderField: "Accept")
      request.setValue(userAgent, forHTTPHeaderField: "User-Agent")
      request.httpShouldHandleCookies = false
      let configuration = URLSessionConfiguration.ephemeral
      configuration.timeoutIntervalForResource = Double(timeoutMs) / 1000
      let session = URLSession(configuration: configuration)
      defer { session.invalidateAndCancel() }
      let (bytes, answer) = try await session.bytes(for: request, delegate: SingleHop())
      guard let response = answer as? HTTPURLResponse else { throw URLError(.badServerResponse) }
      let type = (response.value(forHTTPHeaderField: "Content-Type") ?? "").lowercased()
      var body = Data()
      if response.statusCode == 200 && type.contains(contentType) {
        for try await byte in bytes {
          body.append(byte)
          if body.count >= maxBytes { break }
        }
      }
      return [
        "status": response.statusCode, "location": response.value(forHTTPHeaderField: "Location"),
        "contentType": type, "body": String(decoding: body, as: UTF8.self),
      ]
    }
  }

  private static func addresses(of host: String) throws -> [String] {
    var hints = addrinfo()
    hints.ai_socktype = SOCK_STREAM
    var list: UnsafeMutablePointer<addrinfo>?
    guard getaddrinfo(host, nil, &hints, &list) == 0 else { throw URLError(.cannotFindHost) }
    defer { freeaddrinfo(list) }
    var found: [String] = []
    var next = list
    while let entry = next {
      var name = [CChar](repeating: 0, count: Int(NI_MAXHOST))
      if getnameinfo(entry.pointee.ai_addr, entry.pointee.ai_addrlen, &name, socklen_t(name.count), nil, 0, NI_NUMERICHOST) == 0 {
        found.append(String(cString: name))
      }
      next = entry.pointee.ai_next
    }
    return found
  }
}
